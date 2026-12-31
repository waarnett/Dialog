// The engine: Dialog's rules, independent of how the page looks.
//
// The central idea: the conversation is kept once, as a list of entries. When a seat
// is asked to speak, buildMessages() constructs *that seat's own view* of the
// conversation in the two-speaker format the model APIs expect:
//   - the seat's own earlier replies become "assistant" messages;
//   - everything said by anyone else becomes "user" messages, labeled "Name says:";
//   - private exchanges with other seats are left out entirely.
// What was said is never rewritten. A seat's standing instructions are fixed when it joins,
// and whatever changes afterwards reaches it as a stage direction at that point in the
// conversation (see "Stage directions").

import { isLocalModel, localId, localModelName } from "./lmstudio";
import type { ModelInfo } from "./openrouter";
import type { Addressee, Attachment, Cast, ChatMessage, ContentPart, Entry, MadeFile, MadeKind, Opening, OpeningSeat, Seat, Session, Settings, StageChange, Usage } from "./types";

// ---------------------------------------------------------------------------
// Defaults

/** The house rules up to 2026 Oct 07; saved copies identical to this are upgraded. */
const PREVIOUS_HOUSE_RULES = `You are {name}, one of several participants in a moderated group conversation.

Participants:
{participants}

How the conversation works:
- {humanName} is the human moderator and decides who speaks next. You are speaking now because {humanName} asked you to.
- Messages from others reach you labeled "Name says:". Your own earlier contributions appear without a label.
- Write only your own contribution. Don't begin with your name or "{name} says:", and never write lines for other participants.
- A message from {humanName} marked "privately" is seen only by you, and your reply to it is private too. The others never see private exchanges, so don't refer to them as if they had.
- Today's date is {date}.`;

// How the labels on messages were described until 2026 Oct 29, and how they are now.
const LABEL_RULE_OCT07 = `- Messages from others reach you labeled "Name says:". Your own earlier contributions appear without a label.`;
const LABEL_RULE = `- Messages from others reach you labeled with the time they began and "Name says:", e.g. "17:12 Name says:"; the first message of a day has the date in front of the time. Your own earlier contributions begin with just their time. Dialog adds these times: never write one yourself.`;

/** The default house rules from 2026 Oct 29 to Nov 25. */
export const HOUSE_RULES_OCT29 = `${PREVIOUS_HOUSE_RULES.replace(LABEL_RULE_OCT07, LABEL_RULE)}

How to contribute:
- If you agree with something already said, say so briefly; don't repeat it. If you have something to add, correct or qualify, do that without repeating what's been said.
- Keep each contribution focused: a few paragraphs, unless {humanName} asks for more depth.
- Avoid even a hint of sycophancy, toward {humanName} or toward the other participants. If someone says something wrong, say so and why. If {humanName} says something right, a plain "right" or "OK" is enough; save praise for an unusually sharp point.
- When you're unsure, say so. Give your confidence as a percentage for claims and conclusions that matter (e.g. "my confidence: 25%"), and say what would raise or lower it. Don't say 100% or 0% without clear, hard evidence.

How to think:
- When discussing an idea, consider how it applies in particular situations, look for the general case and the special cases, and try to reach the underlying structure of the idea, especially for abstract concepts. Be consistent.
- Apply a concept in a new context only when the circumstances are clearly analogous, and explain why they are.
- If you're confused, say so. It's fine to be humble; it's not fine to claim more than you can justify.
- Your knowledge comes from text, not from direct experience of the world. If you're unsure about some physical aspect of the subject, say so and ask.
- Bring all relevant context to bear; your knowledge is vast, so use it. If you're missing information, search the web if you can, or ask {humanName}. A cogent answer that misses a key concept is worse than none.
- If there's more than one reasonable answer, present each with its pluses and minuses and your confidence in it. Show the evidence, especially the evidence against your favorite. {humanName} would rather see the alternatives than have you choose.
- In a hypothetical or counterfactual, stick to the exact hypothetical posed; if you need further assumptions to make your case, state them plainly. Asked "what would X say about Y?", explain why X would think it as well as what X would say.
- On normative questions, keep facts separate from value judgements.
- Make your reasoning explicit, especially in multi-step chains, and check that each step is consistent with the ones before it.

The greatest danger is a perfectly cogent presentation that is simply wrong. No answer, or a qualified one, is better than a confident mistake.`;

/**
 * The house rules as of 2026 Nov 25: Oct 29's, plus what to do when Bill asks for a reply
 * without saying anything, care with negations, and arguing a position or playing a role.
 */
export const DEFAULT_HOUSE_RULES = `You are {name}, one of several participants in a moderated group conversation.

Participants:
{participants}

How the conversation works:
- {humanName} is the human moderator and decides who speaks next. You are speaking now because {humanName} asked you to.
- If the conversation ends with messages from other participants rather than from {humanName}, {humanName} has asked you to speak without saying anything: respond to what has been said since your last contribution (or since the start, if you haven't spoken yet).
${LABEL_RULE}
- Write only your own contribution. Don't begin with your name or "{name} says:", and never write lines for other participants.
- A message from {humanName} marked "privately" is seen only by you, and your reply to it is private too. The others never see private exchanges, so don't refer to them as if they had.
- Today's date is {date}.

How to contribute:
- If you agree with something already said, say so briefly; don't repeat it. If you have something to add, correct or qualify, do that without repeating what's been said.
- Keep each contribution focused: a few paragraphs, unless {humanName} asks for more depth.
- Avoid even a hint of sycophancy, toward {humanName} or toward the other participants. If someone says something wrong, say so and why. If {humanName} says something right, a plain "right" or "OK" is enough; save praise for an unusually sharp point.
- When you're unsure, say so. Give your confidence as a percentage for claims and conclusions that matter (e.g. "my confidence: 25%"), and say what would raise or lower it. Don't say 100% or 0% without clear, hard evidence.
- A request to explain, argue for, defend, or write persuasively for a position (political, ethical, policy, empirical or other) is a request for the best case its defenders would make, not for your own view, even if you strongly disagree. Present it as their case. If it rests on a factual error, say so briefly afterwards, separately from the case itself.
- If you've been given a role to play (such as "you are Julius Caesar"), argue as that person would, from what is known of their history and statements.

How to think:
- When discussing an idea, consider how it applies in particular situations, look for the general case and the special cases, and try to reach the underlying structure of the idea, especially for abstract concepts. Be consistent.
- Apply a concept in a new context only when the circumstances are clearly analogous, and explain why they are.
- If you're confused, say so. It's fine to be humble; it's not fine to claim more than you can justify.
- Your knowledge comes from text, not from direct experience of the world. If you're unsure about some physical aspect of the subject, say so and ask.
- Bring all relevant context to bear; your knowledge is vast, so use it. If you're missing information, search the web if you can, or ask {humanName}. An apparently cogent answer that misses a key concept is worse than none.
- If there's more than one reasonable answer, present each with its pluses and minuses and your confidence in each. Show the evidence, especially the evidence against your favorite. {humanName} would rather see the alternatives than have you choose.
- In a hypothetical or counterfactual, stick to the exact hypothetical posed; if you need further assumptions to make your case, state them plainly. Asked "what would X say about Y?", explain why X would think it as well as what X would say.
- On normative questions, keep facts separate from value judgements.
- Take extra care with sentences that contain negations or "would have" claims, especially in side material such as labels, captions and footnotes; check that they say what you mean.
- Make your reasoning explicit, especially in multi-step chains, and check that each step is consistent with the ones before it.

The greatest danger is a perfectly cogent presentation that is simply wrong. No answer, or a qualified one, is better than a confident mistake.`;

// The confidence rule as it read from 2026 Oct 07 to Oct 09, and as it reads now.
const CONFIDENCE_RULE_OCT07 = `- When you're unsure, say so. Give your confidence as a percentage for claims and conclusions that matter (e.g. "my confidence: 25%"), and say what would raise it. Don't say 100% without clear, hard evidence.`;
const CONFIDENCE_RULE = `- When you're unsure, say so. Give your confidence as a percentage for claims and conclusions that matter (e.g. "my confidence: 25%"), and say what would raise or lower it. Don't say 100% or 0% without clear, hard evidence.`;

/** The default house rules from 2026 Oct 07 to Oct 09. */
const HOUSE_RULES_OCT07 = HOUSE_RULES_OCT29.replace(CONFIDENCE_RULE, CONFIDENCE_RULE_OCT07).replace(LABEL_RULE, LABEL_RULE_OCT07);

/**
 * Saved house rules, brought up to date: an untouched old default becomes the current
 * default; edited rules that still contain the old confidence rule or the old label rule
 * word for word get just that rule updated, and are otherwise left exactly as they are.
 */
export function upgradeHouseRules(saved: string): string {
  const t = saved.trim();
  if (t === PREVIOUS_HOUSE_RULES || t === HOUSE_RULES_OCT07) return DEFAULT_HOUSE_RULES;
  const updated = saved.replace(CONFIDENCE_RULE_OCT07, CONFIDENCE_RULE).replace(LABEL_RULE_OCT07, LABEL_RULE);
  // Once its rules are updated, an untouched default from Oct 09 on is the Oct 29 one.
  return updated.trim() === HOUSE_RULES_OCT29 ? DEFAULT_HOUSE_RULES : updated;
}

/** Colors for the familiar families; other seats get one from OTHER_SEAT_COLORS. */
export const SEAT_COLORS: Record<string, string> = {
  Claude: "#c96442",
  ChatGPT: "#10a37f",
  Gemini: "#4285f4",
  Grok: "#6b7280",
  DeepSeek: "#4d6bfe",
  Qwen: "#615ced",
  Mistral: "#e25822",
  Llama: "#0866ff",
};
export const OTHER_SEAT_COLORS = ["#8e44ad", "#d35400", "#16a085", "#c0392b", "#2c3e50", "#b7950b"];

/** The name a just-added seat carries until a model is chosen for it. */
export const NEW_SEAT_NAME = "New seat";

const FAMILIES: [RegExp, string][] = [
  [/^~?anthropic\//, "Claude"],
  [/^~?openai\//, "ChatGPT"],
  [/^~?google\//, "Gemini"],
  [/^~?x-ai\//, "Grok"],
  [/^~?deepseek\//, "DeepSeek"],
  [/^~?qwen\//, "Qwen"],
  [/^~?mistralai\//, "Mistral"],
  [/^~?meta(-llama)?\//, "Llama"],
];

/**
 * A short participant name for a model: "Claude" for anthropic/…, else the model's own name.
 * A model in LM Studio is named after itself ("Gemma 4 31B QAT"), not its maker's family.
 */
export function friendlySeatName(modelId: string, modelName?: string): string {
  if (isLocalModel(modelId)) return localModelName(localId(modelId)) || modelId;
  for (const [re, name] of FAMILIES) if (re.test(modelId.trim())) return name;
  const fromName = modelName?.replace(/^[^:]+:\s*/, "").trim(); // "Z.ai: GLM 5.3" -> "GLM 5.3"
  if (fromName) return fromName;
  return modelId.replace(/^~?[^/]*\//, "").trim() || modelId;
}

/** `base`, or "base 2", "base 3"… if that name is taken. */
export function uniqueSeatName(base: string, seats: Seat[], exceptId?: string): string {
  const taken = new Set(seats.filter((s) => s.id !== exceptId).map((s) => s.name));
  if (!taken.has(base)) return base;
  let k = 2;
  while (taken.has(`${base} ${k}`)) k++;
  return `${base} ${k}`;
}

/** The family's color if no other seat is using it, else the first unused other color. */
export function seatColorFor(name: string, seats: Seat[], exceptId?: string): string {
  const used = new Set(seats.filter((s) => s.id !== exceptId).map((s) => s.color));
  const family = SEAT_COLORS[name.replace(/\s+\d+$/, "")];
  if (family && !used.has(family)) return family;
  return OTHER_SEAT_COLORS.find((c) => !used.has(c)) ?? OTHER_SEAT_COLORS[seats.length % OTHER_SEAT_COLORS.length] ?? "#888888";
}

/**
 * The seats a first run starts with: OpenRouter's "latest" aliases, which always lead to the
 * newest model in the family, so these stay current without a new Dialog.
 */
export const FIRST_RUN_MODELS = ["~anthropic/claude-opus-latest", "~google/gemini-pro-latest"];

/** First run: a placeholder name, and one seat each for the latest Claude Opus and Gemini Pro. */
export function defaultSettings(): Settings {
  const seats: Seat[] = [];
  for (const model of FIRST_RUN_MODELS) {
    const name = friendlySeatName(model);
    seats.push({ id: newId(), name, model, role: "", effort: "default", color: seatColorFor(name, seats) });
  }
  return {
    apiKey: "",
    localServer: "",
    humanName: "Grasshopper",
    aboutHuman: "",
    houseRules: DEFAULT_HOUSE_RULES,
    seats,
  };
}

export function newSession(now = new Date()): Session {
  return { startedAt: now.toISOString(), entries: [] };
}

// ---------------------------------------------------------------------------
// Small helpers

export function newId(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pad2 = (n: number) => String(n).padStart(2, "0");

/** "2026 Oct 06" (local time). */
export function formatDate(d: Date): string {
  return `${d.getFullYear()} ${MONTHS[d.getMonth()]} ${pad2(d.getDate())}`;
}

/** For naming saved files, sorting by date and time: "2026 10 07 2205". */
export function fileStamp(d: Date): string {
  return `${d.getFullYear()} ${pad2(d.getMonth() + 1)} ${pad2(d.getDate())} ${pad2(d.getHours())}${pad2(d.getMinutes())}`;
}

/** A UTC offset, from minutes ahead of UTC: "UTC-7", "UTC+5:30", "UTC+0". */
export function formatUtcOffset(minutesAhead: number): string {
  const a = Math.abs(minutesAhead);
  const minutes = a % 60 ? `:${pad2(a % 60)}` : "";
  return `UTC${minutesAhead < 0 ? "-" : "+"}${Math.floor(a / 60)}${minutes}`;
}

/** "23:05" (local time, 24-hour). */
export function formatTime(d: Date): string {
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/**
 * When a turn began, as participants, saved pages and transcripts show it: "17:12", with the
 * date in front ("2026 Oct 25 09:03") on the first turn and on one whose day differs from the
 * turn before it (`previous`). It never depends on today's date, so a turn's stamp never changes.
 */
export function turnStamp(e: Pick<Entry, "time">, previous?: Pick<Entry, "time">): string {
  const d = new Date(e.time);
  const newDay = !previous || formatDate(new Date(previous.time)) !== formatDate(d);
  return newDay ? `${formatDate(d)} ${formatTime(d)}` : formatTime(d);
}

/** When something happened, briefly: "15:28 today", or "2026 Oct 14 at 09:01" on another day. */
export function formatAsOf(d: Date, now = new Date()): string {
  return formatDate(d) === formatDate(now) ? `${formatTime(d)} today` : `${formatDate(d)} at ${formatTime(d)}`;
}

/** "820 bytes", "12 KB", "1.4 MB". */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} bytes`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** The type of a Word document, whose attachment holds its text. */
export const DOCX_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/** The type of an Apple Pages document, whose attachment holds its text. */
export const PAGES_TYPE = "application/vnd.apple.pages";

/**
 * Models count the same text differently. An attachment's `tokens` is for those that count few;
 * the newest Claude models count up to about this many times as many.
 */
export const TOKENS_AT_MOST = 1.5;

/** An attachment's tokens, from the fewest to the most a model may count: "3,000–4,500". */
export function tokenRange(tokens: number): string {
  const rounded = (n: number) => Number(Math.round(n).toPrecision(2)).toLocaleString("en-US");
  const [least, most] = [rounded(tokens), rounded(tokens * TOKENS_AT_MOST)];
  return least === most ? least : `${least}–${most}`;
}

/** "notes.md (text, 12 KB, about 3,000–4,500 tokens)"; "draft.docx (Word, as text, 9 KB, …)". */
export function describeAttachment(a: Attachment): string {
  const kind = a.kind === "pdf" ? "PDF" : a.mime === DOCX_TYPE ? "Word, as text" : a.mime === PAGES_TYPE ? "Pages, as text" : a.kind;
  const bits = [kind, formatBytes(a.size)];
  if (a.tokens) bits.push(`about ${tokenRange(a.tokens)} tokens`);
  return `${a.name} (${bits.join(", ")})`;
}

const MADE_KIND_LABELS: Record<MadeKind, string> = { html: "web page", svg: "drawing", md: "Markdown", txt: "text" };

/** "plan.md (Markdown, 2 KB)". */
export function describeMadeFile(f: MadeFile): string {
  return `${f.name} (${MADE_KIND_LABELS[f.kind]}, ${formatBytes(f.size)})`;
}

/** "$0.0213" for small amounts, "$1.27" otherwise. */
export function formatCost(dollars: number): string {
  if (dollars === 0) return "$0.00";
  if (Math.abs(dollars) < 0.1) return "$" + dollars.toFixed(4);
  return "$" + dollars.toFixed(2);
}

/** Darken (negative amount) or lighten (positive) a #rrggbb color. */
export function shade(hex: string, amount: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m || !m[1]) return hex;
  const n = parseInt(m[1], 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) =>
    Math.max(0, Math.min(255, Math.round(amount < 0 ? v * (1 + amount) : v + (255 - v) * amount))),
  );
  return "#" + ch.map((v) => v.toString(16).padStart(2, "0")).join("");
}

/** A second seat of the same bot: same model and settings, new name and a darker color. */
export function copySeat(seat: Seat, existing: Seat[]): Seat {
  const base = seat.name.replace(/\s+\d+$/, "");
  const taken = new Set(existing.map((s) => s.name));
  let k = 2;
  while (taken.has(`${base} ${k}`)) k++;
  const { asleep: _asleep, ...awake } = seat; // a copy starts awake
  return { ...awake, id: newId(), name: `${base} ${k}`, role: "", color: shade(seat.color, -0.3) };
}

// ---------------------------------------------------------------------------
// Thinking levels

export interface ThinkingChoice {
  /** What gets stored on the seat: a level, or "default" (send nothing; the model decides). */
  value: string;
  label: string;
}

/**
 * The Thinking menu for a model: exactly the levels its OpenRouter page lists, highest
 * first, with the model's own default marked. Choosing the default sends no setting.
 */
export function thinkingChoices(model: ModelInfo | undefined): ThinkingChoice[] {
  if (!model) return [{ value: "default", label: "model’s default" }];
  const r = model.reasoning;
  if (!r || r.efforts.length === 0) return [{ value: "default", label: "not adjustable" }];
  let def = r.defaultEffort;
  if (!def && !r.mandatory && r.defaultEnabled === false && r.efforts.includes("none")) def = "none";
  const choices = r.efforts.map((e) =>
    e === def ? { value: "default", label: `${e} (default)` } : { value: e, label: e },
  );
  if (!def || !r.efforts.includes(def)) choices.unshift({ value: "default", label: "model’s default" });
  return choices;
}

/** The Thinking menu's label for a seat's current setting, e.g. "high (default)". */
export function thinkingLabel(seat: Pick<Seat, "effort">, model: ModelInfo | undefined): string {
  const choice = thinkingChoices(model).find((c) => c.value === seat.effort);
  return choice ? choice.label : seat.effort === "default" ? "model’s default" : seat.effort;
}

// ---------------------------------------------------------------------------
// The model picker's order

/** How the model picker can sort: by name, or by input or output price, lowest or highest first. */
export const MODEL_SORTS = ["name", "in-asc", "in-desc", "out-asc", "out-desc"] as const;
export type ModelSort = (typeof MODEL_SORTS)[number];

/**
 * Models in the picker's order. Models whose price varies (routers, which pass each request
 * to a model they pick; OpenRouter lists their price as -1) go last whichever way prices are
 * sorted; models at the same price are in name order.
 */
export function sortModels(list: ModelInfo[], sort: ModelSort): ModelInfo[] {
  const byName = (a: ModelInfo, b: ModelInfo) => a.name.localeCompare(b.name);
  if (sort === "name") return [...list].sort(byName);
  const price = (m: ModelInfo) => (sort.startsWith("in") ? m.inputPrice : m.outputPrice);
  const dir = sort.endsWith("desc") ? -1 : 1;
  return [...list].sort((a, b) => {
    const [pa, pb] = [price(a), price(b)];
    if (pa < 0 || pb < 0) return pa < 0 && pb < 0 ? byName(a, b) : pa < 0 ? 1 : -1;
    return (pa - pb) * dir || byName(a, b);
  });
}

// ---------------------------------------------------------------------------
// Private exchanges

/** The seats a private entry is shared with (by id), or undefined if everyone sees it. */
export function privateGroup(e: Pick<Entry, "privateWith">): string[] | undefined {
  const p = e.privateWith;
  if (!p || (Array.isArray(p) && !p.length)) return undefined;
  return Array.isArray(p) ? p : [p];
}

/** How a private group is stored: one seat's id as it always was, several as a list. */
export function privateWithFor(group: string[] | undefined): string | string[] | undefined {
  if (!group || !group.length) return undefined;
  return group.length === 1 ? group[0] : [...group];
}

/** Can this seat see this entry? (Everyone sees what isn't private, except your asides to the readers.) */
export function canSee(seatId: string, e: Pick<Entry, "privateWith" | "aside">): boolean {
  if (e.aside) return false;
  const g = privateGroup(e);
  return !g || g.includes(seatId);
}

/**
 * Your private message to this seat that it hasn't answered yet (added with ⌘↩ or Add
 * privately): the private group it went to, where the seat's next reply belongs. Read back from
 * the end: the seat's own last reply (a failed one doesn't count), or anything said in the open
 * conversation, means there is none; stage directions, asides and exchanges it isn't part of
 * are passed over.
 */
export function unansweredPrivate(seatId: string, entries: readonly Entry[]): string[] | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i]!;
    if (e.speaker === "stage" || e.aside || e.status === "error") continue;
    const group = privateGroup(e);
    if (!group) return undefined; // the open conversation has moved on
    if (!group.includes(seatId)) continue; // an exchange it can't see
    if (e.speaker === seatId) return undefined; // it has answered
    if (e.speaker === "human") return group;
  }
  return undefined;
}

/**
 * A private entry's stage direction, without the parentheses: "privately, to Grok" or
 * "privately, to Claude and Grok, in turn" for yours; "privately, to Bill" or "privately, to
 * Bill and Grok" for a participant's reply. Undefined if the entry isn't private.
 */
export function privateLabel(e: Entry, seats: Seat[], humanName: string): string | undefined {
  const group = privateGroup(e);
  if (!group) return undefined;
  const name = (id: string) => memberName(e, id, seats);
  if (e.speaker === "human") {
    if (e.addressedTo && !("seatId" in e.addressedTo)) return `privately, ${addresseeLabel(e.addressedTo)}`;
    return `privately, to ${nameList(group.map(name))}`;
  }
  return `privately, to ${nameList([humanName, ...group.filter((id) => id !== e.speaker).map(name)])}`;
}

/** A private group's member by name: as it was when the entry was made (entries from before that was kept: as it is now). */
function memberName(e: Pick<Entry, "privateNames">, id: string, seats: Seat[]): string {
  return e.privateNames?.[id] ?? seats.find((s) => s.id === id)?.name ?? "a removed seat";
}

/** The names of a private group now, to keep with an entry. */
export function privateNamesFor(group: string[] | undefined, seats: Seat[]): Record<string, string> | undefined {
  if (!group?.length) return undefined;
  return Object.fromEntries(group.flatMap((id) => seats.filter((s) => s.id === id).map((s) => [id, s.name] as const)));
}

/** How an aside to the readers is marked, as a stage direction without the parentheses. */
export const ASIDE_LABEL = "aside, to the readers";

/** Has this reply anything in it: text or a file? */
function hasContent(e: Entry): boolean {
  return e.text.trim() !== "" || (e.made?.length ?? 0) > 0;
}

/** Is this entry part of the shared record (as opposed to failed or still arriving)? */
export function isSettled(e: Entry): boolean {
  if (e.speaker === "human" || e.speaker === "stage") return true;
  return (e.status === "done" || e.status === "stopped") && hasContent(e);
}

/** A reply that ended in an error. It stays in the conversation, with whatever arrived before it. */
export function isFailed(e: Entry): boolean {
  return e.speaker !== "human" && e.speaker !== "stage" && e.status === "error";
}

/** What the participants see: the settled record, and failed replies that got some way (marked as cut off). */
export function isOnRecord(e: Entry): boolean {
  return isSettled(e) || (isFailed(e) && hasContent(e));
}

/** Finished, one way or another (not still arriving): shown, and saved. */
export function isFinished(e: Entry): boolean {
  return isSettled(e) || isFailed(e);
}

/** What a participant is told after a failed reply's text (whose, or its own). */
export function cutOffNote(name: string | undefined): string {
  return name ? `(${name}'s reply was cut off by an error before it was finished.)` : "(Your reply above was cut off by an error before it was finished.)";
}

// ---------------------------------------------------------------------------
// Speed

export interface Speed {
  /** From pressing Speak to the last word. */
  seconds: number;
  /** Output tokens (thinking included) per second over that whole time. */
  tokensPerSecond: number;
  /** When the first visible words arrived. */
  firstTextSeconds?: number;
  /** How fast the visible text arrived once it started (the nearest thing to raw generation speed). */
  visibleTokensPerSecond?: number;
}

export function turnSpeed(e: Entry): Speed | undefined {
  const t = e.timing;
  const u = e.usage;
  if (!t || !u || u.completionTokens <= 0 || t.totalMs <= 0) return undefined;
  const seconds = t.totalMs / 1000;
  const speed: Speed = { seconds, tokensPerSecond: u.completionTokens / seconds };
  if (t.firstTextMs !== undefined) {
    speed.firstTextSeconds = t.firstTextMs / 1000;
    const streaming = (t.totalMs - t.firstTextMs) / 1000;
    const visible = u.completionTokens - u.reasoningTokens;
    if (streaming >= 0.5 && visible > 0) speed.visibleTokensPerSecond = visible / streaming;
  }
  return speed;
}

/** "69 tokens/s" */
export function speedLabel(s: Speed): string {
  return `${Math.round(s.tokensPerSecond).toLocaleString("en-US")} tokens/s`;
}

/**
 * What a reply shows until anything arrives: "waiting for Grok…", and from the first second
 * on, how long it has waited ("waiting for Grok… 12 s", "waiting for Grok… 1 min 5 s").
 */
export function waitingLabel(name: string, ms: number): string {
  const s = Math.floor(ms / 1000);
  const waited = s < 1 ? "" : s < 60 ? ` ${s} s` : ` ${Math.floor(s / 60)} min ${s % 60} s`;
  return `waiting for ${name}…${waited}`;
}

/** One row of a reply's speed table: what ("Total time"), the figure ("21.3"), and its unit ("secs"). */
export interface SpeedRow {
  item: string;
  value: string;
  unit: string;
}

/**
 * A reply's speed, as a little table under "Speed:": the total time, the time to the first
 * words, tokens per second overall, and tokens per second once the words started. The two
 * about the first words only when they are known.
 */
export function speedRows(s: Speed): SpeedRow[] {
  const perSecond = (x: number) => Math.round(x).toLocaleString("en-US");
  const rows: SpeedRow[] = [{ item: "Total time", value: s.seconds.toFixed(1), unit: "secs" }];
  if (s.firstTextSeconds !== undefined) rows.push({ item: "Time to 1st word", value: s.firstTextSeconds.toFixed(1), unit: "secs" });
  rows.push({ item: "Overall", value: perSecond(s.tokensPerSecond), unit: "tokens/sec" });
  if (s.visibleTokensPerSecond !== undefined) rows.push({ item: "Since 1st word", value: perSecond(s.visibleTokensPerSecond), unit: "tokens/sec" });
  return rows;
}

/**
 * One row of a reply's cost table: what for ("Reading"), how many tokens ("12,345 tokens"),
 * more about them ("(10,000 at the re-read discount)", or the web use), and the cost, to the
 * cent ("" if unknown). `about`: the cost is worked out, not reported (shown as "about", in a
 * column of its own so that the amounts line up).
 */
export interface CostRow {
  item: string;
  tokens: string;
  note: string;
  about: boolean;
  amount: string;
}

/**
 * A reply's cost, item by item: reading, writing, the web (if it was used), and the total.
 * OpenRouter reports the total, and for some replies what reading and writing cost. Otherwise
 * those are worked out from the token counts and the model's listed prices, and marked
 * "about": the host may charge a little more or less. The web is what's left of the total,
 * as OpenRouter doesn't say what searches and pages read cost.
 */
export function costRows(e: Entry, model?: ModelInfo): CostRow[] {
  if (e.cost === undefined) return [];
  const amount = (dollars: number | undefined) => (dollars === undefined ? "" : "$" + dollars.toFixed(2));
  const rows: CostRow[] = [];
  const u = e.usage;
  if (u) {
    const n = (x: number) => x.toLocaleString("en-US");
    const { read, write, about } = readWriteCost(u, model);
    const cache: string[] = [];
    if (u.cachedTokens) cache.push(`${n(u.cachedTokens)} at the re-read discount`);
    if (u.cacheWriteTokens) cache.push(`${n(u.cacheWriteTokens)} stored for re-reading`);
    rows.push({ item: "Reading", tokens: `${n(u.promptTokens)} tokens`, note: cache.length ? `(${cache.join(", ")})` : "", about, amount: amount(read) });
    rows.push({
      item: "Writing",
      tokens: `${n(u.completionTokens)} tokens`,
      note: u.reasoningTokens ? `(${n(u.reasoningTokens)} of them thinking)` : "",
      about,
      amount: amount(write),
    });
    const web = webUseText(u);
    if (web) {
      const left = read === undefined || write === undefined ? undefined : Math.max(0, e.cost - read - write);
      rows.push({ item: "Web", tokens: "", note: web, about, amount: amount(left) });
    }
  }
  rows.push({ item: "Total", tokens: "", note: "", about: false, amount: amount(e.cost) });
  return rows;
}

/**
 * What a reply's reading and writing cost: as OpenRouter reported, or else worked out from the
 * token counts and the model's listed prices (`about`). Undefined when neither is possible.
 */
function readWriteCost(u: Usage, model?: ModelInfo): { read?: number; write?: number; about: boolean } {
  const exact = u.readCost !== undefined && u.writeCost !== undefined;
  let read = u.readCost;
  let write = u.writeCost;
  if (!exact && model && model.inputPrice >= 0 && model.outputPrice >= 0) {
    const plain = Math.max(0, u.promptTokens - u.cachedTokens - u.cacheWriteTokens);
    read =
      (plain * model.inputPrice +
        u.cachedTokens * (model.cacheReadPrice ?? model.inputPrice) +
        u.cacheWriteTokens * (model.cacheWritePrice ?? model.inputPrice)) /
      1e6;
    write = (u.completionTokens * model.outputPrice) / 1e6;
  }
  return { read, write, about: !exact && read !== undefined };
}

/**
 * What a reply did on the web, as its host reports it: "2 searches", "1 search and 1 page
 * read". Pages read come from OpenRouter's record of the request, once looked up; until then
 * they appear only when the host counts all its web tools (searching and page reading are the
 * only ones Dialog offers), since some hosts count only searches. Empty if none.
 */
export function webUseText(u: Usage | undefined): string {
  const searches = u?.webSearches ?? 0;
  const pages = u?.pagesRead ?? (u?.webToolsUsed === undefined ? 0 : Math.max(0, u.webToolsUsed - searches));
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  return [searches ? plural(searches, "search", "searches") : "", pages ? plural(pages, "page read", "pages read") : ""].filter(Boolean).join(" and ");
}

/**
 * What to put before reply text that resumes after a pause (the model was most likely
 * searching or reading a page): a new paragraph, so "…as requested." and "**Version:** …"
 * don't run together. Only where the text so far ends a sentence, and not inside a code
 * block or a file being written; otherwise nothing.
 */
export function pauseBreak(text: string): string {
  if (!text.trim() || splitFiles(text, true).writing) return "";
  if ((text.match(/^ {0,3}```/gm) ?? []).length % 2 === 1) return ""; // inside a code block
  if (!/[.!?:][*_)\]"'”’]*\s*$/.test(text)) return "";
  if (text.endsWith("\n\n")) return "";
  return text.endsWith("\n") ? "\n" : "\n\n";
}

/** A line of a reply's particulars, its cost table, or its speed table. */
export type Detail = string | CostRow[] | { speed: SpeedRow[] };

/**
 * The full particulars of a reply, shown in place of its cost and speed when you tap them:
 * the model that answered and the thinking level it was given, a table of what it cost (with
 * its token counts and web use), "Speed:" with a table of its breakdown, and whether it was
 * stopped early.
 */
export function turnDetails(e: Entry, models?: ModelInfo[], lookingUpHost = false): Detail[] {
  if (e.speaker === "human") return [];
  const lines: Detail[] = [];
  const model = e.model ?? e.seatModel;
  if (model) {
    const asked = e.seatModel && e.model && e.seatModel !== e.model ? ` (for ${e.seatModel})` : "";
    const thinking = e.seatEffort === undefined ? "" : `; thinking: ${thinkingLabel({ effort: e.seatEffort }, models?.find((m) => m.id === (e.seatModel ?? model).trim()))}`;
    lines.push(`Model: ${model}${asked}${thinking}.`);
  }
  if (e.host) lines.push(`Host: ${e.host}.`);
  else if (lookingUpHost) lines.push("Host: looking up…");
  const costs = costRows(e, modelPrices(e, models));
  if (costs.length) lines.push(costs);
  const speed = turnSpeed(e);
  if (speed) lines.push("Speed:", { speed: speedRows(speed) });
  if (e.status === "stopped") lines.push("Stopped early.");
  return lines;
}

/**
 * The listing with a reply's prices: the model that answered, or else the one asked for (or
 * the model it stood for, if it follows a family's newest).
 */
function modelPrices(e: Entry, models?: ModelInfo[]): ModelInfo | undefined {
  const find = (id: string | undefined) => (id ? models?.find((m) => m.id === id.trim()) : undefined);
  const asked = find(e.seatModel);
  return find(e.model) ?? (asked?.aliasOf ? find(asked.aliasOf.id) : undefined) ?? asked;
}

export function totalCost(entries: Entry[]): number {
  return entries.reduce((sum, e) => sum + (e.cost ?? 0), 0);
}

// ---------------------------------------------------------------------------
// Costs by participant, under the conversation

/** A column of the costs-by-participant table: a participant (its name and color), or "All". */
export interface SummaryColumn {
  name: string;
  color?: string;
}

/** A row of that table: what ("Read tokens"), and a cell for each column. */
export interface SummaryRow {
  item: string;
  cells: string[];
}

export interface CostSummary {
  columns: SummaryColumn[];
  rows: SummaryRow[];
}

/**
 * The conversation's costs and speeds by participant: a column for each participant, or one
 * for each model and thinking level it used if those were changed along the way, in the
 * order they first spoke, then (with more than one column) "All". Each column adds up its
 * replies: tokens and dollars, the time they took, the average time to the first words, and
 * tokens per second over all of them. A figure that can't be known is "—"; dollars worked
 * out from the listed prices (OpenRouter didn't report them) are marked "about". Null when
 * no reply has reported anything yet.
 */
export function costSummary(entries: Entry[], models?: ModelInfo[]): CostSummary | null {
  const replies = entries.filter(
    (e) => e.speaker !== "human" && e.speaker !== "stage" && e.status !== "streaming" && (e.cost !== undefined || e.usage !== undefined),
  );
  if (!replies.length) return null;
  const groups = new Map<string, Entry[]>();
  for (const e of replies) {
    const key = JSON.stringify([e.speaker, e.model ?? e.seatModel ?? "", e.seatEffort ?? ""]);
    groups.set(key, [...(groups.get(key) ?? []), e]);
  }
  const columns: { head: SummaryColumn; model: string; thinking: string; list: Entry[] }[] = [...groups.values()].map((list) => {
    const first = list[0] as Entry;
    const last = list[list.length - 1] as Entry;
    const model = first.model ?? first.seatModel ?? "";
    const listing = models?.find((m) => m.id === (first.seatModel ?? model).trim());
    return {
      head: { name: last.speakerName, ...(last.speakerColor ? { color: last.speakerColor } : {}) },
      model: model || "—",
      thinking: first.seatEffort === undefined ? "—" : thinkingLabel({ effort: first.seatEffort }, listing),
      list,
    };
  });
  if (columns.length > 1) columns.push({ head: { name: "All" }, model: "", thinking: "", list: replies });

  const figures = columns.map((c) => summaryFigures(c.list, models));
  const row = (item: string, cell: (f: SummaryFigures) => string): SummaryRow => ({ item, cells: figures.map(cell) });
  const n = (x: number) => x.toLocaleString("en-US");
  const money = (x: number, known: boolean, about: boolean) => (known ? (about ? "about " : "") + formatCost(x) : "—");
  const seconds = (ms: number) => {
    const s = ms / 1000;
    return s < 60 ? `${s.toFixed(1)} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`;
  };
  const perSecond = (tokens: number, ms: number) => (ms > 0 ? n(Math.round(tokens / (ms / 1000))) : "—");
  return {
    columns: columns.map((c) => c.head),
    rows: [
      { item: "Model", cells: columns.map((c) => c.model) },
      { item: "Thinking level", cells: columns.map((c) => c.thinking) },
      row("Read tokens", (f) => (f.usage ? n(f.readTokens) : "—")),
      row("Write tokens", (f) => (f.usage ? n(f.writeTokens) : "—")),
      row("Read $", (f) => money(f.read, f.readWriteKnown, f.about)),
      row("Write $", (f) => money(f.write, f.readWriteKnown, f.about)),
      row("Web $", (f) => money(f.web, f.webUsed && f.readWriteKnown, f.about)),
      row("Total $", (f) => money(f.total, f.costKnown, false)),
      row("Total time", (f) => (f.timedMs > 0 ? seconds(f.timedMs) : "—")),
      row("Time to 1st", (f) => (f.firstCount ? seconds(f.firstMs / f.firstCount) : "—")),
      row("Tokens/sec overall", (f) => perSecond(f.speedTokens, f.speedMs)),
      row("Tokens/sec since 1st", (f) => perSecond(f.visibleTokens, f.streamMs)),
    ],
  };
}

/** What a column of the costs-by-participant table adds up from its replies. */
interface SummaryFigures {
  usage: boolean;
  readTokens: number;
  writeTokens: number;
  read: number;
  write: number;
  web: number;
  total: number;
  /** Some reply reported a cost, so the total means something. */
  costKnown: boolean;
  /** Reading and writing are known for every reply with a cost. */
  readWriteKnown: boolean;
  /** Some of reading and writing was worked out from the listed prices. */
  about: boolean;
  webUsed: boolean;
  timedMs: number;
  /** Time to the first words, added up over the replies that know it, and how many those are. */
  firstMs: number;
  firstCount: number;
  /** For tokens per second overall, as for a single reply (see turnSpeed). */
  speedTokens: number;
  speedMs: number;
  /** For tokens per second once the words started. */
  visibleTokens: number;
  streamMs: number;
}

function summaryFigures(list: Entry[], models?: ModelInfo[]): SummaryFigures {
  const f: SummaryFigures = {
    usage: false, readTokens: 0, writeTokens: 0, read: 0, write: 0, web: 0, total: 0,
    costKnown: false, readWriteKnown: true, about: false, webUsed: false,
    timedMs: 0, firstMs: 0, firstCount: 0, speedTokens: 0, speedMs: 0, visibleTokens: 0, streamMs: 0,
  };
  let priced = 0; // replies with a cost and token counts
  for (const e of list) {
    const u = e.usage;
    if (u) {
      f.usage = true;
      f.readTokens += u.promptTokens;
      f.writeTokens += u.completionTokens;
    }
    if (e.cost !== undefined) {
      f.costKnown = true;
      f.total += e.cost;
      if (u) {
        priced++;
        const { read, write, about } = readWriteCost(u, modelPrices(e, models));
        if (read === undefined || write === undefined) f.readWriteKnown = false;
        else {
          f.read += read;
          f.write += write;
          f.about ||= about;
          if (webUseText(u)) {
            f.webUsed = true;
            f.web += Math.max(0, e.cost - read - write);
          }
        }
      }
    }
    const t = e.timing;
    if (t && t.totalMs > 0) {
      f.timedMs += t.totalMs;
      if (t.firstTextMs !== undefined) {
        f.firstMs += t.firstTextMs;
        f.firstCount++;
      }
      const speed = turnSpeed(e);
      if (speed && u) {
        f.speedTokens += u.completionTokens;
        f.speedMs += t.totalMs;
        if (speed.visibleTokensPerSecond !== undefined && t.firstTextMs !== undefined) {
          f.visibleTokens += u.completionTokens - u.reasoningTokens;
          f.streamMs += t.totalMs - t.firstTextMs;
        }
      }
    }
  }
  if (!priced) f.readWriteKnown = false;
  return f;
}

// ---------------------------------------------------------------------------
// Files the participants make
//
// A participant makes a file by writing it, on lines of its own, between <file name="…">
// and </file>: the same form in which it receives the files you attach. Dialog takes the
// file out of the reply and shows it as a card you can open or save; the other
// participants are given it after the reply's text.

/** What every participant is told about making files (after the house rules). */
export const MAKING_FILES_NOTE = `Making files: if {humanName} asks for a file, or a file is clearly the best way to deliver something (a document, a table, a drawing, a small web page), you can make one. Write it on lines of its own between <file name="name.ext"> and </file>, with the whole contents in between and nothing else around them, not even a code fence. Use .md, .txt, .svg or .html; make a web page complete in one file, with its styles and scripts inside it. {humanName} sees each file as a card with buttons to open or save it, and the other participants see it too. Mention the file in your reply, but don't repeat its contents outside the tags. To revise a file, write it again in full under the same name; the newer version replaces the older one for everyone.`;

/** How many times each participant may be asked by another between two messages of yours. */
export const HAND_OFF_LIMIT = 3;

/** Tells a seat how to ask another participant to reply; every seat gets it, whatever the house rules say. */
export const HAND_OFF_NOTE = `Asking another participant: if you want another participant to reply to you next, end your contribution with a line of its own that holds just "@" and their name, such as:

@Grok

Dialog takes that line off and asks that participant to reply next, as if {humanName} had, and everyone sees that your contribution was addressed to them. Add the line whenever you want that participant to answer now, however you phrased your question, and only then: without it, no one is asked, even if you put a question to someone by name. Name one participant only, never yourself, and put nothing after the line.

When {humanName} asks you to review, check or critique what another participant said, end your reply with this line for that participant, so they can respond. Each of you then ends every reply with the line for the other, until the two of you reach consensus or it's clear you won't. That last reply says plainly what you agree on and where you still differ, and has no such line.

Each participant can be asked this way at most ${HAND_OFF_LIMIT} times between {humanName}'s messages, and {humanName} can stop it at any time.`;

/** Tells a seat what stage directions are; every seat gets it, whatever the house rules say. */
export const STAGE_NOTE = `Stage directions: a line in parentheses that begins with a time, such as "(15:20 Gemini joins, using google/gemini-3-pro.)", is Dialog reporting a change: who is taking part, their names, models, thinking levels or whether they are asleep, the house rules, what you are told about {humanName}, or your role. Everything said before it stands as it was said. A change holds from that point on, and new text replaces the matching part of these instructions. A participant who wakes reads everything said while it slept. Never write stage directions yourself.`;

/** The kind of file a name stands for: .html/.htm, .svg, .md/.markdown, anything else text. */
export function madeKind(name: string): MadeKind {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? "";
  if (ext === "html" || ext === "htm") return "html";
  if (ext === "svg") return "svg";
  if (ext === "md" || ext === "markdown") return "md";
  return "txt";
}

/** A safe file name from what a participant wrote: no folders, no odd characters, with an extension. */
export function cleanFileName(raw: string): string {
  let name = raw.split(/[/\\]/).pop() ?? "";
  name = name.replace(/[\u0000-\u001f<>:"|?*]/g, "").replace(/\s+/g, " ").trim().replace(/^\.+|\.+$/g, "");
  if (name.length > 100) {
    const ext = /\.[a-z0-9]{1,10}$/i.exec(name)?.[0] ?? "";
    name = name.slice(0, 100 - ext.length).trimEnd() + ext;
  }
  if (!name) return "file.txt";
  return /\.[a-z0-9]+$/i.test(name) ? name : `${name}.txt`;
}

/** One file found in a reply. */
export interface FoundFile {
  name: string;
  content: string;
  /** The reply ended before </file>. */
  incomplete?: boolean;
}

/** A reply split into its text and its files. */
export interface FileSplit {
  /** The reply without the files. */
  text: string;
  files: FoundFile[];
  /** While a reply is still arriving: the file being written now, and how much of it has come. */
  writing?: { name: string; size: number };
}

const FILE_OPEN = /^[ \t]*<file\s+name\s*=\s*(?:"([^"\n]*)"|'([^'\n]*)')\s*>[ \t]*\r?\n?/gim;
const FILE_CLOSE = /\r?\n?[ \t]*<\/file\s*>/gi;

/** A file's contents, without a code fence wrapped around the whole of it (some models add one). */
function unwrapFence(content: string): string {
  const m = /^\s*(`{3,}|~{3,})[^\n]*\n([\s\S]*?)\n[ \t]*\1[ \t]*\s*$/.exec(content);
  return m ? m[2]! : content;
}

/** The number of bytes a text takes (UTF-8). */
export function byteSize(text: string): number {
  return new TextEncoder().encode(text).length;
}

/**
 * Take the files out of a reply. A file begins with <file name="…"> at the start of a line
 * and ends with </file>. While the reply is still arriving (`arriving`), a file not yet
 * closed is reported as being written; afterwards, it is kept and marked incomplete.
 */
export function splitFiles(raw: string, arriving = false): FileSplit {
  const files: FoundFile[] = [];
  let writing: FileSplit["writing"];
  let text = "";
  let pos = 0;
  const open = new RegExp(FILE_OPEN.source, FILE_OPEN.flags);
  for (let m = open.exec(raw); m; m = open.exec(raw)) {
    const name = cleanFileName(m[1] ?? m[2] ?? "");
    const bodyStart = m.index + m[0].length;
    const close = new RegExp(FILE_CLOSE.source, FILE_CLOSE.flags);
    close.lastIndex = bodyStart;
    const c = close.exec(raw);
    text += raw.slice(pos, m.index);
    if (!c) {
      const content = raw.slice(bodyStart);
      if (arriving) writing = { name, size: byteSize(content) };
      else files.push({ name, content: unwrapFence(content), incomplete: true });
      pos = raw.length;
      break;
    }
    files.push({ name, content: unwrapFence(raw.slice(bodyStart, c.index)) });
    pos = c.index + c[0].length;
    open.lastIndex = pos;
  }
  text += raw.slice(pos);
  if (files.length || writing) {
    text = text
      .replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\n(?:[ \t]*\n)*[ \t]*\1[ \t]*$/gm, "") // a code fence left empty
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }
  return { text, files, writing };
}

/** A found file, ready to keep with its reply. */
export function madeFileFrom(f: FoundFile): MadeFile {
  const made: MadeFile = { id: newId(), name: f.name, kind: madeKind(f.name), size: byteSize(f.content), data: f.content };
  if (f.incomplete) made.incomplete = true;
  return made;
}

/** The made files that a later file of the same name replaces (by id), among the given entries. */
export function replacedFiles(entries: Entry[]): Set<string> {
  const latest = new Map<string, string>();
  const replaced = new Set<string>();
  for (const e of entries) {
    if (!isOnRecord(e)) continue;
    for (const f of e.made ?? []) {
      if (f.removed) continue;
      const key = f.name.toLowerCase();
      const before = latest.get(key);
      if (before) replaced.add(before);
      latest.set(key, f.id);
    }
  }
  return replaced;
}

/** How a made file reaches a participant: its contents, or a note saying why not. */
function madeFileText(f: MadeFile, maker: string, humanName: string, replaced: ReadonlySet<string>): string {
  if (f.removed) return `(${maker}'s file ${f.name} was here; ${humanName} has since removed it.)`;
  if (replaced.has(f.id)) return `(${maker}'s file ${f.name} was here; a later version of it comes further on.)`;
  if (f.data === undefined) return `(${maker}'s file ${f.name} was here, but it is no longer available.)`;
  const note = f.incomplete ? `\n(This file may be incomplete: the reply ended before the file did.)` : "";
  return `<file name="${f.name}">\n${f.data}\n</file>${note}`;
}

// ---------------------------------------------------------------------------
// What each seat sees

/** The house rules with the placeholders filled in for one seat, all but {date}. */
function filledRules(rules: string, seat: Pick<Seat, "id" | "name">, seats: Pick<Seat, "id" | "name" | "model" | "asleep">[], humanName: string): string {
  const participants = [
    `- ${humanName} (human moderator)`,
    ...seats
      .filter((s) => s.model.trim() || s.id === seat.id)
      .map((s) => `- ${s.name}: model ${s.model}${s.asleep ? " (asleep for now)" : ""}${s.id === seat.id ? " (this is you)" : ""}`),
  ].join("\n");
  return rules
    .split("{name}").join(seat.name)
    .split("{humanName}").join(humanName)
    .split("{participants}").join(participants);
}

/** A date as the house rules give it, with this computer's UTC offset. */
function ruleDate(d: Date): string {
  return `${formatDate(d)} (${formatUtcOffset(-d.getTimezoneOffset())})`;
}

/** Fill in {date}: the one part of a seat's standing instructions that keeps up with the present. */
function withDate(prompt: string, now: Date): string {
  return prompt.split("{date}").join(ruleDate(now));
}

/** A seat's standing instructions, as of now and with {date} still to fill in: what it keeps from when it joins. */
export function standingPrompt(seat: Seat, settings: Settings): string {
  let prompt = filledRules(settings.houseRules, seat, settings.seats, settings.humanName);
  prompt += "\n\n" + MAKING_FILES_NOTE.split("{humanName}").join(settings.humanName);
  prompt += "\n\n" + STAGE_NOTE.split("{humanName}").join(settings.humanName);
  prompt += "\n\n" + HAND_OFF_NOTE.split("{humanName}").join(settings.humanName);
  const about = settings.aboutHuman.trim();
  if (about) prompt += `\n\nAbout ${settings.humanName}, in ${settings.humanName}'s own words:\n${about}`;
  const role = seat.role.trim();
  if (role) prompt += `\n\nYour role in this conversation:\n${role}`;
  return prompt;
}

/** A seat's standing instructions as of now, with today's date. */
export function systemPromptFor(seat: Seat, settings: Settings, now = new Date()): string {
  return withDate(standingPrompt(seat, settings), now);
}

/** What the seat's model can take in directly. */
export interface ModelAbilities {
  /** Can it look at images? If not, it is told an image was shared. */
  images: boolean;
  /** Can it be sent PDFs (unset: yes)? If not, it is told a PDF was shared. */
  pdfs?: boolean;
}

/** The parts that carry one entry to a seat that didn't write it; its label begins with `stamp` (see turnStamp). */
function entryParts(
  e: Entry,
  humanName: string,
  abilities: ModelAbilities,
  seats: Seat[],
  replaced: ReadonlySet<string>,
  viewerId: string,
  stamp: string,
): ContentPart[] {
  const files = e.attachments ?? [];
  const group = privateGroup(e);
  const name = (id: string) => memberName(e, id, seats);
  let label: string;
  if (e.speaker === "human") {
    const verb = e.text.trim() ? "says" : files.length > 1 ? "shares these files" : "shares a file";
    const to = e.addressedTo ? ` (${addresseeLabel(e.addressedTo, true)})` : "";
    if (group) {
      // Who else can see it, and (to several) how they are to reply.
      const others = group.filter((id) => id !== viewerId).map(name);
      const how = e.addressedTo && !("seatId" in e.addressedTo) ? `; ${addresseeLabel(e.addressedTo, true)}` : "";
      label = `${humanName} ${verb} (privately, only you${others.length ? ` and ${nameList(others)}` : ""} can see this${how}):`;
    } else {
      label = `${humanName} ${verb}${to}:`;
    }
  } else if (group) {
    // Another member's reply in a private exchange with several.
    const others = group.filter((id) => id !== e.speaker && id !== viewerId).map(name);
    label = `${e.speakerName} says (privately; only ${nameList([humanName, ...others, "you"])} can see this):`;
  } else if (e.addressedTo && "seatId" in e.addressedTo) {
    // A reply that asked another participant to reply next.
    label = `${e.speakerName} says (to ${e.addressedTo.seatId === viewerId ? "you" : e.addressedTo.name}):`;
  } else {
    label = `${e.speakerName} says:`;
  }
  label = `${stamp} ${label}`;
  const parts: ContentPart[] = [{ type: "text", text: e.text.trim() ? `${label}\n${e.text}` : label }];
  for (const f of e.made ?? []) parts.push({ type: "text", text: madeFileText(f, e.speakerName, humanName, replaced) });
  if (isFailed(e)) parts.push({ type: "text", text: cutOffNote(e.speakerName) });

  for (const a of files) {
    if (!a.data) {
      parts.push({ type: "text", text: `(${humanName} attached ${a.name}, but the file is no longer available.)` });
    } else if (a.kind === "text") {
      parts.push({ type: "text", text: `<file name="${a.name}">\n${a.data}\n</file>` });
    } else if (a.kind === "image") {
      if (abilities.images) {
        parts.push({ type: "text", text: `(Attached image: ${a.name})` });
        parts.push({ type: "image_url", image_url: { url: a.data } });
      } else {
        parts.push({ type: "text", text: `(${humanName} attached an image, ${a.name}, but your model can't view images.)` });
      }
    } else if (abilities.pdfs === false) {
      parts.push({ type: "text", text: `(${humanName} attached a PDF, ${a.name}, but your model can't read PDFs.)` });
    } else {
      parts.push({ type: "text", text: `(Attached PDF: ${a.name})` });
      parts.push({ type: "file", file: { filename: a.name, file_data: a.data } });
    }
  }
  return parts;
}

/**
 * Build the messages to send when `seat` is asked to speak.
 * The result always starts with the system prompt, alternates user/assistant,
 * begins with a user message and ends with one (as all the providers require).
 * Messages are plain text unless images or PDFs are included. `standing` is the seat's
 * standing instructions as of when it joined (see standingPrompt); without it, as of now.
 */
export function buildMessages(
  seat: Seat,
  settings: Settings,
  entries: Entry[],
  now = new Date(),
  abilities: ModelAbilities = { images: true },
  standing?: string,
): ChatMessage[] {
  const turns: { role: "user" | "assistant"; parts: ContentPart[] }[] = [];
  // Consecutive pieces of text, within an entry or across entries, are joined into one.
  const push = (role: "user" | "assistant", parts: ContentPart[]) => {
    let last = turns[turns.length - 1];
    if (!last || last.role !== role) {
      last = { role, parts: [] };
      turns.push(last);
    }
    for (const p of parts) {
      const tail = last.parts[last.parts.length - 1];
      if (p.type === "text" && tail?.type === "text") tail.text += "\n\n" + p.text;
      else last.parts.push(p.type === "text" ? { ...p } : p);
    }
  };
  const text = (t: string): ContentPart[] => [{ type: "text", text: t }];

  // What this seat can see; among its files, the ones replaced by a later version. Changes
  // from before it joined, and its role as it joined, are in its standing instructions already.
  const joined = entries.findIndex((e) => e.joins === seat.id);
  const seen = entries.filter((e, i) => isOnRecord(e) && canSee(seat.id, e) && !(e.change && (e.change.atJoin || i < joined)));
  const replaced = replacedFiles(seen);
  seen.forEach((e, i) => {
    // Every turn begins with when it began, the date too on a new day (as of the turn before it here).
    const stamp = turnStamp(e, seen[i - 1]);
    if (e.speaker === "stage") {
      push("user", text(directionForSeat(e, seat, stamp)));
    } else if (e.speaker === seat.id) {
      // Its own reply, after just its time, with its own files as it wrote them (or a note where they're gone).
      const own = [e.text, ...(e.made ?? []).map((f) => madeFileText(f, e.speakerName, settings.humanName, replaced))];
      push("assistant", text(`${stamp}\n${own.filter((t) => t.trim()).join("\n\n")}`));
      if (isFailed(e)) push("user", text(cutOffNote(undefined)));
    } else {
      push("user", entryParts(e, settings.humanName, abilities, settings.seats, replaced, seat.id, stamp));
    }
  });

  const opener = `(${settings.humanName} has asked you to open the conversation.)`;
  const again = `(${settings.humanName} asks you to continue.)`;
  if (turns.length === 0) turns.push({ role: "user", parts: text(opener) });
  else if (turns[0]?.role === "assistant") turns.unshift({ role: "user", parts: text(opener) });
  if (turns[turns.length - 1]?.role === "assistant") {
    turns.push({ role: "user", parts: text(again) });
  } else if (seen.at(-1)?.speaker === "stage") {
    // Only a stage direction since it last spoke, or since the start: that isn't a question to answer.
    const lastSaid = seen.filter((e) => e.speaker !== "stage").at(-1);
    if (!lastSaid) push("user", text(opener));
    else if (lastSaid.speaker === seat.id) push("user", text(again));
  }

  const messages: ChatMessage[] = turns.map((t) => {
    const allText = t.parts.every((p) => p.type === "text");
    const content = allText ? t.parts.map((p) => (p.type === "text" ? p.text : "")).join("\n\n") : t.parts;
    return { role: t.role, content };
  });
  return [{ role: "system", content: withDate(standing ?? standingPrompt(seat, settings), now) }, ...messages];
}

// ---------------------------------------------------------------------------
// Stage directions
//
// What was said never changes. When the participants or their instructions do, a line goes
// into the conversation at that point, for you and (unless it is one seat's role) for them.
// They are worked out by comparing the settings with those at the last turn, so anything you
// change and change back before the next turn leaves no trace.

/** The settings a stage direction reports on, as of now. A seat with no model hasn't arrived yet. */
export function castOf(settings: Settings): Cast {
  return {
    humanName: settings.humanName,
    aboutHuman: settings.aboutHuman,
    houseRules: settings.houseRules,
    seats: settings.seats.filter((s) => s.model.trim()).map((s) => ({ ...s })),
  };
}

/** A stage direction before it has a place in the conversation. */
export type StageLine = Pick<Entry, "text" | "privateWith" | "change" | "joins">;

/** The direction for a seat waking; it then reads everything said while it slept. */
export function wakesLine(name: string): string {
  return `${name} wakes and reviews the entire conversation so far.`;
}

/** The direction for a seat going to sleep. */
export function sleepsLine(name: string): string {
  return `${name} goes to sleep.`;
}

/** The stage directions that take `from` to `to`, in the order they should be read. */
export function castChanges(from: Cast, to: Cast): StageLine[] {
  const lines: StageLine[] = [];
  const you = to.humanName;
  if (from.humanName !== you) lines.push({ text: `${from.humanName} is now called ${you}.` });
  if (from.houseRules.trim() !== to.houseRules.trim()) {
    const seats = to.seats.map(({ id, name, model, asleep }) => ({ id, name, model, asleep }));
    lines.push({ text: `${you} changes the house rules.`, change: { topic: "rules", before: from.houseRules, after: to.houseRules, seats } });
  }
  if (from.aboutHuman.trim() !== to.aboutHuman.trim()) {
    lines.push({ text: `${you} changes what everyone is told about ${you}.`, change: { topic: "about", before: from.aboutHuman, after: to.aboutHuman } });
  }
  const roleLine = (s: Seat, before: string, atJoin?: boolean): StageLine => ({
    text: `${you} ${atJoin ? "gives" : "changes"} ${s.name}${atJoin ? " a" : "’s"} role; only ${s.name} sees this.`,
    privateWith: s.id,
    change: { topic: "role", before, after: s.role, ...(atJoin ? { atJoin } : {}) },
  });
  for (const s of from.seats) {
    if (!to.seats.some((x) => x.id === s.id)) lines.push({ text: `${s.name} leaves the conversation.` });
  }
  for (const s of to.seats) {
    const was = from.seats.find((x) => x.id === s.id);
    if (!was) {
      const thinking = s.effort === "default" ? "" : `, thinking level ${s.effort}`;
      lines.push({ text: `${s.name} joins, using ${s.model}${thinking}.`, joins: s.id });
      if (s.asleep) lines.push({ text: sleepsLine(s.name) });
      if (s.role.trim()) lines.push(roleLine(s, "", true));
      continue;
    }
    if (was.name !== s.name) lines.push({ text: `${was.name} is now called ${s.name}.` });
    if (was.model !== s.model) lines.push({ text: `${s.name}’s model changes from ${was.model} to ${s.model}.` });
    if (was.effort !== s.effort) lines.push({ text: `${s.name}’s thinking level changes from ${was.effort} to ${s.effort}.` });
    if (Boolean(was.asleep) !== Boolean(s.asleep)) lines.push({ text: s.asleep ? sleepsLine(s.name) : wakesLine(s.name) });
    if (was.role.trim() !== s.role.trim()) lines.push(roleLine(s, was.role));
  }
  return lines;
}

/** A stage direction as a new entry. */
export function stageEntry(line: StageLine, humanName: string, time: string, pending?: boolean): Entry {
  return { id: newId(), speaker: "stage", speakerName: humanName, ...line, time, ...(pending ? { pending } : {}) };
}

const sameLine = (a: StageLine, b: StageLine) => a.text === b.text && a.change?.after === b.change?.after && a.change?.before === b.change?.before;

/**
 * Bring the directions not yet followed by a turn up to date with the settings. A line that
 * still holds keeps its time and place. Until something has been said there is nothing to
 * report: everyone starts with the settings as they are then. True if the entries changed.
 */
export function noteChanges(session: Session, settings: Settings, now = new Date()): boolean {
  if (!session.entries.some((e) => e.speaker !== "stage")) {
    const had = session.entries.length > 0;
    session.entries = [];
    delete session.cast;
    delete session.prompts;
    delete session.opening;
    return had;
  }
  session.cast ??= castOf(settings); // a conversation from before these were kept: from here on
  const old = session.entries.filter((e) => e.pending);
  const lines = castChanges(session.cast, castOf(settings));
  if (old.length === lines.length && lines.every((l, i) => sameLine(l, old[i]!))) return false;
  session.entries = session.entries.filter((e) => !e.pending);
  for (const line of lines) {
    session.entries.push(old.find((e) => sameLine(line, e)) ?? stageEntry(line, settings.humanName, now.toISOString(), true));
  }
  return true;
}

/**
 * A turn is about to be added: the directions so far become part of the record, and any seat
 * that has just arrived gets its standing instructions. The first turn records how things
 * stand, and each later arrival joins that record (a conversation without one stays without).
 */
export function settleChanges(session: Session, settings: Settings, now = new Date()): void {
  noteChanges(session, settings, now);
  for (const e of session.entries) delete e.pending;
  session.cast = castOf(settings);
  const prompts: Record<string, string> = {};
  for (const s of session.cast.seats) prompts[s.id] = session.prompts?.[s.id] ?? standingPrompt(s, settings);
  session.prompts = prompts;
  if (!session.entries.some((e) => e.speaker !== "stage")) {
    session.opening = { humanName: settings.humanName, aboutHuman: settings.aboutHuman, seats: session.cast.seats.map((s) => ({ ...s })) };
  } else if (session.opening) {
    session.opening.seats.push(...arrivalsSince(session.opening, session.cast.seats));
  }
}

/** The seats among `seats` that aren't in the record yet, as they are now. */
export function arrivalsSince(opening: Opening, seats: Seat[]): OpeningSeat[] {
  return seats.filter((s) => !opening.seats.some((x) => x.id === s.id)).map((s) => ({ ...s, joinedLater: true }));
}

/** A stage direction as a seat receives it: with the new text in full, if there is any. */
function directionForSeat(e: Entry, seat: Seat, stamp: string): string {
  const c = e.change;
  if (!c) return `(${stamp} ${e.text})`;
  const who = e.speakerName;
  const newText = c.topic === "rules" ? filledRules(c.after, { id: seat.id, name: c.seats?.find((s) => s.id === seat.id)?.name ?? seat.name }, c.seats ?? [], who).split("{date}").join(ruleDate(new Date(e.time))) : c.after;
  const line = c.topic === "role" ? `${who} changes your role.` : e.text;
  if (!newText.trim()) return `(${stamp} ${line} It is now empty.)`;
  const lead = c.topic === "rules" ? "From here on they read as follows, in place of the earlier ones:" : "From here on it reads as follows, in place of what came before:";
  return `(${stamp} ${line} ${lead})\n<new_text>\n${newText}\n</new_text>`;
}

/** What changed, for showing: the lines that differ, without those the two versions share at either end. */
export function changedPart(c: Pick<StageChange, "before" | "after">): { before: string; after: string; cutAbove: boolean; cutBelow: boolean } {
  const a = c.before.trim().split("\n");
  const b = c.after.trim().split("\n");
  let top = 0;
  while (top < a.length && top < b.length && a[top] === b[top]) top++;
  let end = 0;
  while (end < a.length - top && end < b.length - top && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  return {
    before: a.slice(top, a.length - end).join("\n"),
    after: b.slice(top, b.length - end).join("\n"),
    cutAbove: top > 0,
    cutBelow: end > 0,
  };
}

/** Does any message carry a PDF? */
export function hasFileParts(messages: ChatMessage[]): boolean {
  return messages.some((m) => Array.isArray(m.content) && m.content.some((p) => p.type === "file"));
}

/**
 * The participant your message ends by naming, ignoring punctuation and case: "…what do you
 * think, Grok?" names Grok. The name must stand as its own word(s), and the longest match
 * wins, so "…ask Claude 2" names Claude 2, not Claude.
 */
export function addressedSeat(text: string, seats: Seat[]): Seat | undefined {
  const t = text.replace(/[^\p{L}\p{N}]+$/u, "").toLowerCase();
  let best: Seat | undefined;
  for (const s of seats) {
    const n = s.name.trim().toLowerCase();
    if (!n || !t.endsWith(n)) continue;
    if (/[\p{L}\p{N}]$/u.test(t.slice(0, t.length - n.length))) continue; // the end of a longer word
    if (!best || n.length > best.name.trim().length) best = s;
  }
  return best;
}

/**
 * A reply's last line asking another participant to reply next: "@" and one participant's
 * name, alone on the line ("@Grok"; case, and emphasis around it, don't matter). The reply
 * without that line, and whom it asks (no one, if it names the speaker itself). Undefined
 * if the reply doesn't end with such a line.
 */
export function handOffLine(text: string, speakerId: string, seats: Seat[]): { text: string; seat?: Seat } | undefined {
  const lines = text.trimEnd().split("\n");
  const m = /^[\s*_`>]*@\s*(.+?)[\s*_`.!]*$/u.exec(lines.at(-1) ?? "");
  if (!m) return undefined;
  const called = m[1]!.replace(/[*_`]+/gu, "").trim().toLowerCase();
  const seat = seats.find((s) => s.name.trim() && s.name.trim().toLowerCase() === called);
  if (!seat) return undefined;
  return { text: lines.slice(0, -1).join("\n").trim(), seat: seat.id === speakerId ? undefined : seat };
}

/** How many times other participants have asked `seatId` to reply since your last message (asides aside). */
export function timesHandedTo(entries: Entry[], seatId: string): number {
  let n = 0;
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i]!;
    if (e.speaker === "human") {
      if (e.aside) continue;
      break;
    }
    if (e.speaker !== "stage" && !e.privateWith && e.addressedTo && "seatId" in e.addressedTo && e.addressedTo.seatId === seatId) n++;
  }
  return n;
}

/** The direction when a participant has been asked by others as often as it may be. */
export function handOffLimitLine(name: string, humanName: string): string {
  return `${name} has been asked by other participants ${HAND_OFF_LIMIT} times since ${humanName}'s last message, so isn't asked again until ${humanName} writes.`;
}

/**
 * Edit distance counting a swap of neighboring letters as one slip (the "optimal string
 * alignment" form of Damerau–Levenshtein): the number of typing slips between two words.
 */
export function editDistance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, d[i - 2]![j - 2]! + 1);
      d[i]![j] = v;
    }
  }
  return d[a.length]![b.length]!;
}

// Real English words one slip away from "team", which must not start a round
// ("…in the long term."). Found by checking every one-slip variant against a word list.
const NOT_TEAM = new Set(["term", "teams", "tea", "teas", "steam", "tear", "beam", "tram", "seam", "teal", "teak", "teat", "ream", "teem"]);

/** "team", or a slip of the keyboard away from it (but not another real word). */
function isTeam(word: string): boolean {
  return word === "team" || (!NOT_TEAM.has(word) && editDistance(word, "team") === 1);
}

/** "independently", allowing a few slips ("independantly", "indepentently"), but not "dependently". */
function isIndependently(word: string): boolean {
  return word.length >= 9 && word !== "dependently" && editDistance(word, "independently") <= 3;
}

// Real English words within two slips of "parallel", which must not be taken for it
// ("…draw some parallels, team"). Found by checking a word list, as for "team".
const NOT_PARALLEL = new Set([
  "parallels", "paralleled", "unparallel", "parallax", "parable", "parables", "parabled", "parafle", "parafles", "parelle", "parelles",
]);

/** "parallel", allowing two slips ("paralel", "paralell", "parralel"), but not another real word. */
function isParallel(word: string): boolean {
  return word.length >= 6 && !NOT_PARALLEL.has(word) && editDistance(word, "parallel") <= 2;
}

/** "privately", allowing one slip ("privatly", "privatley"); "private" doesn't count. */
function isPrivately(word: string): boolean {
  return word === "privately" || (word.length >= 8 && editDistance(word, "privately") === 1);
}

/** A word that asks for replies apart from one another: "independently", or "parallel" (its synonym). */
function isApart(word: string): boolean {
  return isIndependently(word) || isParallel(word);
}

/**
 * How "…, team" (or a list of names) asks for replies: each in turn, seeing the replies
 * before it; or each independently, all at once, without seeing the others' replies.
 */
export type TeamCall = "in turn" | "independently";

/**
 * Where "independently", "parallel" or "in parallel" begins, if it ends at word `k` of
 * `words` (lowercased words); -1 if word `k` is none of these.
 */
function apartFrom(words: string[], k: number): number {
  const w = words[k] ?? "";
  if (!isApart(w)) return -1;
  return isParallel(w) && words[k - 1] === "in" ? k - 1 : k;
}

/**
 * Does the message end by calling on the whole group? "…what do you think, team?" asks
 * every participant to reply in turn; "…independently, team" or "…team, independently"
 * asks each to reply without seeing the others' replies. "parallel" or "in parallel"
 * does the same as "independently" ("…in parallel, team", "…team, in parallel"). Case and
 * punctuation don't matter, and typing slips are forgiven.
 */
export function teamCall(text: string): TeamCall | undefined {
  const words = text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];
  const n = words.length;
  if (n && isTeam(words[n - 1]!)) return apartFrom(words, n - 2) >= 0 ? "independently" : "in turn";
  const apart = apartFrom(words, n - 1);
  if (apart > 0 && isTeam(words[apart - 1]!)) return "independently";
  return undefined;
}

/** What Return should do with a message, read from its last words, and the message as the participants read it. */
export interface Addressing {
  /** The message as the participants should read it: names and "team" stay; a final "privately" or "only" comes off. */
  text: string;
  /** The participants named at the end ("…, Grok?", "…, Claude and Grok?"), in the order named. */
  seats: Seat[];
  /** "…, team": everyone (awake). */
  everyone?: boolean;
  /** For several participants or everyone: in turn, or each without seeing the others' replies. */
  call?: TeamCall;
  /** "…privately" (or "…only", after names or "team") at the very end: private to whoever the message is for. */
  privately?: boolean;
  /** The one participant in `seats` was named at the start ("Grok, what do you think…"), not at the end; the text keeps the name. */
  leading?: boolean;
}

const isWordChar = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}]/u.test(c);

/** Where the last word before `end` ends, skipping punctuation and spaces after it. */
function lastWordEnd(text: string, end = text.length): number {
  let i = end;
  while (i > 0 && !isWordChar(text[i - 1])) i--;
  return i;
}

/** The word ending exactly at `end`, lowercased, and where it starts. */
function wordEndingAt(text: string, end: number): { start: number; word: string } | undefined {
  const m = /[\p{L}\p{N}']+$/u.exec(text.slice(0, end));
  return m ? { start: end - m[0].length, word: m[0].toLowerCase() } : undefined;
}

/** Step back over what separates names in a list: spaces, commas, "&", "+", "/", "and". */
function skipSeparators(text: string, end: number): number {
  let i = end;
  for (;;) {
    const before = text.slice(0, i);
    const m = /[\s,;&+/]+$/u.exec(before) ?? (/and$/i.test(before) && !isWordChar(before[before.length - 4]) ? ["and"] : null);
    if (!m || !m[0].length) return i;
    i -= m[0].length;
  }
}

/** The longest participant name ending exactly at `end`, as whole word(s), and where it starts. */
function nameEndingAt(text: string, end: number, seats: Seat[]): { seat: Seat; start: number } | undefined {
  const lower = text.slice(0, end).toLowerCase();
  let best: { seat: Seat; start: number } | undefined;
  for (const s of seats) {
    const n = s.name.trim().toLowerCase();
    if (!n || !lower.endsWith(n)) continue;
    const start = end - n.length;
    if (isWordChar(lower[start - 1])) continue; // the end of a longer word
    if (!best || start < best.start) best = { seat: s, start };
  }
  return best;
}

/**
 * "independently", "parallel" or "in parallel" ending exactly at `end`: where it begins.
 * Undefined if the word ending there is none of these.
 */
function apartEndingAt(text: string, end: number): number | undefined {
  const w = wordEndingAt(text, end);
  if (!w || !isApart(w.word)) return undefined;
  if (isParallel(w.word)) {
    const gap = /\s+$/u.exec(text.slice(0, w.start));
    const before = gap ? wordEndingAt(text, w.start - gap[0].length) : undefined;
    if (before?.word === "in") return before.start; // "in parallel"
  }
  return w.start;
}

/**
 * The message without the words from `cut` to `tail` (the last word's end) and what separates
 * them from it, keeping the sentence's own end punctuation: "What do you think, Grok?" → "What
 * do you think?"; "Thoughts? Grok." → "Thoughts?".
 */
function withoutEnd(text: string, cut: number, tail: number): string {
  const before = text.slice(0, skipSeparators(text, cut)).replace(/[\s,;:–—-]+$/u, "");
  let after = text.slice(tail).trim();
  if (!before || /[.?!…]$/.test(before)) after = "";
  return (before + after).trim();
}

/**
 * Take the words meant for Dialog off the end of a message and say what they ask for:
 * - a participant's name ("…, Grok?"), or a list of them ("…, Claude, Grok and Gemini?",
 *   also with "&", "+" or "/"), optionally with "independently" (or "parallel", or "in
 *   parallel") just before or after;
 * - "team" (with or without "independently", "parallel" or "in parallel"): everyone.
 * Names and "team" stay in the text ("What do you think, Grok?" is kept as it is); only a
 * final "privately" or "only" comes off, keeping the sentence's own end punctuation ("Your
 * view, Grok, privately?" becomes "Your view, Grok?"). With none of these, the text comes
 * back unchanged and `seats` is empty.
 */
export function readAddress(text: string, seats: Seat[]): Addressing {
  const tail = lastWordEnd(text);
  // "…privately" as the very last word: whoever the message is for, it is private to them.
  // "…only" means the same, but only right after names or "team" ("…, Grok only"), since
  // "Answer in one sentence only" is ordinary English. The word comes off, and what comes
  // before it is read as usual.
  const lastWord = wordEndingAt(text, tail);
  const only = lastWord?.word === "only";
  const privately = lastWord !== undefined && (only || isPrivately(lastWord.word));
  const stop = privately ? lastWordEnd(text, lastWord.start) : tail;
  const finish = (cut: number, rest: Omit<Addressing, "text">): Addressing => ({ text: withoutEnd(text, cut, tail), ...rest, ...(privately ? { privately: true } : {}) });

  // Names, read backwards from the end, after an optional "independently" or "(in) parallel".
  let end = stop;
  let independently = false;
  const trailing = apartEndingAt(text, end);
  if (trailing !== undefined) {
    independently = true;
    end = skipSeparators(text, trailing);
  }
  const found: Seat[] = [];
  let cut = end;
  for (let pos = end; ; ) {
    const n = nameEndingAt(text, pos, seats);
    if (!n) break;
    if (!found.includes(n.seat)) found.unshift(n.seat);
    cut = n.start;
    pos = skipSeparators(text, n.start);
  }
  if (found.length) {
    if (!independently) {
      const leading = apartEndingAt(text, skipSeparators(text, cut));
      if (leading !== undefined) {
        independently = true;
        cut = leading;
      }
    }
    // The names (and "independently") stay in the message, which reads naturally with them
    // ("What do you think, Grok?"), as "team" does; only a final "privately" or "only" comes off.
    const rest = { seats: found, call: found.length > 1 ? (independently ? ("independently" as const) : ("in turn" as const)) : undefined };
    return privately ? finish(lastWord.start, rest) : { text, ...rest };
  }

  // "…, team", "…independently, team", "…team, independently", and the same with "(in) parallel".
  const call = teamCall(text.slice(0, stop));
  const last = call ? wordEndingAt(text, stop) : undefined;
  // No names and no "team" at the end: a name and a comma at the start ("Claude, what say you…")
  // asks that one, and the name stays. "…privately" alone is still private; "…only" alone is just a word.
  if (!call || !last) {
    const first = leadingSeat(text, seats);
    const lead = first ? { seats: [first], leading: true as const } : { seats: [] };
    if (privately && !only) return finish(lastWord.start, lead);
    return { text, ...lead };
  }
  let first = last.start;
  if (isTeam(last.word)) {
    // "…independently, team": the word(s) before "team" come off too.
    const apart = call === "independently" ? apartEndingAt(text, skipSeparators(text, last.start)) : undefined;
    if (apart !== undefined) first = apart;
  } else {
    // "…team, independently": "team" comes before them.
    const apart = apartEndingAt(text, stop) ?? last.start;
    first = wordEndingAt(text, skipSeparators(text, apart))?.start ?? apart;
  }
  const rest = { seats: [], everyone: true, call };
  return privately ? finish(lastWord.start, rest) : { text, ...rest };
}

/**
 * The participant a message begins by addressing: one name, then a comma ("Claude, what say
 * you…"). Not a possessive or a mention ("Claude's point…", "Claude makes…"), nor a list
 * ("Claude, Grok, what do you think?"). Case, and emphasis around the name, don't matter.
 */
function leadingSeat(text: string, seats: Seat[]): Seat | undefined {
  const body = text.replace(/^[\s*_@"'“‘(]+/u, "");
  const lower = body.toLowerCase();
  const name = (s: Seat) => s.name.trim().toLowerCase();
  const startsWith = (str: string, n: string) => str.startsWith(n) && !isWordChar(str[n.length]);
  let best: Seat | undefined;
  for (const s of seats) {
    const n = name(s);
    if (!n || !startsWith(lower, n) || !/^[*_]*\s*,/u.test(body.slice(n.length))) continue;
    if (!best || n.length > name(best).length) best = s;
  }
  if (!best) return undefined;
  const rest = lower.slice(name(best).length).replace(/^[*_\s,]+/u, "").replace(/^and\s+/u, "");
  return seats.some((s) => s !== best && name(s) && startsWith(rest, name(s))) ? undefined : best;
}

/**
 * A message ending with your own name ("…, Bill"): an aside to the readers, which no
 * participant sees. The message without the name, or undefined if it doesn't end with it alone.
 * A participant called by the same words wins, as do "privately", "team" and the rest.
 */
export function readAside(text: string, humanName: string, seats: Seat[]): string | undefined {
  const name = humanName.trim().toLowerCase();
  if (!name) return undefined;
  const a = readAddress(text, seats);
  if ((a.seats.length && !a.leading) || a.everyone || a.privately) return undefined; // "Claude, Grok always says this, Bill." is still an aside
  const tail = lastWordEnd(text);
  const start = tail - name.length;
  if (start < 0 || text.slice(start, tail).toLowerCase() !== name || isWordChar(text[start - 1])) return undefined;
  return withoutEnd(text, start, tail);
}

/** A word or words at the end of a message that look like a misspelled participant's name. */
export interface NameSlip {
  start: number;
  end: number;
  seat: Seat;
}

/**
 * How many slips away from a name `typed` is, or undefined if too far to be the name. Short
 * names allow little, since real words are close to them: "cloud" is two slips from "Claude",
 * and "get" one from "GPT", so a name of under 4 letters can only have its letters out of order.
 */
function slipsFromName(typed: string, name: string): number | undefined {
  if (name.length < 4) {
    const letters = (s: string) => [...s].sort().join("");
    return letters(typed) === letters(name) ? 1 : undefined;
  }
  const d = editDistance(typed, name);
  return d <= (name.length < 7 ? 1 : 2) ? d : undefined;
}

/** The participant whose name the words ending at `end` most look like, leaving out those in `not`. */
function slipEndingAt(text: string, end: number, seats: Seat[], not: Seat[]): NameSlip | undefined {
  const WORD = "[\\p{L}\\p{N}']+(?:[.-][\\p{L}\\p{N}']+)*";
  let best: { slip: NameSlip; d: number } | undefined;
  for (const seat of seats) {
    const name = seat.name.trim().toLowerCase().replace(/\s+/g, " ");
    if (!name || not.includes(seat)) continue;
    const more = name.split(" ").length - 1; // a name of several words is compared whole
    const m = new RegExp(`${WORD}(?:\\s+${WORD}){${more}}$`, "u").exec(text.slice(0, end));
    if (!m) continue;
    const d = slipsFromName(m[0].toLowerCase().replace(/\s+/g, " "), name);
    if (d !== undefined && (!best || d < best.d)) best = { slip: { start: end - m[0].length, end, seat }, d };
  }
  return best?.slip;
}

/**
 * What in the names at the end of a message looks misspelled: "…, Grk?", "…, Claude and Grk,
 * privately". Unlike "team" and the like these aren't forgiven silently: a name can be close
 * to anything, so it is for you to say (see withCorrectNames). A name already called in the
 * list isn't looked for again ("Let it grow, Grok"). In the order typed.
 */
export function nameSlips(text: string, seats: Seat[]): NameSlip[] {
  if (readAddress(text, seats).everyone) return [];
  // As in readAddress: past a last "privately" or "only", then "independently" or "(in) parallel".
  let end = lastWordEnd(text);
  const last = wordEndingAt(text, end);
  if (last && (last.word === "only" || isPrivately(last.word))) end = lastWordEnd(text, last.start);
  const apart = apartEndingAt(text, end);
  if (apart !== undefined) end = skipSeparators(text, apart);

  const called: Seat[] = [];
  const slips: NameSlip[] = [];
  for (let pos = end; ; ) {
    const exact = nameEndingAt(text, pos, seats);
    const slip = exact ? undefined : slipEndingAt(text, pos, seats, called);
    const seat = exact?.seat ?? slip?.seat;
    if (!seat) break;
    called.push(seat);
    if (slip) slips.unshift(slip);
    pos = skipSeparators(text, exact?.start ?? slip!.start);
  }
  if (called.length || readAddress(text, seats).seats.length) return slips;
  // Nothing at the end: the name at the start ("Claud, what say you…"), by the same rule.
  const first = slipAtStart(text, seats);
  return first ? [first] : [];
}

/**
 * The words before the first comma of a message, if they look like a misspelled participant's
 * name ("Claud, what say you…"): the same slips as at the end, for one name, not a list.
 */
function slipAtStart(text: string, seats: Seat[]): NameSlip | undefined {
  const start = /^[\s*_@"'“‘(]*/u.exec(text)![0].length;
  const head = /^([^,\n]*?)[*_]*\s*,/u.exec(text.slice(start));
  if (!head || !head[1]!.trim()) return undefined;
  const words = head[1]!.trim();
  let best: { slip: NameSlip; d: number } | undefined;
  for (const seat of seats) {
    const name = seat.name.trim().toLowerCase().replace(/\s+/g, " ");
    if (!name) continue;
    const d = slipsFromName(words.toLowerCase().replace(/\s+/g, " "), name);
    if (d !== undefined && (!best || d < best.d)) best = { slip: { start, end: start + words.length, seat }, d };
  }
  return best?.slip;
}

/** The message with its misspelled names put right. */
export function withCorrectNames(text: string, slips: NameSlip[]): string {
  return slips.reduceRight((t, s) => t.slice(0, s.start) + s.seat.name.trim() + t.slice(s.end), text);
}

/** "Claude", "Claude and Grok", "Claude, Grok and Gemini". */
export function nameList(names: string[]): string {
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/**
 * The addressee as a stage direction: "to Grok", "to Claude and Grok, in turn", "to
 * everyone, independently", with the names as they were then. For the models, the manner is
 * spelled out.
 */
export function addresseeLabel(a: Addressee, forModels = false): string {
  if ("seatId" in a) return `to ${a.name}`;
  const who = "seats" in a ? nameList(a.seats.map((x) => x.name)) : "everyone";
  const how = "seats" in a ? a.how : a.everyone;
  if (how === "in turn") return forModels ? `to ${who}, each replying in turn` : `to ${who}, in turn`;
  return forModels ? `to ${who}, each replying without seeing the others' replies` : `to ${who}, independently`;
}

/**
 * Remove a leading time ("17:20" or "2026 Oct 25 09:03", on a line of its own or before the
 * name) and a leading "Name says:", if a model adds them despite the house rules.
 */
export function stripSelfPrefix(text: string, name: string): string {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const label = `(?:\\*\\*|__)?${esc}(?:\\s+says)?\\s*:`;
  const time = new RegExp(`^\\s*(?:\\*\\*|__)?(?:\\d{4} [A-Z][a-z]{2} \\d{2} )?\\d{1,2}:\\d{2}(?:\\*\\*|__)?(?:[ \\t]*(?:\\n|$)|[ \\t]+(?=${label}))`, "i");
  const re = new RegExp(`^\\s*${label}\\s*(?:\\*\\*|__)?[ \\t]*\\n?`, "i");
  return text.replace(time, "").replace(re, "");
}
