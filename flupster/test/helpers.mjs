import { deflateRawSync } from "node:zlib";

/** Minimális ZIP író (deflate), xlsx fixture-ökhöz. files: { név: szöveg } */
export function makeZip(files, { store = false } = {}) {
  const enc = new TextEncoder();
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const nameBytes = enc.encode(name);
    const raw = enc.encode(content);
    const data = store ? raw : deflateRawSync(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(store ? 0 : 8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    locals.push(local, nameBytes, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(store ? 0 : 8, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const centralSize = centrals.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, ...centrals, end]));
}

/** xlsx a munkalap XML-jéből (sheetData tartalma) és a shared strings listából. */
export function makeXlsx(sheetData, sharedStrings = [], { sheetPath = "worksheets/sheet1.xml", absolute = false } = {}) {
  // "<"-rel kezdődő elem nyers <si> tartalom (pl. rich text), a többi sima szöveg.
  const sst = sharedStrings
    .map((s) => (s.startsWith("<") ? `<si>${s}</si>` : `<si><t xml:space="preserve">${s}</t></si>`))
    .join("");
  const target = absolute ? `/xl/${sheetPath}` : sheetPath;
  return makeZip({
    "[Content_Types].xml": `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`,
    "xl/workbook.xml": `<?xml version="1.0"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Dalok" sheetId="1" r:id="rId7"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<?xml version="1.0"?><Relationships><Relationship Id="rId1" Type="x" Target="styles.xml"/><Relationship Id="rId7" Type="y" Target="${target}"/></Relationships>`,
    "xl/sharedStrings.xml": `<?xml version="1.0"?><sst count="${sharedStrings.length}">${sst}</sst>`,
    [`xl/${sheetPath}`]: `<?xml version="1.0"?><worksheet><cols><col min="1" max="4"/></cols><sheetData>${sheetData}</sheetData></worksheet>`,
  });
}

/** Memóriabeli, Netlify Blobs-szerű tár. */
export function memoryStore() {
  const data = new Map();
  return {
    data,
    async get(key, { type } = {}) {
      const e = data.get(key);
      if (!e) return null;
      return type === "json" ? JSON.parse(e.value) : e.value;
    },
    async getWithMetadata(key, { type } = {}) {
      const e = data.get(key);
      if (!e) return null;
      return { data: type === "json" ? JSON.parse(e.value) : e.value, etag: "x", metadata: e.metadata };
    },
    async getMetadata(key) {
      const e = data.get(key);
      return e ? { etag: "x", metadata: e.metadata } : null;
    },
    async setJSON(key, value, { metadata } = {}) {
      data.set(key, { value: JSON.stringify(value), metadata });
    },
    async list() {
      return { blobs: [...data.keys()].map((key) => ({ key, etag: "x" })), directories: [] };
    },
  };
}

// ---- .xls (OLE + BIFF8) fixture-ök -----------------------------------------

const ENDOFCHAIN = 0xfffffffe;
const FREESECT = 0xffffffff;

/**
 * Minimális OLE „compound document” (v3, 512 bájtos szektorok).
 * streams: { név: Uint8Array }. A 4096 bájtnál kisebb adatfolyamok a mini streambe kerülnek.
 */
export function makeOle(streams) {
  const SS = 512;
  const MSS = 64;
  const names = Object.keys(streams);
  const sectors = []; // Buffer-ek, egyenként 512 bájt
  const fat = [];
  const alloc = (data) => {
    const n = Math.max(1, Math.ceil(data.length / SS));
    const start = sectors.length;
    for (let k = 0; k < n; k++) {
      const s = Buffer.alloc(SS);
      Buffer.from(data.subarray(k * SS, (k + 1) * SS)).copy(s);
      sectors.push(s);
      fat.push(k === n - 1 ? ENDOFCHAIN : start + k + 1);
    }
    return start;
  };

  const placed = {};
  const mini = [];
  const miniFat = [];
  for (const name of names) {
    const data = streams[name];
    if (data.length >= 4096) {
      placed[name] = { start: alloc(data), size: data.length };
    } else {
      const n = Math.max(1, Math.ceil(data.length / MSS));
      const start = miniFat.length;
      for (let k = 0; k < n; k++) {
        const chunk = Buffer.alloc(MSS);
        Buffer.from(data.subarray(k * MSS, (k + 1) * MSS)).copy(chunk);
        mini.push(chunk);
        miniFat.push(k === n - 1 ? ENDOFCHAIN : start + k + 1);
      }
      placed[name] = { start, size: data.length };
    }
  }
  let rootStart = ENDOFCHAIN;
  let miniFatStart = ENDOFCHAIN;
  let nMiniFat = 0;
  if (mini.length) {
    const ministream = Buffer.concat(mini);
    rootStart = alloc(ministream);
    placed["\0root"] = { size: ministream.length };
    const mf = Buffer.alloc(Math.ceil(miniFat.length / 128) * SS, 0xff);
    miniFat.forEach((v, k) => mf.writeUInt32LE(v, 4 * k));
    miniFatStart = alloc(mf);
    nMiniFat = mf.length / SS;
  }

  const dirEntry = (name, type, start, size, right = FREESECT, child = FREESECT) => {
    const e = Buffer.alloc(128);
    if (name) {
      Buffer.from(name + "\0", "utf16le").copy(e, 0);
      e.writeUInt16LE((name.length + 1) * 2, 64);
    }
    e[66] = type;
    e[67] = 1;
    e.writeUInt32LE(FREESECT, 68); // bal testvér
    e.writeUInt32LE(right, 72);
    e.writeUInt32LE(child, 76);
    e.writeUInt32LE(start, 116);
    e.writeUInt32LE(size, 120);
    return e;
  };
  const dir = [dirEntry("Root Entry", 5, rootStart, placed["\0root"]?.size ?? 0, FREESECT, names.length ? 1 : FREESECT)];
  names.forEach((name, k) =>
    dir.push(dirEntry(name, 2, placed[name].start, placed[name].size, k + 2 <= names.length ? k + 2 : FREESECT)),
  );
  while (dir.length % 4) dir.push(dirEntry("", 0, 0, 0));
  const dirStart = alloc(Buffer.concat(dir));

  // FAT szektorok a végén; magukat 0xFFFFFFFD jelöli.
  let nFat = 1;
  while ((sectors.length + nFat) > nFat * 128) nFat++;
  const fatStart = sectors.length;
  for (let k = 0; k < nFat; k++) fat.push(0xfffffffd);
  const fatBuf = Buffer.alloc(nFat * SS, 0xff);
  fat.forEach((v, k) => fatBuf.writeUInt32LE(v, 4 * k));
  for (let k = 0; k < nFat; k++) sectors.push(fatBuf.subarray(k * SS, (k + 1) * SS));

  const header = Buffer.alloc(512);
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(header, 0);
  header.writeUInt16LE(0x3e, 0x18);
  header.writeUInt16LE(3, 0x1a);
  header.writeUInt16LE(0xfffe, 0x1c);
  header.writeUInt16LE(9, 0x1e);
  header.writeUInt16LE(6, 0x20);
  header.writeUInt32LE(nFat, 0x2c);
  header.writeUInt32LE(dirStart, 0x30);
  header.writeUInt32LE(4096, 0x38);
  header.writeUInt32LE(miniFatStart, 0x3c);
  header.writeUInt32LE(nMiniFat, 0x40);
  header.writeUInt32LE(ENDOFCHAIN, 0x44);
  header.writeUInt32LE(0, 0x48);
  for (let k = 0; k < 109; k++) header.writeUInt32LE(k < nFat ? fatStart + k : FREESECT, 0x4c + 4 * k);
  return new Uint8Array(Buffer.concat([header, ...sectors]));
}

/** BIFF rekord: azonosító + törzs. */
export function rec(id, ...parts) {
  const body = Buffer.concat(parts.map((p) => Buffer.from(p)));
  const head = Buffer.alloc(4);
  head.writeUInt16LE(id, 0);
  head.writeUInt16LE(body.length, 2);
  return Buffer.concat([head, body]);
}

export const u8 = (...v) => Buffer.from(v);
export const u16 = (...v) => Buffer.concat(v.map((x) => { const b = Buffer.alloc(2); b.writeUInt16LE(x); return b; }));
export const u32 = (...v) => Buffer.concat(v.map((x) => { const b = Buffer.alloc(4); b.writeUInt32LE(x >>> 0); return b; }));
export const f64 = (x) => { const b = Buffer.alloc(8); b.writeDoubleLE(x); return b; };

/** BIFF8 szöveg: [hossz (1 vagy 2 bájt)] [jelző] [karakterek]; nem latin-1 szöveg UTF-16-ként. */
export function xlString(s, { lenBytes = 2 } = {}) {
  const wide = [...s].some((ch) => ch.charCodeAt(0) > 0xff);
  const chars = Buffer.from(s, wide ? "utf16le" : "latin1");
  return Buffer.concat([lenBytes === 2 ? u16(s.length) : u8(s.length), u8(wide ? 1 : 0), chars]);
}

const BOF = (type) => rec(0x0809, u16(0x0600, type, 0x0dbb, 0x07cc), u32(0, 6));
const EOF = () => rec(0x000a);

/**
 * BIFF8 munkafüzet. sst: rekordok (SST + CONTINUE) Buffer-ként, készen;
 * sheets: [{ name, type = 0, records: [Buffer] }]; version: a BOF verziója.
 */
export function makeWorkbook({ sst = [], sheets = [], globals = [], version = 0x0600 }) {
  const bound = (offset, s) => rec(0x0085, u32(offset), u8(0, s.type ?? 0), xlString(s.name, { lenBytes: 1 }));
  const head = [rec(0x0809, u16(version, 0x0005, 0x0dbb, 0x07cc), u32(0, 6)), ...globals];
  const sizeOfGlobals = (offsets) =>
    Buffer.concat([...head, ...sheets.map((s, k) => bound(offsets[k], s)), ...sst, EOF()]).length;
  const bodies = sheets.map((s) => Buffer.concat([BOF(0x10), ...s.records, EOF()]));
  const offsets = [];
  let pos = sizeOfGlobals(sheets.map(() => 0));
  for (const b of bodies) {
    offsets.push(pos);
    pos += b.length;
  }
  const globalsBuf = Buffer.concat([...head, ...sheets.map((s, k) => bound(offsets[k], s)), ...sst, EOF()]);
  return Buffer.concat([globalsBuf, ...bodies]);
}

/** Egyszerű SST egyetlen rekordban. */
export function sstRecord(strings) {
  return rec(0x00fc, u32(strings.length, strings.length), ...strings.map((s) => xlString(s)));
}

/** A Workbook adatfolyam 4096 bájtra töltve (ahogy az Excel menti), OLE-be csomagolva. */
export function makeXls(workbook, { pad = true, extraStreams = {} } = {}) {
  const wb = pad && workbook.length < 4096 ? Buffer.concat([workbook, Buffer.alloc(4096 - workbook.length)]) : workbook;
  return makeOle({ Workbook: new Uint8Array(wb), ...extraStreams });
}
