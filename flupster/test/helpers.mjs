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
