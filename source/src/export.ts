// Saving as HTML: the whole conversation, or just the turns you've ticked, as a
// self-contained page styled like Dialog itself (no scripts; pictures embedded). Replies
// are written in Markdown; the caller supplies the function that turns that into safe HTML.

import {
  addresseeLabel,
  ASIDE_LABEL,
  describeAttachment,
  describeMadeFile,
  fileStamp,
  formatCost,
  formatDate,
  formatTime,
  cutOffNote,
  isFailed,
  isFinished,
  isOnRecord,
  privateLabel,
  turnDetails,
  type CostRow,
  type SpeedRow,
  speedRows,
  speedLabel,
  thinkingLabel,
  totalCost,
  costSummary,
  type CostSummary,
  turnSpeed,
  turnStamp,
  changedPart,
  arrivalsSince,
  castOf,
} from "./engine";
import { MATH_CSS } from "./math";
import type { ModelInfo } from "./openrouter";
import type { ConversationData } from "./storage";
import type { Attachment, Entry, OpeningSeat, Seat, Session, Settings } from "./types";

export interface ExportOptions {
  /** OpenRouter's model list, to name each seat's thinking level. */
  models?: ModelInfo[];
  savedAt?: Date;
  /** Turns Markdown into safe HTML. `keepLineBreaks` is used for the human's entries. */
  render: (markdown: string, keepLineBreaks: boolean) => string;
  /** The Socrates medallion (a data: URL) for the heading; omitted if absent. */
  logo?: string;
  /** Save only these turns (by id). Either way, only the participants who speak in the saved turns are listed. */
  only?: ReadonlySet<string>;
  /**
   * Replies (by id) whose full particulars are open on screen: saved with those particulars
   * (model, thinking, token counts, speed) in place of the short cost and speed.
   */
  details?: ReadonlySet<string>;
  /** Replies (by id) whose thinking is open on screen: saved with it, open above the text. */
  thinking?: ReadonlySet<string>;
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);
}
const esc = escapeHtml;

/** "Dialog 2026 10 07 2205.html", or "Dialog 2026 10 07 2205 selected.html" for chosen turns. */
export function conversationFileName(savedAt = new Date(), selected = false): string {
  return `Dialog ${fileStamp(savedAt)}${selected ? " selected" : ""}.html`;
}

// Words whose full stop doesn't end a sentence.
const ABBREVIATIONS = new Set(["e.g", "i.e", "etc", "vs", "cf", "ca", "approx", "dr", "mr", "mrs", "ms", "prof", "st", "jr", "sr", "no"]);

/**
 * The first sentence of some prose, or its first line if that ends sooner; `more` says
 * whether anything was left off. Full stops after abbreviations ("e.g.", "Dr.", "Ph.D.")
 * and initials ("J. Smith") don't count, nor does one followed by a lowercase word.
 */
export function firstSentence(text: string): { sentence: string; more: boolean } {
  const t = text.trim();
  const newline = t.indexOf("\n");
  const firstLine = newline === -1 ? t : t.slice(0, newline).trim();
  const ends = /[.!?]+["'\u201d\u2019)\]]*(?=\s|$)/g;
  for (let m = ends.exec(firstLine); m; m = ends.exec(firstLine)) {
    const end = m.index + m[0].length;
    const next = firstLine.slice(end).trimStart().charAt(0);
    if (!next) break; // the line ends here
    const word = /[\p{L}.]+$/u.exec(firstLine.slice(0, m.index))?.[0] ?? "";
    const abbreviation = ABBREVIATIONS.has(word.toLowerCase()) || /^\p{L}$/u.test(word) || word.includes(".");
    if ((m[0].startsWith(".") && abbreviation) || /\p{Ll}/u.test(next)) continue;
    return { sentence: firstLine.slice(0, end), more: true };
  }
  return { sentence: firstLine, more: firstLine !== t };
}

// ---------------------------------------------------------------------------
// Pieces

function seatColor(e: Entry, settings: Settings): string | undefined {
  return e.speakerColor ?? (e.speaker === "human" ? undefined : settings.seats.find((s) => s.id === e.speaker)?.color);
}

/**
 * "(privately, to Grok)" for a private exchange; "(to Grok)" or "(to everyone, in turn)" for
 * a message addressed by its last words; "(answering independently)" in an independent round;
 * "(aside, to the readers)" for an aside.
 */
function direction(e: Entry, settings: Pick<Settings, "seats" | "humanName">): string {
  if (e.aside) return `(${ASIDE_LABEL})`;
  const privately = privateLabel(e, settings.seats, settings.humanName);
  if (privately) return `(${privately})`;
  // Your own words at the end of the message, kept as typed, already say whom it was for.
  if (e.addressedTo && !e.typed) return `(${addresseeLabel(e.addressedTo)})`;
  return e.independent ? "(answering independently)" : "";
}

/**
 * The model and thinking level behind a reply, when the Participants list wouldn't tell the
 * reader: it shows the seat with another of either, or doesn't show the seat at all.
 */
function modelNote(e: Entry, listed: Seat[], models: ModelInfo[] | undefined): string {
  if (e.speaker === "human") return "";
  const seat = listed.find((s) => s.id === e.speaker);
  const used = e.seatModel ?? e.model;
  const modelChanged = e.seatModel !== undefined && seat?.model !== e.seatModel;
  const effortChanged = e.seatEffort !== undefined && seat?.effort !== e.seatEffort;
  if (!used || (seat && !modelChanged && !effortChanged)) return "";
  const thinking = e.seatEffort === undefined ? "" : `thinking: ${thinkingLabel({ effort: e.seatEffort }, models?.find((m) => m.id === used))}`;
  return [used, thinking].filter(Boolean).join(", ");
}

function filesHtml(files: Attachment[]): string {
  if (!files.length) return "";
  const items = files.map((a) => {
    const label = esc(describeAttachment(a));
    if (!a.data) return `<p class="file">${label} <span class="gone">no longer available</span></p>`;
    if (a.kind === "image") {
      return `<figure class="file"><img src="${esc(a.data)}" alt="${esc(a.name)}"><figcaption>${label}</figcaption></figure>`;
    }
    if (a.kind === "text") {
      return `<details class="file"><summary>${label}</summary><pre>${esc(a.data)}</pre></details>`;
    }
    return `<p class="file">${label}</p>`;
  });
  return `<div class="files"><p class="files-label">Attached</p>${items.join("")}</div>`;
}

/** The files a participant made in a turn: drawings shown, every file's contents in a section you click to open. */
function madeHtml(e: Entry): string {
  const files = e.made ?? [];
  if (!files.length) return "";
  const items = files.map((f) => {
    const label = esc(describeMadeFile(f));
    if (f.removed) return `<p class="file">${label} <span class="gone">removed</span></p>`;
    if (f.data === undefined) return `<p class="file">${label} <span class="gone">no longer available</span></p>`;
    const picture =
      f.kind === "svg" ? `<figure class="file"><img src="${esc("data:image/svg+xml;charset=utf-8," + encodeURIComponent(f.data))}" alt="${esc(f.name)}"></figure>` : "";
    const note = f.incomplete ? " (may be incomplete)" : "";
    return `${picture}<details class="file"><summary>${label}${note}</summary><pre>${esc(f.data)}</pre></details>`;
  });
  return `<div class="files"><p class="files-label">Files made</p>${items.join("")}</div>`;
}

function sourcesHtml(e: Entry): string {
  const links = (e.citations ?? []).filter((c) => /^https?:\/\//i.test(c.url));
  if (!links.length) return "";
  const lis = links.map((c) => `<li><a href="${esc(c.url)}">${esc(c.title || c.url)}</a></li>`).join("");
  return `<div class="sources">Sources:<ul>${lis}</ul></div>`;
}

/** A reply's cost and speed: two lines at the foot of the margin, level with the end of the text, as on screen. */
function glanceHtml(e: Entry): string {
  const lines: string[] = [];
  if (e.cost !== undefined) lines.push(`<span>${formatCost(e.cost)}</span>`);
  const speed = turnSpeed(e);
  if (speed) {
    // Pointing at the speed shows its breakdown, as in the particulars, a line for each row.
    const breakdown = ["Speed:", ...speedRows(speed).map((r) => `${r.item}: ${r.value} ${r.unit}`)].join("\n");
    lines.push(`<span title="${esc(breakdown)}">${speedLabel(speed)}</span>`);
  }
  return lines.length ? `<span class="glance">${lines.join("")}</span>` : "";
}

/** A reply's cost, item by item ("about" in a column of its own, so that the amounts line up). */
function costTableHtml(rows: CostRow[]): string {
  const row = (r: CostRow) =>
    `<tr${r.item === "Total" ? ` class="total"` : ""}><th>${esc(r.item)}</th><td class="tokens">${esc(r.tokens)}</td><td>${esc(r.note)}</td>` +
    `<td class="about">${r.about ? "about" : ""}</td><td class="amount">${esc(r.amount)}</td></tr>`;
  return `<table class="costs">${rows.map(row).join("")}</table>`;
}

/** A reply's speed, row by row, under "Speed:": what, the figure (lined up on the right), and its unit. */
function speedTableHtml(rows: SpeedRow[]): string {
  const row = (r: SpeedRow) => `<tr><th>${esc(r.item)}</th><td class="value">${esc(r.value)}</td><td>${esc(r.unit)}</td></tr>`;
  return `<table class="speeds">${rows.map(row).join("")}</table>`;
}

/** Under the conversation: its costs and speeds by participant, folded up under a triangle, as in Dialog. */
function summaryHtml(summary: CostSummary | null): string {
  if (!summary) return "";
  const head = summary.columns.map((c) => `<th class="name"${c.color ? ` style="--seat-color: ${esc(c.color)}"` : ""}>${esc(c.name)}</th>`).join("");
  const rows = summary.rows.map((r) => `<tr><th>${esc(r.item)}</th>${r.cells.map((cell) => `<td>${esc(cell)}</td>`).join("")}</tr>`).join("");
  return `<details class="cost-summary"><summary>Costs by participant</summary><div class="scroll"><table><thead><tr><th></th>${head}</tr></thead><tbody>${rows}</tbody></table></div></details>`;
}

/** After the text: the full particulars if they were open on screen, or else whether the reply was cut short. */
function footHtml(e: Entry, opts: ExportOptions): string {
  if (opts.details?.has(e.id)) {
    const lines = turnDetails(e, opts.models);
    if (lines.length && !isFailed(e)) return `<div class="foot details">${lines.map((l) => (typeof l === "string" ? `<p>${esc(l)}</p>` : Array.isArray(l) ? costTableHtml(l) : speedTableHtml(l.speed))).join("")}</div>`;
  }
  if (isFailed(e)) return `<div class="foot failed"><span>${esc(e.error ?? "The reply failed.")}</span></div>`;
  return e.status === "stopped" ? `<div class="foot"><span>stopped early</span></div>` : "";
}

/** A stage direction, set like the page: its time in the margin, its line beside it, and the full change under a triangle. */
function directionHtml(e: Entry, stamp: string): string {
  const line = esc(`(${e.text})`);
  let body = `<p class="line">${line}</p>`;
  if (e.change) {
    const part = changedPart(e.change);
    const side = (label: string, text: string) =>
      `<div class="side"><div class="side-label">${label}</div><pre class="side-text">${esc([part.cutAbove ? "…\n" : "", text || "(nothing)", part.cutBelow ? "\n…" : ""].join(""))}</pre></div>`;
    body = `<details class="line"><summary>${line}</summary>${side("Was", part.before)}${side("Now", part.after)}</details>`;
  }
  return `<article class="turn stage${e.privateWith ? " private" : ""}"><div class="who"><span class="time">${esc(stamp)}</span></div><div class="speech">${body}</div></article>`;
}

/** One turn, set like the page: its time (see turnStamp) and name in the margin, speech beside it. */
function turnHtml(e: Entry, settings: Settings, listed: Seat[], opts: ExportOptions, stamp: string): string {
  if (e.speaker === "stage") return directionHtml(e, stamp);
  const isHuman = e.speaker === "human";
  const color = seatColor(e, settings);
  const cls = ["turn", isHuman ? "human" : "bot", e.privateWith ? "private" : "", e.aside ? "for-readers" : "", e.status === "stopped" ? "stopped" : ""]
    .filter(Boolean)
    .join(" ");
  const dir = direction(e, settings);
  const model = modelNote(e, listed, opts.models);
  // Your messages as you typed them, with any words at the end that said who should reply.
  const said = isHuman && typeof e.typed === "string" && e.typed.trim() ? e.typed : e.text;
  const body = said.trim() ? `<div class="body">${opts.render(said, isHuman)}</div>` : "";
  const thinking =
    opts.thinking?.has(e.id) && e.thinking?.trim()
      ? `<details class="thinking" open><summary>Thinking</summary><div class="thought">${opts.render(e.thinking, false)}</div></details>`
      : "";
  return [
    `<article class="${cls}"${color ? ` style="--seat-color: ${esc(color)}"` : ""}>`,
    `<div class="who">`,
    `<span class="time">${esc(stamp)}</span>`,
    `<span class="name">${esc(e.speakerName)}</span>`,
    dir ? `<span class="direction">${esc(dir)}</span>` : "",
    model ? `<span class="model">${esc(model)}</span>` : "",
    glanceHtml(e),
    `</div>`,
    `<div class="speech">${thinking}${body}${filesHtml(e.attachments ?? [])}${madeHtml(e)}${sourcesHtml(e)}${footHtml(e, opts)}</div>`,
    `</article>`,
  ].join("");
}

function page(title: string, inner: string): string {
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${esc(title)}</title>`,
    `<style>${EXPORT_CSS}${inner.includes("<math") ? "\n" + MATH_CSS : ""}</style>`,
    "</head>",
    `<body><main>${inner}</main></body>`,
    "</html>",
    "",
  ].join("\n");
}

function heading(title: string, lines: string[], opts: ExportOptions): string {
  const logo = opts.logo ? `<img class="medallion" src="${esc(opts.logo)}" alt="">` : "";
  const sub = lines.map((l) => `<p>${l}</p>`).join("");
  return `<header class="doc-head">${logo}<div><h1>${title}</h1>${sub}</div></header>`;
}

const when = (d: Date) => `${formatDate(d)} at ${formatTime(d)}`;

/** One participant in the list: a single line (name, then `gist`, already HTML), with `rest` under a triangle if there is any. */
function personHtml(name: string, gist: string, rest: string, color?: string): string {
  const line = `<span class="name">${esc(name)}</span> ${gist}`.trim();
  const style = color ? ` style="--seat-color: ${esc(color)}"` : "";
  return `<li${style}>${rest ? `<details><summary>${line}</summary>${rest}</details>` : `<div class="person">${line}</div>`}</li>`;
}

// ---------------------------------------------------------------------------
// The two kinds of file

/**
 * The conversation as a page: participants and settings, then the turns. Normally every
 * turn; with `opts.only`, just those. Only the people who speak in the saved turns are listed.
 * Failed replies are kept, with their error. Of "About you", only the first sentence is shown.
 * The list shows how things stood at the first turn (for a later arrival, on joining), or as
 * of saving for a conversation from before that was recorded.
 */
export function conversationHtml(session: Session, settings: Settings, opts: ExportOptions): string {
  const savedAt = opts.savedAt ?? new Date();
  const started = new Date(session.startedAt);
  const only = opts.only && opts.only.size ? opts.only : undefined;

  const entries = session.entries.filter((e) => isFinished(e) && (!only || only.has(e.id)));
  const speakers = new Set(entries.map((e) => e.speaker));
  const opening = session.opening;
  // Besides those on record: anyone added since the last turn, whose arrival is noted but not yet settled.
  const listed: OpeningSeat[] = opening ? [...opening.seats, ...arrivalsSince(opening, castOf(settings).seats)] : settings.seats;
  const seats = listed.filter((s) => speakers.has(s.id));
  const showHuman = speakers.has("human");
  const human = opening ?? settings;
  const about = firstSentence(human.aboutHuman);

  const people: string[] = [];
  const notes = [
    opening
      ? "Models, settings and roles are as of the start of the conversation, or of joining for anyone who came later. Stage directions show later changes, and a reply given with a different model or thinking level is marked with the one it used."
      : "Models, settings and roles are as of the time of saving; a reply given with a different model or thinking level is marked with the one it used.",
    "Participants could search the web and read web pages unless noted.",
  ];
  if (showHuman) {
    people.push(
      personHtml(
        human.humanName,
        `<span class="gist">human moderator</span>`,
        about.sentence ? `<blockquote>${opts.render(about.sentence, true)}</blockquote>` : "",
      ),
    );
    if (about.sentence) {
      const who = esc(human.humanName);
      notes.push(`Quoted under ${who}: ${about.more ? "the first sentence of " : ""}what every participant was told about ${who}.`);
    }
  }
  for (const s of seats) {
    const m = opts.models?.find((x) => x.id === s.model);
    const facts = [`<code>${esc(s.model)}</code>`, `thinking: ${esc(thinkingLabel(s, m))}`];
    if (m?.tools === false) facts.push("no web search or page reading");
    if (s.joinedLater) facts.push("joined later");
    if (opening && s.asleep) facts.push(s.joinedLater ? "asleep on joining" : "asleep at the start");
    const role = s.role.trim() ? `<blockquote>${opts.render(s.role, true)}</blockquote>` : "";
    // The role's first sentence, without its Markdown; gives way to the whole role when opened.
    const start = opts.render(firstSentence(s.role).sentence, true).replace(/<[^>]*>/g, "").trim();
    people.push(personHtml(s.name, start && `<span class="gist role-start">${start}</span>`, `<p class="facts">${facts.join(", ")}</p>${role}`, s.color));
  }
  if (seats.length) notes.push("A participant’s triangle opens its model, thinking level and role.");

  const turns = entries.map((e, i) => turnHtml(e, settings, listed, opts, turnStamp(e, entries[i - 1])));
  const n = entries.length;
  const dates = only
    ? `${n} ${n === 1 ? "turn" : "turns"} chosen from a conversation started ${when(started)}. Saved ${when(savedAt)}.`
    : `Started ${when(started)}. Saved ${when(savedAt)}.`;
  const cost = only
    ? `Reported cost of these turns: ${formatCost(totalCost(entries))}`
    : `Total reported cost: ${formatCost(totalCost(session.entries))}`;

  const inner = [
    heading("Dialog", [dates], opts),
    `<section class="participants"><h2>Participants</h2><ul>${people.join("")}</ul>`,
    `<p class="note">${notes.join(" ")}</p></section>`,
    `<section class="conversation"><h2>Conversation</h2>${turns.join("")}</section>`,
    summaryHtml(costSummary(only ? entries : session.entries, opts.models)),
    `<footer>${cost}, as reported by OpenRouter, before its fee on credit purchases.</footer>`,
  ].join("");
  return page(`Dialog, ${formatDate(started)}${only ? " (selected turns)" : ""}`, inner);
}

// ---------------------------------------------------------------------------
// Copying turns, for pasting into an email

/** What of one turn a copy took: the turn, and the parts of it that were selected. */
export interface CopiedTurn {
  entry: Entry;
  /** The selected part of its text, as HTML and as plain text ("" if none of it). */
  html: string;
  text: string;
  /** The selected part of its thinking, as HTML, when the thinking was open and selected. */
  thinking?: string;
  sources: boolean;
  files: boolean;
  made: boolean;
  /** A failed reply's error message was selected. */
  error?: boolean;
}

// The page's colors and type, written into every element: mail programs drop style sheets.
const INK = "#1e1d1b";
const MUTED = "#6a6c67";
const LINE = "#d3d5cf";
const PANEL = "#f8f8f5";
const ASIDE = "#f2e8cb";
const ASIDE_LINE = "#c2a04a";
const ERROR = "#a3261b";
const FONT_UI = `Optima, 'Optima Nova', Candara, 'Segoe UI', 'Gill Sans', sans-serif`;
const FONT_TEXT = `'Iowan Old Style', 'Palatino Linotype', Palatino, 'Book Antiqua', Georgia, serif`;

/** `a` mixed with `b`, `share` of it `a` (as CSS's color-mix, which mail programs don't know). */
function mix(a: string, b: string, share: number): string {
  const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  if (![a, b].every((c) => /^#[0-9a-f]{6}$/i.test(c))) return a;
  const [x, y] = [rgb(a), rgb(b)];
  return "#" + x.map((v, i) => Math.round(v * share + y[i]! * (1 - share)).toString(16).padStart(2, "0")).join("");
}

// The tags of a reply's text that need more than the mail program's defaults to look as on screen.
const TEXT_STYLES: Record<string, string> = {
  p: "margin: 0 0 0.8em;",
  pre: `background: ${PANEL}; border: 1px solid ${LINE}; padding: 0.6em 0.8em; border-radius: 6px; font-size: 0.85em; white-space: pre-wrap;`,
  code: "font-family: ui-monospace, Menlo, monospace; font-size: 0.88em;",
  table: "border-collapse: collapse;",
  th: `border: 1px solid ${LINE}; padding: 0.25em 0.55em;`,
  td: `border: 1px solid ${LINE}; padding: 0.25em 0.55em;`,
  blockquote: `margin: 0 0 0.8em; padding-left: 0.9em; border-left: 2px solid ${LINE}; color: ${MUTED};`,
  h1: `font-family: ${FONT_UI}; font-size: 1.2em; margin: 1.2em 0 0.4em;`,
  h2: `font-family: ${FONT_UI}; font-size: 1.1em; margin: 1.2em 0 0.4em;`,
  h3: `font-family: ${FONT_UI}; font-size: 1em; margin: 1.2em 0 0.4em;`,
  h4: `font-family: ${FONT_UI}; font-size: 1em; margin: 1.2em 0 0.4em;`,
};

/** A reply's text (sanitized HTML) with those styles written into its tags. */
function styleText(html: string): string {
  return html.replace(/<(p|pre|code|table|th|td|blockquote|h[1-4])(?=[\s>])/g, (_, tag: string) => `<${tag} style="${TEXT_STYLES[tag]}"`);
}

/**
 * The copied turns as HTML that pastes into an email looking as on screen: a table with each
 * turn's time, name, direction and model in the margin and what was selected of it beside.
 * No cost, speed or other particulars, and none of the page's buttons or tick boxes.
 */
export function copiedHtml(turns: CopiedTurn[], settings: Settings): string {
  const small = `font-family: ${FONT_UI}; font-size: 0.85em; color: ${MUTED};`;
  const rows = turns.map((t) => {
    const e = t.entry;
    if (e.speaker === "stage") {
      const tint = e.privateWith ? ` background: ${ASIDE};` : "";
      return `<tr style="${tint}"><td style="width: 8.5em; padding: 0.4em 1.25em 1.2em 0.4em; vertical-align: top; text-align: right; font-family: ${FONT_UI}; font-size: 0.85em; color: ${MUTED};">${formatTime(new Date(e.time))}</td><td style="padding: 0.4em 0.4em 1.2em 1em; vertical-align: top; font-family: ${FONT_UI}; font-style: italic; color: ${MUTED};">${esc(`(${e.text})`)}</td></tr>`;
    }
    const seat = seatColor(e, settings);
    const nameColor = seat ? mix(seat, INK, 0.78) : INK;
    const rule = e.privateWith ? ASIDE_LINE : seat ? mix(seat, "#ffffff", 0.45) : mix(INK, "#ffffff", 0.22);
    const dir = direction(e, settings);
    const model = e.speaker === "human" ? "" : (e.model ?? e.seatModel ?? "");
    const margin = [
      `<div style="font-size: 0.85em; color: ${MUTED};">${formatTime(new Date(e.time))}</div>`,
      `<div style="font-weight: 600; color: ${nameColor};">${esc(e.speakerName)}</div>`,
      dir ? `<div style="font-family: ${FONT_TEXT}; font-style: italic; font-size: 0.9em; color: ${MUTED};">${esc(dir)}</div>` : "",
      // A long model id wraps only after its maker ("anthropic/" above "claude-opus-5.5"), never mid-name.
      model ? `<div style="font-size: 0.8em; color: ${MUTED};">${esc(model).replace(/^([^/]*\/)?(.*)$/, '$1<wbr><span style="white-space: nowrap;">$2</span>')}</div>` : "",
    ].join("");

    const parts: string[] = [];
    if (t.thinking) parts.push(`<div style="${small} margin-bottom: 0.4em;"><div>Thinking</div>${styleText(t.thinking)}</div>`);
    if (t.html) {
      // An aside to the readers: in italics, behind a dotted rule.
      const look = e.aside ? `border-left: 2px dotted ${MUTED}; font-style: italic;` : `border-left: 2px solid ${rule};`;
      parts.push(`<div style="padding-left: 1em; ${look}">${styleText(t.html)}</div>`);
    }
    const files = t.files ? (e.attachments ?? []) : [];
    if (files.length) {
      const items = files.map((a) => {
        const picture = a.kind === "image" && a.data ? `<img src="${esc(a.data)}" alt="${esc(a.name)}" style="display: block; max-width: 320px; max-height: 256px;">` : "";
        return `<div>${picture}${esc(describeAttachment(a))}${a.data ? "" : " (no longer available)"}</div>`;
      });
      parts.push(`<div style="${small} margin-top: 0.5em; padding-left: 1em;">Attached${items.join("")}</div>`);
    }
    const made = t.made ? (e.made ?? []) : [];
    if (made.length) {
      const items = made.map((f) => {
        const gone = f.removed || f.data === undefined;
        const picture =
          f.kind === "svg" && !gone
            ? `<img src="${esc("data:image/svg+xml;charset=utf-8," + encodeURIComponent(f.data!))}" alt="${esc(f.name)}" style="display: block; max-width: 320px; max-height: 256px;">`
            : "";
        return `<div>${picture}${esc(describeMadeFile(f))}${f.removed ? " (removed)" : gone ? " (no longer available)" : ""}</div>`;
      });
      parts.push(`<div style="${small} margin-top: 0.5em; padding-left: 1em;">Files made${items.join("")}</div>`);
    }
    const links = t.sources ? (e.citations ?? []).filter((c) => /^https?:\/\//i.test(c.url)) : [];
    if (links.length) {
      const lis = links.map((c) => `<li><a href="${esc(c.url)}" style="color: inherit;">${esc(c.title || c.url)}</a></li>`).join("");
      parts.push(`<div style="${small} margin-top: 0.5em; padding-left: 1em;">Sources:<ul style="margin: 0.15em 0 0; padding-left: 1.1em;">${lis}</ul></div>`);
    }
    if (t.error && e.error) parts.push(`<div style="${small} color: ${ERROR}; margin-top: 0.5em; padding-left: 1em;">${esc(e.error)}</div>`);

    const tint = e.privateWith ? ` style="background: ${ASIDE};"` : "";
    return (
      `<tr${tint}>` +
      `<td style="width: 8.5em; padding: 0.4em 1.25em 1.2em 0.4em; vertical-align: top; text-align: right; font-family: ${FONT_UI}; line-height: 1.3;">${margin}</td>` +
      `<td style="padding: 0.4em 0.4em 1.2em 0; vertical-align: top; font-family: ${FONT_TEXT}; font-size: 1.0625em; line-height: 1.55;">${parts.join("")}</td>` +
      `</tr>`
    );
  });
  return `<table style="border-collapse: collapse; color: ${INK};">${rows.join("")}</table>`;
}

/** The copied turns as plain text, for places that don't take HTML: a heading line for each turn, then its text. */
export function copiedText(turns: CopiedTurn[], settings: Settings): string {
  return turns
    .map((t) => plainTurn(t.entry, [t.text, t.error && t.entry.error ? `(${t.entry.error})` : ""].filter(Boolean).join("\n\n"), settings, formatTime(new Date(t.entry.time))))
    .join("\n\n");
}

/** One turn as plain text: a heading line (`stamp`, name, direction), its model, then `text`. */
function plainTurn(e: Entry, text: string, settings: Pick<Settings, "seats" | "humanName">, stamp: string): string {
  if (e.speaker === "stage") return `(${stamp} ${e.text})`;
  const model = e.speaker === "human" ? "" : (e.model ?? e.seatModel ?? "");
  const head = [stamp, e.speakerName, direction(e, settings)].filter(Boolean).join(" ");
  return [head, model, text.trim().replace(/\n{3,}/g, "\n\n")].filter(Boolean).join("\n");
}

/**
 * A saved conversation's turns as plain text, as copiedText writes them but with the date on a
 * new day (see turnStamp), for attaching to another conversation: private turns are marked,
 * failed replies kept only if they got some way (marked as cut off), asides to the readers
 * left out, and files attached or made are named but not included.
 */
export function savedConversationText(data: ConversationData): string {
  return data.entries
    .filter((e) => isOnRecord(e) && !e.aside)
    .map((e, i, settled) => {
      const attached = (e.attachments ?? []).map((a) => a.name);
      const made = (e.made ?? []).filter((f) => !f.removed).map((f) => f.name);
      const files = [
        attached.length ? `(attached: ${attached.join(", ")})` : "",
        made.length ? `(made: ${made.join(", ")})` : "",
        isFailed(e) ? cutOffNote(e.speakerName) : "",
      ];
      return plainTurn(e, [e.text, ...files].filter(Boolean).join("\n\n"), data, turnStamp(e, settled[i - 1]));
    })
    .join("\n\n");
}

// ---------------------------------------------------------------------------
// Appearance (a compact version of Dialog's own)

const EXPORT_CSS = `
:root {
  --paper: #edeeea; --panel: #f8f8f5; --ink: #1e1d1b; --muted: #6a6c67; --line: #d3d5cf;
  --aside: #f2e8cb; --aside-line: #c2a04a; --plate: transparent;
  --font-ui: Optima, "Optima Nova", Candara, "Segoe UI", "Gill Sans", sans-serif;
  --font-text: "Iowan Old Style", "Palatino Linotype", Palatino, "Book Antiqua", Georgia, serif;
  color-scheme: light dark;
}
@media (prefers-color-scheme: dark) {
  :root { --paper: #181917; --panel: #20211f; --ink: #e7e5df; --muted: #9c9d97; --line: #363833; --aside: #2d2919; --aside-line: #9c8240; --plate: #f2f1ec; }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--paper); color: var(--ink); font-family: var(--font-text); line-height: 1.62; -webkit-font-smoothing: antialiased; }
main { max-width: 58rem; margin: 0 auto; padding: 2.5rem 1.5rem 4rem; }
h1, h2, .name, .participants li, .time, .direction, .model, .glance, .foot, .files-label, .note, footer, .line { font-family: var(--font-ui); }
.doc-head { display: flex; align-items: center; gap: 1rem; margin-bottom: 2.25rem; }
.doc-head h1 { font-weight: 400; font-size: 2.2rem; margin: 0; line-height: 1.1; }
.doc-head p { margin: 0.2rem 0 0; color: var(--muted); font-family: var(--font-ui); font-size: 0.95rem; }
.medallion { width: 64px; height: 64px; border-radius: 50%; box-shadow: 0 0 0 1px var(--line); background: var(--plate); }
h2 { font-weight: 400; font-size: 1.35rem; margin: 2rem 0 1rem; }
.participants ul { list-style: none; padding: 0; margin: 0; }
.participants li { margin: 0 0 0.6rem; font-size: 0.95rem; }
.participants li .name { font-weight: 600; color: color-mix(in srgb, var(--seat-color, var(--ink)) 78%, var(--ink)); }
.participants summary, .participants .person { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.participants summary { cursor: pointer; }
.participants .gist { margin-left: 0.35em; color: var(--muted); }
.participants details[open] .role-start { display: none; }
.participants .facts { margin: 0.25rem 0 0 1rem; color: var(--muted); }
.participants blockquote { margin: 0.25rem 0 0 1rem; padding-left: 0.8rem; border-left: 2px solid var(--line); font-family: var(--font-text); color: var(--muted); }
.participants blockquote > :first-child { margin-top: 0; } .participants blockquote > :last-child { margin-bottom: 0; }
code { font-family: ui-monospace, Menlo, monospace; font-size: 0.86em; }
.note { color: var(--muted); font-size: 0.82rem; }
.turn {
  display: grid; grid-template-columns: 8.5rem minmax(0, 1fr); column-gap: 1.25rem; margin: 0 0 1.75rem;
  --seat-color: var(--ink); --name-color: color-mix(in srgb, var(--seat-color) 78%, var(--ink));
}
.who { display: flex; flex-direction: column; align-items: flex-end; text-align: right; padding-top: 0.1rem; }
.who .time { font-size: 0.72rem; color: var(--muted); }
.who .name { font-weight: 600; color: var(--name-color); line-height: 1.3; overflow-wrap: anywhere; }
.who .direction { font-family: var(--font-text); font-style: italic; font-size: 0.85rem; color: var(--muted); line-height: 1.3; }
.who .model { font-size: 0.75rem; color: var(--muted); overflow-wrap: anywhere; }
.who .glance { display: flex; flex-direction: column; align-items: flex-end; margin-top: auto; padding-top: 0.3rem; font-size: 0.72rem; line-height: 1.35; color: var(--muted); font-variant-numeric: tabular-nums; }
/* The speech's parts lie in the grid themselves, so that the margin runs only beside the text and the cost and speed sit level with its end. */
.speech { display: contents; }
.speech > * { grid-column: 2; min-width: 0; align-self: start; }
/* A reply's thinking, if it was open on screen when saved: above the text, the margin running down beside both. */
.turn:has(> .speech > .thinking) > .who { grid-row: 1 / span 2; }
.thinking { margin-bottom: 0.4rem; padding-left: 1.2rem; font-size: 0.85rem; color: var(--muted); }
.thinking summary { cursor: pointer; width: fit-content; font-family: var(--font-ui); }
.thinking .thought { margin-top: 0.3rem; line-height: 1.5; overflow-wrap: anywhere; }
.thinking .thought > :first-child { margin-top: 0; } .thinking .thought > :last-child { margin-bottom: 0; }
.thinking .thought p { margin: 0 0 0.6em; }
.thinking .thought pre { overflow-x: auto; }
.body { font-size: 1.0625rem; padding-left: 1.1rem; border-left: 2px solid color-mix(in srgb, var(--seat-color) 45%, transparent); overflow-wrap: anywhere; }
.human .body { border-left-color: color-mix(in srgb, var(--ink) 22%, transparent); }
.body > :first-child { margin-top: 0; } .body > :last-child { margin-bottom: 0; }
.body p { margin: 0 0 0.8em; }
.body h1, .body h2, .body h3, .body h4 { font-family: var(--font-ui); font-weight: 600; line-height: 1.3; margin: 1.2em 0 0.4em; font-size: 1.1rem; }
.body pre, .file pre { overflow-x: auto; background: var(--panel); border: 1px solid var(--line); padding: 0.6rem 0.8rem; border-radius: 6px; font-size: 0.85rem; }
.body table { display: block; width: max-content; max-width: calc((100vw + min(100vw, 58rem)) / 2 - 13.85rem - 2px); overflow-x: auto; overflow-wrap: normal; border-collapse: collapse; }
.body th, .body td { border: 1px solid var(--line); padding: 0.25rem 0.55rem; }
.body blockquote { margin-left: 0; padding-left: 0.9rem; border-left: 2px solid var(--line); color: var(--muted); }
.body a, .sources a { color: inherit; }
.body math[display="block"] { overflow-x: auto; overflow-y: hidden; padding: 0.15em 0; }
.body .math-error { color: #a3261b; }
.stage { margin-bottom: 1.25rem; }
.line { margin: 0; padding-left: 1.1rem; font-style: italic; font-size: 0.95rem; color: var(--muted); line-height: 1.4; }
.line summary { cursor: pointer; width: fit-content; }
.side { margin-top: 0.45rem; font-style: normal; }
.side-label { font-size: 0.72rem; }
.side-text { margin: 0; font-family: var(--font-text); font-size: 0.95rem; color: var(--ink); white-space: pre-wrap; overflow-wrap: anywhere; padding-left: 0.8rem; border-left: 2px solid var(--line); }
.private { background: var(--aside); box-shadow: 0 0 0 0.6rem var(--aside); border-radius: 2px; }
.private .body { border-left-color: var(--aside-line); }
.for-readers .body { font-style: italic; border-left: 2px dotted var(--muted); }
.files { padding-left: 1.2rem; margin-top: 0.5rem; font-size: 0.85rem; color: var(--muted); }
.files-label { margin: 0 0 0.2rem; font-size: 0.72rem; }
.file { margin: 0 0 0.5rem; }
.file img { display: block; max-width: min(100%, 20rem); max-height: 16rem; border-radius: 4px; border: 1px solid var(--line); }
.file figcaption { margin-top: 0.2rem; }
figure.file { margin: 0 0 0.6rem; }
details.file summary { cursor: pointer; }
.gone { color: #a3261b; }
.sources { padding-left: 1.2rem; margin-top: 0.5rem; font-size: 0.85rem; color: var(--muted); }
.sources ul { margin: 0.15rem 0 0; padding-left: 1.1rem; }
.foot { display: flex; gap: 1rem; justify-content: flex-end; font-size: 0.78rem; color: var(--muted); margin-top: 0.35rem; }
.foot.details { display: block; margin-top: 0.45rem; padding: 0.45rem 0.7rem; font-size: 0.82rem; line-height: 1.5; background: var(--panel); border: 1px solid var(--line); border-radius: 6px; }
.foot.details p { margin: 0; }
.foot.failed { justify-content: flex-start; color: #a3261b; overflow-wrap: anywhere; }
.foot.details table.costs { border-collapse: collapse; margin: 0.15rem 0; font-variant-numeric: tabular-nums; }
.foot.details .costs th { font-weight: normal; text-align: left; padding: 0 0.8rem 0 0; }
.foot.details .costs td { padding: 0 0.8rem 0 0; }
.foot.details .costs td.tokens { text-align: right; white-space: nowrap; }
.foot.details .costs td.about { padding-right: 0.3rem; }
.foot.details .costs td.amount { padding-right: 0; white-space: nowrap; }
.foot.details table.speeds { border-collapse: collapse; margin: 0 0 0.15rem 1.5rem; font-variant-numeric: tabular-nums; }
.foot.details .speeds th { font-weight: normal; text-align: left; padding: 0 0.8rem 0 0; }
.foot.details .speeds td { padding: 0 0.3rem 0 0; white-space: nowrap; }
.foot.details .speeds td.value { text-align: right; }
.foot.details .costs tr.total > * { border-top: 1px solid var(--line); }
.cost-summary { margin-left: 9.75rem; font-family: var(--font-ui); font-size: 0.85rem; color: var(--muted); }
.cost-summary summary { cursor: pointer; width: fit-content; }
.cost-summary .scroll { width: max-content; max-width: calc((100vw + min(100vw, 58rem)) / 2 - 12.75rem); overflow-x: auto; margin-top: 0.45rem; }
.cost-summary table { border-collapse: collapse; font-variant-numeric: tabular-nums; color: var(--ink); }
.cost-summary th, .cost-summary td { padding: 0.2rem 0.6rem; border-bottom: 1px solid var(--line); text-align: right; white-space: nowrap; }
.cost-summary tbody th { font-weight: normal; text-align: left; color: var(--muted); padding-left: 0; }
.cost-summary thead th.name { font-weight: 600; color: color-mix(in srgb, var(--seat-color, var(--ink)) 78%, var(--ink)); }
.cost-summary tbody tr:first-child td { white-space: normal; overflow-wrap: anywhere; min-width: 8rem; }
footer { margin-top: 2.5rem; color: var(--muted); font-size: 0.85rem; border-top: 1px solid var(--line); padding-top: 0.8rem; }
@media (max-width: 640px) {
  .turn { grid-template-columns: 1fr; }
  .cost-summary { margin-left: 0; }
  .cost-summary .scroll { max-width: 100%; }
  .body table { max-width: 100%; }
  .who { flex-direction: row; flex-wrap: wrap; align-items: baseline; gap: 0.5rem; text-align: left; }
  .speech > * { grid-column: 1; }
  .who .glance { flex-direction: row; gap: 0.6rem; margin-top: 0; padding-top: 0; }
}
@media print {
  body { background: #fff; }
  .body table { display: table; width: auto; max-width: 100%; overflow-wrap: anywhere; } /* paper can't scroll sideways */
  .private { box-shadow: none; background: none; border-left: 3px solid var(--aside-line); padding-left: 0.5rem; }
  details.file[open] summary, details.file summary { list-style: none; }
}
`.trim();
