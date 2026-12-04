import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { decodeText, detectDelimiter, parseCsv } from "../public/lib/csv.js";
import { readXlsx, sniff, SpreadsheetError } from "../public/lib/xlsx.js";
import { tableToSongs } from "../public/lib/songs.js";
import { makeXlsx } from "./helpers.mjs";

test("CSV: vessző, idézőjel, sortörés a mezőben, CRLF", () => {
  const rows = parseCsv('a,b,c\r\n"x, y","he said ""hi""","két\nsor"\r\nutolsó,,\r\n');
  assert.deepEqual(rows, [
    { line: 1, cells: ["a", "b", "c"] },
    { line: 2, cells: ["x, y", 'he said "hi"', "két\nsor"] },
    { line: 4, cells: ["utolsó", "", ""] },
  ]);
});

test("CSV: pontosvessző és tab felismerése", () => {
  assert.equal(detectDelimiter("url;title;artist;releaseYear\n"), ";");
  assert.equal(detectDelimiter("url\ttitle\tartist\n"), "\t");
  assert.equal(detectDelimiter('"a;b",c,d\n'), ",");
  assert.deepEqual(parseCsv("a;b\n1;2").map((r) => r.cells), [["a", "b"], ["1", "2"]]);
});

test("CSV: UTF-8 BOM és Windows-1250 kódolás", () => {
  const utf8 = new TextEncoder().encode("﻿árvíztűrő");
  assert.equal(decodeText(utf8), "árvíztűrő");
  // „őű” Windows-1250-ben: 0xF5 0xFB
  assert.equal(decodeText(new Uint8Array([0xf5, 0xfb])), "őű");
});

test("CSV: a minta fájl érvényes", async () => {
  const bytes = await readFile(new URL("../public/minta.csv", import.meta.url));
  const r = tableToSongs(parseCsv(decodeText(bytes)));
  assert.deepEqual(r.headerErrors, []);
  assert.deepEqual(r.rowErrors, []);
  assert.equal(r.songs.length, 2);
});

test("XLSX: shared string, inline string, szám, kihagyott cella és sor", async () => {
  const sheet =
    `<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c></row>` +
    `<row r="3" spans="1:4"><c r="A3" t="inlineStr"><is><t>https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC</t></is></c>` +
    `<c r="B3" t="s"><v>4</v></c><c r="C3" t="str"><v>Rick &amp; Astley</v></c><c r="D3" s="2"><v>1987</v></c></row>` +
    `<row r="4"><c r="B4" t="s"><v>4</v></c><c r="D4"><v>1987</v></c></row>`;
  const bytes = makeXlsx(sheet, ["url", "title", "artist", "releaseYear", "Árvíztűrő &lt;dal&gt;"]);
  assert.equal(sniff(bytes), "zip");
  const rows = await readXlsx(bytes);
  assert.deepEqual(rows, [
    { line: 1, cells: ["url", "title", "artist", "releaseYear"] },
    { line: 3, cells: ["https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC", "Árvíztűrő <dal>", "Rick & Astley", "1987"] },
    { line: 4, cells: ["", "Árvíztűrő <dal>", "", "1987"] },
  ]);
  const r = tableToSongs(rows);
  assert.equal(r.songs.length, 1);
  assert.equal(r.rowErrors[0].line, 4);
});

test("XLSX: rich text shared string és abszolút munkalap-útvonal", async () => {
  const bytes = makeXlsx(
    `<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c><c r="D1" t="b"><v>1</v></c></row>`,
    [
      `<r><rPr><b/></rPr><t>ur</t></r><r><t xml:space="preserve">l</t></r><rPh><t>X</t></rPh>`,
      `<t/>`,
    ],
    { sheetPath: "worksheets/sheet9.xml", absolute: true },
  );
  const rows = await readXlsx(bytes);
  assert.deepEqual(rows, [{ line: 1, cells: ["url", "", "", "TRUE"] }]);
});

test("XLSX: régi .xls és nem táblázat fájl érthető hibát ad", async () => {
  const ole = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]);
  await assert.rejects(readXlsx(ole), (e) => e instanceof SpreadsheetError && /\.xls/.test(e.message));
  await assert.rejects(readXlsx(new TextEncoder().encode("PK hello")), SpreadsheetError);
  await assert.rejects(readXlsx(new TextEncoder().encode("hello")), SpreadsheetError);
});
