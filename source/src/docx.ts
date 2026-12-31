// Reading a Word document (.docx) into text the models can read.
//
// A .docx file is a zip archive of XML files: word/document.xml holds the text, and others
// beside it hold the styles, the numbering of lists, the footnotes and the comments. This
// file unpacks them and writes the document out as Markdown: headings, lists with Word's own
// numbers ("2.1", "(a)"), tables, links, bold and italic, highlighting with its color, super-
// and subscripts, equations (as LaTeX), footnotes and comments. What text can't carry (pictures, charts, page layout)
// is marked where it was and counted, so both you and the models know something is missing.
//
// Tracked changes are read as if they had all been accepted. Hidden text is left out.

import { strFromU8, unzipSync } from "fflate";

/** What a document held that its text doesn't show in full. */
export interface DocxCounts {
  /** Pictures, charts, diagrams and embedded objects: only marked where they were. */
  pictures: number;
  /** Equations made with the old equation editors, which store them in a form Dialog can't read. */
  lostEquations: number;
  /** Insertions, deletions and moves still tracked. */
  changes: number;
  comments: number;
  /** Characters formatted as hidden (left out). */
  hidden: number;
  /** Other documents embedded whole in this one (left out). */
  embedded: number;
  /** Highlighted passages (kept, between <mark color="…"> and </mark>). */
  highlights: number;
}

export interface DocxText {
  /** The document as Markdown ("" if it has no text at all). */
  text: string;
  counts: DocxCounts;
}

/** Why a file couldn't be read, in plain words (without the file's name). */
export class DocxError extends Error {}

/** No single XML file in a document may unpack to more than this. */
const MAX_PART_BYTES = 60 * 1024 * 1024;

// ---------------------------------------------------------------------------
// XML helpers. Names are compared without their prefix ("p", not "w:p"), which also makes
// the stricter variant of the format (same names, other namespaces) readable.

const kids = (el: Element | undefined): Element[] => (el ? Array.from(el.children) : []);
const kid = (el: Element | undefined, name: string): Element | undefined => kids(el).find((c) => c.localName === name);
const all = (el: Element, name: string): Element[] => Array.from(el.getElementsByTagNameNS("*", name));

function attr(el: Element | undefined, name: string): string | undefined {
  return el ? Array.from(el.attributes).find((a) => a.localName === name)?.value : undefined;
}
/** The w:val of a child: val(rPr, "vertAlign") is "superscript". */
const val = (el: Element | undefined, name: string): string | undefined => attr(kid(el, name), "val");

/** An on/off setting, such as <w:b/>: undefined if it isn't there. */
function toggle(props: Element | undefined, name: string): boolean | undefined {
  const el = kid(props, name);
  if (!el) return undefined;
  const v = attr(el, "val");
  return !(v === "0" || v === "false" || v === "off" || v === "none");
}

// ---------------------------------------------------------------------------
// Characters from the Symbol and Wingdings fonts, which old documents use for Greek letters,
// mathematical signs and tick marks. Word stores them as codes F020 to F0FF.

const SYMBOL_LOW =
  " !∀#∃%&∋()∗+,−./0123456789:;<=>?≅ΑΒΧΔΕΦΓΗΙϑΚΛΜΝΟΠΘΡΣΤΥςΩΞΨΖ[∴]⊥_‾αβχδεφγηιϕκλμνοπθρστυϖωξψζ{|}∼";
const SYMBOL_HIGH =
  "ϒ′≤⁄∞ƒ♣♦♥♠↔←↑→↓°±″≥×∝∂•÷≠≡≈…⏐⎯↵ℵℑℜ℘⊗⊕∅∩∪⊃⊇⊄⊂⊆∈∉∠∇®©™∏√⋅¬∧∨⇔⇐⇑⇒⇓◊〈®©™∑⎛⎜⎝⎡⎢⎣⎧⎨⎩⎪ 〉∫⌠⎮⌡⎞⎟⎠⎤⎥⎦⎫⎬⎭";
const WINGDINGS: Record<number, string> = {
  0x6c: "●", 0x6e: "■", 0x6f: "□", 0x71: "❑", 0x75: "◆", 0x76: "❖", 0x9f: "•", 0xa7: "▪", 0xa8: "□",
  0xb7: "•", 0xd8: "➢", 0xdf: "←", 0xe0: "→", 0xe8: "➔", 0xf0: "⇨", 0xfb: "✗", 0xfc: "✓", 0xfd: "☒", 0xfe: "☑",
};

/** One character of a symbol font, by its code (with or without the leading F0). */
export function symbolChar(code: number, font = ""): string {
  const c = code >= 0xf000 && code <= 0xf0ff ? code - 0xf000 : code;
  if (/wingdings|webdings/i.test(font)) return WINGDINGS[c] ?? "[symbol]";
  if (font && !/symbol/i.test(font) && code < 0xf000) return String.fromCodePoint(code);
  if (c >= 0x20 && c <= 0x7e) return SYMBOL_LOW[c - 0x20] ?? "[symbol]";
  if (c >= 0xa1 && c <= 0xfe) return SYMBOL_HIGH[c - 0xa1] ?? "[symbol]";
  return "[symbol]";
}

// ---------------------------------------------------------------------------
// Highlighting

/**
 * A name for a color given as a code, such as "FFF2CC" ("light yellow"). Google Docs, and
 * Word's shading, store highlighting this way. Undefined for white, or nearly: that is
 * the page showing through, common in text pasted from the web, not highlighting.
 */
export function colorName(hex: string): string | undefined {
  if (!/^[0-9a-f]{6}$/i.test(hex)) return undefined; // "auto"
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (min >= 0.94) return undefined;
  const light = (max + min) / 2;
  if (max - min < 0.06) return light < 0.15 ? "black" : light > 0.7 ? "light gray" : "gray";
  const sector = max === r ? (g - b) / (max - min) : max === g ? 2 + (b - r) / (max - min) : 4 + (r - g) / (max - min);
  const hue = (sector * 60 + 360) % 360;
  const names: [number, string][] = [[15, "red"], [40, "orange"], [70, "yellow"], [165, "green"], [200, "cyan"], [255, "blue"], [290, "purple"], [345, "magenta"], [360, "red"]];
  const name = names.find(([to]) => hue < to)?.[1] ?? "red";
  return light > 0.8 ? `light ${name}` : light < 0.3 ? `dark ${name}` : name;
}

/** The color a run is highlighted in: Word's highlighter ("darkBlue") or shading behind the text. */
function highlightOf(rPr: Element | undefined, styled: Element | undefined): string | undefined {
  const pen = val(rPr, "highlight") ?? val(styled, "highlight");
  if (pen && pen !== "none") return pen === "white" ? undefined : pen.replace(/[A-Z]/g, (c) => ` ${c.toLowerCase()}`);
  return colorName(attr(kid(rPr, "shd"), "fill") ?? "");
}

/** The color an equation is highlighted in, if any of it is (it is then marked whole). */
function mathHighlight(math: Element): string | undefined {
  for (const props of all(math, "rPr")) {
    const color = highlightOf(props, undefined);
    if (color) return color;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Numbers in lists and headings

function roman(n: number): string {
  const table: [number, string][] = [
    [1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"],
  ];
  let out = "";
  for (const [v, s] of table) while (n >= v) [out, n] = [out + s, n - v];
  return out;
}

/** A number in one of Word's formats: 3 is "3", "c", "III", "03"… */
export function formatNumber(n: number, format: string): string {
  if (n > 0 && /Letter$/.test(format)) {
    // a…z, then aa, bb… (Word repeats the letter)
    const s = String.fromCharCode(97 + ((n - 1) % 26)).repeat(Math.floor((n - 1) / 26) + 1);
    return format === "upperLetter" ? s.toUpperCase() : s;
  }
  if (n > 0 && n < 4000 && /Roman$/.test(format)) return format === "upperRoman" ? roman(n).toUpperCase() : roman(n);
  if (format === "decimalZero") return String(n).padStart(2, "0");
  if (format === "none") return "";
  if (format === "ordinal") {
    const tens = n % 100;
    return n + (tens >= 11 && tens <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th"));
  }
  return String(n);
}

interface Level {
  start: number;
  format: string;
  /** e.g. "%1.%2" or "(%1)"; for a bullet, the bullet itself. */
  text: string;
  /** The paragraph style tied to this level (as in numbered headings). */
  style?: string;
  /** Every number in the label in plain digits ("legal" style). */
  legal: boolean;
  /** Never goes back to its start when a higher level moves on. */
  neverRestarts: boolean;
}

/** Works out each numbered paragraph's label by counting along, as Word does. */
class Numbering {
  private nums = new Map<string, { abstractId: string; levels: Map<number, Level>; restarts: Map<number, number> }>();
  private counters = new Map<string, (number | undefined)[]>();
  private started = new Set<string>();

  constructor(root: Element | undefined, styleNumId: (styleId: string) => string | undefined) {
    const abstracts = new Map(kids(root).filter((e) => e.localName === "abstractNum").map((e) => [attr(e, "abstractNumId") ?? "", e]));
    const nums = kids(root).filter((e) => e.localName === "num");
    const abstractOf = (numId: string | undefined) => val(nums.find((n) => attr(n, "numId") === numId), "abstractNumId") ?? "";
    for (const num of nums) {
      let abstractId = val(num, "abstractNumId") ?? "";
      const link = val(abstracts.get(abstractId), "numStyleLink"); // its levels are kept under a list style
      if (link) abstractId = abstractOf(styleNumId(link)) || abstractId;
      const levels = new Map<number, Level>();
      const restarts = new Map<number, number>();
      const read = (lvl: Element) => levels.set(Number(attr(lvl, "ilvl") ?? 0), readLevel(lvl));
      kids(abstracts.get(abstractId)).filter((e) => e.localName === "lvl").forEach(read);
      for (const o of kids(num).filter((e) => e.localName === "lvlOverride")) {
        const lvl = kid(o, "lvl");
        if (lvl) read(lvl);
        const start = val(o, "startOverride");
        if (start !== undefined) restarts.set(Number(attr(o, "ilvl") ?? 0), Number(start));
      }
      this.nums.set(attr(num, "numId") ?? "", { abstractId, levels, restarts });
    }
  }

  /** The level tied to a paragraph style, for styles that name a list but not a level. */
  levelForStyle(numId: string, styleId: string): number {
    for (const [i, l] of this.nums.get(numId)?.levels ?? []) if (l.style === styleId) return i;
    return 0;
  }

  /** The next label at this level: "-" for a bullet, "" for none; undefined if there is no such list. */
  next(numId: string, ilvl: number): string | undefined {
    const num = this.nums.get(numId);
    const level = num?.levels.get(ilvl);
    if (!num || !level) return undefined;
    // Lists with the same definition go on counting together, unless one is told to start afresh.
    let c = this.counters.get(num.abstractId);
    if (!c) this.counters.set(num.abstractId, (c = []));
    if (!this.started.has(numId)) {
      this.started.add(numId);
      for (const [i, start] of num.restarts) c[i] = start - 1;
    }
    const startOf = (i: number) => num.restarts.get(i) ?? num.levels.get(i)?.start ?? 1;
    c[ilvl] = (c[ilvl] ?? startOf(ilvl) - 1) + 1;
    for (let i = ilvl + 1; i < 9; i++) if (!num.levels.get(i)?.neverRestarts) c[i] = undefined;
    if (level.format === "bullet") return "-";
    return level.text
      .replace(/%([1-9])/g, (_, d: string) => {
        const i = Number(d) - 1;
        const format = num.levels.get(i)?.format ?? "decimal";
        return formatNumber(c[i] ?? (c[i] = startOf(i)), level.legal && format !== "none" ? "decimal" : format);
      })
      .trim();
  }
}

function readLevel(lvl: Element): Level {
  return {
    start: Number(val(lvl, "start") ?? 0),
    format: val(lvl, "numFmt") ?? "decimal",
    text: val(lvl, "lvlText") ?? "",
    style: val(lvl, "pStyle"),
    legal: toggle(lvl, "isLgl") === true,
    neverRestarts: val(lvl, "lvlRestart") === "0",
  };
}

// ---------------------------------------------------------------------------
// Equations: Word's own equation format ("OMML") written as LaTeX, which the models read well.
// Greek letters and signs stay as the characters they are.

const ACCENTS: Record<string, string> = {
  "\u0302": "\\hat", "^": "\\hat", "\u0303": "\\tilde", "~": "\\tilde", "\u0304": "\\bar", "\u0305": "\\bar", "¯": "\\bar", "‾": "\\bar",
  "\u0307": "\\dot", "\u0308": "\\ddot", "\u030c": "\\check", "\u0306": "\\breve", "\u20d7": "\\vec", "→": "\\vec",
};
const NARY: Record<string, string> = { "∑": "\\sum", "∏": "\\prod", "∫": "\\int", "∬": "\\iint", "∭": "\\iiint", "∮": "\\oint", "⋃": "\\bigcup", "⋂": "\\bigcap" };

const latexText = (s: string) => s.replace(/[{}%#&$_]/g, "\\$&");
const brace = (s: string) => `{${s}}`;
/** Something to put a superscript on: bracketed unless it is a single thing already. */
const base = (s: string) => (/^(.|\\[a-z]+|\d+)$/iu.test(s) ? s : brace(s));

/** An equation (or part of one) as LaTeX. */
export function mathToLatex(el: Element | undefined): string {
  if (!el) return "";
  const inside = () => kids(el).map(mathToLatex).join("");
  const part = (name: string) => mathToLatex(kid(el, name));
  const props = kid(el, `${el.localName}Pr`);
  const parts = (name: string) => kids(el).filter((c) => c.localName === name).map(mathToLatex);
  switch (el.localName) {
    case "r": {
      const text = kids(el).filter((c) => c.localName === "t").map((t) => t.textContent ?? "").join("");
      return toggle(kid(el, "rPr"), "nor") ? `\\text{${text}}` : latexText(text);
    }
    case "f":
      return val(props, "type") === "lin" ? `${part("num")}/${part("den")}` : `\\frac${brace(part("num"))}${brace(part("den"))}`;
    case "sSup":
      return `${base(part("e"))}^${brace(part("sup"))}`;
    case "sSub":
      return `${base(part("e"))}_${brace(part("sub"))}`;
    case "sSubSup":
      return `${base(part("e"))}_${brace(part("sub"))}^${brace(part("sup"))}`;
    case "sPre":
      return `{}_${brace(part("sub"))}^${brace(part("sup"))}${part("e")}`;
    case "rad": {
      const deg = part("deg").trim();
      return `\\sqrt${deg ? `[${deg}]` : ""}${brace(part("e"))}`;
    }
    case "nary": {
      const chr = val(props, "chr") ?? "∫";
      const sub = part("sub");
      const sup = part("sup");
      return `${NARY[chr] ?? chr}${sub ? `_${brace(sub)}` : ""}${sup ? `^${brace(sup)}` : ""} ${part("e")}`;
    }
    case "d": {
      const fence = (name: string, usual: string) => {
        const c = kid(props, name) ? (val(props, name) ?? "") : usual;
        return c === "" ? "." : /[{}]/.test(c) ? `\\${c}` : c === "‖" ? "\\|" : c;
      };
      return `\\left${fence("begChr", "(")} ${parts("e").join(` ${val(props, "sepChr") ?? "|"} `)} \\right${fence("endChr", ")")}`;
    }
    case "m":
      return `\\begin{matrix}${parts("mr").join(" \\\\ ")}\\end{matrix}`;
    case "mr":
      return parts("e").join(" & ");
    case "eqArr":
      return `\\begin{aligned}${parts("e").join(" \\\\ ")}\\end{aligned}`;
    case "func": {
      const name = part("fName");
      return `${/^(sin|cos|tan|cot|sec|csc|sinh|cosh|tanh|log|ln|exp|lim|min|max|det)\b/.test(name) ? "\\" : ""}${name} ${part("e")}`;
    }
    case "acc": {
      const chr = val(props, "chr") ?? "\u0302";
      return `${ACCENTS[chr] ?? `\\overset${brace(chr)}`}${brace(part("e"))}`;
    }
    case "bar":
      return `${val(props, "pos") === "top" ? "\\overline" : "\\underline"}${brace(part("e"))}`;
    case "limLow":
      return `${part("e")}_${brace(part("lim"))}`;
    case "limUpp":
      return `${part("e")}^${brace(part("lim"))}`;
    case "groupChr":
      return `${val(props, "pos") === "top" ? "\\overbrace" : "\\underbrace"}${brace(part("e"))}`;
    case "del":
    case "moveFrom":
    case "t":
      return "";
    default:
      return /Pr$/.test(el.localName) ? "" : inside();
  }
}

// ---------------------------------------------------------------------------
// The document

/** A stretch of text in one kind of type. `fixed` text (a link, an equation) is left as it is. */
export interface Piece {
  text: string;
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  raise?: "sup" | "sub";
  /** The color it is highlighted in. */
  highlight?: string;
  fixed?: boolean;
}

/** A paragraph, table or list item, ready to be joined to the others. */
interface Block {
  text: string;
  item?: boolean;
}

/** One of the document's XML files, and the web addresses its links refer to. */
interface Part {
  root?: Element;
  links: Map<string, string>;
}

/** Pieces joined into Markdown, neighbors of the same type first merged ("**a****b**" would show the stars). */
export function piecesToText(pieces: Piece[], plain = false): string {
  const merged: Piece[] = [];
  for (const p of pieces) {
    if (!p.text) continue;
    const last = merged[merged.length - 1];
    const same = last && !last.fixed && !p.fixed && last.highlight === p.highlight && last.bold === p.bold && last.italic === p.italic && last.strike === p.strike && last.raise === p.raise;
    if (same) last.text += p.text;
    else merged.push({ ...p });
  }
  const shown = merged
    .map((p) => {
      const [, before = "", core = "", after = ""] = /^(\s*)([\s\S]*?)(\s*)$/.exec(p.text) ?? [];
      if (!core || p.fixed) return p.text;
      let t = p.raise ? `<${p.raise}>${core}</${p.raise}>` : core;
      if (!plain && !core.includes("\n")) {
        if (p.strike) t = `~~${t}~~`;
        if (p.italic) t = `*${t}*`;
        if (p.bold) t = `**${t}**`;
      }
      return before + t + after;
    });
  // A highlighted passage is marked once, whatever kinds of type are in it.
  let out = "";
  for (let i = 0; i < merged.length; ) {
    const color = merged[i]!.highlight;
    let passage = "";
    for (; i < merged.length && merged[i]!.highlight === color; i++) passage += shown[i];
    out += color && passage.trim() ? passage.replace(/^(\s*)([\s\S]*?)(\s*)$/, (_, a: string, core: string, z: string) => `${a}<mark color="${color}">${core}</mark>${z}`) : passage;
  }
  return out;
}

function joinBlocks(blocks: Block[]): string {
  let out = "";
  blocks.forEach((b, i) => {
    if (i > 0) out += b.item && blocks[i - 1]!.item ? "\n" : "\n\n";
    out += b.text;
  });
  return out;
}

const SKIPPED = new Set(["del", "moveFrom"]);

class Reader {
  readonly counts: DocxCounts = { pictures: 0, lostEquations: 0, changes: 0, comments: 0, hidden: 0, embedded: 0, highlights: 0 };
  private styles = new Map<string, Element>();
  private numbering: Numbering;
  private notes: { kind: "footnote" | "endnote"; id: string; mark: string }[] = [];
  private comments: string[] = [];
  /** Text boxes met in the paragraph being read; their text follows it. */
  private boxes: Element[] = [];
  /** A drop cap: a paragraph's large first letter, which Word keeps in a paragraph of its own before it. */
  private dropCap: Piece[] = [];
  /** The web addresses for the part being read (each part numbers its own links). */
  private links = new Map<string, string>();

  constructor(private parts: Record<"document" | "footnotes" | "endnotes" | "comments", Part> & { styles?: Element; numbering?: Element }) {
    for (const s of kids(parts.styles)) if (s.localName === "style") this.styles.set(attr(s, "styleId") ?? "", s);
    this.numbering = new Numbering(parts.numbering, (id) => val(kid(this.fromStyle(id, "pPr", "numPr"), "numPr"), "numId"));
  }

  read(): string {
    /** The text of the entry with this id in one of the parts beside the document. */
    const entry = (part: Part, id: string): { el?: Element; text: string } => {
      const el = kids(part.root).find((x) => attr(x, "id") === id);
      this.links = part.links;
      return { el, text: el ? joinBlocks(this.blocks(el)) : "" };
    };
    this.links = this.parts.document.links;
    const blocks = this.blocks(this.parts.document.root!);
    // Notes are numbered as they are met; reading one may meet another, so count as we go.
    const notes: Block[] = [];
    for (let i = 0; i < this.notes.length; i++) {
      const n = this.notes[i]!;
      const { text } = entry(n.kind === "footnote" ? this.parts.footnotes : this.parts.endnotes, n.id);
      notes.push({ text: `[^${n.mark}]: ${text}`.trim(), item: true });
    }
    const comments: Block[] = [];
    for (let i = 0; i < this.comments.length; i++) {
      const { el, text } = entry(this.parts.comments, this.comments[i]!);
      const who = attr(el, "author")?.trim() || "Unnamed";
      comments.push({ text: `[comment ${i + 1}] ${who}: ${text.replace(/\n+/g, " ")}`.trim(), item: true });
    }
    this.counts.comments = comments.length;
    if (!blocks.length && !notes.length) return "";
    if (notes.length) blocks.push({ text: "---" }, ...notes);
    if (comments.length) blocks.push({ text: "---" }, { text: "Comments in the document's margin:" }, ...comments);
    return joinBlocks(blocks);
  }

  // Styles ------------------------------------------------------------------

  /** The properties (`pPr` or `rPr`) of the nearest style, going up the "based on" chain, that sets `name`. */
  private fromStyle(id: string | undefined, props: "pPr" | "rPr", name: string): Element | undefined {
    for (let depth = 0; id && depth < 20; depth++) {
      const style = this.styles.get(id);
      const p = kid(style, props);
      if (kid(p, name)) return p;
      id = val(style, "basedOn");
    }
    return undefined;
  }

  private styleName(id: string | undefined): string {
    return (id && val(this.styles.get(id), "name")) || id || "";
  }

  /** 1 to 9 for a heading (and 1 for the title); 0 for ordinary text. */
  private headingLevel(pPr: Element | undefined, styleId: string | undefined): number {
    const outline = val(pPr, "outlineLvl") ?? val(this.fromStyle(styleId, "pPr", "outlineLvl"), "outlineLvl");
    if (outline !== undefined) return Number(outline) < 9 ? Number(outline) + 1 : 0;
    const name = this.styleName(styleId);
    if (/^title$/i.test(name)) return 1;
    return Number(/^heading ([1-9])$/i.exec(name)?.[1] ?? 0);
  }

  // Blocks ------------------------------------------------------------------

  private blocks(container: Element): Block[] {
    const out: Block[] = [];
    for (const el of kids(container)) {
      if (el.localName === "p") out.push(...this.paragraph(el));
      else if (el.localName === "tbl") out.push(...this.table(el));
      else if (el.localName === "altChunk") this.counts.embedded++;
      else if (SKIPPED.has(el.localName)) this.counts.changes++;
      else if (!/Pr$/.test(el.localName)) out.push(...this.blocks(choose(el)));
    }
    return out;
  }

  private paragraph(p: Element): Block[] {
    const pPr = kid(p, "pPr");
    const styleId = val(pPr, "pStyle");
    if (/^toc \d$/i.test(this.styleName(styleId))) return []; // the table of contents repeats the headings
    const level = this.headingLevel(pPr, styleId);

    const outerBoxes = this.boxes;
    this.boxes = [];
    const pieces = [...this.dropCap, ...this.inline(p)];
    this.dropCap = [];
    const boxes = this.boxes;
    this.boxes = outerBoxes;

    if (/^(drop|margin)$/.test(attr(kid(pPr, "framePr"), "dropCap") ?? "")) {
      this.dropCap = pieces.filter((x) => x.text.trim());
      return [];
    }

    let text = piecesToText(pieces, level > 0).trim();
    if (level) text = text.replace(/\s*\n\s*/g, " ");
    const removed = !text && kid(kid(pPr, "rPr"), "del") !== undefined; // deleted, but still tracked: takes no number

    const numPr = kid(pPr, "numPr");
    const inherited = kid(this.fromStyle(styleId, "pPr", "numPr"), "numPr");
    const numId = val(numPr, "numId") ?? val(inherited, "numId");
    let label: string | undefined;
    let ilvl = 0;
    if (numId && numId !== "0" && !removed) {
      ilvl = Number(val(numPr, "ilvl") ?? val(inherited, "ilvl") ?? this.numbering.levelForStyle(numId, styleId ?? ""));
      label = this.numbering.next(numId, ilvl);
    }

    const out: Block[] = [];
    if (text) {
      if (level) out.push({ text: `${"#".repeat(Math.min(level, 6))} ${label && label !== "-" ? `${label} ` : ""}${text}` });
      else if (label !== undefined) out.push({ text: `${"   ".repeat(ilvl)}${label ? `${label} ` : ""}${text}`, item: true });
      else out.push({ text });
    }
    for (const b of boxes) out.push(...this.blocks(b));
    return out;
  }

  private table(tbl: Element): Block[] {
    const rows: Block[][][] = [];
    const walk = (el: Element) => {
      for (const c of kids(el)) {
        if (c.localName === "tr") {
          if (kid(kid(c, "trPr"), "del")) this.counts.changes++;
          else rows.push(this.row(c));
        } else if (SKIPPED.has(c.localName)) this.counts.changes++;
        else if (c.localName !== "tbl" && !/Pr$/.test(c.localName)) walk(choose(c));
      }
    };
    walk(tbl);
    const width = Math.max(0, ...rows.map((r) => r.length));
    // A table one cell wide is a frame around ordinary text: keep just the text.
    if (width <= 1) return rows.flatMap((r) => r.flat());
    if (!rows.some((r) => r.some((c) => c.length))) return [];
    const line = (r: Block[][]) => {
      const cells = Array.from({ length: width }, (_, i) =>
        joinBlocks(r[i] ?? []).replace(/\|/g, "\\|").replace(/\t/g, " ").replace(/ *\n+ */g, "<br>"),
      );
      return `| ${cells.join(" | ")} |`;
    };
    const [head, ...rest] = rows;
    return [{ text: [line(head!), `|${" --- |".repeat(width)}`, ...rest.map(line)].join("\n") }];
  }

  /** A row's cells. A cell spanning several columns is followed by empty ones, so columns line up. */
  private row(tr: Element): Block[][] {
    const cells: Block[][] = Array.from({ length: Number(val(kid(tr, "trPr"), "gridBefore") ?? 0) }, () => []);
    const walk = (el: Element) => {
      for (const c of kids(el)) {
        if (c.localName === "tc") {
          const tcPr = kid(c, "tcPr");
          const merge = kid(tcPr, "vMerge");
          const continues = merge && (attr(merge, "val") ?? "continue") === "continue"; // the cell above reaches down here
          cells.push(continues ? [] : this.cell(c));
          for (let i = 1; i < Number(val(tcPr, "gridSpan") ?? 1); i++) cells.push([]);
        } else if (!/Pr$/.test(c.localName)) walk(choose(c));
      }
    };
    walk(tr);
    return cells;
  }

  /** A cell's contents; a table inside it becomes lines of text, since Markdown can't nest tables. */
  private cell(tc: Element): Block[] {
    return this.blocks(tc).flatMap((b) =>
      b.text.startsWith("| ")
        ? b.text.split("\n").filter((l) => !/^\|( --- \|)+$/.test(l)).map((l) => ({ text: l.slice(2, -2).replace(/ \| /g, " / ").trim(), item: true }))
        : [b],
    );
  }

  // Text within a paragraph -------------------------------------------------

  private inline(container: Element): Piece[] {
    const out: Piece[] = [];
    for (const el of kids(container)) {
      switch (el.localName) {
        case "r":
          out.push(...this.run(el));
          break;
        case "hyperlink": {
          const inner = this.inline(el);
          const url = this.links.get(attr(el, "id") ?? "");
          const text = piecesToText(inner).trim();
          if (!url || !text) out.push(...inner);
          else out.push({ text: text === url || `mailto:${text}` === url ? text : `[${text}](${url})`, fixed: true });
          break;
        }
        case "oMath": {
          const tex = mathToLatex(el).trim();
          if (tex) out.push({ text: `$${tex}$`, fixed: true, highlight: mathHighlight(el) });
          break;
        }
        case "oMathPara":
          for (const m of kids(el).filter((c) => c.localName === "oMath")) out.push({ text: `$$${mathToLatex(m).trim()}$$`, fixed: true, highlight: mathHighlight(m) });
          break;
        case "del":
        case "moveFrom":
          this.counts.changes++;
          break;
        case "ins":
        case "moveTo":
          this.counts.changes++;
          out.push(...this.inline(el));
          break;
        default:
          if (!/Pr$/.test(el.localName)) out.push(...this.inline(choose(el)));
      }
    }
    return out;
  }

  private run(r: Element): Piece[] {
    const rPr = kid(r, "rPr");
    const charStyle = val(rPr, "rStyle");
    const has = (name: string) => toggle(rPr, name) ?? toggle(this.fromStyle(charStyle, "rPr", name), name) ?? false;
    const fonts = kid(rPr, "rFonts");
    const font = attr(fonts, "ascii") ?? attr(fonts, "hAnsi") ?? "";
    const vert = val(rPr, "vertAlign") ?? val(this.fromStyle(charStyle, "rPr", "vertAlign"), "vertAlign");
    const look: Omit<Piece, "text"> = {
      bold: has("b"),
      italic: has("i"),
      strike: has("strike") || has("dstrike"),
      raise: vert === "superscript" ? "sup" : vert === "subscript" ? "sub" : undefined,
      highlight: highlightOf(rPr, this.fromStyle(charStyle, "rPr", "highlight")),
    };
    const hidden = has("vanish");
    const out: Piece[] = [];
    const say = (text: string) => {
      if (hidden) this.counts.hidden += text.trim().length;
      else out.push({ ...look, text });
    };
    const mark = (text: string) => {
      if (!hidden) out.push({ text, fixed: true });
    };

    const walk = (container: Element) => {
      for (const el of kids(container)) {
        switch (el.localName) {
          case "t":
            say((el.textContent ?? "").replace(/[\uf020-\uf0ff]/g, (c) => symbolChar(c.charCodeAt(0), font)));
            break;
          case "tab":
          case "ptab":
            say("\t");
            break;
          case "br":
          case "cr":
            if (attr(el, "type") !== "page" && attr(el, "type") !== "column") say("\n");
            break;
          case "noBreakHyphen":
            say("-");
            break;
          case "sym":
            say(symbolChar(parseInt(attr(el, "char") ?? "0", 16), attr(el, "font")));
            break;
          case "footnoteReference":
          case "endnoteReference": {
            const kind = el.localName === "footnoteReference" ? "footnote" : "endnote";
            const id = attr(el, "id") ?? "";
            let note = this.notes.find((n) => n.kind === kind && n.id === id);
            if (!note) {
              const n = this.notes.filter((x) => x.kind === kind).length + 1;
              note = { kind, id, mark: kind === "footnote" ? String(n) : `end${n}` };
              this.notes.push(note);
            }
            mark(`[^${note.mark}]`);
            break;
          }
          case "commentReference": {
            const id = attr(el, "id") ?? "";
            if (!this.comments.includes(id)) this.comments.push(id);
            mark(`[comment ${this.comments.indexOf(id) + 1}]`);
            break;
          }
          case "drawing":
          case "pict":
          case "object":
            if (!hidden) mark(this.graphic(el));
            break;
          case "ruby": // a reading aid above Chinese or Japanese characters: keep the characters
            for (const inner of kids(kid(el, "rubyBase"))) if (inner.localName === "r") out.push(...this.run(inner));
            break;
          case "AlternateContent":
            walk(choose(el));
            break;
          default: // field codes, page numbers and the like: not part of the text
        }
      }
    };
    walk(r);
    return out;
  }

  /** What stands in the text for a picture, chart or object. A text box's own text is read. */
  private graphic(el: Element): string {
    const boxes = all(el, "txbxContent").filter((b) => {
      for (let up = b.parentElement; up && up !== el; up = up.parentElement) {
        if (up.localName === "txbxContent" || up.localName === "Fallback") return false;
      }
      return true;
    });
    this.boxes.push(...boxes);
    const ole = attr(all(el, "OLEObject")[0], "ProgID") ?? "";
    if (/^equation|mathtype/i.test(ole)) {
      this.counts.lostEquations++;
      return "[equation, not readable]";
    }
    const outside = (name: string) => all(el, name).some((x) => !boxes.some((b) => b.contains(x)));
    const kind = ole ? "embedded object" : outside("chart") ? "chart" : outside("relIds") ? "diagram" : outside("blip") || outside("imagedata") ? "picture" : "";
    if (!kind) return ""; // a line, a frame, or just the text box
    this.counts.pictures++;
    const props = all(el, "docPr")[0];
    const alt = (attr(props, "descr") || attr(props, "title") || attr(all(el, "shape")[0], "alt") || "").replace(/\s+/g, " ").trim();
    return `[${kind} ${this.counts.pictures}${alt ? `: ${alt}` : ""}]`;
  }
}

/** Where a document offers the same thing in a new and an old form, the new one; otherwise the element itself. */
function choose(el: Element): Element {
  return el.localName === "AlternateContent" ? (kid(el, "Choice") ?? kid(el, "Fallback") ?? el) : el;
}

/** Read a .docx file's bytes. Throws DocxError, in plain words, if it can't. */
export function readDocx(bytes: Uint8Array): DocxText {
  // Password-protected documents, and Word's older .doc files, are in another container altogether.
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) {
    throw new DocxError("it is either protected by a password or really an older Word file (.doc). Open it in Word, save an unprotected .docx copy or export it as a PDF, and use that");
  }
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, {
      filter: (f) => {
        if (!/\.(xml|rels)$/i.test(f.name)) return false; // pictures and fonts stay packed
        if (f.originalSize > MAX_PART_BYTES) throw new DocxError("it holds more text than Dialog can take in");
        return true;
      },
    });
  } catch (err) {
    if (err instanceof DocxError) throw err;
    throw new DocxError("the file seems to be damaged, or isn't really a Word document");
  }
  const xml = (path: string | undefined): Element | undefined => {
    const data = path === undefined ? undefined : files[path];
    if (!data) return undefined;
    const doc = new DOMParser().parseFromString(strFromU8(data).replace(/^\ufeff/, ""), "application/xml");
    return doc.getElementsByTagName("parsererror").length ? undefined : doc.documentElement;
  };
  /** The files a part refers to: by kind ("styles"), and web addresses by reference id. */
  const relations = (part: string) => {
    const slash = part.lastIndexOf("/") + 1;
    const folder = part.slice(0, slash);
    return kids(xml(`${folder}_rels/${part.slice(slash)}.rels`)).map((r) => {
      const target = attr(r, "Target") ?? "";
      const external = attr(r, "TargetMode") === "External";
      const path = external ? target : target.startsWith("/") ? target.slice(1) : folder + target.replace(/^\.\//, "");
      return { id: attr(r, "Id") ?? "", kind: (attr(r, "Type") ?? "").split("/").pop() ?? "", target: path, external };
    });
  };

  const main = relations("").find((r) => r.kind === "officeDocument")?.target ?? "word/document.xml";
  const body = kid(xml(main), "body");
  if (!body) throw new DocxError("the file seems to be damaged, or isn't really a Word document");
  const rels = relations(main);
  const linksOf = (list: ReturnType<typeof relations>) =>
    new Map(list.filter((r) => r.kind === "hyperlink" && r.external).map((r) => [r.id, r.target]));
  const path = (kind: string) => rels.find((r) => r.kind === kind && !r.external)?.target;
  const part = (kind: string): Part => {
    const p = path(kind);
    return { root: xml(p), links: p ? linksOf(relations(p)) : new Map() };
  };
  const reader = new Reader({
    document: { root: body, links: linksOf(rels) },
    styles: xml(path("styles")),
    numbering: xml(path("numbering")),
    footnotes: part("footnotes"),
    endnotes: part("endnotes"),
    comments: part("comments"),
  });
  const text = reader.read();
  reader.counts.highlights = (text.match(/<mark color="/g) ?? []).length;
  return { text, counts: reader.counts };
}

export const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** What the text leaves out or changes, in phrases: for you when you attach it, and for the models. */
export function docxLosses(c: DocxCounts): string[] {
  const out: string[] = [];
  if (c.pictures) out.push(`${count(c.pictures, "picture or chart", "pictures or charts")} left out (marked where ${c.pictures === 1 ? "it was" : "they were"})`);
  if (c.lostEquations) out.push(`${count(c.lostEquations, "equation")} in an old format left out (marked)`);
  if (c.embedded) out.push(`${count(c.embedded, "embedded document")} left out`);
  if (c.hidden) out.push(`hidden text left out (${count(c.hidden, "character")})`);
  if (c.changes) out.push(`${count(c.changes, "tracked change")} read as if accepted`);
  return out;
}
