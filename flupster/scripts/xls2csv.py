#!/usr/bin/env python3
"""Régi Excel (.xls, BIFF8) -> CSV átalakító, csak a Python standard könyvtárával.

Használat: python3 scripts/xls2csv.py be.xls ki.csv [munkalap-sorszám, alapból 0]

A kimenet UTF-8, vesszővel elválasztva; az importer (public/lib/xls.js) ugyanígy
olvassa az .xls-t a böngészőben, ez a szkript parancssori használatra való.
"""
import csv
import struct
import sys

ENDOFCHAIN = 0xFFFFFFFE
FREESECT = 0xFFFFFFFF


def read_ole_stream(data, names=("Workbook", "Book")):
    if data[:8] != b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1":
        raise ValueError("not an OLE file")
    sec_shift, mini_shift = struct.unpack_from("<HH", data, 0x1E)
    ssz, mssz = 1 << sec_shift, 1 << mini_shift
    (n_fat, dir_start, _, mini_cutoff, minifat_start, n_minifat, difat_start, n_difat) = struct.unpack_from(
        "<IIIIIIII", data, 0x2C)
    # A fejléc egy szektornyi helyet foglal (512 vagy 4096 bájt).
    sector = lambda i: data[(i + 1) * ssz: (i + 2) * ssz]

    difat = list(struct.unpack_from("<109I", data, 0x4C))
    s = difat_start
    for _ in range(n_difat):
        vals = struct.unpack("<%dI" % (ssz // 4), sector(s))
        difat.extend(vals[:-1])
        s = vals[-1]
    fat = []
    for fs in difat[:n_fat]:
        fat.extend(struct.unpack("<%dI" % (ssz // 4), sector(fs)))

    def chain(start, table):
        out, seen = [], set()
        while start not in (ENDOFCHAIN, FREESECT) and start < len(table) and start not in seen:
            seen.add(start)
            out.append(start)
            start = table[start]
        return out

    dir_bytes = b"".join(sector(i) for i in chain(dir_start, fat))
    entries = []
    for off in range(0, len(dir_bytes), 128):
        e = dir_bytes[off:off + 128]
        nlen = struct.unpack_from("<H", e, 64)[0]
        name = e[:max(nlen - 2, 0)].decode("utf-16-le", "replace")
        etype = e[66]
        start, size = struct.unpack_from("<II", e, 116)
        entries.append((name, etype, start, size))

    root = entries[0]
    ministream = b"".join(sector(i) for i in chain(root[2], fat))
    minifat = []
    for i in chain(minifat_start, fat):
        minifat.extend(struct.unpack("<%dI" % (ssz // 4), sector(i)))

    for name, etype, start, size in entries:
        if etype == 2 and name in names:
            if size < mini_cutoff:
                b = b"".join(ministream[i * mssz:(i + 1) * mssz] for i in chain(start, minifat))
            else:
                b = b"".join(sector(i) for i in chain(start, fat))
            return b[:size]
    raise ValueError("no Workbook stream (maybe BIFF5 or encrypted)")


def records(wb, pos=0):
    while pos + 4 <= len(wb):
        rid, ln = struct.unpack_from("<HH", wb, pos)
        yield pos, rid, wb[pos + 4: pos + 4 + ln]
        pos += 4 + ln


def decode_rk(rk):
    if rk & 2:
        v = float(rk >> 2 if rk < 0x80000000 else (rk >> 2) - (1 << 30))
    else:
        v = struct.unpack("<d", struct.pack("<Q", (rk & 0xFFFFFFFC) << 32))[0]
    return v / 100 if rk & 1 else v


def unicode_str(b, off, lenbytes=2):
    cch = struct.unpack_from("<H" if lenbytes == 2 else "<B", b, off)[0]
    off += lenbytes
    flags = b[off]; off += 1
    runs = ext = 0
    if flags & 0x08:
        runs = struct.unpack_from("<H", b, off)[0]; off += 2
    if flags & 0x04:
        ext = struct.unpack_from("<I", b, off)[0]; off += 4
    if flags & 0x01:
        s = b[off:off + 2 * cch].decode("utf-16-le"); off += 2 * cch
    else:
        s = b[off:off + cch].decode("latin-1"); off += cch
    return s, off + 4 * runs + ext


def parse_sst(parts):
    """parts: SST record body followed by CONTINUE bodies (kept separate: each continue
    re-states the compression flag when a string's characters are split)."""
    out = []
    total, unique = struct.unpack_from("<II", parts[0], 0)
    pi, off = 0, 8

    def need(n):
        nonlocal pi, off
        if off + n > len(parts[pi]) and off >= len(parts[pi]):
            pi += 1; off = 0

    while len(out) < unique and pi < len(parts):
        need(3)
        if pi >= len(parts):
            break
        b = parts[pi]
        cch = struct.unpack_from("<H", b, off)[0]; off += 2
        flags = b[off]; off += 1
        runs = ext = 0
        if flags & 0x08:
            runs = struct.unpack_from("<H", b, off)[0]; off += 2
        if flags & 0x04:
            ext = struct.unpack_from("<I", b, off)[0]; off += 4
        chars, wide = [], flags & 1
        remaining = cch
        while remaining:
            b = parts[pi]
            if off >= len(b):
                pi += 1; b = parts[pi]
                wide = b[0] & 1; off = 1
            w = 2 if wide else 1
            n = min(remaining, (len(b) - off) // w)
            seg = b[off:off + n * w]
            chars.append(seg.decode("utf-16-le") if wide else seg.decode("latin-1"))
            off += n * w; remaining -= n
        out.append("".join(chars))
        skip = 4 * runs + ext
        while skip:
            b = parts[pi]
            if off >= len(b):
                pi += 1; off = 0; continue
            n = min(skip, len(b) - off)
            off += n; skip -= n
    return out


def fmt_num(v):
    return str(int(v)) if v == int(v) and abs(v) < 1e15 else repr(v)


def convert(path, sheet_index=0):
    wb = read_ole_stream(open(path, "rb").read())
    sheets, sst, sst_parts, in_sst = [], [], None, False
    for pos, rid, body in records(wb):
        if rid == 0x0809 and pos == 0:
            ver = struct.unpack_from("<H", body, 0)[0]
            if ver != 0x0600:
                raise ValueError("not BIFF8 (version %#x)" % ver)
        if rid == 0x0085:
            bof = struct.unpack_from("<I", body, 0)[0]
            name, _ = unicode_str(body, 6, lenbytes=1)
            sheets.append((name, bof, body[5]))
        elif rid == 0x00FC:
            sst_parts, in_sst = [body], True
            continue
        elif rid == 0x003C and in_sst:
            sst_parts.append(body)
            continue
        elif rid == 0x000A:
            break
        in_sst = False
    if sst_parts:
        sst = parse_sst(sst_parts)

    name, bof, _ = [s for s in sheets if s[2] == 0][sheet_index]
    cells, pending, depth = {}, None, 0
    for pos, rid, body in records(wb, bof):
        # Beágyazott (pl. diagram) BOF…EOF szakaszokat átugrunk.
        if rid == 0x0809:
            depth += 1
            continue
        if rid == 0x000A:
            depth -= 1
            if depth == 0:
                break
            continue
        if depth != 1:
            continue
        if rid in (0x00FD, 0x0203, 0x027E, 0x0204, 0x0006, 0x0205, 0x00BD):
            r, c = struct.unpack_from("<HH", body, 0)
        if rid == 0x00FD:
            cells[(r, c)] = sst[struct.unpack_from("<I", body, 6)[0]]
        elif rid == 0x0203:
            cells[(r, c)] = fmt_num(struct.unpack_from("<d", body, 6)[0])
        elif rid == 0x027E:
            cells[(r, c)] = fmt_num(decode_rk(struct.unpack_from("<I", body, 6)[0]))
        elif rid == 0x00BD:
            n = (len(body) - 6) // 6
            for i in range(n):
                rk = struct.unpack_from("<I", body, 4 + i * 6 + 2)[0]
                cells[(r, c + i)] = fmt_num(decode_rk(rk))
        elif rid == 0x0204:
            cells[(r, c)] = unicode_str(body, 6)[0]
        elif rid == 0x0205:
            v, is_err = body[6], body[7]
            cells[(r, c)] = ("#ERR" if is_err else ("TRUE" if v else "FALSE"))
        elif rid == 0x0006:
            res = body[6:14]
            if res[6:8] == b"\xff\xff":
                t = res[0]
                if t == 0:
                    pending = (r, c)
                elif t == 1:
                    cells[(r, c)] = "TRUE" if res[2] else "FALSE"
                elif t == 2:
                    cells[(r, c)] = "#ERR"
            else:
                cells[(r, c)] = fmt_num(struct.unpack("<d", res)[0])
        elif rid == 0x0207 and pending:
            cells[pending] = unicode_str(body, 0)[0]
            pending = None
    if not cells:
        return name, sheets, []
    maxr = max(r for r, _ in cells)
    maxc = max(c for _, c in cells)
    rows = [[cells.get((r, c), "") for c in range(maxc + 1)] for r in range(maxr + 1)]
    while rows and not any(x.strip() for x in rows[-1]):
        rows.pop()
    return name, sheets, rows


if __name__ == "__main__":
    name, sheets, rows = convert(sys.argv[1], int(sys.argv[3]) if len(sys.argv) > 3 else 0)
    with open(sys.argv[2], "w", newline="", encoding="utf-8") as f:
        csv.writer(f).writerows(rows)
    print("sheets:", [(s[0], s[2]) for s in sheets])
    print("converted sheet:", name, "rows:", len(rows))
