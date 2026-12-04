// CSV olvasás függőség nélkül: UTF-8 vagy (magyar Excel-exportnál gyakori)
// Windows-1250 kódolás, vessző / pontosvessző / tab elválasztó, idézőjeles mezők.

/** Bájtokból szöveg: UTF-8, ha érvényes, különben Windows-1250. */
export function decodeText(bytes) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^﻿/, "");
  } catch {
    return new TextDecoder("windows-1250").decode(bytes);
  }
}

/** Az első sor (idézőjeleken kívül) leggyakoribb elválasztója. */
export function detectDelimiter(text) {
  const counts = { ",": 0, ";": 0, "\t": 0 };
  let quoted = false;
  for (const ch of text) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && (ch === "\n" || ch === "\r")) break;
    else if (!quoted && ch in counts) counts[ch]++;
  }
  const [best, count] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  return count > 0 ? best : ",";
}

/**
 * CSV szöveg sorokra bontása (RFC 4180). Visszaad: [{ line, cells }], ahol `line`
 * a rekord kezdősorának száma a fájlban (1-től).
 */
export function parseCsv(text, delimiter = detectDelimiter(text)) {
  const rows = [];
  let cells = [];
  let field = "";
  let quoted = false;
  let line = 1;
  let rowStart = 1;
  let i = 0;
  const endRow = () => {
    cells.push(field);
    rows.push({ line: rowStart, cells });
    cells = [];
    field = "";
  };
  while (i < text.length) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
      } else {
        if (ch === "\n") line++;
        field += ch;
      }
      i++;
      continue;
    }
    if (ch === '"' && field === "") quoted = true;
    else if (ch === delimiter) {
      cells.push(field);
      field = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      endRow();
      line++;
      rowStart = line;
    } else field += ch;
    i++;
  }
  if (field !== "" || cells.length) endRow();
  return rows;
}
