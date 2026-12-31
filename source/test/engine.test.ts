import { test } from "node:test";
import assert from "node:assert/strict";
import {
  turnDetails,
  castChanges,
  castOf,
  changedPart,
  noteChanges,
  settleChanges,
  stageEntry,
  wakesLine,
  costRows,
  costSummary,
  thinkingLabel,
  buildMessages,
  copySeat,
  defaultSettings,
  formatAsOf,
  sortModels,
  formatCost,
  formatDate,
  formatUtcOffset,
  stripSelfPrefix,
  systemPromptFor,
  thinkingChoices,
  friendlySeatName,
  uniqueSeatName,
  seatColorFor,
  addressedSeat,
  handOffLine,
  timesHandedTo,
  HAND_OFF_LIMIT,
  addresseeLabel,
  DEFAULT_HOUSE_RULES,
  HOUSE_RULES_OCT29,
  readAddress,
  readAside,
  nameSlips,
  withCorrectNames,
  privateLabel,
  privateWithFor,
  privateGroup,
  canSee,
  unansweredPrivate,
  editDistance,
  teamCall,
  upgradeHouseRules,
  turnSpeed,
  speedLabel,
  pauseBreak,
  webUseText,
  waitingLabel,
  speedRows,
  describeAttachment,
  formatBytes,
  hasFileParts,
  totalCost,
  splitFiles,
  cleanFileName,
  madeKind,
  describeMadeFile,
  MAKING_FILES_NOTE,
  replacedFiles,
  isSettled,
  formatTime,
  turnStamp,
} from "../src/engine";
import type { Entry, MadeFile, Seat, Settings } from "../src/types";

function setup() {
  const settings: Settings = defaultSettings();
  settings.humanName = "Bill";
  settings.seats = [
    { id: "A", name: "Claude", model: "anthropic/claude-opus-5.5", role: "Be brief.", effort: "default", color: "#c96442" },
    { id: "B", name: "Grok", model: "x-ai/grok-4.7", role: "", effort: "high", color: "#6b7280" },
    { id: "C", name: "Gemini", model: "~google/gemini-pro-latest", role: "", effort: "default", color: "#4285f4" },
  ];
  return settings;
}

let n = 0;
const T = "2026-10-06T23:00:00.000Z";
// Each turn's label begins with its time; the first one's with the date too.
const t = formatTime(new Date(T));
const D = turnStamp({ time: T });
const human = (text: string, privateWith?: string): Entry => ({ id: `e${n++}`, speaker: "human", speakerName: "Bill", text, time: T, privateWith });
const bot = (seat: Seat, text: string, extra: Partial<Entry> = {}): Entry => ({
  id: `e${n++}`, speaker: seat.id, speakerName: seat.name, text, time: T, status: "done", model: seat.model, ...extra,
});

test("each seat sees others as labeled user messages and itself as assistant", () => {
  const s = setup();
  const [A, B, C] = s.seats as [Seat, Seat, Seat];
  const entries = [human("What is time?"), bot(A, "A view."), bot(B, "B view."), bot(C, "C view.")];
  const m = buildMessages(A, s, entries);
  assert.equal(m[0]?.role, "system");
  assert.deepEqual(
    m.slice(1).map((x) => x.role),
    ["user", "assistant", "user"],
  );
  assert.equal(m[1]?.content, `${D} Bill says:\nWhat is time?`);
  assert.equal(m[2]?.content, `${t}\nA view.`); // its own reply: just the time
  assert.equal(m[3]?.content, `${t} Grok says:\nB view.\n\n${t} Gemini says:\nC view.`); // merged into one user turn
});

test("each turn's label begins with its time; the date too on the first turn and on a new day", () => {
  const s = setup();
  const [A, B] = s.seats as [Seat, Seat];
  const later = "2026-10-06T23:12:00.000Z";
  const nextDay = new Date(Date.parse(T) + 24 * 3600 * 1000).toISOString();
  const entries = [human("Q"), { ...bot(A, "A1."), time: later }, { ...bot(B, "B1."), time: later }, { ...human("Next day."), time: nextDay }];
  const forA = buildMessages(A, s, entries).map((m) => m.content);
  const at = (iso: string) => formatTime(new Date(iso));
  assert.deepEqual(forA.slice(1), [
    `${formatDate(new Date(T))} ${t} Bill says:\nQ`,
    `${at(later)}\nA1.`,
    `${at(later)} Grok says:\nB1.\n\n${formatDate(new Date(nextDay))} ${at(nextDay)} Bill says:\nNext day.`,
  ]);
  assert.equal(turnStamp({ time: later }, { time: T }), at(later), "the same day: the time alone");
});

test("private exchanges are visible only to their seat", () => {
  const s = setup();
  const [A, B] = s.seats as [Seat, Seat];
  const entries = [
    human("Hello all."),
    human("Grok, be contrarian.", "B"),
    bot(B, "Understood.", { privateWith: "B" }),
    bot(B, "I disagree with everything."),
  ];
  const forA = buildMessages(A, s, entries).map((x) => x.content).join("\n");
  assert.ok(!forA.includes("contrarian"));
  assert.ok(!forA.includes("Understood."));
  assert.ok(forA.includes("Grok says:\nI disagree with everything."));

  const forB = buildMessages(B, s, entries);
  assert.ok(forB[1]?.content.includes("Bill says (privately, only you can see this):\nGrok, be contrarian."));
  assert.equal(forB[2]?.role, "assistant");
  assert.equal(forB[2]?.content, `${t}\nUnderstood.\n\n${t}\nI disagree with everything.`); // consecutive own turns merged
  assert.equal(forB.at(-1)?.role, "user"); // nudge added because it last spoke itself
  assert.match(forB.at(-1)?.content ?? "", /asks you to continue/);
});

test("empty conversation gets an opener; a seat opening first gets one prepended", () => {
  const s = setup();
  const [A, B] = s.seats as [Seat, Seat];
  const m0 = buildMessages(A, s, []);
  assert.equal(m0.length, 2);
  assert.match(m0[1]?.content ?? "", /open the conversation/);

  const m1 = buildMessages(A, s, [bot(A, "I'll start.")]);
  assert.deepEqual(m1.slice(1).map((x) => x.role), ["user", "assistant", "user"]);

  const m2 = buildMessages(B, s, [bot(A, "I'll start.")]);
  assert.deepEqual(m2.slice(1).map((x) => x.role), ["user"]);
  assert.equal(m2[1]?.content, `${D} Claude says:\nI'll start.`);
});

test("a failed reply is shown as far as it got, marked as cut off, without its error; empty failures and replies still arriving aren't; stopped ones are", () => {
  const s = setup();
  const [A, B] = s.seats as [Seat, Seat];
  const entries = [
    human("Q"),
    bot(B, "partial answer", { status: "error", error: "boom" }),
    bot(B, "", { status: "error", error: "nothing came" }),
    bot(B, "", { status: "streaming" }),
    bot(B, "cut short", { status: "stopped" }),
  ];
  const text = buildMessages(A, s, entries).map((x) => x.content).join("\n");
  assert.ok(text.includes("Grok says:\npartial answer\n\n(Grok's reply was cut off by an error before it was finished.)"));
  assert.ok(!text.includes("boom") && !text.includes("nothing came"), "the error itself is never sent");
  assert.ok(text.includes("Grok says:\ncut short"));
  // Its own failed reply: what it said, then a note, so that it is asked to go on.
  const own = buildMessages(B, s, [human("Q"), bot(B, "partial answer", { status: "error", error: "boom" })]);
  assert.match(String(own.at(-2)?.content), /partial answer$/);
  assert.deepEqual(own.at(-1), { role: "user", content: "(Your reply above was cut off by an error before it was finished.)" });
});

test("system prompt lists participants, marks 'you', appends the role, fills the date", () => {
  const s = setup();
  const [A] = s.seats as [Seat];
  const p = systemPromptFor(A, s, new Date(2026, 9, 6, 23, 5));
  assert.ok(p.startsWith("You are Claude,"));
  assert.ok(p.includes("- Bill (human moderator)"));
  assert.ok(p.includes("- Claude: model anthropic/claude-opus-5.5 (this is you)"));
  assert.ok(p.includes("- Grok: model x-ai/grok-4.7\n"));
  const offset = formatUtcOffset(-new Date(2026, 9, 6, 23, 5).getTimezoneOffset());
  assert.ok(p.includes(`Today's date is 2026 Oct 06 (${offset}).`), "with this computer's UTC offset");
  assert.ok(p.endsWith("Your role in this conversation:\nBe brief."));
  assert.ok(!p.includes("{"), "no unfilled placeholders");
});

test("stripSelfPrefix removes only the seat's own label", () => {
  assert.equal(stripSelfPrefix("Claude says: Hi there", "Claude"), "Hi there");
  assert.equal(stripSelfPrefix("**Claude says:** Hi", "Claude"), "Hi");
  assert.equal(stripSelfPrefix("Claude:\nHi", "Claude"), "Hi");
  assert.equal(stripSelfPrefix("Claudette: Hi", "Claude"), "Claudette: Hi");
  assert.equal(stripSelfPrefix("Grok says: Hi", "Claude"), "Grok says: Hi");
  assert.equal(stripSelfPrefix("C++ (bot) says: x", "C++ (bot)"), "x");
  assert.equal(stripSelfPrefix("I think Claude says: yes", "Claude"), "I think Claude says: yes");
  // A time a model writes itself, on a line of its own or before its name.
  assert.equal(stripSelfPrefix("17:20\nHi", "Claude"), "Hi");
  assert.equal(stripSelfPrefix("2026 Oct 25 09:03\nHi", "Claude"), "Hi");
  assert.equal(stripSelfPrefix("17:20 Claude says: Hi", "Claude"), "Hi");
  assert.equal(stripSelfPrefix("**17:20**\nHi", "Claude"), "Hi");
  assert.equal(stripSelfPrefix("10:30 is when it starts.", "Claude"), "10:30 is when it starts.", "a time that begins a sentence stays");
  assert.equal(stripSelfPrefix("17:20 Grok says: Hi", "Claude"), "17:20 Grok says: Hi");
});

test("copies get unique names and the same model", () => {
  const s = setup();
  const [A] = s.seats as [Seat];
  const c1 = copySeat(A, s.seats);
  assert.equal(c1.name, "Claude 2");
  assert.equal(c1.model, A.model);
  assert.notEqual(c1.id, A.id);
  assert.equal(c1.role, "");
  const c2 = copySeat(c1, [...s.seats, c1]);
  assert.equal(c2.name, "Claude 3");
});

test("formatting helpers", () => {
  assert.equal(formatDate(new Date(2026, 9, 6)), "2026 Oct 06");
  assert.deepEqual([-420, 330, 0, -570, 345].map(formatUtcOffset), ["UTC-7", "UTC+5:30", "UTC+0", "UTC-9:30", "UTC+5:45"]);
  assert.equal(formatCost(0.0213), "$0.0213");
  assert.equal(formatCost(1.2749), "$1.27");
  assert.equal(formatCost(0), "$0.00");
});

test("formatAsOf: the time alone today, the date and time on another day", () => {
  const now = new Date(2026, 9, 17, 15, 28);
  assert.equal(formatAsOf(new Date(2026, 9, 17, 9, 1), now), "09:01 today");
  assert.equal(formatAsOf(new Date(2026, 9, 14, 9, 1), now), "2026 Oct 14 at 09:01");
  assert.equal(formatAsOf(new Date(2025, 9, 17, 9, 1), now), "2025 Oct 17 at 09:01", "the same day a year earlier isn't today");
});

test("thinking menu mirrors the model's own levels, default marked", () => {
  const base = { id: "m", name: "M", inputPrice: 1, outputPrice: 1, contextLength: 1 };
  assert.deepEqual(thinkingChoices(undefined), [{ value: "default", label: "model’s default" }]);
  assert.deepEqual(thinkingChoices(base), [{ value: "default", label: "not adjustable" }]);
  assert.deepEqual(
    thinkingChoices({ ...base, reasoning: { efforts: ["max", "xhigh", "high", "medium", "low"], defaultEffort: "high", mandatory: true } }),
    [
      { value: "max", label: "max" },
      { value: "xhigh", label: "xhigh" },
      { value: "default", label: "high (default)" },
      { value: "medium", label: "medium" },
      { value: "low", label: "low" },
    ],
  );
  // Optional thinking that is off unless asked for.
  assert.deepEqual(
    thinkingChoices({ ...base, reasoning: { efforts: ["high", "low", "none"], mandatory: false, defaultEnabled: false } }),
    [
      { value: "high", label: "high" },
      { value: "low", label: "low" },
      { value: "default", label: "none (default)" },
    ],
  );
  // Levels listed but no default named.
  assert.deepEqual(
    thinkingChoices({ ...base, reasoning: { efforts: ["high", "low"], mandatory: true } }).map((c) => c.value),
    ["default", "high", "low"],
  );
});

// ---------------------------------------------------------------------------
// About-you, thinking levels in the export, attachments

const opusInfo = {
  id: "anthropic/claude-opus-5.5", name: "Opus", inputPrice: 4, outputPrice: 20, contextLength: 1, inputModalities: ["text", "image", "file"],
  reasoning: { efforts: ["max", "xhigh", "high", "medium", "low"], defaultEffort: "high", mandatory: true },
};
const grokInfo = {
  id: "x-ai/grok-4.7", name: "Grok", inputPrice: 2, outputPrice: 6, contextLength: 1, inputModalities: ["text", "image"],
  reasoning: { efforts: ["xhigh", "high", "medium", "low"], defaultEffort: "high", mandatory: true },
};

test("About-you text goes to every seat, before its role", () => {
  const s = setup();
  s.aboutHuman = "Retired engineer; likes astronomy.";
  const [A, B] = s.seats as [Seat, Seat];
  const pa = systemPromptFor(A, s);
  assert.ok(pa.includes("About Bill, in Bill's own words:\nRetired engineer; likes astronomy."));
  assert.ok(pa.indexOf("About Bill") < pa.indexOf("Your role in this conversation"));
  assert.ok(systemPromptFor(B, s).includes("Retired engineer"));
  s.aboutHuman = "   ";
  assert.ok(!systemPromptFor(A, s).includes("About Bill"));
});

const textFile = { id: "f1", name: "notes.md", kind: "text" as const, mime: "text/markdown", size: 20, tokens: 5, data: "# Notes\nTime is a river." };
const image = { id: "f2", name: "orbit.png", kind: "image" as const, mime: "image/png", size: 100, data: "data:image/png;base64,AAAA" };
const pdf = { id: "f3", name: "paper.pdf", kind: "pdf" as const, mime: "application/pdf", size: 900, data: "data:application/pdf;base64,JVBERi0=" };

test("attachments: text inline, images and PDFs as parts, merged into one user turn", () => {
  const s = setup();
  const [A] = s.seats as [Seat];
  const entries = [human("Please read these."), { ...human("See attached."), attachments: [textFile, image, pdf] }];
  const m = buildMessages(A, s, entries);
  assert.equal(m.length, 2);
  const parts = m[1]?.content;
  assert.ok(Array.isArray(parts));
  assert.deepEqual(parts.map((p) => p.type), ["text", "image_url", "text", "file"]);
  const first = parts[0] as { text: string };
  assert.ok(first.text.startsWith(`${D} Bill says:\nPlease read these.\n\n${t} Bill says:\nSee attached.`));
  assert.ok(first.text.includes('<file name="notes.md">\n# Notes\nTime is a river.\n</file>'));
  assert.ok(first.text.endsWith("(Attached image: orbit.png)"));
  assert.deepEqual(parts[1], { type: "image_url", image_url: { url: image.data } });
  assert.deepEqual(parts[3], { type: "file", file: { filename: "paper.pdf", file_data: pdf.data } });
  assert.equal(hasFileParts(m), true);
});

test("attachments: text-only models are told about images; missing files are noted; files-only entries", () => {
  const s = setup();
  const [A] = s.seats as [Seat];
  const entries = [{ ...human(""), attachments: [image, { ...textFile, data: undefined }] }];
  const m = buildMessages(A, s, entries, new Date(), { images: false });
  assert.equal(typeof m[1]?.content, "string", "no image part: plain text message");
  const text = m[1]?.content as string;
  assert.ok(text.startsWith(`${D} Bill shares these files:`));
  assert.ok(text.includes("(Bill attached an image, orbit.png, but your model can't view images.)"));
  assert.ok(text.includes("(Bill attached notes.md, but the file is no longer available.)"));
  assert.equal(hasFileParts(m), false);
});

test("attachments: models that can't take PDFs are told one was shared", () => {
  const s = setup();
  const [A] = s.seats as [Seat];
  const m = buildMessages(A, s, [{ ...human("Have a look."), attachments: [pdf] }], new Date(), { images: true, pdfs: false });
  assert.equal(typeof m[1]?.content, "string");
  assert.ok((m[1]?.content as string).endsWith("(Bill attached a PDF, paper.pdf, but your model can't read PDFs.)"));
  assert.equal(hasFileParts(m), false);
});

test("attachments in private messages stay private", () => {
  const s = setup();
  const [A, B] = s.seats as [Seat, Seat];
  const entries = [{ ...human("Only for Grok", "B"), attachments: [textFile] }];
  assert.ok(!JSON.stringify(buildMessages(A, s, entries)).includes("Time is a river"));
  assert.ok(JSON.stringify(buildMessages(B, s, entries)).includes("Time is a river"));
});

test("describeAttachment and formatBytes", () => {
  assert.equal(formatBytes(820), "820 bytes");
  assert.equal(formatBytes(12 * 1024), "12 KB");
  assert.equal(formatBytes(1.4 * 1024 * 1024), "1.4 MB");
  assert.equal(describeAttachment(pdf), "paper.pdf (PDF, 900 bytes)");
  assert.equal(describeAttachment({ ...textFile, tokens: 3000 }), "notes.md (text, 20 bytes, about 3,000–4,500 tokens)");
  assert.equal(describeAttachment({ ...textFile, tokens: 75_365 }), "notes.md (text, 20 bytes, about 75,000–110,000 tokens)");
});

test("tokens per second: overall, and visible text once it starts", () => {
  const s = setup();
  const [A] = s.seats as [Seat];
  const usage = { promptTokens: 600, completionTokens: 1480, reasoningTokens: 1310, cachedTokens: 0, cacheWriteTokens: 0 };
  const e = bot(A, "x", { usage, timing: { totalMs: 21300, firstTextMs: 15800 } });
  const sp = turnSpeed(e)!;
  assert.equal(speedLabel(sp), "69 tokens/s");
  assert.equal(Math.round(sp.visibleTokensPerSecond!), 31);
  // The particulars' table: the total time, the first words, and both rates.
  assert.deepEqual(speedRows(sp), [
    { item: "Total time", value: "21.3", unit: "secs" },
    { item: "Time to 1st word", value: "15.8", unit: "secs" },
    { item: "Overall", value: "69", unit: "tokens/sec" },
    { item: "Since 1st word", value: "31", unit: "tokens/sec" },
  ]);
  assert.deepEqual(
    speedRows(turnSpeed(bot(A, "x", { usage, timing: { totalMs: 2000 } }))!).map((r) => r.item),
    ["Total time", "Overall"],
    "no first words: just the total time and the overall rate",
  );
  // Too little streaming time to judge the visible rate; no usage or no timing: no speed at all.
  assert.equal(turnSpeed(bot(A, "x", { usage, timing: { totalMs: 16000, firstTextMs: 15800 } }))!.visibleTokensPerSecond, undefined);
  assert.equal(turnSpeed(bot(A, "x", { timing: { totalMs: 1000 } })), undefined);
  assert.equal(turnSpeed(bot(A, "x", { usage })), undefined);
});

test("web use in the particulars: searches, and pages read from OpenRouter's record or where the host counts them", () => {
  const usage = { promptTokens: 1, completionTokens: 1, reasoningTokens: 0, cachedTokens: 0, cacheWriteTokens: 0 };
  assert.equal(webUseText(usage), "");
  assert.equal(webUseText({ ...usage, webSearches: 2 }), "2 searches");
  assert.equal(webUseText({ ...usage, webSearches: 1, webToolsUsed: 2 }), "1 search and 1 page read");
  assert.equal(webUseText({ ...usage, webSearches: 0, webToolsUsed: 3 }), "3 pages read");
  assert.equal(webUseText({ ...usage, webSearches: 0, webToolsUsed: 0 }), "");
  assert.equal(webUseText({ ...usage, webSearches: 1, webToolsUsed: 2, pagesRead: 3 }), "1 search and 3 pages read", "OpenRouter's record, once looked up");
  const s = setup();
  const [A] = s.seats as [Seat];
  const lines = turnDetails(bot(A, "x", { cost: 0.03, usage: { ...usage, webSearches: 1, webToolsUsed: 2 }, timing: { totalMs: 2000 } }));
  assert.deepEqual(lines.map((l) => (typeof l === "string" ? l.split(":")[0] : Array.isArray(l) ? "costs" : "speeds")), ["Model", "costs", "Speed", "speeds"]);
});

test("the cost table: reading and writing worked out from the prices (about), the web what's left of the total, all to the cent", () => {
  const model = { id: "m/x", name: "X", inputPrice: 4, outputPrice: 20, cacheReadPrice: 0.4, cacheWritePrice: 5, contextLength: 1, inputModalities: ["text"], tools: true };
  const usage = { promptTokens: 100000, completionTokens: 2000, reasoningTokens: 500, cachedTokens: 50000, cacheWriteTokens: 10000, webSearches: 1, webToolsUsed: 2 };
  const s = setup();
  const [A] = s.seats as [Seat];
  const e = bot(A, "x", { cost: 0.3, usage });
  assert.deepEqual(costRows(e, model), [
    { item: "Reading", tokens: "100,000 tokens", note: "(50,000 at the re-read discount, 10,000 stored for re-reading)", about: true, amount: "$0.23" },
    { item: "Writing", tokens: "2,000 tokens", note: "(500 of them thinking)", about: true, amount: "$0.04" },
    { item: "Web", tokens: "", note: "1 search and 1 page read", about: true, amount: "$0.03" },
    { item: "Total", tokens: "", note: "", about: false, amount: "$0.30" },
  ]);
  // OpenRouter's own split: exact, no "about".
  const exact = costRows({ ...e, usage: { ...usage, readCost: 0.2, writeCost: 0.05 } }, model);
  assert.deepEqual(exact.map((r) => r.amount), ["$0.20", "$0.05", "$0.05", "$0.30"]);
  assert.ok(exact.every((r) => !r.about));
  // No prices to go by (unlisted, or "varies"): the counts, and only the total's cost.
  for (const m of [undefined, { ...model, inputPrice: -1, outputPrice: -1 }]) {
    const rows = costRows(e, m);
    assert.deepEqual(rows.map((r) => r.amount), ["", "", "", "$0.30"]);
    assert.ok(rows.every((r) => !r.about));
  }
  // Under half a cent: $0.00.
  assert.equal(costRows(bot(A, "x", { cost: 0.0042 }), model)[0]!.amount, "$0.00");
  // No web use: no web row. No usage: just the total. No cost: no table.
  assert.deepEqual(costRows(bot(A, "x", { cost: 0.01, usage: { ...usage, webSearches: 0, webToolsUsed: 0 } }), model).map((r) => r.item), ["Reading", "Writing", "Total"]);
  assert.deepEqual(costRows(bot(A, "x", { cost: 0.01 }), model), [{ item: "Total", tokens: "", note: "", about: false, amount: "$0.01" }]);
  assert.deepEqual(costRows(bot(A, "x", {}), model), []);
});

test("after a pause (back from the web), a new paragraph, but only after a finished sentence", () => {
  assert.equal(pauseBreak("Opening the release page as requested."), "\n\n");
  assert.equal(pauseBreak("Here is what I found:"), "\n\n");
  assert.equal(pauseBreak("He said “yes.”"), "\n\n");
  assert.equal(pauseBreak("A list of **things.**"), "\n\n");
  assert.equal(pauseBreak("Done.\n"), "\n");
  assert.equal(pauseBreak("Done.\n\n"), "");
  assert.equal(pauseBreak(""), "", "nothing before it");
  assert.equal(pauseBreak("The answer is"), "", "mid-sentence: a slow host, perhaps");
  assert.equal(pauseBreak("```js\nconst a = 1;"), "", "inside a code block");
  assert.equal(pauseBreak("```js\nconst a = 1;\n```\nThat's it."), "\n\n", "after one");
  assert.equal(pauseBreak('Here.\n<file name="a.md">\nLine one.'), "", "inside a file being written");
});

test("waiting for a reply: the time waited from the first second on, in minutes past a minute", () => {
  assert.equal(waitingLabel("Grok", 400), "waiting for Grok…");
  assert.equal(waitingLabel("Grok", 1000), "waiting for Grok… 1 s");
  assert.equal(waitingLabel("Grok", 59_900), "waiting for Grok… 59 s");
  assert.equal(waitingLabel("Grok", 65_000), "waiting for Grok… 1 min 5 s");
});

test("default house rules: Bill's guidance included; untouched old copies upgraded, edited ones kept", () => {
  assert.ok(DEFAULT_HOUSE_RULES.includes("Avoid even a hint of sycophancy, toward {humanName} or toward the other participants."));
  assert.ok(DEFAULT_HOUSE_RULES.endsWith("No answer, or a qualified one, is better than a confident mistake."));
  // The label rule as revised on 2026 Oct 29: messages labeled with their time.
  const newLabel = 'labeled with the time they began and "Name says:", e.g. "17:12 Name says:"';
  const oldLabel = 'labeled "Name says:". Your own earlier contributions appear without a label.';
  const newLabelRule = HOUSE_RULES_OCT29.slice(HOUSE_RULES_OCT29.indexOf("- Messages from others"), HOUSE_RULES_OCT29.indexOf("never write one yourself.") + "never write one yourself.".length);
  const oldLabelRule = `- Messages from others reach you ${oldLabel}`;
  assert.ok(DEFAULT_HOUSE_RULES.includes(newLabelRule) && !DEFAULT_HOUSE_RULES.includes(oldLabel));
  // The rules added on 2026 Nov 25, and the untouched Oct 29 default upgraded to them.
  for (const added of ["without saying anything", "would have\" claims", "the best case its defenders would make", "If you've been given a role to play", "An apparently cogent answer", "your confidence in each"])
    assert.ok(DEFAULT_HOUSE_RULES.includes(added) && !HOUSE_RULES_OCT29.includes(added), added);
  assert.equal(upgradeHouseRules(HOUSE_RULES_OCT29), DEFAULT_HOUSE_RULES, "the untouched Oct 29 default is upgraded");
  const before = HOUSE_RULES_OCT29.replace(newLabelRule, oldLabelRule);
  assert.equal(upgradeHouseRules(before), DEFAULT_HOUSE_RULES, "the untouched Oct 09 default is upgraded");
  const editedBefore = upgradeHouseRules(before.replace("Keep each contribution focused", "Keep each contribution short"));
  assert.ok(editedBefore.includes(newLabel) && editedBefore.includes("Keep each contribution short"), "an edited copy gets just the new label rule");
  const old = before.slice(0, before.indexOf("\n\nHow to contribute:"));
  assert.ok(old.endsWith("- Today's date is {date}."));
  assert.equal(upgradeHouseRules(old), DEFAULT_HOUSE_RULES);
  assert.equal(upgradeHouseRules(old + "\n"), DEFAULT_HOUSE_RULES, "trailing whitespace doesn't matter");
  const edited = old + "\n- Always answer in Latin.";
  assert.equal(upgradeHouseRules(edited), edited.replace(oldLabelRule, newLabelRule), "edits kept; only the label rule updated");
  assert.equal(upgradeHouseRules(DEFAULT_HOUSE_RULES), DEFAULT_HOUSE_RULES);
  // The confidence rule as revised on 2026 Oct 09.
  const newRule = 'say what would raise or lower it. Don\'t say 100% or 0% without clear, hard evidence.';
  const oldRule = "say what would raise it. Don't say 100% without clear, hard evidence.";
  assert.ok(DEFAULT_HOUSE_RULES.includes(newRule));
  assert.ok(!DEFAULT_HOUSE_RULES.includes(oldRule));
  const oct07 = before.replace(newRule, oldRule);
  assert.equal(upgradeHouseRules(oct07), DEFAULT_HOUSE_RULES, "the untouched Oct 07 default is upgraded");
  const editedOct07 = oct07.replace("Keep each contribution focused", "Keep each contribution short");
  const upgraded = upgradeHouseRules(editedOct07);
  assert.ok(upgraded.includes(newRule) && !upgraded.includes(oldRule), "an edited copy gets just the new confidence rule");
  assert.ok(upgraded.includes("Keep each contribution short"), "and keeps the edits");
  // Every placeholder in the default is filled.
  const s = setup();
  const p = systemPromptFor(s.seats[0] as Seat, s);
  assert.ok(!/\{(name|humanName|participants|date)\}/.test(p));
  assert.ok(p.includes("Avoid even a hint of sycophancy, toward Bill or toward the other participants."));
});

test("first run: a placeholder name, and seats for the latest Claude Opus and Gemini Pro", () => {
  const d = defaultSettings();
  assert.equal(d.humanName, "Grasshopper");
  assert.deepEqual(
    d.seats.map((s) => [s.name, s.model, s.effort, s.color, s.role]),
    [
      ["Claude", "~anthropic/claude-opus-latest", "default", "#c96442", ""],
      ["Gemini", "~google/gemini-pro-latest", "default", "#4285f4", ""],
    ],
  );
  assert.notEqual(d.seats[0]!.id, d.seats[1]!.id);
  assert.notEqual(defaultSettings().seats[0]!.id, d.seats[0]!.id, "fresh ids each time");
});

test("new seats are named and colored after their model", () => {
  assert.equal(friendlySeatName("anthropic/claude-opus-5.5"), "Claude");
  assert.equal(friendlySeatName("~google/gemini-pro-latest"), "Gemini");
  assert.equal(friendlySeatName("openai/gpt-6-astra"), "ChatGPT");
  assert.equal(friendlySeatName("x-ai/grok-4.7"), "Grok");
  assert.equal(friendlySeatName("~deepseek/deepseek-pro-latest"), "DeepSeek");
  assert.equal(friendlySeatName("qwen/qwen3.8-max-0902"), "Qwen");
  assert.equal(friendlySeatName("z-ai/glm-5.3", "Z.ai: GLM 5.3"), "GLM 5.3");
  assert.equal(friendlySeatName("brand-new/model-x"), "model-x");
  assert.equal(friendlySeatName("lmstudio/google/gemma-4-31b-qat", "Gemma 4 31B QAT (LM Studio)"), "Gemma 4 31B QAT", "LM Studio's: after the model, not Gemini");
  const s = setup();
  assert.equal(uniqueSeatName("Claude", s.seats), "Claude 2");
  assert.equal(uniqueSeatName("Claude", s.seats, "A"), "Claude", "its own name doesn't count");
  assert.equal(uniqueSeatName("Qwen", s.seats), "Qwen");
  assert.equal(seatColorFor("Qwen", s.seats), "#615ced");
  assert.equal(seatColorFor("Claude 2", s.seats), "#8e44ad", "family color taken: next free color");
  assert.equal(seatColorFor("Claude", s.seats, "A"), "#c96442");
});

test("a message ending with a participant's name is addressed to it", () => {
  const seat = (id: string, name: string) => ({ id, name, model: "m", role: "", effort: "default", color: "#000" });
  const seats = [seat("A", "Claude"), seat("B", "Claude 2"), seat("C", "Grok the Skeptic"), seat("D", "GPT")];
  const to = (text: string) => addressedSeat(text, seats)?.id;
  assert.equal(to("What do you think, Claude?"), "A");
  assert.equal(to("what do you think, claude"), "A", "case doesn't matter");
  assert.equal(to("Over to you, Claude 2."), "B", "the longest name wins");
  assert.equal(to("Your turn, grok the skeptic!!"), "C", "names of several words");
  assert.equal(to("Claude"), "A", "the whole message");
  assert.equal(to("(GPT)"), "D", "punctuation around it");
  assert.equal(to("I agree with Claude."), "A", "the rule is simply the last word(s), whatever the sense");
  assert.equal(to("I asked Claude yesterday."), undefined);
  assert.equal(to("What do you think, Claude, honestly?"), undefined, "not at the end");
  assert.equal(to("That's very Claudeish"), undefined, "part of a longer word");
  assert.equal(to("I read about the ChatGPT"), undefined, "GPT inside a longer word");
  assert.equal(to("Tell me about episode 2"), undefined);
  assert.equal(to(""), undefined);
});

test("a reply's last line \"@Name\" asks that participant to reply next, and comes off", () => {
  const seat = (id: string, name: string) => ({ id, name, model: "m", role: "", effort: "default" as const, color: "#000" });
  const seats = [seat("A", "Claude"), seat("B", "Grok"), seat("C", "Claude 2")];
  const read = (text: string, from = "A") => {
    const h = handOffLine(text, from, seats);
    return h && { text: h.text, to: h.seat?.id };
  };
  assert.deepEqual(read("What's your actual pick?\n\n@Grok"), { text: "What's your actual pick?", to: "B" });
  assert.deepEqual(read("Pick one.\n@grok  \n\n"), { text: "Pick one.", to: "B" }, "case and blank lines after don't matter");
  assert.deepEqual(read("Pick one.\n\n**@Grok**"), { text: "Pick one.", to: "B" }, "emphasis around it");
  assert.deepEqual(read("Pick one.\n\n@ Claude 2."), { text: "Pick one.", to: "C" });
  assert.deepEqual(read("Done.\n\n@Claude"), { text: "Done.", to: undefined }, "its own name: the line comes off, no one is asked");
  assert.equal(read("Grok, what's your actual pick?"), undefined, "a question by name isn't enough");
  assert.equal(read("I agree with @Grok here."), undefined, "not alone on the line");
  assert.equal(read("@Grok\n\nI agree."), undefined, "not the last line");
  assert.equal(read("Pick one.\n\n@Grok and @Claude 2"), undefined, "one name only");
  assert.equal(read("Pick one.\n\n@Bill"), undefined, "you are no participant");
  assert.equal(read(""), undefined);
});

test("the brake: how many times a participant has been asked by others since your last message", () => {
  const e = (speaker: string, extra: object = {}) => ({ id: Math.random().toString(), speaker, speakerName: speaker, text: "x", time: "", ...extra }) as never;
  const toB = { addressedTo: { seatId: "B", name: "Grok" } };
  const entries = [e("A", toB), e("human"), e("A", toB), e("B"), e("human", { aside: true }), e("A", toB), e("A", { ...toB, privateWith: ["B"] }), e("stage")];
  assert.equal(timesHandedTo(entries, "B"), 2, "since your last message; an aside and private replies don't count");
  assert.equal(timesHandedTo(entries, "A"), 0);
  assert.equal(HAND_OFF_LIMIT, 3);
});

test("“team” at the end calls on everyone; “independently, team” on each separately; slips forgiven", () => {
  // In turn
  for (const t of ["What do you all think, team?", "what do you think team", "Thoughts, TEAM!", "team"]) assert.equal(teamCall(t), "in turn", t);
  // Typing slips of "team"
  for (const t of ["Thoughts, tema?", "Thoughts, taem.", "Thoughts, tem", "Thoughts, teaam", "Thoughts, tean", "Thoughts, rteam"]) {
    assert.equal(teamCall(t), "in turn", t);
  }
  // Real words a slip away from "team" don't count
  for (const t of ["…in the long term.", "Have a cup of tea.", "Full steam.", "Both teams.", "A tear.", "The beam", "Teal", "teem"]) {
    assert.equal(teamCall(t), undefined, t);
  }
  // Independently, either order, with slips
  for (const t of [
    "Your views, independently, team?",
    "independently team",
    "Team, independently.",
    "team independantly",
    "Independantly, tema!",
    "idnependently, taem",
    "indepentently, team",
    "independent, team",
  ]) {
    assert.equal(teamCall(t), "independently", t);
  }
  assert.equal(teamCall("dependently, team"), "in turn", "“dependently” isn't a slip of “independently”");
  // "parallel" or "in parallel" means the same as "independently", before or after "team", slips forgiven
  for (const t of ["Your views, parallel, team", "In parallel, team!", "team in parallel", "Team, parallel.", "Views, paralel, team", "Views, paralell team", "Views, parralel, team"]) {
    assert.equal(teamCall(t), "independently", t);
  }
  // …but not other real words a slip or two away
  for (const t of ["Draw some parallels, team", "Tell us a parable, team", "Mind the parallax, team"]) assert.equal(teamCall(t), "in turn", t);
  assert.equal(teamCall("Run these in parallel."), undefined, "“in parallel” alone calls on no one");
  assert.equal(teamCall("independently"), undefined);
  assert.equal(teamCall("We asked the team independently of you"), undefined, "only the last word(s) count");
  assert.equal(teamCall(""), undefined);
  assert.equal(editDistance("tema", "team"), 1, "a swap is one slip");
  assert.equal(editDistance("kitten", "sitting"), 3);
});

test("names and “team” at the end stay in the message", () => {
  const seat = (id: string, name: string) => ({ id, name, model: "m", role: "", effort: "default", color: "#000" });
  const seats = [seat("A", "Claude"), seat("B", "Claude 2"), seat("G", "Grok")];
  const read = (t: string) => {
    const a = readAddress(t, seats);
    return [a.text, a.seats.length === 1 ? a.seats[0]!.id : (a.call ?? null)];
  };
  assert.deepEqual(read("What do you think, Grok?"), ["What do you think, Grok?", "G"]);
  assert.deepEqual(read("Over to you, Claude 2."), ["Over to you, Claude 2.", "B"]);
  assert.deepEqual(read("Thoughts? Grok."), ["Thoughts? Grok.", "G"]);
  assert.deepEqual(read("Grok"), ["Grok", "G"], "just the name");
  assert.deepEqual(read("What do you all think, team?"), ["What do you all think, team?", "in turn"]);
  assert.deepEqual(read("What do you all think, tema?"), ["What do you all think, tema?", "in turn"], "kept as typed");
  assert.deepEqual(read("Your views, independantly, team."), ["Your views, independantly, team.", "independently"]);
  assert.deepEqual(read("Your views — team, independently!"), ["Your views — team, independently!", "independently"]);
  assert.deepEqual(read("Line one\nLine two, team"), ["Line one\nLine two, team", "in turn"], "line breaks inside are kept");
  assert.deepEqual(read("independently, team"), ["independently, team", "independently"]);
  assert.deepEqual(read("Your views, in parallel, team."), ["Your views, in parallel, team.", "independently"], "“in parallel”");
  assert.deepEqual(read("Your views — team, in parallel!"), ["Your views — team, in parallel!", "independently"]);
  assert.deepEqual(read("Your views, parallel team"), ["Your views, parallel team", "independently"]);
  assert.deepEqual(read("Run these in parallel."), ["Run these in parallel.", null], "with no one called, it's just words");
  assert.deepEqual(read("Nothing for Dialog here."), ["Nothing for Dialog here.", null]);
  assert.deepEqual(read("Think about the long term."), ["Think about the long term.", null]);
  assert.equal(addresseeLabel({ seatId: "G", name: "Grok (old name)" }), "to Grok (old name)", "the name as it was then");
  assert.equal(addresseeLabel({ seatId: "Z", name: "Gone" }), "to Gone", "a removed seat keeps its name");
  assert.equal(addresseeLabel({ everyone: "independently" }, true), "to everyone, each replying without seeing the others' replies");
});

test("a name and a comma at the start of your message ask that participant, when the end names no one; the name stays", () => {
  const seat = (id: string, name: string) => ({ id, name, model: "m", role: "", effort: "default", color: "#000" });
  const seats = [seat("A", "Claude"), seat("B", "Claude 2"), seat("G", "Grok")];
  const read = (t: string) => {
    const a = readAddress(t, seats);
    return [a.text, a.seats.map((x) => x.id).join(" ") || null, Boolean(a.leading), Boolean(a.privately)];
  };
  assert.deepEqual(read("Claude, what say you on these points"), ["Claude, what say you on these points", "A", true, false]);
  assert.deepEqual(read("claude 2, your view?"), ["claude 2, your view?", "B", true, false], "case; the longest name");
  assert.deepEqual(read("**Grok**, really?"), ["**Grok**, really?", "G", true, false], "emphasis around it");
  assert.deepEqual(read("Claude, you're wrong. Grok?"), ["Claude, you're wrong. Grok?", "G", false, false], "the end wins");
  assert.deepEqual(read("Claude, your views, team"), ["Claude, your views, team", null, false, false], "and so does “team”");
  assert.deepEqual(read("Claude, keep this between us, privately"), ["Claude, keep this between us", "A", true, true]);
  assert.deepEqual(read("Claude, answer in one sentence only"), ["Claude, answer in one sentence only", "A", true, false], "“only” alone is just a word");
  assert.deepEqual(read("Claude's point is good"), ["Claude's point is good", null, false, false], "a possessive");
  assert.deepEqual(read("Claude makes a fair point"), ["Claude makes a fair point", null, false, false], "no comma");
  assert.deepEqual(read("Claude, Grok, what do you think"), ["Claude, Grok, what do you think", null, false, false], "a list asks no one");
  assert.deepEqual(read("Claude and Grok, what do you think"), ["Claude and Grok, what do you think", null, false, false]);
  assert.deepEqual(read("Claudette, hi"), ["Claudette, hi", null, false, false], "not part of a longer word");
  assert.equal(readAside("Claude, Grok always says this, Bill.", "Bill", seats), "Claude, Grok always says this.", "your name at the end is still an aside");
});

test("a list of names at the end asks just those participants, in the order named", () => {
  const seat = (id: string, name: string) => ({ id, name, model: "m", role: "", effort: "default", color: "#000" });
  const seats = [seat("A", "Claude"), seat("B", "Claude 2"), seat("G", "Grok"), seat("M", "Gemini Pro"), seat("O", "GPT")];
  const read = (t: string) => {
    const a = readAddress(t, seats);
    return [a.text, a.seats.map((x) => x.id).join(" "), a.call ?? null, Boolean(a.everyone)];
  };
  assert.deepEqual(read("What do you think, Grok and Claude?"), ["What do you think, Grok and Claude?", "G A", "in turn", false]);
  assert.deepEqual(read("Views? Claude, Grok, Gemini Pro."), ["Views? Claude, Grok, Gemini Pro.", "A G M", "in turn", false], "the order typed");
  assert.deepEqual(read("Your take, claude 2 & gpt"), ["Your take, claude 2 & gpt", "B O", "in turn", false], "longest name; “&”");
  assert.deepEqual(read("Your take, Grok + GPT / Claude"), ["Your take, Grok + GPT / Claude", "G O A", "in turn", false], "“+” and “/”");
  assert.deepEqual(read("Your take, Grok, and GPT!"), ["Your take, Grok, and GPT!", "G O", "in turn", false], "a comma before “and”");
  assert.deepEqual(read("Grok Claude"), ["Grok Claude", "G A", "in turn", false], "just spaces between");
  assert.deepEqual(read("Your take, Grok and Grok"), ["Your take, Grok and Grok", "G", null, false], "a name twice counts once");
  assert.deepEqual(read("Your views, Claude and Grok, independently."), ["Your views, Claude and Grok, independently.", "A G", "independently", false]);
  assert.deepEqual(read("Your views, independantly Claude and Grok?"), ["Your views, independantly Claude and Grok?", "A G", "independently", false]);
  assert.deepEqual(read("Your view, Grok, independently."), ["Your view, Grok, independently.", "G", null, false], "one name: “independently” does nothing");
  assert.deepEqual(read("Your views, Claude and Grok, in parallel."), ["Your views, Claude and Grok, in parallel.", "A G", "independently", false], "“in parallel” after the list");
  assert.deepEqual(read("Your views, in parallel Claude and Grok?"), ["Your views, in parallel Claude and Grok?", "A G", "independently", false], "and before it");
  assert.deepEqual(read("Your views, parallel, Claude & Grok"), ["Your views, parallel, Claude & Grok", "A G", "independently", false]);
  assert.deepEqual(read("Your view, Grok, in parallel."), ["Your view, Grok, in parallel.", "G", null, false], "one name: “in parallel” does nothing");
  assert.deepEqual(read("Rock and roll, Grok"), ["Rock and roll, Grok", "G", null, false], "“and” only joins names");
  assert.deepEqual(read("Ask the grand Grok"), ["Ask the grand Grok", "G", null, false]);
  assert.deepEqual(read("Thoughts, team?"), ["Thoughts, team?", "", "in turn", true]);

  const label = (a: Parameters<typeof addresseeLabel>[0], forModels = false) => addresseeLabel(a, forModels);
  const pair = { seats: [{ id: "A", name: "Claude" }, { id: "G", name: "Grok" }], how: "in turn" as const };
  assert.equal(label(pair), "to Claude and Grok, in turn");
  assert.equal(label(pair, true), "to Claude and Grok, each replying in turn");
  const three = { seats: [{ id: "A", name: "Claude" }, { id: "G", name: "Grok" }, { id: "Z", name: "Gone" }], how: "independently" as const };
  assert.equal(label(three), "to Claude, Grok and Gone, independently");
  assert.equal(label(three, true), "to Claude, Grok and Gone, each replying without seeing the others' replies");
});

test("a name at the end that looks misspelled is found, and can be corrected", () => {
  const seat = (id: string, name: string) => ({ id, name, model: "m", role: "", effort: "default", color: "#000" });
  const seats = [seat("A", "Claude"), seat("B", "Claude 2"), seat("G", "Grok"), seat("M", "Gemini Pro"), seat("N", "Nemotron"), seat("O", "GPT")];
  const found = (t: string) => nameSlips(t, seats).map((s) => [t.slice(s.start, s.end), s.seat.id]);
  assert.deepEqual(found("What do you think, Grk?"), [["Grk", "G"]]);
  assert.deepEqual(found("Over to you, cluade."), [["cluade", "A"]], "a swap; case doesn't matter");
  assert.deepEqual(found("Over to you, Clude 2"), [["Clude 2", "B"]], "a name of two words");
  assert.deepEqual(found("Your view, Gemni Pro"), [["Gemni Pro", "M"]]);
  assert.deepEqual(found("Your view, Nemtorn"), [["Nemtorn", "N"]], "a long name allows two slips");
  assert.deepEqual(found("Your view, GTP"), [["GTP", "O"]], "a short name allows only its letters out of order");
  assert.deepEqual(found("Views, Clude and Grk?"), [["Clude", "A"], ["Grk", "G"]], "every slip in a list");
  assert.deepEqual(found("Views, Clude and Grok?"), [["Clude", "A"]], "before a name spelled right");
  assert.deepEqual(found("Views, Grok and Clude?"), [["Clude", "A"]], "and after one");
  assert.deepEqual(found("Your view, Grk, privately"), [["Grk", "G"]], "before “privately”");
  assert.deepEqual(found("Your view, Grk only"), [["Grk", "G"]], "and “only”");
  assert.deepEqual(found("Your views, Clude and Grk, independently."), [["Clude", "A"], ["Grk", "G"]], "and “independently”");

  assert.deepEqual(found("What do you think, Grok?"), [], "spelled right");
  assert.deepEqual(found("Nothing for Dialog here."), []);
  assert.deepEqual(found("It lives in the cloud."), [], "two slips is too far for a name this short");
  assert.deepEqual(found("What did you get?"), [], "nor is a real word taken for a short name");
  assert.deepEqual(found("Let it grow, Grok"), [], "a name already called isn't looked for again");
  assert.deepEqual(found("What do you think, team?"), [], "“team” is its own word");
  assert.deepEqual(found("Grk is what I typed, not at the end"), []);
  assert.deepEqual(nameSlips("Your view, Grk", []), [], "no participants");

  const fix = (t: string) => withCorrectNames(t, nameSlips(t, seats));
  assert.equal(fix("What do you think, Grk?"), "What do you think, Grok?");
  assert.equal(fix("Views, clude and Grk, independently."), "Views, Claude and Grok, independently.");
  assert.equal(readAddress(fix("Your view, Grk, privately"), seats).seats[0]!.id, "G", "then it reads like the name itself");

  // At the start, by the same rule, when the end names no one.
  assert.deepEqual(found("Claud, what say you on these points"), [["Claud", "A"]]);
  assert.deepEqual(found("**Gemni Pro**, your view?"), [["Gemni Pro", "M"]], "emphasis around it");
  assert.deepEqual(found("Nemtorn, your view"), [["Nemtorn", "N"]]);
  assert.deepEqual(found("Clude, keep this between us, privately"), [["Clude", "A"]]);
  assert.deepEqual(found("Clude, you're wrong. Grok?"), [], "the end names someone");
  assert.deepEqual(found("Clude, your views, team"), [], "or everyone");
  assert.deepEqual(found("Claude, what say you"), [], "spelled right");
  assert.deepEqual(found("Cloud, what say you"), [], "two slips is too far");
  assert.deepEqual(found("Get, set, go"), [], "nor is a real word taken for a short name");
  assert.deepEqual(found("Well, Claud is right"), [], "only the words before the first comma");
  assert.equal(fix("Claud, what say you"), "Claude, what say you");
  assert.equal(readAddress(fix("Claud, what say you"), seats).seats[0]!.id, "A", "then it reads like the name itself");
});

// ---------------------------------------------------------------------------
// Files the participants make

test("files come out of a reply: <file name=…> on its own line, up to </file>", () => {
  const raw = [
    "Here is the plan.",
    "",
    '<file name="plan.md">',
    "# Plan",
    "Step one.",
    "</file>",
    "",
    "And a drawing:",
    "```svg",
    "<file name='orbit.svg'>",
    '<svg xmlns="http://www.w3.org/2000/svg"><circle r="5"/></svg>',
    "</file>",
    "```",
    "Done.",
  ].join("\n");
  const s = splitFiles(raw);
  assert.equal(s.text, "Here is the plan.\n\nAnd a drawing:\n\nDone.", "file blocks (and a fence left empty) taken out");
  assert.deepEqual(s.files, [
    { name: "plan.md", content: "# Plan\nStep one." },
    { name: "orbit.svg", content: '<svg xmlns="http://www.w3.org/2000/svg"><circle r="5"/></svg>' },
  ]);
  assert.equal(s.writing, undefined);

  // A code fence wrapped around the whole contents is dropped.
  const fenced = splitFiles('<file name="page.html">\n```html\n<p>Hi</p>\n```\n</file>');
  assert.equal(fenced.files[0]!.content, "<p>Hi</p>");
  assert.equal(fenced.text, "");

  // Not at the start of a line: talk about the format, not a file.
  const talk = 'Write files as <file name="x.md"> … </file>, Grok.';
  assert.deepEqual(splitFiles(talk), { text: talk, files: [], writing: undefined });

  // Still arriving: the open file is being written; finished: it's kept, marked incomplete.
  const partial = 'Coming up.\n<file name="page.html">\n<html><body>Hel';
  assert.deepEqual(splitFiles(partial, true), { text: "Coming up.", files: [], writing: { name: "page.html", size: 15 } });
  assert.deepEqual(splitFiles(partial).files, [{ name: "page.html", content: "<html><body>Hel", incomplete: true }]);
});

test("file names are made safe; the kind comes from the extension", () => {
  assert.equal(cleanFileName("notes.md"), "notes.md");
  assert.equal(cleanFileName("../../etc/passwd"), "passwd.txt");
  assert.equal(cleanFileName("C:\\Users\\x\\a<b>.html"), "ab.html");
  assert.equal(cleanFileName("  Orbit  diagram.svg "), "Orbit diagram.svg");
  assert.equal(cleanFileName(""), "file.txt");
  assert.equal(cleanFileName("..."), "file.txt");
  assert.equal(cleanFileName("x".repeat(150) + ".html").length, 100);
  assert.ok(cleanFileName("x".repeat(150) + ".html").endsWith(".html"));
  assert.deepEqual(["a.html", "a.HTM", "a.svg", "a.md", "a.markdown", "a.txt", "a.csv", "a"].map(madeKind), [
    "html", "html", "svg", "md", "md", "txt", "txt", "txt",
  ]);
  assert.equal(describeMadeFile({ id: "x", name: "page.html", kind: "html", size: 2048 }), "page.html (web page, 2 KB)");
});

test("every participant is told how to make files, after the house rules and before About you", () => {
  const s = setup();
  s.aboutHuman = "Retired engineer.";
  const p = systemPromptFor(s.seats[0] as Seat, s);
  assert.ok(MAKING_FILES_NOTE.includes('<file name="name.ext">'));
  const note = MAKING_FILES_NOTE.split("{humanName}").join("Bill");
  assert.ok(p.includes(note));
  assert.ok(p.indexOf("No answer, or a qualified one") < p.indexOf("Making files:"));
  assert.ok(p.indexOf("Making files:") < p.indexOf("About Bill"));
  assert.ok(p.indexOf("About Bill") < p.indexOf("Your role in this conversation"));
});

test("files reach the others after the reply's text; the maker sees its own; later versions replace earlier", () => {
  const s = setup();
  const [A, B, C] = s.seats as [Seat, Seat, Seat];
  const file = (id: string, name: string, data: string, extra: Partial<MadeFile> = {}): MadeFile => ({
    id, name, kind: madeKind(name), size: data.length, data, ...extra,
  });
  const entries = [
    human("Make me a plan."),
    bot(A, "Here it is.", { made: [file("p1", "plan.md", "v1"), file("d1", "draft.txt", "old", { removed: true, data: undefined })] }),
    bot(B, "", { made: [file("g1", "grok.svg", "<svg/>", { incomplete: true })] }),
    bot(A, "Revised.", { made: [file("p2", "Plan.md", "v2")] }),
    bot(B, "A private one.", { privateWith: "B", made: [file("s1", "secret.md", "hush")] }),
  ];
  assert.deepEqual([...replacedFiles(entries)], ["p1"], "same name, any case: the later replaces the earlier");

  const forC = JSON.stringify(buildMessages(C, s, entries));
  assert.ok(forC.includes("(Claude's file plan.md was here; a later version of it comes further on.)"));
  assert.ok(forC.includes("(Claude's file draft.txt was here; Bill has since removed it.)"));
  assert.ok(forC.includes('Grok says:\\n\\n<file name=\\"grok.svg\\">\\n<svg/>\\n</file>\\n(This file may be incomplete'));
  assert.ok(forC.includes('Claude says:\\nRevised.\\n\\n<file name=\\"Plan.md\\">\\nv2\\n</file>'));
  assert.ok(!forC.includes("hush"), "a file in a private reply stays private");
  assert.ok(!forC.includes("v1"), "the replaced version's contents aren't sent again");

  // The maker sees its own reply with its own files, as it wrote them.
  const forA = buildMessages(A, s, entries);
  assert.equal(forA[2]?.role, "assistant");
  assert.equal(
    forA[2]?.content,
    `${t}\nHere it is.\n\n(Claude's file plan.md was here; a later version of it comes further on.)\n\n(Claude's file draft.txt was here; Bill has since removed it.)`,
  );
  assert.equal(forA[4]?.content, `${t}\nRevised.\n\n<file name="Plan.md">\nv2\n</file>`);

  // Grok, who can see its private file.
  assert.ok(JSON.stringify(buildMessages(B, s, entries)).includes("hush"));

  // A reply made of nothing but files still counts.
  assert.equal(isSettled(bot(B, "", { made: [file("x", "x.md", "x")] })), true);
  assert.equal(isSettled(bot(B, "", {})), false);
});

test("the model picker's order: by name, or by input or output price either way; routers last", () => {
  const m = (id: string, name: string, inputPrice: number, outputPrice: number) => ({ id, name, inputPrice, outputPrice, contextLength: 1, inputModalities: ["text"], tools: true });
  const list = [m("c", "Charlie", 4, 20), m("r", "Router", -1, -1), m("a", "Alpha", 2, 6), m("b", "Bravo", 2, 1), m("f", "Free", 0, 0)];
  const order = (sort: Parameters<typeof sortModels>[1]) => sortModels(list, sort).map((x) => x.id).join("");
  assert.equal(order("name"), "abcfr");
  assert.equal(order("in-asc"), "fabcr", "a tie (Alpha, Bravo at $2) in name order");
  assert.equal(order("in-desc"), "cabfr", "routers last either way");
  assert.equal(order("out-asc"), "fbacr");
  assert.equal(order("out-desc"), "cabfr");
  assert.deepEqual(list.map((x) => x.id), ["c", "r", "a", "b", "f"], "the list itself is left as it was");
});

test("“…privately” as the very last word: private to whoever the message is for; the word comes off", () => {
  const seat = (id: string, name: string) => ({ id, name, model: "m", role: "", effort: "default", color: "#000" });
  const seats = [seat("A", "Claude"), seat("B", "Claude 2"), seat("G", "Grok")];
  const read = (t: string) => {
    const a = readAddress(t, seats);
    return [a.text, a.seats.map((x) => x.id).join(" "), a.call ?? null, Boolean(a.everyone), Boolean(a.privately)];
  };
  assert.deepEqual(read("What do you think, Grok, privately?"), ["What do you think, Grok?", "G", null, false, true]);
  assert.deepEqual(read("Between us, Claude and Grok, privately."), ["Between us, Claude and Grok.", "A G", "in turn", false, true]);
  assert.deepEqual(read("Your views, Claude and Grok, independently, privately"), ["Your views, Claude and Grok, independently", "A G", "independently", false, true]);
  assert.deepEqual(read("Just between us, privately"), ["Just between us", "", null, false, true], "naming no one");
  assert.deepEqual(read("Thoughts, team, privatly"), ["Thoughts, team", "", "in turn", true, true], "a slip, and “team”");
  assert.deepEqual(read("Let's keep this private"), ["Let's keep this private", "", null, false, false], "“private” isn't “privately”");
  assert.deepEqual(read("We spoke privately, Grok"), ["We spoke privately, Grok", "G", null, false, false], "only as the very last word");
  assert.deepEqual(read("privately"), ["", "", null, false, true]);
});

test("“…only” right after names or “team” means “privately”; anywhere else it's just a word", () => {
  const seat = (id: string, name: string) => ({ id, name, model: "m", role: "", effort: "default", color: "#000" });
  const seats = [seat("A", "Claude"), seat("B", "Claude 2"), seat("G", "Grok")];
  const read = (t: string) => {
    const a = readAddress(t, seats);
    return [a.text, a.seats.map((x) => x.id).join(" "), a.call ?? null, Boolean(a.everyone), Boolean(a.privately)];
  };
  assert.deepEqual(read("What do you think, Grok only?"), ["What do you think, Grok?", "G", null, false, true]);
  assert.deepEqual(read("Between us, Claude and Grok, only."), ["Between us, Claude and Grok.", "A G", "in turn", false, true]);
  assert.deepEqual(read("Your views, Claude and Grok, in parallel, only"), ["Your views, Claude and Grok, in parallel", "A G", "independently", false, true]);
  assert.deepEqual(read("Thoughts, team only"), ["Thoughts, team", "", "in turn", true, true], "“team”");
  assert.deepEqual(read("Hush, Grok, ONLY"), ["Hush, Grok", "G", null, false, true], "case doesn't matter");
  assert.deepEqual(read("Answer in one sentence only"), ["Answer in one sentence only", "", null, false, false], "no name before it");
  assert.deepEqual(read("Just between us, only"), ["Just between us, only", "", null, false, false], "naming no one");
  assert.deepEqual(read("Only you, Grok"), ["Only you, Grok", "G", null, false, false], "only as the very last word");
});

test("a private exchange with several: only its members see the message and the replies, each told who else can", () => {
  const s = setup();
  const [A, B, C] = s.seats as [Seat, Seat, Seat];
  const group = ["A", "B"];
  const entries: Entry[] = [
    human("Hello all."),
    { ...human("Between us two."), privateWith: group, addressedTo: { seats: [{ id: "A", name: "Claude" }, { id: "B", name: "Grok" }], how: "in turn" } },
    bot(A, "A's private reply.", { privateWith: group }),
    bot(B, "B's private reply.", { privateWith: group }),
  ];
  const forC = JSON.stringify(buildMessages(C, s, entries));
  assert.ok(forC.includes("Hello all."));
  assert.ok(!forC.includes("Between us") && !forC.includes("private reply"), "an outsider sees none of it");
  const forB = buildMessages(B, s, entries).map((m) => m.content).join("\n");
  assert.ok(forB.includes("Bill says (privately, only you and Claude can see this; to Claude and Grok, each replying in turn):\nBetween us two."));
  assert.ok(forB.includes("Claude says (privately; only Bill and you can see this):\nA's private reply."));
  const forA = buildMessages(A, s, entries);
  assert.ok(String(forA.at(-1)?.content).includes("Grok says (privately; only Bill and you can see this):\nB's private reply."));
  assert.equal(forA[2]?.role, "assistant");
  assert.equal(forA[2]?.content, `${t}\nA's private reply.`, "its own reply, as it wrote it, after its time");
  // The stage directions on screen and in saved files.
  assert.equal(privateLabel(entries[1]!, s.seats, "Bill"), "privately, to Claude and Grok, in turn");
  assert.equal(privateLabel(entries[2]!, s.seats, "Bill"), "privately, to Bill and Grok");
  assert.equal(privateLabel(human("x", "B"), s.seats, "Bill"), "privately, to Grok", "one seat, stored as it always was");
  assert.equal(privateLabel(bot(B, "y", { privateWith: "B" }), s.seats, "Bill"), "privately, to Bill");
  assert.equal(privateLabel(entries[0]!, s.seats, "Bill"), undefined);
  assert.equal(privateWithFor(["A"]), "A");
  assert.deepEqual(privateWithFor(["A", "B"]), ["A", "B"]);
  assert.equal(privateWithFor([]), undefined);
  assert.deepEqual(privateGroup({ privateWith: "A" }), ["A"]);
  assert.equal(canSee("C", { privateWith: group }), false);
  assert.equal(canSee("C", {}), true);
});

test("an unanswered private message: Speak replies to it privately, until it's answered or the open conversation moves on", () => {
  const s = setup();
  const [A, B] = s.seats as [Seat, Seat];
  const asked = human("Just between us?", "A");
  assert.deepEqual(unansweredPrivate("A", [human("Hello."), bot(B, "Hi."), asked]), ["A"]);
  assert.equal(unansweredPrivate("B", [human("Hello."), asked]), undefined, "not to someone outside it");
  // Stage directions, asides, failed replies and exchanges it isn't in are passed over.
  const stage: Entry = { id: "s", speaker: "stage", speakerName: "Bill", text: "Grok wakes.", time: T };
  const aside: Entry = { ...human("For the readers."), aside: true };
  const failed = bot(A, "", { status: "error", privateWith: "A" });
  assert.deepEqual(unansweredPrivate("A", [asked, stage, aside, failed, human("To Grok.", "B")]), ["A"]);
  // Answered, or overtaken by the open conversation: Speak replies in the open again.
  assert.equal(unansweredPrivate("A", [asked, bot(A, "Yes.", { privateWith: "A" })]), undefined);
  assert.equal(unansweredPrivate("A", [asked, human("Now, everyone.")]), undefined);
  assert.equal(unansweredPrivate("A", [asked, bot(B, "Meanwhile…")]), undefined);
  // A private group: the reply goes to the whole group, even after another member's reply.
  const toBoth: Entry = { ...human("You two?"), privateWith: ["A", "B"] };
  assert.deepEqual(unansweredPrivate("A", [toBoth, bot(B, "Me first.", { privateWith: ["A", "B"] })]), ["A", "B"]);
  assert.equal(unansweredPrivate("B", [toBoth, bot(B, "Me first.", { privateWith: ["A", "B"] })]), undefined);
  assert.equal(unansweredPrivate("A", []), undefined);
});

test("particulars: the host after the model, once known; a note while it is being looked up", () => {
  const e: Entry = { id: "r", speaker: "A", speakerName: "Qwen", text: "Hi.", time: "t", status: "done", model: "qwen/qwen3.8-max", cost: 0.001 };
  assert.ok(!turnDetails(e).some((l) => typeof l === "string" && l.startsWith("Host")), "unknown: left out");
  assert.equal(turnDetails(e, undefined, true)[1], "Host: looking up…");
  assert.deepEqual(turnDetails({ ...e, host: "Alibaba" }).slice(0, 2), ["Model: qwen/qwen3.8-max.", "Host: Alibaba."]);
});

// ---------------------------------------------------------------------------
// Stage directions

test("stage directions: every kind of change gets its line; a role's is for that seat alone", () => {
  const seat = (id: string, name: string, more = {}) => ({ id, name, model: `m/${id}`, role: "", effort: "default", color: "#000", ...more });
  const cast = (seats: ReturnType<typeof seat>[], more = {}) => ({ humanName: "Bill", aboutHuman: "About.", houseRules: "Rules.", seats, ...more });
  const lines = (from: Parameters<typeof castChanges>[0], to: Parameters<typeof castChanges>[1]) => castChanges(from, to).map((l) => l.text);
  const a = seat("a", "Grok");

  assert.deepEqual(lines(cast([a]), cast([a])), [], "no change, no line");
  assert.deepEqual(lines(cast([a]), cast([a, seat("g", "Gemini")])), ["Gemini joins, using m/g."]);
  assert.deepEqual(lines(cast([a, seat("g", "Gemini")]), cast([a])), ["Gemini leaves the conversation."]);
  assert.deepEqual(lines(cast([a]), cast([{ ...a, name: "Skeptic" }])), ["Grok is now called Skeptic."]);
  assert.deepEqual(lines(cast([a]), cast([{ ...a, model: "m/new" }])), ["Grok’s model changes from m/a to m/new."]);
  assert.deepEqual(lines(cast([a]), cast([{ ...a, effort: "max" }])), ["Grok’s thinking level changes from default to max."]);
  assert.deepEqual(lines(cast([a]), cast([{ ...a, asleep: true }])), ["Grok goes to sleep."]);
  assert.deepEqual(lines(cast([{ ...a, asleep: true }]), cast([a])), ["Grok wakes and reviews the entire conversation so far."]);
  assert.deepEqual(lines(cast([a]), cast([a], { humanName: "William" })), ["Bill is now called William."]);
  assert.deepEqual(lines(cast([a]), cast([a], { houseRules: "New rules." })), ["Bill changes the house rules."]);
  assert.deepEqual(lines(cast([a]), cast([a], { aboutHuman: "New." })), ["Bill changes what everyone is told about Bill."]);
  assert.deepEqual(lines(cast([a]), cast([a], { houseRules: "Rules.\n" })), [], "white space at the ends is no change");

  const [role] = castChanges(cast([a]), cast([{ ...a, role: "Argue." }]));
  assert.equal(role!.text, "Bill changes Grok’s role; only Grok sees this.");
  assert.equal(role!.privateWith, "a");
  assert.deepEqual([role!.change!.before, role!.change!.after], ["", "Argue."]);
});

test("the prior conversation never changes: standing instructions stay, and changes reach a seat where they happened", () => {
  const s = defaultSettings();
  s.humanName = "Bill";
  s.houseRules = "You are {name}. {participants} Today: {date}";
  s.aboutHuman = "First about.";
  s.seats = [
    { id: "A", name: "Claude", model: "m/a", role: "Old role", effort: "default", color: "#111" },
    { id: "B", name: "Grok", model: "m/b", role: "", effort: "default", color: "#222" },
  ];
  const session = { startedAt: "2026-11-01T10:00:00Z", entries: [] as Entry[] } as Session;
  const t = (h: number) => new Date(2026, 10, 1, h, 0);
  const say = (speaker: string, name: string, text: string, h: number): Entry =>
    speaker === "human" ? { id: `e${h}`, speaker, speakerName: name, text, time: t(h).toISOString() } : { id: `e${h}`, speaker, speakerName: name, text, time: t(h).toISOString(), status: "done" };
  const view = (id: string, now = t(23)) => {
    const seat = s.seats.find((x) => x.id === id)!;
    return buildMessages(seat, s, session.entries, now, { images: true }, session.prompts?.[id]).map((m) => `${m.role}: ${m.content as string}`);
  };

  // Nothing is reported before anything has been said.
  s.aboutHuman = "Second about.";
  assert.equal(noteChanges(session, s, t(9)), false);
  assert.equal(session.entries.length, 0);
  settleChanges(session, s, t(10));
  session.entries.push(say("human", "Bill", "Hello", 10));

  const before = view("B");
  assert.match(before[0]!, /You are Grok\./);
  assert.match(before[0]!, /Second about\./);

  // Changes arrive as directions, after what has been said, and the system prompt doesn't move.
  s.houseRules = "New rules for {name}.";
  s.seats[0]!.role = "New role";
  s.seats[1]!.name = "Skeptic";
  assert.equal(noteChanges(session, s, t(11)), true);
  assert.equal(noteChanges(session, s, t(12)), false, "nothing further");
  settleChanges(session, s, t(12));
  const claude = view("A");
  const grok = view("B");
  assert.equal(grok[0], before[0], "the same standing instructions");
  assert.match(grok[1]!, /Hello/);
  assert.match(grok[1]!, /\(11:00 Grok is now called Skeptic\.\)/);
  assert.match(grok[1]!, /<new_text>\nNew rules for Skeptic\.\n<\/new_text>/, "the new rules in full, filled in");
  assert.ok(!grok[1]!.includes("New role"), "another seat's role stays with that seat");
  assert.match(claude[1]!, /Bill changes your role\. From here on it reads as follows/);
  assert.match(claude[1]!, /<new_text>\nNew role\n<\/new_text>/);
  assert.match(claude[0]!, /Your role in this conversation:\nOld role/);

  // Later changes leave those messages alone.
  const fixed = grok[1];
  s.seats[1]!.name = "Skeptic 2";
  s.houseRules = "Third rules.";
  settleChanges(session, s, t(13));
  assert.ok(view("B")[1]!.startsWith(fixed!), "what came before is untouched");

  // A newcomer starts with the settings as they are, and is not told again what they already say.
  s.seats.push({ id: "C", name: "Gemini", model: "m/c", role: "Its role", effort: "default", color: "#333" });
  s.houseRules = "Fourth rules.";
  settleChanges(session, s, t(14));
  const gemini = view("C");
  assert.match(gemini[0]!, /Fourth rules\./);
  assert.match(gemini[0]!, /Your role in this conversation:\nIts role/);
  assert.ok(!gemini.join("\n").includes("Third rules"), "earlier rules aren't sent");
  assert.ok(!gemini.join("\n").includes("<new_text>"), "nor anything it already has");
  assert.match(gemini[1]!, /Gemini joins, using m\/c\./);
  assert.match(gemini[1]!, /Hello/, "and it sees what was said");
  assert.match(view("B").at(-1)!, /Gemini joins/);
  assert.match(view("B").at(-1)!, /Fourth rules\./);
  assert.ok(!view("B").join("\n").includes("Its role"), "the newcomer's role is its own");

  // Today's date alone keeps up with the present.
  assert.match(view("A", new Date(2026, 10, 2, 9))[0]!, /Today: 2026 Nov 02/);
});

test("stage directions not yet followed by a turn are recalculated: a change undone leaves nothing", () => {
  const s = defaultSettings();
  s.seats = [{ id: "A", name: "Claude", model: "m/a", role: "", effort: "default", color: "#111" }];
  const session = { startedAt: "x", entries: [] as Entry[] } as Session;
  settleChanges(session, s);
  session.entries.push({ id: "h", speaker: "human", speakerName: "Bill", text: "Hi", time: new Date().toISOString() });
  const directions = () => session.entries.filter((e) => e.speaker === "stage").map((e) => e.text);

  s.seats[0]!.asleep = true;
  assert.equal(noteChanges(session, s), true);
  assert.deepEqual(directions(), ["Claude goes to sleep."]);
  delete s.seats[0]!.asleep;
  assert.equal(noteChanges(session, s), true);
  assert.deepEqual(directions(), [], "sleep then wake: nothing");

  s.seats[0]!.name = "C";
  noteChanges(session, s);
  s.seats[0]!.name = "Skeptic";
  noteChanges(session, s);
  assert.deepEqual(directions(), ["Claude is now called Skeptic."], "the name you ended with");

  // Once a turn follows, it stands.
  settleChanges(session, s);
  session.entries.push({ id: "h2", speaker: "human", speakerName: "Bill", text: "Hi", time: new Date().toISOString() });
  s.seats[0]!.name = "Claude";
  noteChanges(session, s);
  assert.deepEqual(directions(), ["Claude is now called Skeptic.", "Skeptic is now called Claude."]);

  // A conversation from before directions were kept starts from the settings it has.
  const old = { startedAt: "x", entries: [{ id: "h", speaker: "human", speakerName: "Bill", text: "Hi", time: "2026-01-01T00:00:00Z" }] } as Session;
  assert.equal(noteChanges(old, s), false);
  assert.deepEqual(old.cast, castOf(s));

  // Every turn removed: nothing left to report on.
  session.entries = session.entries.filter((e) => e.speaker === "stage");
  assert.equal(noteChanges(session, s), true);
  assert.deepEqual(session.entries, []);
  assert.equal(session.cast, undefined);
});

test("a stage direction alone doesn't count as being asked something", () => {
  const s = defaultSettings();
  s.humanName = "Bill";
  const seat = { id: "A", name: "Claude", model: "m/a", role: "", effort: "default", color: "#111", asleep: true };
  s.seats = [seat];
  const time = "2026-11-01T10:00:00Z";
  const reply: Entry = { id: "r", speaker: "A", speakerName: "Claude", text: "Mine", time, status: "done" };
  const wake = stageEntry({ text: wakesLine("Claude") }, "Bill", time);
  const last = (entries: Entry[]) => buildMessages(seat, s, entries).at(-1)!.content as string;
  assert.match(last([wake]), /asked you to open the conversation/);
  assert.match(last([reply, wake]), /wakes and reviews the entire conversation so far\.\)\n\n\(Bill asks you to continue\.\)/);
  const human: Entry = { id: "h", speaker: "human", speakerName: "Bill", text: "Well?", time };
  assert.match(last([reply, human, wake]), /wakes and reviews the entire conversation so far\.\)$/, "you've asked already");
});

test("a change is shown by the lines that differ", () => {
  assert.deepEqual(changedPart({ before: "one\ntwo\nthree", after: "one\nTWO\nthree" }), { before: "two", after: "TWO", cutAbove: true, cutBelow: true });
  assert.deepEqual(changedPart({ before: "", after: "new" }), { before: "", after: "new", cutAbove: false, cutBelow: false });
  assert.deepEqual(changedPart({ before: "a\nb", after: "a\nb\nc" }), { before: "", after: "c", cutAbove: true, cutBelow: false });
});

test("a private label keeps the names of the moment", () => {
  const s = defaultSettings();
  s.seats = [];
  const e: Entry = { id: "e", speaker: "human", speakerName: "Bill", privateWith: "G", privateNames: { G: "Grok" }, text: "x", time: "2026-11-01T10:00:00Z" };
  assert.equal(privateLabel(e, s.seats, "Bill"), "privately, to Grok", "even with the seat gone");
});

test("a message ending with your own name is an aside to the readers; the name comes off", () => {
  const s = setup();
  const aside = (text: string, name = "Bill") => readAside(text, name, s.seats);
  assert.equal(aside("Note to self: check this later, Bill."), "Note to self: check this later.");
  assert.equal(aside("Readers: Grok is guessing here. bill"), "Readers: Grok is guessing here.", "case doesn't matter");
  assert.equal(aside("Thoughts? Bill."), "Thoughts?");
  assert.equal(aside("Some context — John Doe", "John Doe"), "Some context", "a name of several words");
  assert.equal(aside("Bill"), "", "the name alone: nothing left");
  assert.equal(aside("I agree with Bill, Grok?"), undefined, "a participant's name at the end wins");
  assert.equal(aside("Ask Billy"), undefined, "only the whole name");
  assert.equal(aside("What do you think, Bill, privately"), undefined, "“privately” isn't an aside");
  assert.equal(aside("Thoughts, Bill, team"), undefined);
  assert.equal(aside("Hello, Bill", ""), undefined, "no name, no asides");
  s.seats.push({ id: "D", name: "Bill", model: "m", role: "", effort: "default", color: "#000" });
  assert.equal(aside("Your turn, Bill"), undefined, "a participant of the same name wins");
});

test("no participant ever sees an aside to the readers", () => {
  const s = setup();
  const [A, B] = s.seats as [Seat, Seat];
  const note: Entry = { ...human("Grok is bluffing."), aside: true };
  assert.equal(canSee("A", note), false);
  const entries = [human("What is time?"), bot(A, "A view."), note, bot(B, "B view.")];
  for (const seat of [A, B]) {
    const all = buildMessages(seat, s, entries).map((x) => x.content).join("\n");
    assert.ok(!all.includes("bluffing"), seat.name);
  }
  // Only asides so far: as if nothing had been said.
  const only = buildMessages(A, s, [note]);
  assert.match(String(only.at(-1)?.content), /asked you to open the conversation/);
});

test("costs by participant: a column per participant, model and thinking level, then All", () => {
  const s = setup();
  const [A, B] = s.seats as [Seat, Seat];
  const grok = { id: "x-ai/grok-4.7", name: "Grok", inputPrice: 2, outputPrice: 10, contextLength: 1, inputModalities: ["text"], tools: true };
  const u = (promptTokens: number, completionTokens: number, reasoningTokens: number) => ({ promptTokens, completionTokens, reasoningTokens, cachedTokens: 0, cacheWriteTokens: 0 });
  assert.equal(costSummary([human("Hi")]), null, "nothing until a reply reports something");
  const entries: Entry[] = [
    human("What is time?"),
    // Claude on Opus, high: OpenRouter's own split of the cost; the second reply searched the web.
    bot(A, "a", { seatEffort: "high", cost: 0.03, usage: { ...u(1000, 200, 50), readCost: 0.01, writeCost: 0.02 }, timing: { totalMs: 4000, firstTextMs: 1500 } }),
    // Grok: no split, so it is worked out from the listed prices ("about"); no timing.
    bot(B, "b", { seatEffort: "low", cost: 0.05, usage: u(10000, 1000, 0) }),
    bot(A, "c", { seatEffort: "high", cost: 0.08, usage: { ...u(3000, 400, 0), readCost: 0.03, writeCost: 0.04, webSearches: 1 }, timing: { totalMs: 6000, firstTextMs: 2500 } }),
    // Claude, moved to Sonnet: a column of its own; no cost reported.
    bot(A, "d", { model: "anthropic/claude-sonnet-5.5", seatEffort: "high", usage: u(500, 100, 0) }),
    bot(A, "e", { seatEffort: "high", status: "streaming" }),
    bot(B, "f", { seatEffort: "low", status: "error", error: "x" }),
  ];
  const summary = costSummary(entries, [grok])!;
  assert.deepEqual(summary.columns.map((c) => c.name), ["Claude", "Grok", "Claude", "All"]);
  const high = thinkingLabel({ effort: "high" }, undefined);
  const table = Object.fromEntries(summary.rows.map((r) => [r.item, r.cells]));
  assert.deepEqual(table, {
    Model: ["anthropic/claude-opus-5.5", "x-ai/grok-4.7", "anthropic/claude-sonnet-5.5", ""],
    "Thinking level": [high, thinkingLabel({ effort: "low" }, grok), high, ""],
    "Read tokens": ["4,000", "10,000", "500", "14,500"],
    "Write tokens": ["600", "1,000", "100", "1,700"],
    "Read $": ["$0.0400", "about $0.0200", "—", "about $0.0600"],
    "Write $": ["$0.0600", "about $0.0100", "—", "about $0.0700"],
    "Web $": ["$0.0100", "—", "—", "about $0.0100"],
    "Total $": ["$0.11", "$0.0500", "—", "$0.16"],
    "Total time": ["10.0 s", "—", "—", "10.0 s"],
    "Time to 1st": ["2.0 s", "—", "—", "2.0 s"],
    "Tokens/sec overall": ["60", "—", "—", "60"],
    "Tokens/sec since 1st": ["92", "—", "—", "92"],
  });
  // One participant: no All column.
  assert.deepEqual(costSummary(entries.slice(0, 2))!.columns.map((c) => c.name), ["Claude"]);
  // A minute or more: minutes and seconds.
  const long = costSummary([bot(A, "x", { usage: u(1, 1, 0), timing: { totalMs: 75000 } })])!;
  assert.deepEqual(long.rows.find((r) => r.item === "Total time")!.cells, ["1 min 15 s"]);
});
