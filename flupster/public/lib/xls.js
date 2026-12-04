// Minimális .xls (Excel 97–2003, BIFF8) olvasó függőség nélkül. A fájl egy OLE
// „compound document”, benne a Workbook adatfolyammal; ebből csak az első
// munkalap cellaértékei kellenek, formázás nem. Ugyanezt tudja a
// scripts/xls2csv.py is parancssorból.

import { SpreadsheetError } from "./xlsx.js";

const OLE_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const ENDOFCHAIN = 0xfffffffe;
const FREESECT = 0xffffffff;

const corrupt = () => new SpreadsheetError("A fájl nem érvényes xls (sérült).");

const latin1 = new TextDecoder("latin1");
const utf16 = new TextDecoder("utf-16le");

/** Az OLE fájl egy adatfolyama (pl. "Workbook") név szerint, vagy null. */
function oleStream(bytes, names) {
  if (bytes.length < 512 || OLE_MAGIC.some((b, i) => bytes[i] !== b)) throw corrupt();
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u32 = (o) => v.getUint32(o, true);
  const ssz = 1 << v.getUint16(0x1e, true);
  const mssz = 1 << v.getUint16(0x20, true);
  if (ssz !== 512 && ssz !== 4096) throw corrupt();
  const [nFat, dirStart, miniCutoff, miniFatStart] = [u32(0x2c), u32(0x30), u32(0x38), u32(0x3c)];
  const [difatStart, nDifat] = [u32(0x44), u32(0x48)];

  // A fejléc egy szektornyi helyet foglal (512 vagy 4096 bájt).
  const sectorOffset = (i) => {
    const off = (i + 1) * ssz;
    if (off + ssz > bytes.length) throw corrupt();
    return off;
  };
  const sectorWords = (i) => {
    const off = sectorOffset(i);
    return Array.from({ length: ssz / 4 }, (_, k) => u32(off + 4 * k));
  };

  const difat = Array.from({ length: 109 }, (_, k) => u32(0x4c + 4 * k));
  for (let s = difatStart, n = 0; n < nDifat && s !== ENDOFCHAIN && s !== FREESECT; n++) {
    const words = sectorWords(s);
    difat.push(...words.slice(0, -1));
    s = words.at(-1);
  }
  const fat = difat.slice(0, nFat).flatMap(sectorWords);

  const chain = (start, table) => {
    const out = [];
    const seen = new Set();
    for (let s = start; s !== ENDOFCHAIN && s !== FREESECT; s = table[s]) {
      if (s >= table.length || seen.has(s)) throw corrupt();
      seen.add(s);
      out.push(s);
    }
    return out;
  };
  const readChain = (start) => {
    const sectors = chain(start, fat);
    const out = new Uint8Array(sectors.length * ssz);
    sectors.forEach((s, k) => out.set(bytes.subarray(sectorOffset(s), sectorOffset(s) + ssz), k * ssz));
    return out;
  };

  const dir = readChain(dirStart);
  const dv = new DataView(dir.buffer);
  const entries = [];
  for (let off = 0; off + 128 <= dir.length; off += 128) {
    const nameLen = dv.getUint16(off + 64, true);
    entries.push({
      name: utf16.decode(dir.subarray(off, off + Math.max(0, Math.min(nameLen, 64) - 2))),
      type: dir[off + 66],
      start: dv.getUint32(off + 116, true),
      size: dv.getUint32(off + 120, true),
    });
  }
  const entry = entries.find((e) => e.type === 2 && names.includes(e.name));
  if (!entry) return null;

  if (entry.size >= miniCutoff) {
    const data = readChain(entry.start);
    if (data.length < entry.size) throw corrupt();
    return data.subarray(0, entry.size);
  }
  // Kis adatfolyam: a gyökérbejegyzés „mini stream”-jében, 64 bájtos darabokban.
  const ministream = readChain(entries[0].start);
  const miniFat = chain(miniFatStart, fat).flatMap(sectorWords);
  const out = new Uint8Array(entry.size);
  let pos = 0;
  for (const s of chain(entry.start, miniFat)) {
    if ((s + 1) * mssz > ministream.length) throw corrupt();
    const n = Math.min(mssz, entry.size - pos);
    out.set(ministream.subarray(s * mssz, s * mssz + n), pos);
    pos += n;
    if (pos >= entry.size) break;
  }
  if (pos < entry.size) throw corrupt();
  return out;
}

/** BIFF rekordok: { pos, id, body } a megadott pozíciótól. */
function* records(wb, pos = 0) {
  const v = new DataView(wb.buffer, wb.byteOffset, wb.byteLength);
  while (pos + 4 <= wb.length) {
    const id = v.getUint16(pos, true);
    const len = v.getUint16(pos + 2, true);
    if (pos + 4 + len > wb.length) throw corrupt();
    yield { pos, id, body: wb.subarray(pos + 4, pos + 4 + len) };
    pos += 4 + len;
  }
}

const view = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);

/** BIFF8 Unicode szöveg (hossz: 1 vagy 2 bájt, utána jelzőbájt). Visszaad: [szöveg, következő pozíció]. */
function unicodeString(b, off, lenBytes = 2) {
  const v = view(b);
  const cch = lenBytes === 2 ? v.getUint16(off, true) : b[off];
  off += lenBytes;
  const flags = b[off++];
  let runs = 0;
  let ext = 0;
  if (flags & 0x08) (runs = v.getUint16(off, true)), (off += 2);
  if (flags & 0x04) (ext = v.getUint32(off, true)), (off += 4);
  const w = flags & 0x01 ? 2 : 1;
  const s = (w === 2 ? utf16 : latin1).decode(b.subarray(off, off + cch * w));
  return [s, off + cch * w + 4 * runs + ext];
}

/**
 * A közös szövegtábla (SST). `parts`: az SST rekord és az utána jövő CONTINUE
 * rekordok törzse. Ha egy szöveg karakterei átnyúlnak a következő rekordba, az
 * egy új jelzőbájttal kezdődik (a tömörítés ott változhat).
 */
function parseSst(parts) {
  const unique = view(parts[0]).getUint32(4, true);
  const out = [];
  let pi = 0;
  let off = 8;
  const part = () => parts[pi];
  const nextPart = () => {
    pi++;
    off = 0;
    if (pi >= parts.length) throw corrupt();
  };

  while (out.length < unique) {
    if (off >= part().length) {
      if (pi + 1 >= parts.length) break;
      nextPart();
    }
    const v = view(part());
    const cch = v.getUint16(off, true);
    const flags = part()[off + 2];
    off += 3;
    let runs = 0;
    let ext = 0;
    if (flags & 0x08) (runs = v.getUint16(off, true)), (off += 2);
    if (flags & 0x04) (ext = v.getUint32(off, true)), (off += 4);

    let wide = flags & 0x01;
    let remaining = cch;
    let s = "";
    while (remaining > 0) {
      if (off >= part().length) {
        nextPart();
        wide = part()[0] & 0x01;
        off = 1;
      }
      const w = wide ? 2 : 1;
      const n = Math.min(remaining, Math.floor((part().length - off) / w));
      if (n <= 0) throw corrupt();
      s += (wide ? utf16 : latin1).decode(part().subarray(off, off + n * w));
      off += n * w;
      remaining -= n;
    }
    out.push(s);

    // Formázási futások és kiegészítő adat: átugorjuk, akár több rekordon át.
    let skip = 4 * runs + ext;
    while (skip > 0) {
      if (off >= part().length) nextPart();
      const n = Math.min(skip, part().length - off);
      off += n;
      skip -= n;
    }
  }
  return out;
}

function rkValue(rk) {
  let x;
  if (rk & 0x02) {
    x = rk >> 2; // előjeles 30 bites egész
  } else {
    const buf = new DataView(new ArrayBuffer(8));
    buf.setUint32(4, rk & 0xfffffffc, true);
    x = buf.getFloat64(0, true);
  }
  return rk & 0x01 ? x / 100 : x;
}

const ERRORS = { 0x00: "#NULL!", 0x07: "#DIV/0!", 0x0f: "#VALUE!", 0x17: "#REF!", 0x1d: "#NAME?", 0x24: "#NUM!", 0x2a: "#N/A" };

const numberText = (x) => String(x);

/**
 * Az .xls első munkalapja sorokként: [{ line, cells }], ahol `line` a táblázat
 * sorszáma (1-től), `cells` szöveges értékek oszlopindex szerint.
 */
export function readXls(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const wb = oleStream(bytes, ["Workbook", "Book"]);
  if (!wb) throw new SpreadsheetError("A fájl nem Excel-táblázat.");

  // Munkafüzet-szintű rekordok: verzió, munkalapok, közös szövegtábla.
  const sheets = [];
  let sstParts = null;
  let inSst = false;
  for (const { pos, id, body } of records(wb)) {
    if (pos === 0) {
      if (id !== 0x0809 || body.length < 2) throw corrupt();
      if (view(body).getUint16(0, true) !== 0x0600) {
        throw new SpreadsheetError(
          "Ez nagyon régi (Excel 5/95) formátumú fájl. Mentsd el .xlsx vagy .csv formátumban, és azt töltsd fel.",
        );
      }
    }
    if (id === 0x003c && inSst) {
      sstParts.push(body);
      continue;
    }
    inSst = false;
    if (id === 0x002f) throw new SpreadsheetError("A fájl jelszóval védett. Mentsd el jelszó nélkül, és azt töltsd fel.");
    if (id === 0x0085) {
      sheets.push({ offset: view(body).getUint32(0, true), type: body[5], name: unicodeString(body, 6, 1)[0] });
    } else if (id === 0x00fc) {
      sstParts = [body];
      inSst = true;
    } else if (id === 0x000a) {
      break;
    }
  }
  const sst = sstParts ? parseSst(sstParts) : [];
  const sheet = sheets.find((s) => s.type === 0);
  if (!sheet) throw new SpreadsheetError("Az xls-ben nem találtam munkalapot.");
  if (sheet.offset >= wb.length) throw corrupt();

  const cells = new Map(); // sor → Map(oszlop → érték)
  const set = (r, c, value) => {
    if (!cells.has(r)) cells.set(r, new Map());
    cells.get(r).set(c, value);
  };
  let depth = 0; // beágyazott (pl. diagram) BOF…EOF szakaszok
  let pendingString = null; // szöveges eredményű képlet: az értéket a STRING rekord hozza
  for (const { id, body } of records(wb, sheet.offset)) {
    if (id === 0x0809) {
      depth++;
      continue;
    }
    if (id === 0x000a) {
      if (--depth === 0) break;
      continue;
    }
    if (depth !== 1) continue;
    const v = view(body);
    const r = body.length >= 4 ? v.getUint16(0, true) : 0;
    const c = body.length >= 4 ? v.getUint16(2, true) : 0;
    switch (id) {
      case 0x00fd: // LABELSST
        set(r, c, sst[v.getUint32(6, true)] ?? "");
        break;
      case 0x0203: // NUMBER
        set(r, c, numberText(v.getFloat64(6, true)));
        break;
      case 0x027e: // RK
        set(r, c, numberText(rkValue(v.getUint32(6, true))));
        break;
      case 0x00bd: {
        // MULRK: egymás melletti RK értékek
        const n = (body.length - 6) / 6;
        for (let k = 0; k < n; k++) set(r, c + k, numberText(rkValue(v.getUint32(4 + k * 6 + 2, true))));
        break;
      }
      case 0x0204: // LABEL
        set(r, c, unicodeString(body, 6)[0]);
        break;
      case 0x0205: // BOOLERR
        set(r, c, body[7] ? (ERRORS[body[6]] ?? "#ERR") : body[6] ? "TRUE" : "FALSE");
        break;
      case 0x0006: {
        // FORMULA: csak a tárolt eredmény kell
        if (v.getUint16(12, true) !== 0xffff) {
          set(r, c, numberText(v.getFloat64(6, true)));
        } else if (body[6] === 0) {
          pendingString = [r, c];
        } else if (body[6] === 1) {
          set(r, c, body[8] ? "TRUE" : "FALSE");
        } else if (body[6] === 2) {
          set(r, c, ERRORS[body[8]] ?? "#ERR");
        }
        break;
      }
      case 0x0207: // STRING: az előző képlet szöveges eredménye
        if (pendingString) set(...pendingString, unicodeString(body, 0)[0]);
        pendingString = null;
        break;
    }
  }

  return [...cells.keys()]
    .sort((a, b) => a - b)
    .map((r) => {
      const row = cells.get(r);
      const out = Array.from({ length: Math.max(...row.keys()) + 1 }, () => "");
      for (const [c, value] of row) out[c] = value;
      return { line: r + 1, cells: out };
    });
}
