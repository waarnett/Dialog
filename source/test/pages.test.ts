// Reading Pages documents, made here piece by piece the way Pages stores them.

import { test } from "node:test";
import assert from "node:assert/strict";
import { strToU8, zipSync } from "fflate";
import { JSDOM } from "jsdom";
import { readAttachment } from "../src/attachments";
import { pagesLosses, readPages } from "../src/pages";

const { window } = new JSDOM("");
Object.assign(globalThis, { DOMParser: window.DOMParser, FileReader: window.FileReader });

// Protocol Buffers: [field, value] pairs. A number is a varint, a string its text, a list a message inside.
type Value = number | string | Uint8Array | Field[] | { float: number };
type Field = [number, Value];
const varint = (n: number): number[] => (n < 128 ? [n] : [(n % 128) + 128, ...varint(Math.floor(n / 128))]);
function message(fields: Field[]): Uint8Array {
  const out: number[] = [];
  for (const [field, v] of fields) {
    if (typeof v === "number") out.push(...varint(field * 8), ...varint(v));
    else if (!Array.isArray(v) && !(v instanceof Uint8Array) && typeof v === "object") out.push(...varint(field * 8 + 5), ...new Uint8Array(new Float32Array([v.float]).buffer));
    else {
      const b = typeof v === "string" ? strToU8(v) : v instanceof Uint8Array ? v : message(v);
      out.push(...varint(field * 8 + 2), ...varint(b.length), ...b);
    }
  }
  return Uint8Array.from(out);
}
const ref = (id: number): Field[] => [[1, id]];

/** Apple's compression, without compressing: runs of bytes as they are. */
function iwa(b: Uint8Array): Uint8Array {
  const out: number[] = [];
  for (let p = 0; p < b.length; p += 60_000) {
    const part = b.subarray(p, p + 60_000);
    const block = [...varint(part.length), 61 << 2, (part.length - 1) & 255, (part.length - 1) >> 8, ...part];
    out.push(0, block.length & 255, (block.length >> 8) & 255, block.length >> 16, ...block);
  }
  return Uint8Array.from(out);
}

type Objects = Record<number, [type: number, fields: Field[]]>;
function archive(objects: Objects): Uint8Array {
  const out: number[] = [];
  for (const [id, [type, fields]] of Object.entries(objects)) {
    const body = message(fields);
    const head = message([[1, Number(id)], [2, [[1, type], [3, body.length]]]]);
    out.push(...varint(head.length), ...head, ...body);
  }
  return Uint8Array.from(out);
}

/** Where things change in a text: [place, the object that applies from there (none: it ends)]. */
const table = (...runs: [number, number?][]): Field[] => runs.map(([at, id]) => [1, id === undefined ? [[1, at]] : [[1, at], [2, ref(id)]]]);
const levels = (...runs: [number, number][]): Field[] => runs.map(([at, n]) => [1, [[1, at], [2, n], [3, 0]]]);

/** A document (object 1) whose text is object 2; the rest of the objects from 10 on. */
const pagesFile = (body: Field[], more: Objects = {}, doc: Field[] = [], files: Record<string, Uint8Array> = {}) =>
  zipSync({ "Index/Document.iwa": iwa(archive({ 1: [10000, [[4, ref(2)], ...doc]], 2: [2001, [[1, 0], ...body]], ...more })), "preview.jpg": strToU8("not read"), ...files });

const read = (b: Uint8Array) => readPages(b.length, async (from, to) => b.slice(from, to));
const text = async (...args: Parameters<typeof pagesFile>) => (await read(pagesFile(...args))).text;

const named = (name: string, props: Field[] = [], id = ""): [number, Field[]] => [2022, [[1, [[1, name], [2, id]]], [11, props]]];
const look = (...props: Field[]): [number, Field[]] => [2021, [[11, props]]];

test("Pages: headings by the style's name, or its English one; kinds of type; links; line breaks", async () => {
  const t = "Mars\nIts path\nAn ellipse not a circle, 108 km\nKepler\u2028next\u0005Marked";
  const at = (s: string) => t.indexOf(s);
  assert.equal(
    await text(
      [
        [3, t],
        [5, table([0, 10], [at("Its"), 12], [at("An"), 13], [at("Kepler")])],
        [8, table([at("ellipse"), 20], [at(" not")], [at("not"), 21], [at(" a circle")], [at("circle"), 22], [at(", 10")], [at("8 km"), 23], [at(" km")], [at("Marked"), 24])],
        [11, table([0], [at("Kepler"), 30], [at("\u2028next")])],
      ],
      {
        10: named("Überschrift", [[1, 1]], "text-9-paragraphstyle-Heading 1"),
        11: named("Heading 2"),
        12: [2022, [[1, [[3, ref(11)]]], [11, [[1, 1]]]]], // a change made to "Heading 2"
        13: named("Body"),
        20: look([1, 1]),
        21: look([2, 1]),
        22: look([12, 1]),
        23: look([10, 1]),
        24: look([26, [[1, 1], [3, { float: 1 }], [4, { float: 1 }], [5, { float: 0 }]]]),
        30: [2032, [[2, "https://example.org/k"]]],
      },
    ),
    "# Mars\n\n## Its path\n\nAn **ellipse** *not* a ~~circle~~, 10<sup>8</sup> km\n[Kepler](https://example.org/k)\nnext\n<mark color=\"yellow\">Marked</mark>",
  );
});

test("Pages: lists carry their numbers, across levels, interruptions and fresh starts; blank lines stay", async () => {
  const lines = ["one", "one a", "one b", "two", "Between.", "", "", "three", "x", "again"];
  const t = lines.join("\n");
  const at = (i: number) => lines.slice(0, i).join("\n").length + (i ? 1 : 0);
  const style: [number, Field[]] = [2023, [[1, [[1, "Numbered"]]], ...[3, 3].map((k): Field => [11, k]), ...[0, 13].map((k): Field => [15, k])]];
  assert.equal(
    await text(
      [
        [3, t],
        [6, levels([0, 0], [at(1), 1], [at(3), 0])],
        [7, table([0, 40], [at(4), 41], [at(7), 43], [at(8), 42], [at(9), 40])],
        [14, levels([0, 1], [at(1), 0], [at(9), 1])],
      ],
      {
        40: style,
        41: [2023, [[1, [[1, "None"]]], [11, 0]]],
        42: [2023, [[1, [[1, "Bullet"]]], [11, 2]]],
        43: [2023, [[1, [[3, ref(40)]]]]], // a change made to "Numbered" counts on with it
      },
    ),
    "1. one\n   (a) one a\n   (b) one b\n2. two\nBetween.\n\n3. three\n- x\n1. again",
  );
});

test("Pages: footnotes, comments, highlighting and tracked changes", async () => {
  const t = "Orbits\u000e are circles ellipses. Doubtful. Plain.";
  const at = (s: string) => t.indexOf(s);
  const { text: got, counts } = await read(
    pagesFile(
      [
        [3, t],
        [16, table([6, 50])],
        [21, table([0], [at("ellipses"), 60], [at(". Doubt")])],
        [22, table([0], [at("circles"), 61], [at("ellipses")])],
        [23, table([0], [at("Orbits"), 70], [at("\u000e")], [at("Doubtful"), 71], [at(" Plain")])],
      ],
      {
        50: [2008, [[2, ref(51)]]],
        51: [2001, [[1, 2], [3, "\ufffc Of planets."]]],
        60: [2060, [[1, 1]]],
        61: [2060, [[1, 2]]],
        70: [2013, [[1, ref(72)]]],
        71: [2013, [[1, ref(73)]]],
        72: [3056, [[1, "All\nof them?"], [3, ref(74)], [4, ref(75)]]],
        73: [3056, [[3, ref(74)]]],
        74: [212, [[1, "Ann"]]],
        75: [3056, [[1, "Yes."]]],
      },
    ),
  );
  assert.equal(
    got,
    'Orbits[comment 1][^1] are ellipses. <mark color="yellow">Doubtful.</mark> Plain.\n\n---\n\n[^1]: Of planets.\n\n---\n\nComments in the document\'s margin:\n\n' +
      "[comment 1] Ann: All of them? / Reply from Unnamed: Yes.",
  );
  assert.deepEqual(counts, { pictures: 0, lostTables: 0, changes: 2, comments: 1, highlights: 1 });
  assert.deepEqual(pagesLosses(counts), ["2 tracked changes read as if accepted"]);
});

/** A cell: its kind, then what its flags announce. */
function cell(kind: number, flags: number, ...values: Uint8Array[]): Uint8Array {
  const head = new Uint8Array(12);
  head.set([5, kind]);
  new DataView(head.buffer).setUint32(8, flags, true);
  return Uint8Array.from([head, ...values].flatMap((v) => [...v]));
}
const u32 = (n: number) => new Uint8Array(new Uint32Array([n]).buffer);
const f64 = (n: number) => new Uint8Array(new Float64Array([n]).buffer);
/** digits × 10^exponent, in 128 bits. */
function decimal(digits: number, exponent: number): Uint8Array {
  const b = new Uint8Array(16);
  let n = Math.abs(digits);
  for (let i = 0; n; i++, n = Math.floor(n / 256)) b[i] = n % 256;
  const e = exponent + 0x1820;
  b[14] = (e & 127) << 1;
  b[15] = (e >> 7) | (digits < 0 ? 128 : 0);
  return b;
}
function row(index: number, cells: (Uint8Array | undefined)[]): Field {
  const offsets = new Uint16Array(255).fill(0xffff);
  const bytes: number[] = [];
  cells.forEach((c, i) => {
    if (!c) return;
    offsets[i] = bytes.length;
    bytes.push(...c);
  });
  return [5, [[1, index], [2, cells.length], [5, 5], [6, Uint8Array.from(bytes)], [7, new Uint8Array(offsets.buffer)]]];
}
/** A table as objects 100 to 107, in the text at object 80. */
const tableObjects = (rows: (Uint8Array | undefined)[][], name = "Table 1"): Objects => ({
  80: [2003, [[1, ref(100)]]],
  100: [6000, [[1, []], [2, ref(101)]]],
  101: [6001, [[4, [[3, [[1, [[1, 0], [2, ref(102)]]], [2, 256]]], [4, ref(103)], [17, ref(104)], [22, ref(105)]]], [6, rows.length], [7, rows[0]!.length], [8, name]]],
  102: [6002, rows.map((r, i) => row(i, r))],
  103: [6005, [[3, [[1, 1], [3, "a|b"]]], [3, [[1, 2], [3, "two\nlines"]]]]],
  104: [6005, [[3, [[1, 1], [9, ref(106)]]]]],
  105: [6005, [[3, [[1, 1], [6, [[1, 258], [2, 1]]]]], [3, [[1, 2], [6, [[1, 257], [2, 2], [3, "USD"], [5, 1]]]]]]],
  106: [6218, [[1, ref(107)]]],
  107: [2001, [[1, 5], [3, "rich"], [8, table([0, 108])]]],
  108: look([1, 1]),
});

test("Pages: tables, with numbers in their formats, dates, durations and formatted text", async () => {
  const rows = [
    [cell(3, 8, u32(1)), cell(3, 8, u32(2)), cell(9, 16, u32(1))],
    [cell(2, 1, decimal(-12345, -2)), cell(2, 0x2001, decimal(255, -3), u32(1)), cell(10, 0x4001, decimal(12345, -1), u32(2))],
    [cell(5, 4, f64(86400)), cell(7, 2, f64(5400)), cell(6, 2, f64(1))],
    [undefined, cell(8, 0x800, u32(1)), cell(0, 0)],
  ];
  assert.equal(
    await text([[3, "Before\n\ufffc\nAfter"], [9, table([7, 80])]], tableObjects(rows, "Masses")),
    "Before\n\nTable: Masses\n\n| a\\|b | two<br>lines | **rich** |\n| --- | --- | --- |\n| -123.45 | 25.5% | USD 1,234.50 |\n| 2001-01-02 | 1h 30m | TRUE |\n|  | (error) |  |\n\nAfter",
  );
  // A kind of cell not known here is reported, not guessed at.
  const odd = await read(pagesFile([[3, "\ufffc"], [9, table([0, 80])]], tableObjects([[cell(3, 8, u32(1)), cell(99, 0)]])));
  assert.equal(odd.text, "| a\\|b | [not readable] |\n| --- | --- |");
  assert.deepEqual(pagesLosses(odd.counts), ["1 table not fully readable (marked)"]);
});

test("Pages: pictures are marked, with description and caption; equations as LaTeX; boxes placed on a page follow", async () => {
  const storage = (t: string): [number, Field[]] => [2001, [[3, t]]];
  const on = (id: number): [number, Field[]] => [2003, [[1, ref(id)]]];
  const { text: got, counts } = await read(
    pagesFile(
      [[3, "Mars\ufffc\n\ufffc and \ufffc\n\ufffc"], [5, table([0, 10], [6, 11])], [9, table([4, 80], [6, 81], [12, 82], [14, 83])]],
      {
        10: named("Heading"),
        11: named("Body"),
        80: on(90),
        81: on(91),
        82: on(92),
        83: on(97),
        90: [3005, [[1, [[8, "A red dot"], [10, ref(94)], [11, ref(93)], [12, 0], [13, 0]]]]],
        91: [3005, [[100, "x^2"]]],
        92: [3005, [[100, '<math xmlns="http://www.w3.org/1998/Math/MathML"><mfrac><mi>a</mi><msup><mi>b</mi><mn>2</mn></msup></mfrac></math>']]],
        93: [633, [[1, [[4, ref(95)]]]]],
        94: [3097, []],
        95: storage("Fig. 1"),
        96: [2011, [[1, [[1, []]]], [4, ref(98)]]],
        97: [5021, [[1, []]]],
        98: storage("In a box"),
        99: [10010, [[1, [[1, 0], [4, [[1, ref(96)]]]]]]],
      },
      [[3, ref(99)]],
    ),
  );
  assert.equal(got, "# Mars [picture 1: A red dot; Fig. 1]\n\n$x^2$ and $\\frac{a}{{b}^{2}}$\n[chart 2]\n\n---\n\nPlaced on the pages, outside the text:\n\nIn a box");
  assert.deepEqual(pagesLosses(counts), ["2 pictures or charts left out (marked where they were)"]);
});

test("Pages: Apple's compression, copies from earlier in the text included; documents kept as folders", async () => {
  // "abcabcabcabc!": three letters, a copy that overlaps itself, one more letter.
  const inside = message([[1, 0], [3, "abcabcabcabc!"]]);
  const plain = archive({ 1: [10000, [[4, ref(2)]]] });
  const head = message([[1, 2], [2, [[1, 2001], [3, inside.length]]]]);
  const upTo = Uint8Array.from([...plain, ...varint(head.length), ...head, ...inside.subarray(0, inside.length - 10)]);
  const length = upTo.length + 10;
  const block = [...varint(length), 60 << 2, upTo.length - 1, ...upTo, ((9 - 4) << 2) | 1, 3, 0, "!".charCodeAt(0)];
  const zip = zipSync({ "Index/Document.iwa": Uint8Array.from([0, block.length, 0, 0, ...block]) });
  assert.equal((await read(zip)).text, "abcabcabcabc!");
  assert.equal((await read(zipSync({ "Letter.pages/Index.zip": zip, "Letter.pages/preview.jpg": strToU8("x") }))).text, "abcabcabcabc!");
});

test("Pages: why a file can't be read", async () => {
  await assert.rejects(read(strToU8("not a zip")), /damaged, or isn't really a Pages document/);
  await assert.rejects(read(zipSync({ "word/document.xml": strToU8("<x/>") })), /damaged, or isn't really a Pages document/);
  await assert.rejects(read(zipSync({ "Index/Document.iwa": strToU8("nonsense") })), /damaged/);
  await assert.rejects(read(zipSync({ "index.xml": strToU8("<x/>") })), /before 2013/);
  await assert.rejects(read(pagesFile([[3, "x"]], {}, [], { ".iwpv2": strToU8("x") })), /protected by a password/);
});

test("Pages: attached as text, reading only the parts that hold text", async () => {
  const doc = pagesFile([[3, "On Mars\ufffc"], [9, table([7, 80])]], { 80: [2003, [[1, ref(90)]]], 90: [3005, [[1, []]]] });
  const photo = zipSync({ "Data/photo.tiff": new Uint8Array(3_000_000), "Index/Document.iwa": iwa(archive({ 1: [10000, [[4, ref(2)]]], 2: [2001, [[3, "Text"]]] })) }, { level: 0 });
  let bytes = 0;
  await readPages(photo.length, async (from, to) => ((bytes += to - from), photo.slice(from, to)));
  assert.ok(bytes < 200_000, `read ${bytes} bytes`);

  const file = new window.File([window.Uint8Array.from(doc)], "mars.pages") as unknown as File;
  let told = "";
  const a = await readAttachment(file, () => assert.fail("no confirmation expected"), (m) => (told = m));
  assert.equal(a.kind, "text");
  assert.equal(a.mime, "application/vnd.apple.pages");
  assert.equal(a.data, "(A Pages document, converted to text by Dialog: page layout, headers and footers left out; 1 picture or chart left out (marked where it was).)\n\nOn Mars [picture 1]");
  assert.equal(told, "mars.pages: 1 picture or chart left out (marked where it was). If the pictures matter, export it as a PDF and attach that.");

  const only = pagesFile([[3, "\ufffc"], [9, table([0, 80])]], { 80: [2003, [[1, ref(90)]]], 90: [3005, [[1, []]]] });
  const pictures = new window.File([window.Uint8Array.from(only)], "scan.pages") as unknown as File;
  await assert.rejects(readAttachment(pictures, () => true), /scan\.pages has no text Dialog can read, only pictures/);
});
