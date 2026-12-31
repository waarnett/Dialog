// Reading an Apple Pages document (.pages) into text the models can read.
//
// A .pages file is a zip archive. Its text is in the files under Index/, in Apple's own format,
// which Apple has never described: each is a series of blocks compressed with a variant of
// Snappy, holding numbered objects written as Protocol Buffers (numbered fields, without
// names). The numbers used here were worked out from documents saved by Pages 2024 to 2026.
//
// The document is written out as Markdown, as docx.ts does for Word: headings, lists with
// their numbers, tables, links, bold and italic, highlighting, equations, footnotes, comments
// and text boxes. What text can't carry (pictures, charts, page layout) is marked where it was
// and counted. Where something isn't as expected, it is reported, never guessed at.
//
// Only the parts holding text are read from the file, so a document may be very large with
// pictures. Tracked changes are read as if they had all been accepted.

import { inflateSync, strFromU8 } from "fflate";
import { colorName, count, formatNumber, piecesToText, type Piece } from "./docx";

/** What a document held that its text doesn't show in full. */
export interface PagesCounts {
  /** Pictures, charts, videos and other objects: only marked where they were. */
  pictures: number;
  /** Tables, or cells in them, stored in a way Dialog doesn't know (marked). */
  lostTables: number;
  /** Insertions and deletions still tracked. */
  changes: number;
  comments: number;
  /** Highlighted passages (kept, between <mark color="…"> and </mark>). */
  highlights: number;
}

export interface PagesText {
  /** The document as Markdown ("" if it has no text at all). */
  text: string;
  counts: PagesCounts;
}

/** Why a file couldn't be read, in plain words (without the file's name). */
export class PagesError extends Error {}

const DAMAGED = "the file seems to be damaged, or isn't really a Pages document";
const OLD = "it was saved by a version of Pages from before 2013. Open it in Pages, save it again or export it as a PDF, and use that";
const LOCKED = "it is protected by a password. Save a copy without one, or export it as a PDF, and use that";

/** The text parts of a document may not unpack to more than this, all together. */
const MAX_UNPACKED = 200 * 1024 * 1024;

// ---------------------------------------------------------------------------
// The zip archive, read a part at a time

/** Gives the bytes from `start` up to `end` of the file. */
export type ReadBytes = (start: number, end: number) => Promise<Uint8Array>;

interface ZipEntry {
  name: string;
  method: number;
  packed: number;
  size: number;
  at: number;
}

const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

async function zipEntries(size: number, read: ReadBytes): Promise<ZipEntry[]> {
  const tailAt = Math.max(0, size - 65_557); // the longest the closing record can be
  const tail = await read(tailAt, size);
  const t = view(tail);
  let end = tail.length - 22;
  while (end >= 0 && t.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new PagesError(DAMAGED);
  const listSize = t.getUint32(end + 12, true);
  const listAt = t.getUint32(end + 16, true);
  if (listAt === 0xffffffff) throw new PagesError("it is larger than 4 GB");
  const list = await read(listAt, listAt + listSize);
  const l = view(list);
  const out: ZipEntry[] = [];
  for (let p = 0; p + 46 <= list.length && l.getUint32(p, true) === 0x02014b50; ) {
    const nameLength = l.getUint16(p + 28, true);
    out.push({
      name: strFromU8(list.subarray(p + 46, p + 46 + nameLength)),
      method: l.getUint16(p + 10, true),
      packed: l.getUint32(p + 20, true),
      size: l.getUint32(p + 24, true),
      at: l.getUint32(p + 42, true),
    });
    p += 46 + nameLength + l.getUint16(p + 30, true) + l.getUint16(p + 32, true);
  }
  return out;
}

async function unpack(e: ZipEntry, read: ReadBytes): Promise<Uint8Array> {
  const head = view(await read(e.at, e.at + 30));
  if (head.getUint32(0, true) !== 0x04034b50) throw new PagesError(DAMAGED);
  const start = e.at + 30 + head.getUint16(26, true) + head.getUint16(28, true);
  const data = await read(start, start + e.packed);
  if (e.method === 0) return data;
  if (e.method === 8) return inflateSync(data, { out: new Uint8Array(e.size) });
  throw new PagesError(DAMAGED);
}

/** The document's text parts, unpacked from the archive (but still in Apple's compression). */
async function textParts(size: number, read: ReadBytes): Promise<Uint8Array[]> {
  const entries = await zipEntries(size, read);
  if (entries.some((e) => /(^|\/)\.iwp[hv]\d*$/.test(e.name))) throw new PagesError(LOCKED);
  const parts = entries.filter((e) => /(^|\/)Index\/.*\.iwa$/.test(e.name));
  if (!parts.length) {
    // A document kept as a folder has its text parts in an archive of their own.
    const inner = entries.find((e) => /(^|\/)Index\.zip$/.test(e.name));
    if (inner && inner.size <= MAX_UNPACKED) {
      const bytes = await unpack(inner, read);
      return textParts(bytes.length, async (a, b) => bytes.subarray(a, b));
    }
    throw new PagesError(entries.some((e) => /(^|\/)index\.xml(\.gz)?$/.test(e.name)) ? OLD : DAMAGED);
  }
  if (parts.reduce((sum, e) => sum + e.size, 0) > MAX_UNPACKED) throw new PagesError("it holds more text than Dialog can take in");
  const out: Uint8Array[] = [];
  for (const e of parts) out.push(await unpack(e, read));
  return out;
}

// ---------------------------------------------------------------------------
// Apple's compression: blocks of Snappy, each after a zero and its length in three bytes

function unsnap(b: Uint8Array): Uint8Array {
  let p = 0;
  let length = 0;
  for (let shift = 0; ; shift += 7) {
    const c = b[p++] ?? 0;
    length += (c & 127) * 2 ** shift;
    if (c < 128) break;
  }
  if (length > MAX_UNPACKED) throw new PagesError(DAMAGED);
  const out = new Uint8Array(length);
  let q = 0;
  const number = (bytes: number) => {
    let n = 0;
    for (let i = 0; i < bytes; i++) n += (b[p++] ?? 0) * 2 ** (8 * i);
    return n;
  };
  while (p < b.length) {
    const tag = b[p++]!;
    const kind = tag & 3;
    if (kind === 0) {
      const n = tag >> 2;
      const run = (n < 60 ? n : number(n - 59)) + 1;
      if (p + run > b.length || q + run > length) throw new PagesError(DAMAGED);
      out.set(b.subarray(p, p + run), q);
      p += run;
      q += run;
    } else {
      const run = kind === 1 ? ((tag >> 2) & 7) + 4 : (tag >> 2) + 1;
      const back = kind === 1 ? (tag >> 5) * 256 + number(1) : number(kind === 2 ? 2 : 4);
      if (back === 0 || back > q || q + run > length) throw new PagesError(DAMAGED);
      for (let i = 0; i < run; i++, q++) out[q] = out[q - back]!; // (may overlap what it is writing)
    }
  }
  if (q !== length) throw new PagesError(DAMAGED);
  return out;
}

function unpackIwa(b: Uint8Array): Uint8Array {
  const blocks: Uint8Array[] = [];
  for (let p = 0; p < b.length; ) {
    if (b[p] !== 0 || p + 4 > b.length) throw new PagesError(DAMAGED);
    const length = b[p + 1]! + b[p + 2]! * 256 + b[p + 3]! * 65536;
    blocks.push(unsnap(b.subarray(p + 4, p + 4 + length)));
    p += 4 + length;
  }
  const out = new Uint8Array(blocks.reduce((n, x) => n + x.length, 0));
  let at = 0;
  for (const x of blocks) {
    out.set(x, at);
    at += x.length;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Protocol Buffers

const utf8 = new TextDecoder();

/** One message: its fields by number. Fields that aren't there read as undefined or empty. */
class Message {
  private fields = new Map<number, (number | Uint8Array)[]>();

  constructor(private bytes: Uint8Array) {
    let p = 0;
    while (p < bytes.length) {
      let tag: number;
      [tag, p] = varint(bytes, p);
      const field = Math.floor(tag / 8);
      const wire = tag % 8;
      let value: number | Uint8Array;
      if (wire === 0) [value, p] = varint(bytes, p);
      else {
        let length = wire === 1 ? 8 : wire === 5 ? 4 : -1;
        if (wire === 2) [length, p] = varint(bytes, p);
        if (length < 0 || p + length > bytes.length) throw new PagesError(DAMAGED);
        value = wire === 2 ? bytes.subarray(p, p + length) : wire === 1 ? view(bytes).getFloat64(p, true) : view(bytes).getFloat32(p, true);
        p += length;
      }
      const all = this.fields.get(field);
      if (all) all.push(value);
      else this.fields.set(field, [value]);
    }
  }

  num(field: number): number | undefined {
    const v = this.fields.get(field)?.[0];
    return typeof v === "number" ? v : undefined;
  }
  nums(field: number): number[] {
    return (this.fields.get(field) ?? []).filter((v) => typeof v === "number");
  }
  raw(field: number): Uint8Array | undefined {
    const v = this.fields.get(field)?.[0];
    return typeof v === "number" ? undefined : v;
  }
  strs(field: number): string[] {
    return (this.fields.get(field) ?? []).filter((v) => typeof v !== "number").map((v) => utf8.decode(v));
  }
  str(field: number): string | undefined {
    return this.strs(field)[0];
  }
  msgs(field: number): Message[] {
    return (this.fields.get(field) ?? []).filter((v) => typeof v !== "number").map((v) => new Message(v));
  }
  /** A message within this one, going down by field numbers. */
  msg(...path: number[]): Message | undefined {
    let m: Message | undefined = this;
    for (const field of path) {
      const v: Uint8Array | undefined = m?.raw(field);
      m = v && new Message(v);
    }
    return m;
  }
  /** The number of the object that a field refers to. */
  ref(field: number): number | undefined {
    return this.msg(field)?.num(1);
  }
  refs(field: number): number[] {
    return this.msgs(field).map((m) => m.num(1)).filter((n) => n !== undefined);
  }
}

function varint(b: Uint8Array, p: number): [number, number] {
  let n = 0;
  for (let scale = 1; ; scale *= 128) {
    const c = b[p++];
    if (c === undefined) throw new PagesError(DAMAGED);
    n += (c & 127) * scale;
    if (c < 128) return [n, p];
  }
}

/** The kinds of object read here, by the number Pages gives each. */
const T = {
  document: 10000,
  floating: 10010,
  text: 2001,
  drawableAttachment: 2003,
  footnote: 2008,
  textBox: 2011,
  link: 2032,
  image: 3005,
  movie: 3007,
  shape: 3004,
  line: 3009,
  group: 3008,
  chart: 5021,
  tableInfo: 6000,
  tableModel: 6001,
  standInCaption: 3097,
  tableOfContents: 2240,
};

interface Obj {
  type: number;
  msg: Message;
}

function readObjects(parts: Uint8Array[]): Map<number, Obj> {
  const objects = new Map<number, Obj>();
  let total = 0;
  for (const part of parts) {
    const b = unpackIwa(part);
    total += b.length;
    if (total > MAX_UNPACKED) throw new PagesError("it holds more text than Dialog can take in");
    for (let p = 0; p < b.length; ) {
      let length: number;
      [length, p] = varint(b, p);
      const head = new Message(b.subarray(p, p + length));
      p += length;
      head.msgs(2).forEach((info, i) => {
        const size = info.num(3) ?? 0;
        if (p + size > b.length) throw new PagesError(DAMAGED);
        const bytes = b.subarray(p, p + size);
        p += size;
        // (Read only when asked for: most objects are styles, and never are.)
        let msg: Message | undefined;
        const type = info.num(1) ?? 0;
        if (i === 0) objects.set(head.num(1) ?? 0, { type, get msg() { return (msg ??= new Message(bytes)); } });
      });
    }
  }
  return objects;
}

// ---------------------------------------------------------------------------
// Equations: Pages keeps LaTeX as it was typed, or MathML, which is written here as LaTeX.

function mathMlToLatex(el: Element): string {
  const kids = Array.from(el.children);
  const all = () => kids.map(mathMlToLatex).join("");
  const k = (i: number) => (kids[i] ? mathMlToLatex(kids[i]) : "");
  const text = () => (el.textContent ?? "").trim();
  switch (el.localName) {
    case "mi":
    case "mn":
    case "mo":
      return text().replace(/[{}%#&$_]/g, "\\$&");
    case "mtext":
    case "ms":
      return `\\text{${text()}}`;
    case "mfrac":
      return `\\frac{${k(0)}}{${k(1)}}`;
    case "msqrt":
      return `\\sqrt{${all()}}`;
    case "mroot":
      return `\\sqrt[${k(1)}]{${k(0)}}`;
    case "msup":
    case "mover":
      return `{${k(0)}}^{${k(1)}}`;
    case "msub":
    case "munder":
      return `{${k(0)}}_{${k(1)}}`;
    case "msubsup":
    case "munderover":
      return `{${k(0)}}_{${k(1)}}^{${k(2)}}`;
    case "mfenced":
      return `\\left${el.getAttribute("open") ?? "("}${kids.map(mathMlToLatex).join(",")}\\right${el.getAttribute("close") ?? ")"}`;
    case "mtable":
      return `\\begin{matrix}${kids.map(mathMlToLatex).join(" \\\\ ")}\\end{matrix}`;
    case "mtr":
      return kids.map(mathMlToLatex).join(" & ");
    case "annotation":
    case "annotation-xml":
      return "";
    default:
      return all();
  }
}

function equation(source: string): string {
  if (!source.trimStart().startsWith("<")) return source.trim();
  const doc = new DOMParser().parseFromString(source, "application/xml");
  return doc.getElementsByTagName("parsererror").length ? "" : mathMlToLatex(doc.documentElement).trim();
}

// ---------------------------------------------------------------------------
// Tables

/** A number as Pages stores it in a cell: 128 bits, decimal. */
function decimal128(b: Uint8Array): number {
  const exponent = (b[15]! & 127) * 128 + (b[14]! >> 1) - 0x1820;
  let digits = BigInt(b[14]! & 1);
  for (let i = 13; i >= 0; i--) digits = digits * 256n + BigInt(b[i]!);
  return Number(`${b[15]! & 128 ? "-" : ""}${digits}e${exponent}`);
}

/** Pages counts its dates in seconds from the start of 2001. */
function dateText(seconds: number): string {
  const d = new Date(Date.UTC(2001, 0, 1) + seconds * 1000);
  if (Number.isNaN(d.getTime())) return "";
  const iso = d.toISOString();
  return iso.slice(11, 19) === "00:00:00" ? iso.slice(0, 10) : `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
}

function durationText(seconds: number): string {
  const units: [number, string][] = [[86400, "d"], [3600, "h"], [60, "m"]];
  let rest = Math.abs(seconds);
  const out: string[] = [];
  for (const [size, unit] of units) {
    const n = Math.floor(rest / size);
    if (n) out.push(`${n}${unit}`);
    rest -= n * size;
  }
  rest = Number(rest.toFixed(3));
  if (rest || !out.length) out.push(`${rest}s`);
  return (seconds < 0 ? "-" : "") + out.join(" ");
}

/** A number in its cell's format, so far as it is currency, a percentage or a count of decimals. */
function numberText(n: number, format: Message | undefined): string {
  const kind = format?.num(1);
  const places = format?.num(2) ?? 253;
  const show = (x: number) =>
    places <= 30 ? x.toLocaleString("en-US", { minimumFractionDigits: places, maximumFractionDigits: places, useGrouping: Boolean(format?.num(5)) }) : String(Number(x.toPrecision(12)));
  if (kind === 258) return `${show(n * 100)}%`;
  if (kind === 257) return `${format?.str(3) ?? ""} ${show(n)}`.trim();
  return kind === 256 ? show(n) : String(Number(n.toPrecision(12)));
}

const escapeCell = (s: string) => s.trim().replace(/\|/g, "\\|").replace(/\t/g, " ").replace(/ *\n+ */g, "<br>");

// ---------------------------------------------------------------------------
// The document

/** The places in a text where something changes, and what applies from each on. */
interface Run {
  at: number;
  ref?: number;
  first: number;
}

/** A run that applies at each place, for places asked about in order. */
function follower(runs: Run[]): (at: number) => Run | undefined {
  let i = -1;
  return (at) => {
    while (i + 1 < runs.length && runs[i + 1]!.at <= at) i++;
    return runs[i];
  };
}

/** What stands in the text for objects it can't show. */
export const OBJECT_MARKS = /\[(picture|chart|video|embedded object) \d+[^\]]*\]|\[table, not readable\]/g;

/** Fields of a character style's properties. */
const LOOK = { bold: 1, italic: 2, raise: 10, strike: 12, background: 26 };

class Reader {
  readonly counts: PagesCounts = { pictures: 0, lostTables: 0, changes: 0, comments: 0, highlights: 0 };
  private notes: string[] = [];
  private comments: string[] = [];
  /** Text boxes and tables met in the paragraph being read; they follow it. */
  private after: string[] = [];
  /** Objects being read, so that a damaged file can't lead round in circles. */
  private open = new Set<number>();
  /** Numbers reached in lists, by the list's style and level. */
  private counters = new Map<number, (number | undefined)[]>();

  constructor(private objects: Map<number, Obj>) {}

  private get(id: number | undefined, type?: number): Message | undefined {
    const o = id === undefined ? undefined : this.objects.get(id);
    return o && (type === undefined || o.type === type) ? o.msg : undefined;
  }

  read(): string {
    const doc = [...this.objects.values()].find((o) => o.type === T.document)?.msg;
    if (!doc) throw new PagesError(DAMAGED);
    const body = this.text(doc.ref(4));
    // What was placed on a page rather than in the text: page by page, after the text.
    const pages = (this.get(doc.ref(3), T.floating)?.msgs(1) ?? []).sort((a, b) => (a.num(1) ?? 0) - (b.num(1) ?? 0));
    const placed: string[] = [];
    for (const page of pages) {
      for (const field of [2, 3, 4]) {
        for (const d of page.msgs(field)) {
          const mark = this.drawable(d.ref(1));
          placed.push(...(mark ? [mark] : []), ...this.after.splice(0));
        }
      }
    }
    const out = [body];
    if (placed.length) out.push(...(body.trim() ? ["---", "Placed on the pages, outside the text:"] : []), ...placed);
    if (this.notes.length) out.push("---", this.notes.map((n, i) => `[^${i + 1}]: ${n}`).join("\n"));
    if (this.comments.length) out.push("---", "Comments in the document's margin:", this.comments.map((c, i) => `[comment ${i + 1}] ${c}`).join("\n"));
    this.counts.comments = this.comments.length;
    return out.filter((x) => x.trim()).join("\n\n");
  }

  // Styles ------------------------------------------------------------------

  /** A style and those it is based on, nearest first. The style's own base part is `[1]`. */
  private *chain(id: number | undefined): Generator<Message> {
    for (let depth = 0; id !== undefined && depth < 30; depth++) {
      const style = this.get(id);
      if (!style) return;
      yield style;
      id = style.msg(1)?.ref(3);
    }
  }

  /** 1 to 6 for a heading (and 1 for the title); 0 for ordinary text. */
  private headingLevel(id: number | undefined): number {
    for (const style of this.chain(id)) {
      const base = style.msg(1);
      const name = base?.str(1);
      if (!name) continue; // changes made to a named style, without a name of their own
      // (The second is the style's name in English, whatever language Pages was in.)
      for (const n of [name, /paragraphstyle-(.+)$/.exec(base?.str(2) ?? "")?.[1] ?? ""]) {
        if (/^title$/i.test(n)) return 1;
        const m = /^heading ?([1-9])?$/i.exec(n);
        if (m) return Math.min(6, Number(m[1] ?? 1));
      }
      return 0;
    }
    return 0;
  }

  private look(charStyle: number | undefined, paraStyle: number | undefined): Omit<Piece, "text"> {
    const props: Message[] = [];
    for (const s of this.chain(charStyle)) props.push(...s.msgs(11));
    // Changes made to one whole paragraph count too, but not how its named style looks.
    for (const s of this.chain(paraStyle)) {
      if (s.msg(1)?.str(1)) break;
      props.push(...s.msgs(11));
    }
    const num = (field: number) => props.map((p) => p.num(field)).find((v) => v !== undefined);
    const raise = num(LOOK.raise);
    const background = props.map((p) => p.msg(LOOK.background)).find((v) => v !== undefined);
    return {
      bold: num(LOOK.bold) === 1,
      italic: num(LOOK.italic) === 1,
      strike: Boolean(num(LOOK.strike)),
      raise: raise === 1 ? "sup" : raise === 2 ? "sub" : undefined,
      highlight: background && colorOf(background),
    };
  }

  /** The label of a list's paragraph: "-" for a bullet, "" for none. `start`: the number to start from, 0 to go on. */
  private label(listStyle: number | undefined, level: number, start: number): string {
    const chain = [...this.chain(listStyle)];
    const at = (field: number, i = level) => chain.map((s) => s.nums(field)).find((v) => v.length)?.[i] ?? 0;
    const kind = at(11);
    if (kind === 0) return "";
    if (kind !== 3) return "-";
    const root = chain.length ? (listStyleRoot(chain) ?? listStyle!) : 0;
    let c = this.counters.get(root);
    if (!c) this.counters.set(root, (c = []));
    c[level] = start || (c[level] ?? 0) + 1;
    c.length = level + 1; // deeper levels start again
    const one = (i: number) => {
      const type = at(15, i);
      const formats = ["decimal", "upperRoman", "lowerRoman", "upperLetter", "lowerLetter"];
      return { n: formatNumber(c[i] ?? 1, formats[Math.floor(type / 3)] ?? "decimal"), around: type < 15 ? type % 3 : 0 };
    };
    const { n, around } = one(level);
    const higher = at(25) ? Array.from({ length: level }, (_, i) => `${one(i).n}.`).join("") : "";
    return around === 1 ? `(${higher}${n})` : around === 2 ? `${higher}${n})` : `${higher}${n}.`;
  }

  // Text --------------------------------------------------------------------

  /** A text (the document's own, or that of a box, note or cell) as Markdown. */
  private text(id: number | undefined): string {
    const storage = this.get(id, T.text);
    if (!storage || this.open.has(id!)) return "";
    this.open.add(id!);
    const outer = this.after;
    this.after = [];
    try {
      return this.storage(storage);
    } finally {
      this.after = outer;
      this.open.delete(id!);
    }
  }

  private storage(storage: Message): string {
    const text = storage.strs(3).join("");
    const runs = (field: number): Run[] =>
      (storage.msg(field)?.msgs(1) ?? []).map((e) => ({ at: e.num(1) ?? 0, ref: e.num(2) === undefined ? e.ref(2) : undefined, first: e.num(2) ?? 0 }));
    const paraStyles = runs(5);
    const levels = follower(runs(6));
    const listStyles = follower(runs(7));
    const starts = new Map(runs(14).map((r) => [r.at, r.first]));
    const charStyles = runs(8);
    const attachments = new Map(runs(9).map((r) => [r.at, r.ref]));
    const fields = runs(11);
    const footnotes = new Map(runs(16).map((r) => [r.at, r.ref]));
    const deletions = runs(22);
    const highlights = runs(23);
    this.counts.changes += [...runs(21), ...deletions].filter((r) => r.ref !== undefined).length;

    /** Where a comment's passage ends, and which it is. */
    const commentEnds = new Map<number, number[]>();
    const addComment = (end: number, ref: number | undefined) => {
      if (ref !== undefined) commentEnds.set(end, [...(commentEnds.get(end) ?? []), ref]);
    };
    highlights.forEach((r, i) => addComment(highlights[i + 1]?.at ?? text.length, r.ref));
    for (const e of storage.msg(25)?.msgs(1) ?? []) addComment((e.msg(1)?.num(1) ?? 0) + (e.msg(1)?.num(2) ?? 0), e.ref(2)); // passages that overlap

    // The text between two places where anything changes is of one kind.
    const cuts = [...new Set([charStyles, fields, deletions, highlights].flatMap((l) => l.map((r) => r.at)).concat([...commentEnds.keys()]))].sort((a, b) => a - b);
    const follow = { para: follower(paraStyles), char: follower(charStyles), field: follower(fields), deleted: follower(deletions), highlight: follower(highlights) };

    const out: { text: string; kind: "line" | "item" | "block" }[] = [];
    let cut = 0;
    let paraStyle: number | undefined;
    let start = 0;
    while (start <= text.length) {
      let end = start;
      while (end < text.length && !/[\n\r\u2029\u0004-\u0006]/.test(text[end]!)) end++;
      const para = follow.para(start);
      if (para?.ref !== undefined) paraStyle = para.ref; // (an entry without one: the same style again)
      const heading = this.headingLevel(paraStyle);

      const pieces: Piece[] = [];
      let link: { ref: number; pieces: Piece[] } | undefined;
      const closeLink = () => {
        if (!link) return;
        const url = this.get(link.ref, T.link)?.str(2) ?? "";
        const shown = piecesToText(link.pieces, heading > 0).trim();
        if (!/^(https?|mailto|ftp|tel):/i.test(url) || !shown) pieces.push(...link.pieces);
        else {
          const before = /^\s*/.exec(link.pieces.map((p) => p.text).join(""))![0];
          const trailing = /\s*$/.exec(link.pieces.map((p) => p.text).join(""))![0];
          pieces.push({ text: before }, { text: shown === url || `mailto:${shown}` === url ? shown : `[${shown}](${url})`, fixed: true }, { text: trailing });
        }
        link = undefined;
      };
      const commentsAt = (at: number) => {
        for (const ref of commentEnds.get(at) ?? []) {
          const mark = this.comment(ref);
          if (mark) (closeLink(), pieces.push({ text: mark, fixed: true }));
        }
        commentEnds.delete(at);
      };
      for (let at = start; at < end; ) {
        while (cut < cuts.length && cuts[cut]! <= at) cut++;
        const stop = Math.min(end, cuts[cut] ?? end);
        commentsAt(at);
        const field = follow.field(at)?.ref;
        const isLink = field !== undefined && this.objects.get(field)?.type === T.link;
        if (link && link.ref !== field) closeLink();
        if (isLink && !link) link = { ref: field, pieces: [] };
        const deleted = follow.deleted(at)?.ref !== undefined;
        const look = this.look(follow.char(at)?.ref, paraStyle);
        const marked = follow.highlight(at)?.ref;
        if (marked !== undefined && !this.commentText(marked)) look.highlight ??= this.highlighter(marked);
        const into = link ? link.pieces : pieces;
        if (!deleted) {
          let plain = "";
          const flush = () => {
            if (plain) into.push({ ...look, text: plain });
            plain = "";
          };
          for (let i = at; i < stop; i++) {
            const c = text[i]!;
            if (c === "\ufffc" || c === "\u000e") {
              flush();
              const mark = c === "\u000e" ? this.footnote(footnotes.get(i)) : this.attachment(attachments.get(i));
              if (mark) {
                const before = into[into.length - 1]?.text ?? "";
                if (c === "\ufffc" && mark.startsWith("[") && /\S$/.test(before)) into.push({ text: " " });
                into.push({ text: mark, fixed: true });
              }
            } else plain += c === "\u2028" ? "\n" : c < " " && c !== "\t" ? "" : c;
          }
          flush();
        }
        at = stop;
      }
      closeLink();
      commentsAt(end);

      const level = Math.min(8, levels(start)?.first ?? 0);
      const listStyle = listStyles(start)?.ref;
      let line = piecesToText(pieces, heading > 0).trimEnd();
      if (heading) line = line.replace(/\s*\n\s*/g, " ").trim();
      // (Every paragraph of a list takes a number, even one that holds only a table.)
      const label = this.label(listStyle, level, starts.get(start) ?? 0);
      if (line.trim()) {
        const indent = "   ".repeat(level);
        if (heading && line.replace(OBJECT_MARKS, "").trim()) out.push({ kind: "block", text: `${"#".repeat(heading)} ${label && label !== "-" ? `${label} ` : ""}${line}` });
        else if (label) out.push({ kind: "item", text: `${indent}${label} ${line.trim()}` });
        else out.push({ kind: "line", text: indent + line });
      } else if (!this.after.length) out.push({ kind: "line", text: "" });
      for (const text of this.after.splice(0)) out.push({ kind: "block", text });
      start = end + 1;
    }
    // Lines stay as close together, or as far apart, as the author set them.
    let joined = "";
    out.forEach((l, i) => {
      if (i > 0) joined += l.kind === "block" || out[i - 1]!.kind === "block" ? "\n\n" : "\n";
      joined += l.text;
    });
    return joined.replace(/\n{3,}/g, "\n\n").replace(/^\n+|\s+$/g, "");
  }

  private footnote(id: number | undefined): string {
    const note = this.get(id, T.footnote)?.ref(2);
    if (note === undefined) return "";
    const n = this.notes.push("");
    this.notes[n - 1] = this.text(note).trim();
    return `[^${n}]`;
  }

  // Comments and highlighting -------------------------------------------------

  /** What a highlighted passage's comment says ("" if it is only highlighted). */
  private commentText(highlight: number): string {
    return this.get(this.get(highlight)?.ref(1))?.str(1)?.trim() ?? "";
  }

  private highlighter(highlight: number): string {
    const color = this.get(this.get(this.get(highlight)?.ref(1))?.ref(3))?.msg(2);
    return (color && colorOf(color)) ?? "yellow";
  }

  private comment(highlight: number): string {
    return this.commentText(highlight) ? this.commentMark(this.get(highlight)?.ref(1)) : "";
  }

  private commentMark(id: number | undefined): string {
    const one = (c: Message | undefined): string => {
      const said = c?.str(1)?.trim().replace(/\s*\n\s*/g, " ");
      return said ? `${this.get(c!.ref(3))?.str(1)?.trim() || "Unnamed"}: ${said}` : "";
    };
    const c = this.get(id);
    const all = [one(c), ...(c?.refs(4) ?? []).map((r) => one(this.get(r)))].filter(Boolean);
    return all.length ? `[comment ${this.comments.push(all.join(" / Reply from "))}]` : "";
  }

  // Objects -------------------------------------------------------------------

  private attachment(id: number | undefined): string {
    const at = id === undefined ? undefined : this.objects.get(id);
    return at?.type === T.drawableAttachment ? this.drawable(at.msg.ref(1)) : ""; // (others: page numbers and the like)
  }

  /** What stands in the text for an object. Text boxes and tables go into `after`. */
  private drawable(id: number | undefined): string {
    const o = id === undefined ? undefined : this.objects.get(id);
    if (!o || this.open.has(id!)) return "";
    this.open.add(id!);
    try {
      return this.object(o);
    } finally {
      this.open.delete(id!);
    }
  }

  private object({ type, msg }: Obj): string {
    switch (type) {
      case T.tableOfContents: // it repeats the headings
      case T.line:
        return "";
      case T.group:
        return [...msg.refs(2).map((r) => this.drawable(r)), this.caption(msg.msg(1))].filter(Boolean).join(" ");
      case T.textBox: {
        const text = this.text(msg.ref(4) ?? msg.ref(2));
        const about = [this.caption(msg.msg(1, 1)), this.commentMark(msg.msg(1, 1)?.ref(6))].filter(Boolean).join(" ");
        this.after.push(...[text, about].filter((x) => x.trim()));
        return "";
      }
      case T.shape:
        return "";
      case T.tableInfo: {
        const base = msg.msg(1);
        const about = [this.caption(base), this.commentMark(base?.ref(6))].filter(Boolean).join(" ");
        this.after.push(...[this.table(this.get(msg.ref(2), T.tableModel)), about].filter((x) => x.trim()));
        return "";
      }
      case T.image: {
        const math = msg.str(100);
        const tex = math && equation(math);
        if (tex) return `$${tex}$`;
        return this.mark("picture", msg.msg(1));
      }
      case T.movie:
        return this.mark("video", msg.msg(1));
      case T.chart:
        return this.mark("chart", msg.msg(1));
      default:
        return this.mark("embedded object", undefined);
    }
  }

  private mark(kind: string, base: Message | undefined): string {
    const n = ++this.counts.pictures;
    const about = [base?.str(8)?.replace(/\s+/g, " ").trim(), this.caption(base)].filter(Boolean).join("; ");
    return `[${kind} ${n}${about ? `: ${about.replace(/[[\]]/g, "")}` : ""}]${this.commentMark(base?.ref(6))}`;
  }

  /** The title and caption shown with an object. */
  private caption(base: Message | undefined): string {
    const one = (field: number, hidden: number) => {
      const id = base?.ref(field);
      if (id === undefined || base?.num(hidden) || this.objects.get(id)?.type === T.standInCaption) return "";
      const box = this.get(id)?.msg(1);
      return this.text(box?.ref(4) ?? box?.ref(2)).replace(/\s+/g, " ").trim();
    };
    return [one(10, 12), one(11, 13)].filter(Boolean).join("; ");
  }

  // Tables --------------------------------------------------------------------

  /** One of a table's lists (its texts, or its formats), by key. */
  private list(id: number | undefined): Map<number, Message> {
    const list = this.get(id);
    const out = new Map<number, Message>();
    for (const l of [list, ...(list?.refs(4) ?? []).map((r) => this.get(r))]) for (const e of l?.msgs(3) ?? []) out.set(e.num(1) ?? 0, e);
    return out;
  }

  private table(model: Message | undefined): string {
    const lost = () => {
      this.counts.lostTables++;
      return "[table, not readable]";
    };
    const store = model?.msg(4);
    const rows = model?.num(6) ?? 0;
    const columns = model?.num(7) ?? 0;
    if (!model || !store || !rows || !columns || rows * columns > 2_000_000) return lost();
    const lists = { strings: this.list(store.ref(4)), rich: this.list(store.ref(17)), formats: this.list(store.ref(22)) };
    const grid: string[][] = Array.from({ length: rows }, () => Array<string>(columns).fill(""));
    const tiles = store.msg(3);
    const tileRows = tiles?.num(2) ?? 256;
    let bad = false;
    for (const t of tiles?.msgs(1) ?? []) {
      const tile = this.get(t.ref(2));
      if (!tile) return lost();
      for (const row of tile.msgs(5)) {
        const cells = row.raw(6);
        const offsets = row.raw(7);
        if (!cells || !offsets) {
          if (row.num(2)) return lost(); // a form older than any seen here
          continue;
        }
        const line = grid[(t.num(1) ?? 0) * tileRows + (row.num(1) ?? 0)];
        if (!line) return lost();
        const o = view(offsets);
        const scale = row.num(8) ? 4 : 1;
        for (let c = 0; c < columns && c * 2 + 1 < offsets.length; c++) {
          const at = o.getUint16(c * 2, true);
          if (at === 0xffff) continue;
          const said = this.cell(cells.subarray(at * scale), lists);
          if (said === undefined) bad = true;
          line[c] = said ?? "[not readable]";
        }
      }
    }
    if (bad) this.counts.lostTables++;
    if (!grid.some((r) => r.some(Boolean))) return "";
    // A table one cell wide is a frame around ordinary text.
    if (columns === 1) return grid.map((r) => r[0]!).filter(Boolean).join("\n");
    const name = model.str(8)?.trim() ?? "";
    const [head, ...rest] = grid.map((r) => `| ${r.map(escapeCell).join(" | ")} |`);
    return [...(name && !/^table [\d-]+$/i.test(name) ? [`Table: ${name}`, ""] : []), head, `|${" --- |".repeat(columns)}`, ...rest].join("\n");
  }

  /** A cell's contents, or undefined if it is stored in a way not known here. */
  private cell(b: Uint8Array, lists: { strings: Map<number, Message>; rich: Map<number, Message>; formats: Map<number, Message> }): string | undefined {
    if (b[0] !== 5 || b.length < 12) return undefined;
    const v = view(b);
    const flags = v.getUint32(8, true);
    let p = 12;
    /** Where the value a flag announces is; they follow each other in the order of the flags. */
    const places = new Map<number, number>();
    for (let bit = 0; bit < 19; bit++) {
      if (!(flags & (1 << bit))) continue;
      places.set(bit, p);
      p += bit === 0 ? 16 : bit <= 2 ? 8 : 4;
    }
    if (p > b.length) return undefined;
    const key = (bit: number) => (places.has(bit) ? v.getUint32(places.get(bit)!, true) : undefined);
    const double = (bit: number) => (places.has(bit) ? v.getFloat64(places.get(bit)!, true) : undefined);
    const number = () => (places.has(0) ? decimal128(b.subarray(places.get(0)!, places.get(0)! + 16)) : double(1));
    switch (b[1]) {
      case 0: // empty
        return "";
      case 2: // a number
      case 10: {
        // currency
        const n = number();
        const format = key(b[1] === 10 ? 14 : 13) ?? key(14) ?? key(13);
        return n === undefined ? undefined : numberText(n, format === undefined ? undefined : lists.formats.get(format)?.msg(6));
      }
      case 3: // text
        return lists.strings.get(key(3) ?? -1)?.str(3);
      case 5: {
        const when = double(2);
        return when === undefined ? undefined : dateText(when);
      }
      case 6: {
        const n = number();
        return n === undefined ? undefined : n ? "TRUE" : "FALSE";
      }
      case 7: {
        const n = number();
        return n === undefined ? undefined : durationText(n);
      }
      case 8:
        return "(error)";
      case 9: {
        const payload = this.get(lists.rich.get(key(4) ?? -1)?.ref(9));
        return payload && this.text(payload.ref(1));
      }
      default:
        return undefined;
    }
  }
}

/** The number of the style a list's own style is a variation of, so its variations count together. */
function listStyleRoot(chain: Message[]): number | undefined {
  let root: number | undefined;
  for (const s of chain) root = s.msg(1)?.ref(3) ?? root;
  return root;
}

/** A name for one of Pages' colors; undefined for white, or none. */
function colorOf(c: Message): string | undefined {
  if ((c.num(6) ?? 1) < 0.05) return undefined; // clear
  const rgb =
    c.num(1) === 2
      ? [7, 8, 9].map((f) => (1 - (c.num(f) ?? 0)) * (1 - (c.num(10) ?? 0)))
      : c.num(1) === 3
        ? [0, 0, 0].map(() => c.num(11) ?? 0)
        : [3, 4, 5].map((f) => c.num(f) ?? 0);
  return colorName(rgb.map((x) => Math.round(Math.min(1, Math.max(0, x)) * 255).toString(16).padStart(2, "0")).join(""));
}

/** Read a .pages file of `size` bytes. Throws PagesError, in plain words, if it can't. */
export async function readPages(size: number, read: ReadBytes): Promise<PagesText> {
  try {
    const reader = new Reader(readObjects(await textParts(size, read)));
    const text = reader.read();
    reader.counts.highlights = (text.match(/<mark color="/g) ?? []).length;
    return { text, counts: reader.counts };
  } catch (err) {
    if (err instanceof RangeError) throw new PagesError(DAMAGED); // a length or place beyond the end
    throw err;
  }
}

/** What the text leaves out or changes, in phrases: for you when you attach it, and for the models. */
export function pagesLosses(c: PagesCounts): string[] {
  const out: string[] = [];
  if (c.pictures) out.push(`${count(c.pictures, "picture or chart", "pictures or charts")} left out (marked where ${c.pictures === 1 ? "it was" : "they were"})`);
  if (c.lostTables) out.push(`${count(c.lostTables, "table")} not fully readable (marked)`);
  if (c.changes) out.push(`${count(c.changes, "tracked change")} read as if accepted`);
  return out;
}
