// Minimális .xlsx olvasó függőség nélkül: a ZIP-et a böngésző (és a Node)
// beépített DecompressionStream-je bontja ki, az XML-t reguláris kifejezések
// olvassák. Csak az első munkalap cellaértékei kellenek, formázás nem.

export class SpreadsheetError extends Error {}

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_END = 0x06054b50;

/** Fájl típusa a kezdő bájtok alapján: "zip" (xlsx), "ole" (régi xls) vagy null. */
export function sniff(bytes) {
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b) return "zip";
  if (bytes.length >= 8 && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) {
    return "ole";
  }
  return null;
}

async function inflateRaw(data) {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** A ZIP tartalomjegyzéke: Map(név → függvény, ami kibontja a fájlt). */
function readZip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 0xffff); i--) {
    if (view.getUint32(i, true) === SIG_END) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new SpreadsheetError("A fájl nem érvényes xlsx (sérült ZIP).");
  const count = view.getUint16(end + 10, true);
  let p = view.getUint32(end + 16, true);
  const entries = new Map();
  const decoder = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (p + 46 > bytes.length || view.getUint32(p, true) !== SIG_CENTRAL) {
      throw new SpreadsheetError("A fájl nem érvényes xlsx (sérült ZIP).");
    }
    const method = view.getUint16(p + 10, true);
    const compSize = view.getUint32(p + 20, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const local = view.getUint32(p + 42, true);
    const name = decoder.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    entries.set(name, async () => {
      if (view.getUint32(local, true) !== SIG_LOCAL) {
        throw new SpreadsheetError("A fájl nem érvényes xlsx (sérült ZIP).");
      }
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      const data = bytes.subarray(start, start + compSize);
      if (method === 0) return data;
      if (method === 8) return inflateRaw(data);
      throw new SpreadsheetError("Az xlsx ismeretlen tömörítést használ.");
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function decodeXml(s) {
  return s
    .replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, (_, e) => {
      if (e[0] === "#") return String.fromCodePoint(e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
      return { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" }[e];
    })
    .replace(/_x([0-9A-Fa-f]{4})_/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

function attrs(s) {
  const out = {};
  for (const m of s.matchAll(/([\w:]+)\s*=\s*"([^"]*)"/g)) out[m[1]] = decodeXml(m[2]);
  return out;
}

/** Egy <si> vagy <is> elem szövege (a rich text darabjai összefűzve, fonetikus részek nélkül). */
function textRuns(xml) {
  let out = "";
  for (const m of xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").matchAll(/<t(?:\s[^>]*)?(?:\/>|>([\s\S]*?)<\/t>)/g)) {
    out += decodeXml(m[1] ?? "");
  }
  return out;
}

function columnIndex(ref) {
  const letters = /^[A-Z]+/.exec(ref)?.[0];
  if (!letters) return null;
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/** Az első munkalap útvonala a ZIP-en belül. */
async function firstSheetPath(entries, text) {
  const workbook = entries.get("xl/workbook.xml");
  const rels = entries.get("xl/_rels/workbook.xml.rels");
  if (workbook && rels) {
    const sheet = /<sheet\b([^>]*)\/?>/.exec(await text(workbook));
    const rid = sheet && Object.entries(attrs(sheet[1])).find(([k]) => /(^|:)id$/.test(k))?.[1];
    if (rid) {
      for (const m of (await text(rels)).matchAll(/<Relationship\b([^>]*)\/?>/g)) {
        const a = attrs(m[1]);
        if (a.Id === rid && a.Target) {
          return a.Target.startsWith("/") ? a.Target.slice(1) : `xl/${a.Target.replace(/^\.\//, "")}`;
        }
      }
    }
  }
  return "xl/worksheets/sheet1.xml";
}

/**
 * Az .xlsx első munkalapja sorokként: [{ line, cells }], ahol `line` a táblázat
 * sorszáma (1-től), `cells` szöveges értékek oszlopindex szerint.
 */
export async function readXlsx(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const kind = sniff(bytes);
  if (kind === "ole") {
    throw new SpreadsheetError(
      "Ez régi, bináris .xls fájl, ezt nem tudom olvasni. Mentsd el .xlsx vagy .csv formátumban, és azt töltsd fel.",
    );
  }
  if (kind !== "zip") throw new SpreadsheetError("A fájl nem érvényes xlsx.");

  const entries = readZip(bytes);
  const decoder = new TextDecoder();
  const text = async (get) => decoder.decode(await get());

  const shared = [];
  const sst = entries.get("xl/sharedStrings.xml");
  if (sst) {
    for (const m of (await text(sst)).matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>|<si\b[^>]*\/>/g)) {
      shared.push(textRuns(m[1] ?? ""));
    }
  }

  const sheet = entries.get(await firstSheetPath(entries, text));
  if (!sheet) throw new SpreadsheetError("Az xlsx-ben nem találtam munkalapot.");
  const xml = await text(sheet);

  const rows = [];
  let nextLine = 1;
  for (const rm of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const line = Number(attrs(rm[1]).r) || nextLine;
    nextLine = line + 1;
    const cells = [];
    let nextCol = 0;
    for (const cm of (rm[2] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const a = attrs(cm[1]);
      const col = (a.r && columnIndex(a.r)) ?? nextCol;
      nextCol = col + 1;
      const body = cm[2] ?? "";
      const v = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(body)?.[1];
      let value = "";
      if (a.t === "s") value = shared[Number(v)] ?? "";
      else if (a.t === "inlineStr") value = textRuns(/<is\b[^>]*>([\s\S]*?)<\/is>/.exec(body)?.[1] ?? "");
      else if (a.t === "b") value = v === "1" ? "TRUE" : "FALSE";
      else if (v !== undefined) value = decodeXml(v);
      while (cells.length < col) cells.push("");
      cells[col] = value;
    }
    rows.push({ line, cells });
  }
  return rows;
}
