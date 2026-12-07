import test from "node:test";
import assert from "node:assert/strict";
import { readXls } from "../public/lib/xls.js";
import { sniff, SpreadsheetError } from "../public/lib/xlsx.js";
import { tableToSongs } from "../public/lib/songs.js";
import { f64, makeOle, makeWorkbook, makeXls, rec, sstRecord, u16, u32, u8, xlString } from "./helpers.mjs";

const URL1 = "https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC";
const URL2 = "https://open.spotify.com/track/0vza2CsUtpjydQVV2E4TOm?si=9f2aeb59d08a4c8b";

const labelSst = (r, c, i) => rec(0x00fd, u16(r, c, 0), u32(i));
const label = (r, c, s) => rec(0x0204, u16(r, c, 0), xlString(s));
const number = (r, c, x) => rec(0x0203, u16(r, c, 0), f64(x));
const rk = (r, c, value) => rec(0x027e, u16(r, c, 0), u32(value));
const intRk = (n) => ((n << 2) | 2) >>> 0;
const header = [labelSst(0, 0, 0), labelSst(0, 1, 1), labelSst(0, 2, 2), labelSst(0, 3, 3)];
const HEADER_SST = ["url", "title", "artist", "releaseYear"];

test("XLS: szöveg, szám, RK, MULRK, képlet, logikai, kihagyott sor", () => {
  const records = [
    ...header,
    // 3. sor (a 2. üres): SST-szöveg, LABEL, RK egész
    labelSst(2, 0, 4),
    label(2, 1, "Árvíztűrő <dal>"),
    rec(0x0006, u16(2, 2, 0), u8(0, 0, 0, 0, 0, 0), u16(0xffff), u16(0), u32(0), u16(0)),
    rec(0x0207, xlString("Rick & Astley")),
    rk(2, 3, intRk(1987)),
    // 4. sor: MULRK (egész, /100-as egész, lebegőpontos, negatív), szám, képlet
    rec(0x00bd, u16(3, 0), u16(0), u32(intRk(7)), u16(0), u32(((1987 << 2) | 3) >>> 0), u16(0), u32(0x3fe00000), u16(0), u32(intRk(-5)), u16(3)),
    number(3, 4, 2.25),
    rec(0x0006, u16(3, 5, 0), f64(42), u16(0), u32(0), u16(0)),
    rec(0x0006, u16(3, 6, 0), u8(1, 0, 1, 0, 0, 0), u16(0xffff), u16(0), u32(0), u16(0)),
    rec(0x0205, u16(3, 7, 0), u8(0x2a, 1)),
    rec(0x0205, u16(3, 8, 0), u8(0, 0)),
  ];
  const bytes = makeXls(makeWorkbook({ sst: [sstRecord([...HEADER_SST, URL1])], sheets: [{ name: "Dalok", records }] }));
  assert.equal(sniff(bytes), "ole");
  assert.deepEqual(readXls(bytes), [
    { line: 1, cells: HEADER_SST },
    { line: 3, cells: [URL1, "Árvíztűrő <dal>", "Rick & Astley", "1987"] },
    { line: 4, cells: ["7", "19.87", "0.5", "-5", "2.25", "42", "TRUE", "#N/A", "FALSE"] },
  ]);
});

test("XLS: CONTINUE-on átnyúló szövegtábla, váltó tömörítéssel és formázással", () => {
  const sst = [
    rec(0x00fc, u32(7, 7), ...HEADER_SST.map((s) => xlString(s)), u16(19), u8(1), Buffer.from("Héja", "utf16le")),
    // A szöveg folytatása: új jelzőbájt (itt már tömörített), majd egy formázott
    // szöveg, aminek a futásai átnyúlnak a következő rekordba.
    rec(0x003c, u8(0), Buffer.from("-nász az avaron", "latin1"), u16(3), u8(0x08), u16(2), Buffer.from("dal"), u8(1, 2, 3)),
    rec(0x003c, u8(4, 5, 6, 7, 8), xlString("kész")),
  ];
  const records = [...header, labelSst(1, 0, 4), labelSst(1, 1, 5), labelSst(1, 2, 6)];
  const bytes = makeXls(makeWorkbook({ sst, sheets: [{ name: "Munka1", records }] }));
  assert.deepEqual(readXls(bytes)[1].cells, ["Héja-nász az avaron", "dal", "kész"]);
});

test("XLS: az első valódi munkalap; a beágyazott diagram nem zárja le", () => {
  const chart = [rec(0x0809, u16(0x0600, 0x20, 0, 0), u32(0, 6)), number(9, 0, 1), rec(0x000a)];
  const bytes = makeXls(
    makeWorkbook({
      sst: [sstRecord(HEADER_SST)],
      sheets: [
        { name: "Diagram", type: 2, records: [number(0, 0, 99)] },
        { name: "Dalok", records: [...header, ...chart, label(1, 0, URL2)] },
        { name: "Munka2", records: [number(0, 0, 1)] },
      ],
    }),
  );
  assert.deepEqual(readXls(bytes), [
    { line: 1, cells: HEADER_SST },
    { line: 2, cells: [URL2] },
  ]);
});

test("XLS: kis fájl a mini streamben", () => {
  const wb = makeWorkbook({ sst: [sstRecord(HEADER_SST)], sheets: [{ name: "A", records: header }] });
  assert.ok(wb.length < 4096);
  assert.deepEqual(readXls(makeXls(wb, { pad: false, extraStreams: { Egyéb: new Uint8Array(100) } })), [
    { line: 1, cells: HEADER_SST },
  ]);
});

test("XLS: végig az importer ellenőrzésén", () => {
  const records = [...header, label(1, 0, URL2), label(1, 1, "Which Witch"), label(1, 2, "Florence"), rk(1, 3, intRk(2015))];
  const r = tableToSongs(readXls(makeXls(makeWorkbook({ sst: [sstRecord(HEADER_SST)], sheets: [{ name: "A", records }] }))));
  assert.deepEqual(r.headerErrors, []);
  assert.deepEqual(r.songs, [
    { url: "https://open.spotify.com/track/0vza2CsUtpjydQVV2E4TOm", spotifyId: "0vza2CsUtpjydQVV2E4TOm", title: "Which Witch", artist: "Florence", releaseYear: 2015, tags: [], line: 2 },
  ]);
});

test("XLS: érthető hiba régi, jelszavas, nem Excel és sérült fájlra", () => {
  const sheets = [{ name: "A", records: header }];
  const isErr = (re) => (e) => e instanceof SpreadsheetError && re.test(e.message);
  assert.throws(() => readXls(makeXls(makeWorkbook({ sheets, version: 0x0500 }))), isErr(/Excel 5/));
  assert.throws(() => readXls(makeXls(makeWorkbook({ sheets, globals: [rec(0x002f, u16(1))] }))), isErr(/jelszó/));
  assert.throws(() => readXls(makeOle({ WordDocument: new Uint8Array(5000) })), isErr(/nem Excel/));
  const ok = makeXls(makeWorkbook({ sst: [sstRecord(HEADER_SST)], sheets }));
  assert.throws(() => readXls(ok.subarray(0, 1500)), SpreadsheetError);
  assert.throws(() => readXls(new Uint8Array(10)), SpreadsheetError);
});
