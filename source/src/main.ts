// The page: draws the conversation and the participants, and wires up the buttons.
// The rules of the conversation live in engine.ts; talking to OpenRouter lives in
// openrouter.ts, and what differs for LM Studio in lmstudio.ts. This file only connects
// them to what you see and click.

import DOMPurify from "dompurify";
import { Marked } from "marked";
import { pastedFiles, readAttachment } from "./attachments";
import { conversationFileName, conversationHtml, copiedHtml, copiedText, escapeHtml, type CopiedTurn, type ExportOptions } from "./export";
import { makerOf, type Maker } from "./makers";
import { MATH_CSS, mathExtension, mathHtml, mathSource } from "./math";
import { prettyHtml } from "./pretty";
import * as recent from "./recent";
import {
  addressedSeat,
  addresseeLabel,
  buildMessages,
  readAddress,
  readAside,
  ASIDE_LABEL,
  nameList,
  nameSlips,
  withCorrectNames,
  teamCall,
  type TeamCall,
  copySeat,
  defaultSettings,
  friendlySeatName,
  NEW_SEAT_NAME,
  seatColorFor,
  uniqueSeatName,
  describeAttachment,
  describeMadeFile,
  formatBytes,
  madeFileFrom,
  replacedFiles,
  splitFiles,
  hasFileParts,
  DEFAULT_HOUSE_RULES,
  formatCost,
  isFinished,
  isOnRecord,
  isSettled,
  speedLabel,
  waitingLabel,
  turnSpeed,
  turnDetails,
  type CostRow,
  type SpeedRow,
  webUseText,
  privateGroup,
  privateLabel,
  unansweredPrivate,
  privateWithFor,
  type Addressing,
  formatAsOf,
  fileStamp,
  formatDate,
  MODEL_SORTS,
  type ModelSort,
  sortModels,
  formatTime,
  newId,
  newSession,
  stripSelfPrefix,
  pauseBreak,
  thinkingChoices,
  thinkingLabel,
  totalCost,
  costSummary,
  type CostSummary,
  changedPart,
  noteChanges,
  privateNamesFor,
  settleChanges,
  sleepsLine,
  stageEntry,
  handOffLimitLine,
  handOffLine,
  HAND_OFF_LIMIT,
  timesHandedTo,
  wakesLine,
} from "./engine";
import { fetchLocalModels, isLocalModel, LOCAL_EXAMPLE } from "./lmstudio";
import { fetchGeneration, fetchKeyInfo, keyProblem, fetchModels, OpenRouterError, streamChat, type KeyInfo, type ModelInfo } from "./openrouter";
import * as store from "./storage";
import type { Addressee, Attachment, Entry, MadeFile, MadeKind, Seat } from "./types";

// ---------------------------------------------------------------------------
// State

/**
 * Added to the address of a tab opened with a new conversation (see newConversation), after
 * a "#": Safari won't open a page saved on this computer with anything after a "?".
 */
const NEW_TAB = "new";
// Such a tab starts empty, even if the browser copied into it the storage of the tab that
// opened it; the marker is then taken off, so that reloading keeps what was done since.
if (location.hash === `#${NEW_TAB}`) {
  store.forgetTab();
  history.replaceState(null, "", location.pathname + location.search);
}
let settings = store.loadSettings();
let session = store.loadSession();
/** OpenRouter's model list: Dialog's saved copy at first, however old, until a new one comes. */
const savedModels = store.loadCachedModels();
let models: ModelInfo[] = savedModels?.models ?? [];
/** When `models` was fetched from OpenRouter (milliseconds since 1970; 0 if never). */
let modelsAt = savedModels?.at ?? 0;
/** A fetch of the model list under way, if any. */
let modelsLoading: Promise<void> | null = null;
/** Why the last fetch of the model list failed ("" if it didn't). */
let modelsError = "";
/** LM Studio's models, if its address is set in Settings: fetched afresh each time the picker opens, never kept. */
let localModels: ModelInfo[] = [];
/** Has LM Studio's list been fetched from the address now in Settings? */
let localFetched = false;
/** A fetch of LM Studio's list under way, if any. */
let localLoading: Promise<void> | null = null;
/** Why the last fetch of LM Studio's list failed ("" if it didn't). */
let localError = "";
/** How the model picker sorts the list (remembered in this browser). */
let modelSort: ModelSort = store.loadModelSort();
let keyInfo: KeyInfo | null = null;
let keyInfoFailed = false;
/**
 * The replies arriving now, by seat. Usually one seat speaks at a time; in an independent
 * round ("…independently, team") all of them speak at once. `woken`: the seat was asleep, and
 * a line everyone sees says it woke for this reply.
 */
const busy = new Map<string, { entryId: string; controller: AbortController; woken: boolean }>();
/**
 * A round in progress ("…, team", or a list of names): every participant speaking once,
 * one after another, or (`parallel`, for an independent round) all at once.
 */
let round: { cancelled: boolean; parallel: boolean } | null = null;
/** Participants asking one another to reply next ("…, Grok?" at the end of a reply): see followHandOffs. */
let chain: { cancelled: boolean } | null = null;
/** Is a reply (or a round of them, or a chain) under way? */
const occupied = () => busy.size > 0 || round !== null || chain !== null;
/** Is this entry a reply still arriving? */
const arriving = (entryId: string) => [...busy.values()].some((b) => b.entryId === entryId);
const canStore = store.storageWorks();

// ---------------------------------------------------------------------------
// Small DOM helpers

function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Dialog: missing element #${id}`);
  return el as T;
}

type AttrValue = string | number | boolean | undefined | ((ev: Event) => void);
type Child = Node | string | null | undefined | false;

/** Create an element: h("button", { class: "primary", onclick: fn }, "Speak"). */
function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, AttrValue> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [key, val] of Object.entries(attrs)) {
    if (val === undefined || val === false) continue;
    if (typeof val === "function") el.addEventListener(key.slice(2), val);
    else if (key === "class") el.className = String(val);
    else if (key === "value") (el as HTMLInputElement).value = String(val);
    else if (key === "checked") (el as HTMLInputElement).checked = Boolean(val);
    else if (val === true) el.setAttribute(key, "");
    else el.setAttribute(key, String(val));
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

/**
 * Dialog's version, shown on the welcome screen and in Settings. The second number goes up
 * with each release; between releases a third counts the changes made since (dropped on release).
 */
const VERSION = "2.43.1";

const els = {
  transcript: byId("transcript"),
  sessionCost: byId("session-cost"),
  keyInfo: byId("key-info"),
  banner: byId("banner"),
  composer: byId<HTMLFormElement>("composer"),
  composerText: byId<HTMLTextAreaElement>("composer-text"),
  composerTo: byId<HTMLSelectElement>("composer-to"),
  composerSend: byId<HTMLButtonElement>("composer-send"),
  composerHint: byId("composer-hint"),
  conversation: byId("conversation"),
  attachTray: byId("attach-tray"),
  attachStatus: byId("attach-status"),
  attachButton: byId<HTMLButtonElement>("attach-button"),
  attachInput: byId<HTMLInputElement>("attach-input"),
  seatList: byId("seat-list"),
  modelDialog: byId<HTMLDialogElement>("model-dialog"),
  modelTitle: byId("model-title"),
  modelSearch: byId<HTMLInputElement>("model-search"),
  modelSort: byId<HTMLSelectElement>("model-sort"),
  modelResults: byId("model-results"),
  modelCount: byId("model-count"),
  modelRefresh: byId<HTMLButtonElement>("model-refresh"),
  modelCancel: byId<HTMLButtonElement>("model-cancel"),
  brand: byId("brand"),
  brandVersion: byId("brand-version"),
  brandReadme: byId<HTMLAnchorElement>("brand-readme"),
  btnSave: byId<HTMLButtonElement>("btn-save"),
  btnRestore: byId<HTMLButtonElement>("btn-restore"),
  restoreDialog: byId<HTMLDialogElement>("restore-dialog"),
  restoreList: byId("restore-list"),
  restoreAdd: byId<HTMLButtonElement>("restore-add"),
  restoreStatus: byId("restore-status"),
  restoreCancel: byId<HTMLButtonElement>("restore-cancel"),
  btnNew: byId<HTMLButtonElement>("btn-new"),
  btnSettings: byId<HTMLButtonElement>("btn-settings"),
  btnAddSeat: byId<HTMLButtonElement>("btn-add-seat"),
  dialog: byId<HTMLDialogElement>("settings-dialog"),
  setVersion: byId("set-version"),
  setKey:byId<HTMLInputElement>("set-key"),
  setKeyProblem: byId<HTMLElement>("set-key-problem"),
  setKeyShow: byId<HTMLButtonElement>("set-key-show"),
  setLocal: byId<HTMLInputElement>("set-local"),
  creditInfo: byId("credit-info"),
  setName: byId<HTMLInputElement>("set-name"),
  setAbout: byId<HTMLTextAreaElement>("set-about"),
  setRules: byId<HTMLTextAreaElement>("set-rules"),
  setRulesReset: byId<HTMLButtonElement>("set-rules-reset"),
  setSaveFile: byId<HTMLButtonElement>("set-save-file"),
  setRestoreFile: byId<HTMLButtonElement>("set-restore-file"),
  setRestoreInput: byId<HTMLInputElement>("set-restore-input"),
  setIncludeKeys: byId<HTMLInputElement>("set-include-keys"),
  setFileStatus: byId("set-file-status"),
  folderInput: byId<HTMLInputElement>("folder-input"),
};

// ---------------------------------------------------------------------------
// Markdown rendering (replies are Markdown, often with LaTeX math; this turns them into safe HTML)

DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "A") {
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener noreferrer");
  }
});

document.head.append(h("style", {}, MATH_CSS));
const markdown = new Marked(mathExtension(mathHtml));
/** For a reply still arriving: its math is shown as written until the reply is complete. */
const arrivingMarkdown = new Marked(mathExtension(mathSource));

function renderMarkdown(text: string, keepLineBreaks: boolean, arriving = false): string {
  const html = (arriving ? arrivingMarkdown : markdown).parse(text, { async: false, gfm: true, breaks: keepLineBreaks }) as string;
  return DOMPurify.sanitize(html);
}

// ---------------------------------------------------------------------------
// Saving

let warnedStorage = false;
let saveTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * Save after a finished change (a field left, a menu choice, Settings closed): whatever has
 * changed in the participants or their instructions shows up in the conversation.
 */
function persist(): void {
  if (noteChanges(session, settings)) renderTranscript();
  save();
}

function save(): void {
  clearTimeout(saveTimer);
  const ok = store.saveSettings(settings) && store.saveSession(session);
  if (!ok && !warnedStorage) {
    warnedStorage = true;
    updateBanner();
  }
  keepRecentSoon();
}

// The conversation is also kept among the recent ones (see recent.ts), a second after the
// latest change, so a burst of changes is written once; and at once when the page is hidden
// or closed, or before New conversation clears it.

let recentTimer: ReturnType<typeof setTimeout> | undefined;

function keepRecentSoon(): void {
  clearTimeout(recentTimer);
  recentTimer = session.entries.length ? setTimeout(keepRecentNow, 1000) : undefined;
}

/** Keep the conversation now, if a change since it was last kept is waiting. */
function keepRecentNow(): void {
  if (recentTimer === undefined) return;
  clearTimeout(recentTimer);
  recentTimer = undefined;
  void recent.keepRecent(store.recentId(), store.conversationData(session, settings));
}

/** Save shortly after typing stops, rather than on every keystroke. */
function persistSoon(): void {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 400);
}

// ---------------------------------------------------------------------------
// Lookups

const seatById = (id: string): Seat | undefined => settings.seats.find((s) => s.id === id);
const seatCost = (id: string): number => totalCost(session.entries.filter((e) => e.speaker === id));
const hasKey = (): boolean => settings.apiKey.trim() !== "";
/** Is there an LM Studio address in Settings? */
const hasLocal = (): boolean => settings.localServer.trim() !== "";

/** "$4", "$0.75"; "varies" for a router's price (OpenRouter lists it as -1). */
function priceText(n: number): string {
  return n < 0 ? "varies" : "$" + String(Number(n.toFixed(2)));
}

// ---------------------------------------------------------------------------
// Top bar and banner

/** Where OpenRouter sells credit. */
const CREDITS_PAGE = "https://openrouter.ai/settings/credits";

function renderTopbar(): void {
  els.sessionCost.textContent = `This conversation: ${formatCost(totalCost(session.entries))}`;
  // A link to OpenRouter's Credits page, which shows the account's remaining credit. OpenRouter
  // tells that only to a management key, and refuses a management key sent from a browser.
  els.creditInfo.replaceChildren(
    ...(settings.apiKey.trim()
      ? [h("a", { href: CREDITS_PAGE, target: "_blank", rel: "noopener noreferrer", title: "See your remaining credit, or add more, on OpenRouter's Credits page" }, "Credits")]
      : []),
  );

  // What OpenRouter tells an ordinary key: its own spending (this month, all time) and its cap.
  if (keyInfo) {
    els.keyInfo.textContent = `This month: ${formatCost(keyInfo.usageMonthly)}`;
    const limit =
      keyInfo.limit === null
        ? "It has no spending limit."
        : `Its limit is ${formatCost(keyInfo.limit)}` +
          (keyInfo.limitReset ? `, resetting ${keyInfo.limitReset}` : ", never resetting") +
          (keyInfo.remaining !== null ? `, with ${formatCost(keyInfo.remaining)} of it unused` : "") +
          ". A limit is a cap, not money in your account.";
    els.keyInfo.title =
      `Spent with this API key this calendar month: ${formatCost(keyInfo.usageMonthly)} (months begin at midnight UTC). ` +
      `All time: ${formatCost(keyInfo.usage)}. ${limit}`;
  } else {
    els.keyInfo.textContent = keyInfoFailed ? "Couldn't check this key's spending" : "";
    els.keyInfo.removeAttribute("title");
  }
  updateSaveButton();
}

/** Turns ticked for saving (by id). Kept only while the page is open. */
const picked = new Set<string>();

// Under the name at the top: nothing (0), the version (1) or a link to the README (2).
let brandStep = 0;
let brandTurns: number | undefined;
let versionUntilTurn = false;

function setBrandStep(step: number): void {
  brandStep = step;
  els.brandVersion.hidden = step !== 1;
  els.brandReadme.hidden = step !== 2;
  const title = ["Show Dialog's version", "Show a link to the README", "Hide the link to the README"][step]!;
  for (const b of els.brand.querySelectorAll("button")) {
    b.title = title;
    b.setAttribute("aria-expanded", String(step > 0));
  }
}

/** The version shows after a reload or once the conversation is empty, and goes with the next turn (unless you've clicked since). */
function showVersionUntilNextTurn(): void {
  const turns = session.entries.filter((e) => e.speaker !== "stage").length;
  if (brandTurns === undefined || (turns === 0 && brandTurns > 0)) {
    setBrandStep(1);
    versionUntilTurn = true;
  } else if (versionUntilTurn && turns > brandTurns) {
    setBrandStep(0);
    versionUntilTurn = false;
  }
  brandTurns = turns;
}

/** "Save All", or "Save Selected" while any turn is ticked; and Restore… only while the conversation is empty. */
function updateSaveButton(): void {
  showVersionUntilNextTurn();
  for (const id of picked) if (!session.entries.some((e) => e.id === id)) picked.delete(id);
  const n = picked.size;
  els.btnSave.textContent = n ? "Save Selected" : "Save All";
  els.btnSave.title = n
    ? `Save the ${n === 1 ? "ticked turn" : `${n} ticked turns`} as an HTML file. Untick them all to save everything.`
    : "Save the whole conversation as an HTML file. Tick the box beside particular turns to save just those.";
  els.btnSave.disabled = session.entries.length === 0;
  els.btnRestore.hidden = session.entries.length > 0;
}

function updateBanner(): void {
  const msgs: string[] = [];
  if (!canStore || warnedStorage) {
    msgs.push("Your browser isn't letting Dialog save, so this conversation and your settings will be lost when the page closes.");
  }
  if (!hasKey() && !hasLocal()) msgs.push("Add your OpenRouter API key in Settings to begin.");
  els.banner.hidden = msgs.length === 0;
  els.banner.textContent = msgs.join(" ");
}

// ---------------------------------------------------------------------------
// The conversation

/**
 * Is the conversation following the latest words? Yes until you scroll up from the bottom,
 * and again once you scroll back down to it (see followScrolling). Arriving text is scrolled
 * into view only while it is; otherwise the conversation stays where you put it.
 */
let following = true;
let lastScrollTop = 0;

/**
 * Until when a move isn't yours: for a moment after the conversation is drawn afresh (you add
 * a message, a reply ends), the browser (Safari) can still move it by itself, back to where an
 * earlier drawing left it. Such a move is undone: the conversation goes back to where Dialog
 * put it (lastScrollTop). Touching the conversation ends this.
 */
let settlingUntil = 0;
const SETTLING_MS = 1000;

/**
 * On each scroll of the conversation. Only a move upward stops the following: the window or
 * the panels around the conversation changing size can leave it short of the bottom without
 * your having scrolled at all.
 */
function followScrolling(): void {
  const t = els.transcript;
  const top = t.scrollTop;
  if (performance.now() < settlingUntil && top !== lastScrollTop) {
    t.scrollTop = lastScrollTop; // see settlingUntil
    return;
  }
  if (atBottom()) {
    following = true;
    if (anchorId && !arriving(anchorId)) anchorId = undefined; // you've read to its end
  } else if (top < lastScrollTop) {
    following = false;
  }
  lastScrollTop = top;
}

function atBottom(): boolean {
  const t = els.transcript;
  return t.scrollHeight - t.scrollTop - t.clientHeight < 8;
}

function scrollToBottom(): void {
  els.transcript.scrollTop = els.transcript.scrollHeight;
  following = true;
  anchorId = undefined;
}

/**
 * The reply whose beginning the conversation won't scroll past: following a long reply as it
 * arrives stops once its first line reaches the top, so it can be read from the start. It stays
 * the limit after the reply ends, until you have scrolled down to the bottom yourself.
 */
let anchorId: string | undefined;
/** Room left above a reply held at the top, so its time and name aren't against the edge. */
const ANCHOR_ROOM = 12;

/**
 * Follow the latest words: down towards the bottom, but no further than puts the beginning of
 * the reply arriving (see anchorId) at the top. It never scrolls back up.
 */
function followLatest(): void {
  const t = els.transcript;
  if (!anchorId) anchorId = session.entries.find((e) => e.status === "streaming")?.id;
  let target = t.scrollHeight - t.clientHeight;
  const reply = anchorId ? [...t.querySelectorAll<HTMLElement>("article.entry")].find((a) => a.dataset.id === anchorId) : undefined;
  if (reply) target = Math.min(target, t.scrollTop + reply.getBoundingClientRect().top - t.getBoundingClientRect().top - ANCHOR_ROOM);
  else anchorId = undefined; // removed
  if (target > t.scrollTop) t.scrollTop = target;
  following = true;
  lastScrollTop = t.scrollTop;
  if (anchorId && !arriving(anchorId) && atBottom()) anchorId = undefined; // ended, and all in view
}

/**
 * Where you're reading: the first entry still in view at the top of the conversation, and how
 * far its top is from the conversation's top.
 */
function readingPlace(): { id: string; offset: number } | undefined {
  const top = els.transcript.getBoundingClientRect().top;
  for (const a of els.transcript.querySelectorAll<HTMLElement>("article.entry")) {
    const r = a.getBoundingClientRect();
    if (r.bottom > top && a.dataset.id) return { id: a.dataset.id, offset: r.top - top };
  }
  return undefined;
}

/**
 * Keep the place you were reading where it was on the screen: scroll by however far a change
 * above it (a reply growing or drawn whole, say) has moved it. The browser could do this by
 * itself (scroll anchoring) but it is turned off for the conversation, and Safari lacks it.
 */
function holdPlace(place: { id: string; offset: number } | undefined): void {
  if (!place) return;
  const t = els.transcript;
  const a = t.querySelector<HTMLElement>(`article.entry[data-id="${place.id}"]`);
  if (!a) return; // removed
  const moved = a.getBoundingClientRect().top - t.getBoundingClientRect().top - place.offset;
  if (!moved) return;
  t.scrollTop += moved;
  lastScrollTop = t.scrollTop; // not you scrolling (see followScrolling)
}

/** A link to one of OpenRouter's pages, opened in a new tab. */
const openRouterLink = (path: string, text: string): HTMLElement =>
  h("a", { href: `https://openrouter.ai/${path}`, target: "_blank", rel: "noopener noreferrer" }, text);

/** The welcome step for a first run without a key: how to get an OpenRouter API key, step by step. */
function keySteps(): HTMLElement {
  return h(
    "li",
    {},
    "Get an OpenRouter API key; the participants speak through OpenRouter, which passes your messages to each model’s maker:",
    h(
      "ol",
      {},
      h("li", {}, "Go to ", openRouterLink("", "openrouter.ai"), " and sign up (or sign in), with Google, GitHub or an email address."),
      h(
        "li",
        {},
        "On the ",
        openRouterLink("settings/credits", "Credits page"),
        ", add a little credit with a card; $10 lasts a good while. OpenRouter adds a 5.5% fee, and unused credit expires after a year.",
      ),
      h(
        "li",
        {},
        "On the ",
        openRouterLink("settings/keys", "Keys page"),
        ", create a key. Name it Dialog, and give it a credit limit (for instance $10 a month): " +
          "it caps what Dialog can ever spend, and can reset daily, weekly or monthly.",
      ),
      h(
        "li",
        {},
        "Copy the key (it starts sk-or-v1-) as soon as it’s shown: OpenRouter shows it only once. " +
          "If you lose it, delete it on the Keys page and create another.",
      ),
      h(
        "li",
        {},
        "Here, open Settings (top right), paste the key into OpenRouter API key, and click Done. " +
          "It is kept only in this browser on this computer, and sent only to OpenRouter.",
      ),
      h(
        "li",
        {},
        "From then on the top bar shows what this conversation has cost, and what the key has spent this month; " +
          "its Credits link opens OpenRouter’s Credits page, which shows your remaining credit.",
      ),
    ),
    "While you’re in Settings, put in your name" +
      (settings.humanName === defaultSettings().humanName ? ` (until then the participants call you ${settings.humanName})` : "") +
      " and a few words about yourself. For models running in LM Studio on this computer you need no key: put its server’s address in Settings instead.",
  );
}

/** The welcome screen shown while the conversation is empty: the engraving and how to begin. */
function emptyState(): HTMLElement {
  const figure = byId<HTMLTemplateElement>("welcome-figure").content.cloneNode(true);
  return h(
    "div",
    { class: "empty" },
    figure as DocumentFragment,
    h(
      "div",
      { class: "how" },
      h("h2", {}, "Start a dialogue"),
      h(
        "ol",
        {},
        hasKey() || hasLocal() ? null : keySteps(),
        settings.seats.length
          ? null
          : h(
              "li",
              {},
              "Add participants: press + Add a seat, under Participants on the right, and choose a model. " +
                "Each new seat is named after its model (you can rename it). Add as many as you like, including several of the same model.",
            ),
        h("li", {}, "If you like, give each participant a role: open Role on its card. A role is standing instructions only that participant sees."),
        h(
          "li",
          {},
          "Every participant also follows the house rules: how the group talks, and how each one should think and contribute. " +
            "You can read and edit them in Settings.",
        ),
        h(
          "li",
          {},
          "Write below. Return adds what you’ve typed and asks a participant to reply: the one named at the end of your message " +
            "(“…what do you think, Grok?”), or else whoever spoke last; the note beside the button shows who. " +
            `${ADD_KEY} or Add to conversation just adds it, and no one replies until you press a participant’s Speak button. ` +
            `${NEWLINE_KEY} starts a new line. To have one participant answer another, press Speak on the one who should answer.`,
        ),
        h(
          "li",
          {},
          "To ask several, end with their names (“…, Claude and Gemini”): just those reply, once each, in the order named. " +
            "End with “team” and every participant replies once, in turn. Add “independently” or “in parallel” " +
            "(“…independently, team”) and they all reply at once, each without seeing the others’ replies. " +
            "Tick Sleep on a card to have that participant sit out “team” rounds; it still replies if you name it.",
        ),
        h("li", {}, "To speak to one participant privately, choose it under To. It replies at once, and the others never see the exchange."),
        h(
          "li",
          {},
          "Ask a participant for a file (a document, a table, a drawing, a small web page) and it appears under the reply, " +
            "with buttons to open or save it. The others see it too, until you remove it.",
        ),
        h(
          "li",
          {},
          "Save All saves the whole conversation as a web page, private exchanges included and marked. " +
            "To save only some turns, tick the box beside each one; the button then reads Save Selected. " +
            "Either file can be resumed later, with the same participants: press Restore… at the top, before the conversation starts.",
        ),
      ),
      h(
        "p",
        { class: "how-readme" },
        "Everything else is explained in the ",
        h("a", { href: "README.html", target: "_blank", rel: "noopener" }, "README"),
        " (it opens in a new tab; keep README.html in the same folder as this page).",
      ),
      h(
        "p",
        { class: "how-note" },
        "A note: the participants are the same models as in their makers’ own chat apps (ChatGPT, Claude, Gemini and the rest), " +
          "but they don’t get those apps’ hidden instructions. Each gets Dialog’s house rules, what you’ve written about yourself " +
          "and its role instead, so its answers may differ from what the app would say.",
      ),
      h("p", { class: "how-version" }, `Version ${VERSION}`),
    ),
  );
}

/** Replies whose full particulars are showing (by id). Kept only while the page is open. */
const opened = new Set<string>();

/** Replies whose thinking is showing (by id). Kept only while the page is open. */
const thinkingOpen = new Set<string>();

/** Attached text files whose contents are showing (by attachment id). Kept only while the page is open. */
const textFileOpen = new Set<string>();

/** An attached text file, its contents folded up under its name until opened (and only then put in the page). */
function textFileBox(a: Attachment, note: string): HTMLElement {
  const text = h("pre", { class: "file-text" });
  const fill = () => {
    text.textContent = box.open ? (a.data ?? "") : "";
  };
  const box = h(
    "details",
    {
      class: "file",
      open: textFileOpen.has(a.id),
      ontoggle: () => {
        if (box.open) textFileOpen.add(a.id);
        else textFileOpen.delete(a.id);
        fill();
      },
    },
    h("summary", {}, h("span", { class: "file-name" }, describeAttachment(a)), note ? h("span", { class: "file-note" }, ` ${note}`) : null),
    text,
  );
  fill();
  return box;
}

/** A reply's thinking, folded up under a "Thinking" line until opened. */
function thinkingBox(e: Entry): HTMLElement {
  const box = h(
    "details",
    {
      class: "thinking",
      open: thinkingOpen.has(e.id),
      ontoggle: () => {
        if (box.open) thinkingOpen.add(e.id);
        else thinkingOpen.delete(e.id);
        fillThinking(box, e);
      },
    },
    h("summary", {}, "Thinking"),
    h("div", { class: "thought" }),
  );
  fillThinking(box, e);
  return box;
}

/**
 * The thinking so far, written out only while it is open. The line reads "Thinking…" while
 * the thinking is still arriving (no reply text yet), and "Thinking" once it is complete.
 */
function fillThinking(box: HTMLDetailsElement, e: Entry): void {
  const summary = box.querySelector("summary");
  if (summary) summary.textContent = e.status === "streaming" && !e.text ? "Thinking…" : "Thinking";
  const thought = box.querySelector<HTMLElement>(".thought");
  if (thought) thought.innerHTML = box.open ? renderMarkdown(e.thinking ?? "", false, e.status === "streaming") : "";
}

/** Replies whose record (host and pages read) is being asked of OpenRouter now (by id). */
const hostLookups = new Set<string>();

/**
 * Tapping a reply's cost and speed: show its full particulars below the text, or hide them
 * again. Opening them asks OpenRouter for the host and pages read, if not known yet, and
 * scrolls just far enough to show them (below a long reply, they would open out of sight).
 */
function toggleDetails(e: Entry, article: HTMLElement): void {
  if (opened.has(e.id)) opened.delete(e.id);
  else opened.add(e.id);
  const open = opened.has(e.id);
  if (open) void lookUpHost(e);
  const fresh = renderEntry(e);
  article.replaceWith(fresh);
  // When opening, the focus mustn't scroll: Safari would take the view back up to the
  // focused button, at the top of a long reply, after the particulars were scrolled into view.
  (fresh.querySelector<HTMLElement>("button.glance") ?? fresh.querySelector<HTMLElement>("button.foot"))?.focus({ preventScroll: open });
  const box = fresh.querySelector<HTMLElement>("button.foot.open");
  if (box && typeof box.scrollIntoView === "function") box.scrollIntoView({ block: "nearest" });
}

/**
 * Ask OpenRouter which host ran a reply and, if it used the web, how many pages it read, and
 * keep the answers with it. Whatever it can't say is left out, and asked again the next time
 * the particulars are opened.
 */
async function lookUpHost(e: Entry): Promise<void> {
  const pagesUnknown = e.usage !== undefined && e.usage.pagesRead === undefined && webUseText(e.usage) !== "";
  if ((e.host && !pagesUnknown) || !e.requestId || !hasKey() || hostLookups.has(e.id)) return;
  hostLookups.add(e.id);
  try {
    const record = await fetchGeneration(settings.apiKey.trim(), e.requestId);
    if (record?.host) e.host = record.host;
    if (record?.pagesRead !== undefined && e.usage) e.usage.pagesRead = record.pagesRead;
    if (record) persist();
  } catch {
    /* unreachable: leave it out */
  }
  hostLookups.delete(e.id);
  // Redraw the reply, if it's still there, keeping the focus where it was. Putting the focus
  // back mustn't scroll: Safari would take the view back up to the button at the top of a long
  // reply, away from the particulars just scrolled into view.
  const article = [...els.transcript.querySelectorAll<HTMLElement>("article.entry")].find((a) => a.dataset.id === e.id);
  if (!article) return;
  const focused = article.contains(document.activeElement);
  const fresh = renderEntry(e);
  article.replaceWith(fresh);
  if (focused) (fresh.querySelector<HTMLElement>("button.glance") ?? fresh.querySelector<HTMLElement>("button.foot"))?.focus({ preventScroll: true });
}

/**
 * A reply's cost, item by item, in a little table (of spans, as it sits inside a button).
 * "about" has a column of its own, so that the amounts line up.
 */
function costTable(rows: CostRow[]): HTMLElement {
  return h(
    "span",
    { class: "costs" },
    ...rows.flatMap((r) => {
      const cls = r.item === "Total" ? " total" : "";
      return [
        h("span", { class: "item" + cls }, r.item),
        h("span", { class: "tokens" + cls }, r.tokens),
        h("span", { class: "note" + cls }, r.note),
        h("span", { class: "about" + cls }, r.about ? "about" : ""),
        h("span", { class: "amount" + cls }, r.amount),
      ];
    }),
  );
}

/** A reply's speed, row by row, under "Speed:": what, the figure (lined up on the right), and its unit. */
function speedTable(rows: SpeedRow[]): HTMLElement {
  return h(
    "span",
    { class: "speeds" },
    ...rows.flatMap((r) => [h("span", { class: "item" }, r.item), h("span", { class: "value" }, r.value), h("span", { class: "unit" }, r.unit)]),
  );
}

/** For pointing at a participant's name: the model that answered and the thinking level asked for. */
function replyModelTitle(e: Entry): string | undefined {
  const model = e.model ?? e.seatModel;
  const thinking =
    e.seatEffort === undefined ? "" : `thinking: ${thinkingLabel({ effort: e.seatEffort }, modelInfo(e.seatModel ?? model ?? ""))}`;
  return [model, thinking].filter(Boolean).join(", ") || undefined;
}

/** The box for choosing a turn for Save Selected. */
function pickBox(e: Entry): HTMLElement {
  return h("input", {
    type: "checkbox",
    class: "pick",
    checked: picked.has(e.id),
    title: "Tick to save this turn with Save Selected",
    "aria-label": "Select this turn for saving",
    onchange: (ev) => {
      if ((ev.target as HTMLInputElement).checked) picked.add(e.id);
      else picked.delete(e.id);
      updateSaveButton();
    },
  });
}

/** Stage directions whose change is showing (by id). Kept only while the page is open. */
const changeOpen = new Set<string>();

/** One version of a change: the lines that differ, with "…" where it runs on into lines that didn't. */
function changeSide(label: string, text: string, above: boolean, below: boolean): HTMLElement {
  return h(
    "div",
    { class: "side" },
    h("div", { class: "side-label" }, label),
    h("div", { class: "side-text" }, [above ? "…\n" : "", text || "(nothing)", below ? "\n…" : ""].join("")),
  );
}

/** A stage direction's line, with a triangle to open the full change when the line doesn't say it all. */
function directionBody(e: Entry): HTMLElement {
  const line = `(${e.text})`;
  if (!e.change) return h("div", { class: "body" }, line);
  const part = changedPart(e.change);
  const box = h(
    "details",
    {
      class: "body",
      open: changeOpen.has(e.id),
      ontoggle: () => {
        if (box.open) changeOpen.add(e.id);
        else changeOpen.delete(e.id);
      },
    },
    h("summary", {}, line),
    changeSide("Was", part.before, part.cutAbove, part.cutBelow),
    changeSide("Now", part.after, part.cutAbove, part.cutBelow),
  );
  return box;
}

/** A stage direction: just its time and its line, set apart from what's said. It can't be removed. */
function renderDirection(e: Entry): HTMLElement {
  return h(
    "article",
    { class: `entry stage${e.privateWith ? " private" : ""}`, "data-id": e.id },
    h("header", {}, h("span", { class: "stamp" }, pickBox(e), h("span", { class: "time", title: "When this happened" }, formatTime(new Date(e.time))))),
    directionBody(e),
  );
}

function renderEntry(e: Entry): HTMLElement {
  if (e.speaker === "stage") return renderDirection(e);
  const isHuman = e.speaker === "human";
  const color = e.speakerColor ?? (isHuman ? undefined : seatById(e.speaker)?.color);
  const streaming = e.status === "streaming";
  const classes = ["entry", isHuman ? "human" : "bot"];
  if (e.privateWith) classes.push("private");
  if (e.aside) classes.push("for-readers");
  if (e.status === "error") classes.push("error");
  if (streaming) classes.push("streaming");

  // A private exchange is marked like a stage direction in a printed play.
  let direction: string | undefined = e.independent ? "(answering independently)" : undefined;
  if (e.addressedTo && !e.privateWith) direction = `(${addresseeLabel(e.addressedTo)})`;
  const privately = privateLabel(e, settings.seats, settings.humanName);
  if (privately) direction = `(${privately})`;
  if (e.aside) direction = `(${ASIDE_LABEL})`;

  const body = h("div", { class: "body" });
  if (streaming) fillArrivingBody(body, e);
  else {
    body.innerHTML = renderMarkdown(e.text, isHuman);
    if (!isHuman) addCopyButtons(body);
  }
  if (!streaming && !e.text.trim() && (e.attachments?.length || e.made?.length)) body.hidden = true; // just files

  // What the reply cost and how fast it came: two lines in the margin, level with the end of the text.
  // Tapping (or clicking) them shows the full particulars below the text; tapping again hides them.
  const glance: HTMLElement[] = [];
  if (e.cost !== undefined) glance.push(h("span", { class: "cost" }, formatCost(e.cost)));
  const speed = turnSpeed(e);
  if (speed) glance.push(h("span", { class: "speed" }, speedLabel(speed)));
  const stopped = e.status === "stopped";
  const details = (glance.length || stopped) && !streaming ? turnDetails(e, allModels(), hostLookups.has(e.id)) : [];
  const open = details.length > 0 && opened.has(e.id);
  const toggle = () => toggleDetails(e, article);
  const more = () => h("span", { class: "more", "aria-hidden": "true" }, open ? "▾" : "▸");
  let glanceBox: HTMLElement | null = null;
  if (glance.length && details.length) {
    const last = glance.pop()!;
    glanceBox = h(
      "button",
      {
        type: "button",
        class: "glance",
        "aria-expanded": open ? "true" : "false",
        "aria-label": open ? undefined : "Show this reply's model, token counts and speed",
        onclick: toggle,
      },
      ...glance,
      h("span", {}, last, " ", more()),
    );
  } else if (glance.length) {
    glanceBox = h("div", { class: "glance" }, ...glance);
  }

  const article = h(
    "article",
    { class: classes.join(" "), "data-id": e.id, style: color ? `--seat-color: ${color}` : undefined },
    h(
      "header",
      {},
      h(
        "span",
        { class: "stamp" },
        isFinished(e) ? pickBox(e) : null,
        h("span", { class: "time", title: "When this turn began" }, formatTime(new Date(e.time))),
      ),
      h("span", { class: "who", title: isHuman ? undefined : replyModelTitle(e) }, e.speakerName),
      direction ? h("span", { class: "direction" }, direction) : null,
      glanceBox,
    ),
    h(
      "button",
      {
        class: "del",
        type: "button",
        title: "Remove this entry (no participant will see it from now on)",
        "aria-label": "Remove entry",
        disabled: streaming,
        onclick: () => deleteEntry(e.id),
      },
      "×",
    ),
    e.thinking ? thinkingBox(e) : null,
    body,
  );

  if (e.citations && e.citations.length) {
    article.append(
      h(
        "div",
        { class: "sources" },
        "Sources:",
        h("ul", {}, ...e.citations.map((c) => h("li", {}, h("a", { href: c.url, target: "_blank", rel: "noopener noreferrer" }, c.title || c.url)))),
      ),
    );
  }
  if (e.attachments && e.attachments.length) {
    article.append(
      h(
        "div",
        { class: "files" },
        ...e.attachments.map((a) => {
          const note = !a.data ? "No longer available." : a.unsaved ? "Not saved; lost when this page closes." : "";
          if (a.kind === "text" && a.data) return textFileBox(a, note);
          return h(
            "div",
            { class: "file" + (a.data ? "" : " missing") },
            a.kind === "image" && a.data ? h("img", { src: a.data, alt: a.name }) : null,
            h("span", { class: "file-name" }, describeAttachment(a)),
            note ? h("span", { class: "file-note" }, note) : null,
          );
        }),
      ),
    );
  }
  if (e.made?.length) article.append(madeFilesBox(e));
  if (e.error) {
    article.append(h("div", { class: "err" }, h("span", {}, e.error)));
  }

  // After the text: the full particulars when they're open, or else whether the reply was cut short.
  if (open) {
    article.append(
      h(
        "button",
        { type: "button", class: "foot open", "aria-expanded": "true", onclick: toggle },
        ...details.map((line) =>
          typeof line === "string" ? h("span", { class: "detail" }, line) : Array.isArray(line) ? costTable(line) : speedTable(line.speed),
        ),
        more(),
      ),
    );
  } else if (stopped && details.length && !glanceBox) {
    // Stopped before any cost or speed came: the only way to the particulars.
    article.append(
      h(
        "button",
        { type: "button", class: "foot", "aria-expanded": "false", "aria-label": "Show this reply's particulars", onclick: toggle },
        h("span", {}, "stopped early"),
        more(),
      ),
    );
  } else if (stopped) {
    article.append(h("div", { class: "foot" }, h("span", {}, "stopped early")));
  }
  return article;
}

const COPY_ICON =
  '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 3.5v-.5a1.5 1.5 0 0 0-1.5-1.5H4a1.5 1.5 0 0 0-1.5 1.5v5A1.5 1.5 0 0 0 4 9.5h.5"/></svg>';
const COPIED_ICON =
  '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 8.5l3 3 7-7"/></svg>';

/** Each block of text in a finished reply (a code block) gets a small button beside it, in the right margin, that copies it. */
function addCopyButtons(body: HTMLElement): void {
  for (const pre of body.querySelectorAll("pre")) {
    const box = h("div", { class: "code-block" });
    pre.replaceWith(box);
    const button = h("button", { type: "button", class: "copy-code", title: "Copy", "aria-label": "Copy this block" });
    button.innerHTML = COPY_ICON;
    let timer: ReturnType<typeof setTimeout> | undefined;
    button.addEventListener("click", () => {
      const text = (pre.textContent ?? "").replace(/\n$/, "");
      void navigator.clipboard?.writeText(text).then(() => {
        button.innerHTML = COPIED_ICON;
        button.title = "Copied";
        clearTimeout(timer);
        timer = setTimeout(() => {
          button.innerHTML = COPY_ICON;
          button.title = "Copy";
        }, 1500);
      });
    });
    box.append(pre, button);
  }
}

/**
 * A reply still arriving: its text so far, without the files it is writing, and a line
 * saying which files are done and which is being written. Until anything at all arrives,
 * "waiting for <name>…" with the time waited (kept counting by tickWaiting); once thinking
 * arrives, the Thinking line above says so instead.
 */
function fillArrivingBody(body: HTMLElement, e: Entry): void {
  const split = splitFiles(e.text, true);
  body.innerHTML = split.text ? renderMarkdown(split.text, false, true) : "";
  if (!split.text && !split.files.length && !split.writing && !e.thinking) {
    body.append(h("span", { class: "waiting" }, waitingLabel(e.speakerName, Date.now() - Date.parse(e.time))));
  }
  const done = split.files.map((f) => f.name);
  if (done.length || split.writing) {
    const parts = [done.length ? `Made ${done.join(", ")}.` : "", split.writing ? `Writing ${split.writing.name} (${formatBytes(split.writing.size)} so far)…` : ""];
    body.append(h("p", { class: "writing" }, parts.filter(Boolean).join(" ")));
  }
}

let waitTicker: ReturnType<typeof setInterval> | undefined;

/**
 * Once a reply has begun: twice a second, bring the time on each "waiting for …" line up to
 * date. Stops by itself once no reply is waiting (anything arriving ends the wait).
 */
function tickWaiting(): void {
  waitTicker ??= setInterval(() => {
    let waiting = false;
    for (const e of session.entries) {
      if (e.status !== "streaming") continue;
      const line = els.transcript.querySelector(`[data-id="${e.id}"] .waiting`);
      if (!line) continue;
      line.textContent = waitingLabel(e.speakerName, Date.now() - Date.parse(e.time));
      waiting = true;
    }
    if (!waiting) {
      clearInterval(waitTicker);
      waitTicker = undefined;
    }
  }, 500);
}

/** The files a participant made in a reply, each with Open, Save and × (remove). */
function madeFilesBox(e: Entry): HTMLElement {
  const replaced = replacedFiles(session.entries);
  return h(
    "div",
    { class: "made" },
    ...(e.made ?? []).map((f) => {
      const gone = f.removed || f.data === undefined;
      const notes: string[] = [];
      if (f.removed) notes.push("Removed; no participant sees it now.");
      else if (f.data === undefined) notes.push("No longer available.");
      else {
        if (replaced.has(f.id)) notes.push("A later version replaces this one.");
        if (f.incomplete) notes.push("May be incomplete: the reply ended before the file did.");
        if (f.unsaved) notes.push("Not saved; lost when this page closes.");
      }
      const preview =
        f.kind === "svg" && !gone
          ? h("img", { class: "made-preview", src: svgDataUrl(f.data!), alt: "", onclick: () => openMadeFile(f) })
          : null;
      return h(
        "div",
        { class: `made-file kind-${f.kind}` + (gone ? " gone" : "") + (replaced.has(f.id) ? " replaced" : "") },
        preview,
        h(
          "div",
          { class: "made-info" },
          h("span", { class: "made-name" }, describeMadeFile(f)),
          notes.length ? h("span", { class: "made-note" }, notes.join(" ")) : null,
          gone
            ? null
            : h(
                "span",
                { class: "made-actions" },
                h("button", { type: "button", title: openTitle(f), onclick: () => openMadeFile(f) }, "Open"),
                h("button", { type: "button", title: "Save this file on your computer", onclick: () => void saveMadeFile(f) }, "Save…"),
                h(
                  "button",
                  {
                    type: "button",
                    class: "danger",
                    title: "Remove this file: no participant will see it from now on",
                    "aria-label": `Remove ${f.name}`,
                    disabled: arriving(e.id),
                    onclick: () => removeMadeFile(e, f),
                  },
                  "×",
                ),
              ),
        ),
      );
    }),
  );
}

function openTitle(f: MadeFile): string {
  return f.kind === "html"
    ? "Open this web page in a new tab, walled off from Dialog"
    : f.kind === "svg"
      ? "Open this drawing in a new tab"
      : f.kind === "md"
        ? "Open this file, formatted, in a new tab"
        : "Open this file in a new tab";
}

/** An SVG drawing as an image address (shown as an image, any script in it never runs). */
function svgDataUrl(svg: string): string {
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
}

const FILE_TYPES: Record<MadeKind, { mime: string; description: string }> = {
  html: { mime: "text/html;charset=utf-8", description: "Web page" },
  svg: { mime: "image/svg+xml;charset=utf-8", description: "SVG drawing" },
  md: { mime: "text/markdown;charset=utf-8", description: "Markdown text" },
  txt: { mime: "text/plain;charset=utf-8", description: "Text" },
};

/** Save a participant's file (a web page goes through the pretty-printer first). */
async function saveMadeFile(f: MadeFile): Promise<void> {
  if (f.data === undefined) return;
  const t = FILE_TYPES[f.kind];
  await download(f.kind === "html" ? prettyHtml(f.data) : f.data, f.name, t.mime, t.description);
}

/** The page a participant's file is shown as, inside the walled-off frame of a new tab. */
function viewerDocument(f: MadeFile): string {
  const data = f.data ?? "";
  if (f.kind === "html") return data;
  const page = (title: string, style: string, body: string) =>
    `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>${style}</style></head><body>${body}</body></html>`;
  if (f.kind === "svg") {
    return page(
      f.name,
      "html,body{margin:0;height:100%;background:#fff}body{display:grid;place-items:center}img{max-width:100%;max-height:100%}",
      `<img src="${escapeHtml(svgDataUrl(data))}" alt="${escapeHtml(f.name)}">`,
    );
  }
  const reading =
    "body{max-width:46rem;margin:2rem auto;padding:0 1.5rem;font:17px/1.6 'Iowan Old Style',Palatino,Georgia,serif;color:#1e1d1b;background:#fff}" +
    "pre,code{font-family:ui-monospace,Menlo,monospace;font-size:0.88em}pre{white-space:pre-wrap;overflow-wrap:anywhere}" +
    "table{border-collapse:collapse}th,td{border:1px solid #ccc;padding:.25rem .5rem}";
  if (f.kind === "md") return page(f.name, reading, renderMarkdown(data, false));
  return page(f.name, reading, `<pre>${escapeHtml(data)}</pre>`);
}

/**
 * Open a participant's file in a new tab. It is shown inside a walled-off ("sandboxed") frame
 * that counts as a different site, so nothing in it, such as a script in a web page, can
 * reach Dialog or what Dialog keeps in the browser (your keys among it). Only a web page's
 * scripts are allowed to run.
 */
function openMadeFile(f: MadeFile): void {
  if (f.data === undefined) return;
  const tab = window.open("", "_blank");
  if (!tab) {
    alert("The browser didn't open a new tab. Allow pop-up windows for this page, or use Save… instead.");
    return;
  }
  // Links may open in new tabs; only a web page may also run scripts, use forms and offer downloads.
  const popups = "allow-popups allow-popups-to-escape-sandbox";
  const sandbox = f.kind === "html" ? `allow-scripts allow-forms allow-modals allow-downloads ${popups}` : popups;
  tab.document.open();
  tab.document.write(
    `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(f.name)}</title>` +
      `<style>html,body{margin:0;height:100%}iframe{display:block;border:0;width:100%;height:100%}</style></head>` +
      `<body><iframe sandbox="${sandbox}" srcdoc="${escapeHtml(viewerDocument(f))}" title="${escapeHtml(f.name)}"></iframe></body></html>`,
  );
  tab.document.close();
  tab.opener = null; // the new tab keeps no handle on Dialog
}

/** Remove a participant's file: it stays listed, but no participant sees it from now on. */
function removeMadeFile(e: Entry, f: MadeFile): void {
  if (arriving(e.id)) return;
  if (!confirm(`Remove ${f.name}? No participant will see it from now on. (Save it first if you want to keep it.)`)) return;
  f.removed = true;
  delete f.data;
  delete f.unsaved;
  persist();
  renderTranscript();
}

function renderTranscript(forceScroll = false): void {
  const kept = els.transcript.scrollTop;
  const place = readingPlace();
  els.transcript.replaceChildren(
    ...(session.entries.length ? [...session.entries.map(renderEntry), ...costSummaryBox()] : [emptyState()]),
  );
  if (forceScroll) scrollToBottom();
  else {
    // Where you were reading stays put, even if an entry above it was drawn taller or shorter;
    // then, if following, on down to the latest words.
    els.transcript.scrollTop = kept;
    holdPlace(place);
    if (following) followLatest();
  }
  // Where Dialog put the conversation, kept there for a moment (see settlingUntil).
  lastScrollTop = els.transcript.scrollTop;
  settlingUntil = performance.now() + SETTLING_MS;
  updateComposerState(); // who ⌘↩ would ask next may have changed
}

/** Whether the costs-by-participant table under the conversation is open; kept through redraws. */
let summaryOpen = false;

/** Under the conversation: its costs and speeds by participant, folded up under a triangle. */
function costSummaryBox(): HTMLElement[] {
  const summary = costSummary(session.entries, allModels());
  if (!summary) return [];
  const box = h("details", { class: "cost-summary", open: summaryOpen }, h("summary", {}, "Costs by participant"), costSummaryTable(summary));
  box.addEventListener("toggle", () => {
    if (box.open === summaryOpen) return; // a redraw putting it back as it was
    summaryOpen = box.open;
    if (box.open && typeof box.scrollIntoView === "function") box.scrollIntoView({ block: "nearest" });
  });
  return [box];
}

/** The table: a column for each participant (its name in its color), a row for each figure. */
function costSummaryTable(summary: CostSummary): HTMLElement {
  return h(
    "div",
    { class: "scroll" },
    h(
      "table",
      {},
      h(
        "thead",
        {},
        h("tr", {}, h("th", {}), ...summary.columns.map((c) => h("th", { class: "name", style: c.color ? `--seat-color: ${c.color}` : undefined }, c.name))),
      ),
      h("tbody", {}, ...summary.rows.map((r) => h("tr", {}, h("th", {}, r.item), ...r.cells.map((cell) => h("td", {}, cell))))),
    ),
  );
}

/**
 * While replies stream in, redraw only their text, at most once per screen refresh. Several
 * may be arriving at once (an independent round), so every reply with new text since the
 * last refresh is redrawn. A reply that has ended since is skipped: it has already been
 * drawn whole (its math as math), and redrawing it as still arriving would undo that.
 */
let streamFrame = 0;
const streamChanged = new Set<Entry>();
function scheduleStreamUpdate(entry: Entry): void {
  streamChanged.add(entry);
  if (streamFrame) return;
  streamFrame = requestAnimationFrame(() => {
    streamFrame = 0;
    const place = readingPlace(); // a reply growing above it mustn't move what you're reading
    for (const e of streamChanged) {
      if (e.status !== "streaming") continue;
      const body =els.transcript.querySelector(`[data-id="${e.id}"] .body`);
      if (body) fillArrivingBody(body as HTMLElement, e);
      // The thinking: its box is added when the first of it arrives.
      if (body && e.thinking) {
        const box = body.parentElement?.querySelector<HTMLDetailsElement>(":scope > details.thinking");
        if (box) fillThinking(box, e);
        else body.before(thinkingBox(e));
      }
    }
    streamChanged.clear();
    holdPlace(place);
    if (following) followLatest();
  });
}

function deleteEntry(id: string): void {
  if (arriving(id)) return;
  if (!confirm("Remove this entry? None of the participants will see it from now on.")) return;
  session.entries = session.entries.filter((e) => e.id !== id);
  persist();
  renderTranscript();
  renderTopbar();
  updateSeatStatus();
}

function addHumanEntry(
  text: string,
  privateWith?: string | string[],
  attachments?: Attachment[],
  addressedTo?: Addressee,
  aside?: boolean,
  typed?: string,
): void {
  settleChanges(session, settings);
  const asTyped = typed?.trim();
  session.entries.push({
    id: newId(),
    speaker: "human",
    speakerName: settings.humanName,
    privateWith,
    privateNames: privateNamesFor(privateGroup({ privateWith }), settings.seats),
    addressedTo,
    text,
    ...(asTyped && asTyped !== text.trim() ? { typed: asTyped } : {}),
    attachments,
    ...(aside ? { aside } : {}),
    time: new Date().toISOString(),
  });
  persist();
  renderTranscript(true);
  renderTopbar();
  if (attachments?.some((a) => a.unsaved)) {
    showAttachMessage(
      "The browser had no room to store an attached file, so it will be lost when this page closes " +
        "(the participants can use it until then). Removing old files or starting a new conversation frees room.",
    );
  }
}

// ---------------------------------------------------------------------------
// Speaking

/** Can these seats speak? Only LM Studio's models need no OpenRouter key; if one is missing, Settings opens. */
function ensureKey(seats: Seat[] = settings.seats): boolean {
  if (hasKey() || seats.every((s) => isLocalModel(s.model))) return true;
  openSettings();
  els.setKey.focus();
  return false;
}

/** A finished reply: its text, and the files it made (taken out of the text). */
function takeFiles(entry: Entry, raw: string): void {
  const split = splitFiles(raw);
  entry.text = split.text.trim();
  if (split.files.length) entry.made = split.files.map(madeFileFrom);
  // A last line "@Grok" asks Grok to reply next: it comes off, and the reply is marked "(to Grok)".
  const handOff = handOffLine(entry.text, entry.speaker, settings.seats);
  if (handOff) {
    entry.text = handOff.text;
    if (handOff.seat && !entry.independent) entry.addressedTo = { seatId: handOff.seat.id, name: handOff.seat.name };
  }
}

/**
 * Ask a seat to speak. With `privateTo` (the seats of a private exchange, this one among
 * them), its reply is private to them (and you). Unless told otherwise, whatever you've typed
 * or attached goes in first: for everyone, or, if it ends with "privately", privately (see
 * sendPrivately; with no one named, to this seat). Then, if your last word to this seat was
 * private and it hasn't answered (see unansweredPrivate), it replies there, privately. Only one seat
 * speaks at a time, except in an independent round, where all of them start together
 * (`alongside`). `independent` marks the reply "(answering independently)".
 */
async function speak(
  seatId: string,
  privateTo?: string[],
  { useComposer = true, independent = false, alongside = false }: { useComposer?: boolean; independent?: boolean; alongside?: boolean } = {},
): Promise<Entry | undefined> {
  if (busy.has(seatId) || (busy.size > 0 && !alongside)) return undefined;
  const seat = seatById(seatId);
  if (!seat || !ensureKey([seat])) return undefined;
  if (!seat.model.trim()) {
    alert(`Choose a model for ${seat.name} first.`);
    return undefined;
  }

  // Speak also adds whatever you've typed or attached, for everyone (or privately, if it says
  // so, or as an aside for the readers, before this seat replies all the same).
  const aside = useComposer && !privateTo ? typedAside() : undefined;
  if (aside !== undefined) addAside(aside);
  else if (useComposer && !privateTo && !els.composerTo.value) {
    if (readAddress(els.composerText.value, settings.seats).privately) askAboutNameSlips();
    const typed = els.composerText.value.trim();
    const a = readAddress(typed, settings.seats);
    if (a.privately) {
      void sendPrivately(a, seat);
      return undefined;
    }
    if (typed || pending.length) {
      addHumanEntry(typed, undefined, takePending());
      els.composerText.value = "";
    }
  }
  // Your private message it hasn't answered yet (added with ⌘↩ or Add privately): answer it
  // there, never in the open, where the others would hear what it was told privately.
  if (useComposer && !privateTo) privateTo = unansweredPrivate(seatId, session.entries);

  // Anything changed since the last turn is now on the record. A sleeping seat asked by name
  // wakes for this reply and goes back to sleep after it (privately, if the reply is private).
  settleChanges(session, settings);
  const group = { privateWith: privateWithFor(privateTo), privateNames: privateNamesFor(privateTo, settings.seats) };
  const wake = seat.asleep ? stageEntry({ text: wakesLine(seat.name), ...group }, settings.humanName, new Date().toISOString()) : undefined;
  if (wake) session.entries.push(wake);

  // What this seat's model can take in directly (unknown models: assume images, convert PDFs;
  // LM Studio's take no PDFs, and images only if its list says so).
  const info = modelInfo(seat.model);
  const local = isLocalModel(seat.model);
  // The seat's view is built now, before this function first waits. In an independent round
  // every seat's view is built in the same moment, while the others' replies are still empty
  // and arriving, and replies still arriving are never part of anyone's view.
  const abilities = { images: info ? info.inputModalities.includes("image") : !local, pdfs: !local };
  const messages = buildMessages(seat, settings, session.entries, new Date(), abilities, session.prompts?.[seat.id]);
  const pdfEngine = hasFileParts(messages) && !info?.inputModalities.includes("file") ? "cloudflare-ai" : undefined;
  const entry: Entry = {
    id: newId(),
    speaker: seat.id,
    speakerName: seat.name,
    speakerColor: seat.color,
    ...group,
    independent: independent || undefined,
    text: "",
    time: new Date().toISOString(),
    model: seat.model,
    seatModel: seat.model,
    seatEffort: seat.effort,
    status: "streaming",
  };
  session.entries.push(entry);
  const controller = new AbortController();
  busy.set(seat.id, { entryId: entry.id, controller, woken: Boolean(wake && !group.privateWith) });
  tickWaiting();
  renderTranscript(); // to the new reply only if you haven't scrolled back
  updateSaveButton(); // a reply has begun: no more Restore…
  updateSeatStatus();
  updateComposerState();

  let raw = "";
  // Timing, for tokens per second: from pressing Speak, to the first words, to the last.
  const t0 = performance.now();
  let tFirst: number | undefined;
  try {
    const result = await streamChat({
      apiKey: settings.apiKey.trim(),
      model: seat.model.trim(),
      sessionId: `dialog-${seat.id}`,
      messages,
      effort: seat.effort,
      tools: info?.tools !== false,
      pdfEngine,
      localServer: settings.localServer,
      signal: controller.signal,
      onText: (piece, afterPause) => {
        if (tFirst === undefined) tFirst = performance.now();
        if (afterPause) raw += pauseBreak(raw); // back from the web: a new paragraph
        raw += piece;
        entry.text = stripSelfPrefix(raw, seat.name);
        scheduleStreamUpdate(entry);
      },
      onThinking: (piece) => {
        entry.thinking = (entry.thinking ?? "") + piece;
        scheduleStreamUpdate(entry);
      },
      onMeta: (meta) => {
        entry.requestId = meta.requestId;
        entry.host = meta.host;
      },
    });
    takeFiles(entry, stripSelfPrefix(raw, seat.name));
    entry.model = result.model ?? seat.model;
    entry.usage = result.usage;
    entry.cost = result.cost;
    if (result.citations.length) entry.citations = result.citations;
    if (entry.text || entry.made?.length) {
      entry.status = "done";
    } else {
      entry.status = "error";
      entry.error = "The model returned an empty reply.";
    }
  } catch (err) {
    takeFiles(entry, stripSelfPrefix(raw, seat.name));
    if (controller.signal.aborted) {
      if (entry.text || entry.made?.length) {
        entry.status = "stopped";
      } else {
        entry.status = "error";
        entry.error = "Stopped before any reply arrived.";
      }
    } else {
      entry.status = "error";
      entry.error = err instanceof Error ? err.message : String(err);
      // The likeliest reason, when Dialog can see it: the model has left OpenRouter's list.
      const gone = !local && err instanceof OpenRouterError && (err.status === 404 || err.status === 400) && models.length > 0 && !modelInfo(seat.model);
      if (gone) entry.error = `${seat.model} is no longer in OpenRouter's list of models; choose another with ${seat.name}'s model button. ${entry.error}`;
    }
  } finally {
    entry.timing = {
      totalMs: Math.round(performance.now() - t0),
      firstTextMs: tFirst === undefined ? undefined : Math.round(tFirst - t0),
    };
    busy.delete(seat.id);
    // Woken for this reply: back to sleep. A reply that never came never woke it (still here, unless the conversation was cleared).
    if (wake && session.entries.includes(entry)) {
      if (!isOnRecord(entry)) {
        session.entries = session.entries.filter((x) => x !== wake);
        if (!group.privateWith) recordAsleep(seat.id, true); // if you've woken it meanwhile, that is news after all
      }
      else if (seatById(seat.id)?.asleep) session.entries.push(stageEntry({ text: sleepsLine(seat.name), ...group }, settings.humanName, new Date().toISOString()));
    }
    persist();
    renderTranscript();
    renderTopbar();
    updateSeatStatus();
    updateComposerState();
    void refreshKeyInfo();
  }
  return entry;
}

/** Stop everything under way: every reply arriving, and the rest of any round. */
function stopAll(): void {
  if (round) round.cancelled = true;
  if (chain) chain.cancelled = true;
  for (const b of busy.values()) b.controller.abort();
}

/**
 * A card's Stop: ends that participant's reply. In a round taken in turn it also ends the
 * rest of the round; in an independent round, where all reply at once, the others go on.
 */
function stopSeat(seatId: string): void {
  if (round && !round.parallel) round.cancelled = true;
  if (chain) chain.cancelled = true;
  busy.get(seatId)?.controller.abort();
}

/**
 * The order for a "team" round: every awake participant with a model, in card order,
 * continuing around the table from the one after the last speaker (from the first card if
 * none has spoken). Sleeping participants sit rounds out.
 */
function roundOrder(): Seat[] {
  const seats = settings.seats.filter((s) => s.model.trim() && !s.asleep);
  const last = previousSpeaker();
  const i = last ? seats.findIndex((s) => s.id === last.id) : -1;
  const start = i < 0 ? 0 : (i + 1) % Math.max(seats.length, 1);
  return [...seats.slice(start), ...seats.slice(0, start)];
}

/**
 * A round: each participant in `order` speaks once ("…, team" uses roundOrder(); a list of
 * names, the order named).
 * - In turn: one after another, each seeing the replies before it. A card's Stop ends the
 *   reply under way and the rest of the round; a failed reply is skipped.
 * - Independently: all at once. Every reply starts in the same moment, so none can see
 *   another's reply from this round (each sees them all afterwards). The replies appear in
 *   the round's order and fill in together; the round ends when the last one does. A
 *   card's Stop ends only that participant's reply.
 * With `privateTo` (a private exchange with several), every reply is private to them.
 * The last reply of a round taken in turn, if the round wasn't stopped (for followHandOffs).
 */
async function runRound(call: TeamCall, order?: Seat[], privateTo?: string[]): Promise<Entry | undefined> {
  const named = Boolean(order); // participants you named are asked even if asleep
  order ??= roundOrder();
  if (occupied() || !ensureKey(order)) return undefined;
  if (!order.length) return undefined;
  const parallel = call === "independently";
  const r = { cancelled: false, parallel };
  round = r;
  try {
    let first = true;
    let last: Entry | undefined;
    const started: Promise<Entry | undefined>[] = [];
    for (const seat of order) {
      if (r.cancelled) break;
      const now = seatById(seat.id);
      if (!now) continue; // removed meanwhile
      if (now.asleep && !named) continue; // put to sleep meanwhile
      const options = { useComposer: first, independent: parallel, alongside: parallel }; // your message goes in once, before the first reply
      first = false;
      if (parallel) started.push(speak(seat.id, privateTo, options)); // started now; waited for below
      else last = await speak(seat.id, privateTo, options);
    }
    await Promise.allSettled(started);
    return parallel || r.cancelled ? undefined : last;
  } finally {
    round = null;
    updateSeatStatus();
    updateComposerState();
  }
}

/**
 * A reply ending with a line asking another participant ("@Grok", see takeFiles): that one
 * replies next, as if you had asked, and so on while each reply asks someone. Only open
 * replies count, given on their own or last in a round taken in turn. The chain ends when a
 * reply asks no one, when you write (an aside doesn't count), or with Stop; and each
 * participant is asked by others at most HAND_OFF_LIMIT times between your messages.
 */
async function followHandOffs(reply: Entry | undefined): Promise<void> {
  if (!reply || chain) return;
  const c = { cancelled: false };
  chain = c;
  try {
    while (reply && !c.cancelled && reply.status === "done" && !reply.privateWith && !reply.independent) {
      const at = session.entries.indexOf(reply);
      if (at < 0 || session.entries.slice(at + 1).some((e) => e.speaker === "human" && !e.aside)) return; // cleared, or you've written since
      const to = reply.addressedTo;
      const next = to && "seatId" in to ? seatById(to.seatId) : undefined;
      if (!next?.model.trim()) return;
      const asked = session.entries.filter((e) => e !== reply);
      if (timesHandedTo(asked, next.id) >= HAND_OFF_LIMIT) {
        session.entries.push(stageEntry({ text: handOffLimitLine(next.name, settings.humanName) }, settings.humanName, new Date().toISOString()));
        persist();
        renderTranscript();
        return;
      }
      reply = await speak(next.id, undefined, { useComposer: false });
    }
  } finally {
    if (chain === c) chain = null;
    renderTranscript();
    updateSeatStatus();
    updateComposerState();
  }
}

// ---------------------------------------------------------------------------
// The composer (your input box)

/** To: Aside: your message is an aside to the readers, which no participant sees. */
const ASIDE = "aside";

/**
 * The aside you're writing, if it is one (To: Aside, or a message ending with your name),
 * without your name at its end; undefined if it isn't one.
 */
function typedAside(): string | undefined {
  const typed = els.composerText.value.trim();
  if (els.composerTo.value === ASIDE) return typed;
  if (els.composerTo.value) return undefined;
  const aside = readAside(typed, settings.humanName, settings.seats);
  return aside || pending.length ? aside : undefined; // your name alone is an ordinary message
}

/** Add your aside to the readers (with any files): shown and saved, but no participant sees it or replies. */
function addAside(text: string): void {
  const files = takePending();
  if (!text && !files) return;
  addHumanEntry(text, undefined, files, undefined, true);
  els.composerText.value = "";
  updateComposerState();
}

function renderComposerTo(): void {
  const current = els.composerTo.value;
  els.composerTo.replaceChildren(
    h("option", { value: "" }, "Everyone"),
    ...settings.seats.map((s) => h("option", { value: s.id }, `Privately: ${s.name || "unnamed"}`)),
    h("option", { value: ASIDE }, `Aside: ${settings.humanName}`),
  );
  els.composerTo.value = current === ASIDE || settings.seats.some((s) => s.id === current) ? current : "";
  updateComposerState();
}

// The input box's keys, named as the Mac or other systems name them:
// Return adds your message and asks a participant to reply; ⌘↩ just adds it;
// Shift-Return or Option-Return starts a new line.
const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const ASK_KEY = IS_MAC ? "↩" : "Enter";
const ADD_KEY = IS_MAC ? "⌘↩" : "Ctrl+Enter";
const NEWLINE_KEY = IS_MAC ? "⇧↩ or ⌥↩" : "Shift+Enter or Alt+Enter";

/**
 * Who answers Return with To: Everyone, when your message doesn't end with a participant's
 * name: the one who spoke last in the open conversation (private replies don't count), if
 * its seat is still here and awake.
 */
function previousSpeaker(): Seat | undefined {
  for (let i = session.entries.length - 1; i >= 0; i--) {
    const e = session.entries[i]!;
    if (e.speaker === "human" || e.privateWith) continue;
    const seat = seatById(e.speaker);
    if (seat && !seat.asleep) return seat;
  }
  return undefined;
}

/** "Claude", "Claude and Grok", "Claude, Grok and Gemini", with each name in its color. */
function coloredNames(seats: Seat[]): (string | Node)[] {
  const out: (string | Node)[] = [];
  seats.forEach((s, i) => {
    if (i > 0) out.push(i === seats.length - 1 ? " and " : ", ");
    out.push(h("b", { style: `--seat-color: ${s.color}` }, s.name));
  });
  return out;
}

function updateComposerState(): void {
  updateSpeakLabels();
  const to = els.composerTo.value;
  const seat = to ? seatById(to) : undefined;
  els.composerSend.textContent = seat ? `Send privately to ${seat.name}` : "Add to conversation";
  els.composerSend.disabled = Boolean(seat && busy.size);
  els.composer.classList.toggle("private-mode", Boolean(seat));

  // An aside to the readers: added as it is, whatever else is happening; no one replies.
  const aside = typedAside() !== undefined;
  els.composer.classList.toggle("aside-mode", aside);
  if (aside) {
    els.composerSend.textContent = "Add aside";
    els.composerHint.replaceChildren(`${ASK_KEY} adds an aside for the readers; no participant sees it`);
    els.composerHint.title =
      `Return (or ${ADD_KEY}, or Add aside) adds your message as an aside to the readers: it is shown and saved, set in italics, but no participant ever sees it, and no one replies. ` +
      `Choose it under To, or end your message with your name, ${settings.humanName}. ${NEWLINE_KEY} starts a new line.`;
    return;
  }

  // The note beside the button: what Return will do, naming who will reply. It follows your
  // typing: a message ending with a participant's name is for that participant.
  const name = (s: Seat) => h("b", { style: `--seat-color: ${s.color}` }, s.name);
  const justAdds = () => h("span", { class: "nowrap" }, ` · ${ADD_KEY} just adds`);
  const newlineNote = ` ${NEWLINE_KEY} starts a new line.`;

  // A message ending with "privately": the box turns parchment, as with To:, and the note
  // says to whom it will go. It is never added for everyone.
  const typed = !seat ? readAddress(els.composerText.value, settings.seats) : undefined;
  if (typed?.privately) {
    els.composer.classList.add("private-mode");
    els.composerSend.textContent = "Add privately";
    const targets = privateTargets(typed);
    if (occupied()) {
      els.composerHint.replaceChildren("Wait until the replies have finished to send this privately");
      els.composerHint.title = "While participants are replying, a message ending with “privately” stays in the box; Return and Add do nothing." + newlineNote;
      els.composerSend.disabled = true;
    } else if (!targets.length) {
      els.composerHint.replaceChildren("Say whom it’s for: “…, Grok, privately”");
      els.composerHint.title = "No one has spoken yet, so a message ending with “privately” needs a participant’s name before it; until then, Return and Add do nothing." + newlineNote;
      els.composerSend.disabled = true;
    } else {
      const apart = typed.call === "independently" && targets.length > 1;
      els.composerHint.replaceChildren(
        `${ASK_KEY} sends privately; `,
        ...coloredNames(targets),
        targets.length === 1 ? " replies" : apart ? " reply independently, at once" : " reply in turn",
        h("span", { class: "nowrap" }, ` · ${ADD_KEY} just adds it privately`),
      );
      els.composerHint.title =
        `Return sends your message privately to ${targets.map((s) => s.name).join(", ")}` +
        (targets.length === 1
          ? ", who replies privately, as if you had chosen them under To."
          : ": only they see it and one another’s replies to it, and each replies once" + (apart ? ", all at the same time." : ", in that order.")) +
        ` ${ADD_KEY} (or Add privately) just adds it, privately, without asking anyone.` +
        newlineNote;
    }
    return;
  }
  const free = !seat && !occupied();
  const a = free ? readAddress(els.composerText.value, settings.seats) : undefined;
  const listed = a && a.seats.length > 1 ? a.seats : [];
  const named = a?.seats.length === 1 ? a.seats[0] : undefined;
  const call = a?.everyone ? a.call : undefined;
  const order = call ? roundOrder() : [];
  const next = free && !call && !listed.length ? (named ?? previousSpeaker()) : undefined;
  const newline = ` ${NEWLINE_KEY} starts a new line.`;
  if (listed.length) {
    const apart = a!.call === "independently";
    els.composerHint.replaceChildren(`${ASK_KEY} adds, then `, ...coloredNames(listed), apart ? " reply independently, at once" : " reply in turn", justAdds());
    els.composerHint.title =
      `Return adds your message, then ${listed.map((s) => s.name).join(", ")} reply once each` +
      (apart
        ? ", all at the same time, each without seeing the others’ replies. Their replies appear in that order and fill in together; Stop on a card stops only that participant"
        : ", in that order") +
      `. ${ADD_KEY} (or Add to conversation) just adds your message.` +
      newline;
  } else if (seat) {
    els.composerHint.replaceChildren(`${ASK_KEY} sends; `, name(seat), " replies");
    els.composerHint.title = `Return sends your message privately to ${seat.name}, who replies at once.` + newline;
  } else if (call && order.length) {
    const asleep = settings.seats.filter((s) => s.asleep && s.model.trim()).length;
    const who = asleep ? `the ${order.length} awake` : `all ${order.length}`;
    const names = order.map((s) => s.name).join(", ");
    if (call === "independently") {
      // All at once: nobody goes first.
      els.composerHint.replaceChildren(`${ASK_KEY} adds, then ${who} reply independently, at once`, justAdds());
      els.composerHint.title =
        `Return adds your message, then every participant replies once, all at the same time, each without seeing the others’ replies: ${names}. ` +
        "Their replies appear in that order (around the table, starting after the last to speak) and fill in together; afterwards everyone sees them all." +
        (asleep ? ` Sleeping participants sit it out.` : "") +
        ` Stop on a card stops only that participant. ${ADD_KEY} (or Add to conversation) just adds your message.` +
        newline;
    } else {
      els.composerHint.replaceChildren(`${ASK_KEY} adds, then ${who} reply in turn, `, name(order[0]!), " first", justAdds());
      els.composerHint.title =
        `Return adds your message, then each participant replies once, in this order: ${names} ` +
        "(around the table, starting after the last to speak)." +
        (asleep ? ` Sleeping participants sit it out.` : "") +
        ` Stop ends the round. ${ADD_KEY} (or Add to conversation) just adds your message.` +
        newline;
    }
  } else if (call && settings.seats.some((s) => s.asleep && s.model.trim())) {
    els.composerHint.replaceChildren(`${ASK_KEY} adds (everyone’s asleep)`);
    els.composerHint.title = "Return adds your message without “team”, but no one replies: every participant is asleep. Uncheck Sleep on a card to wake it." + newline;
  } else if (next) {
    els.composerHint.replaceChildren(`${ASK_KEY} adds, then `, name(next), " replies", justAdds());
    els.composerHint.title =
      `Return adds your message to the conversation, then ${next.name}` +
      (named ? (a?.leading ? ", named at the start of your message," : ", named at the end of your message,") : ", the last to speak,") +
      ` replies. End with several names to ask just those, or with “team” to have everyone reply in turn. ${ADD_KEY} (or Add to conversation) just adds it, without asking anyone.` +
      newline;
  } else {
    els.composerHint.replaceChildren(`${ASK_KEY} adds`);
    els.composerHint.title =
      (occupied()
        ? "Return adds your message to the conversation. (While participants are replying, no one else is asked.)"
        : "Return adds your message to the conversation. End it with a participant's name to have that one reply, with several names for just those, or with “team” for everyone in turn.") +
      newline;
  }
}

/**
 * Whom a message ending with "privately" is private to: the participants it names; with
 * "team", everyone awake; naming no one, `fallback` (the seat whose Speak you pressed) or else
 * the one who spoke last. Empty if there is no one.
 */
function privateTargets(a: Addressing, fallback?: Seat): Seat[] {
  if (a.everyone) return roundOrder();
  if (a.seats.length) return a.seats;
  const next = fallback ?? previousSpeaker();
  return next ? [next] : [];
}

/** The stage direction stored with a private message: to one participant, or to several and how. */
function privateAddressee(seats: Seat[], a: Addressing): Addressee {
  if (seats.length === 1) return { seatId: seats[0]!.id, name: seats[0]!.name };
  if (a.everyone && a.call) return { everyone: a.call };
  return { seats: seats.map((s) => ({ id: s.id, name: s.name })), how: a.call ?? "in turn" };
}

/**
 * A message ending with "privately", sent with Return (or Speak): as if To: had named whom
 * it's for (see privateTargets). The word comes off. One participant replies privately, as
 * with To:. Several make a private exchange of their own: the message and every reply in it
 * are seen only by them (and you), and they reply in turn, or all at once with
 * "independently". If there is no one to send it to, nothing is sent: it stays in the box.
 */
async function sendPrivately(a: Addressing, fallback?: Seat): Promise<void> {
  if (!a.text && !pending.length) return;
  const seats = privateTargets(a, fallback);
  if (!seats.length || !ensureKey(seats)) return;
  const unready = seats.find((s) => !s.model.trim());
  if (unready) {
    alert(`Choose a model for ${unready.name} first.`);
    return;
  }
  const group = seats.map((s) => s.id);
  addHumanEntry(a.text, privateWithFor(group), takePending(), privateAddressee(seats, a), false, els.composerText.value);
  els.composerText.value = "";
  updateComposerState();
  if (seats.length === 1) await speak(seats[0]!.id, group, { useComposer: false });
  else await runRound(a.call ?? "in turn", seats, group);
}

/**
 * Return in the input box: add what you've typed, then the participant your message ends by
 * naming replies; "…, team" has everyone reply in turn; otherwise the previous speaker
 * replies. (Privately: send, and that one replies.)
 */
async function sendAndAsk(): Promise<void> {
  if (!els.composerText.value.trim() && !pending.length) return;
  const aside = typedAside();
  if (aside !== undefined) return addAside(aside); // for the readers: no one replies
  if (els.composerTo.value) return submitComposer(); // To: has already chosen someone, privately
  if (!occupied()) askAboutNameSlips();
  const typed = els.composerText.value;
  if (readAddress(typed, settings.seats).privately) {
    // Ending with "privately": never added for everyone by mistake. While others are still
    // replying, it waits in the box (the note beside the button says so).
    if (!occupied()) await sendPrivately(readAddress(typed, settings.seats));
    return;
  }
  if (occupied()) return submitComposer(); // while others are replying: just add it

  // Words at the end meant for Dialog ("…, Grok", "…, team") are acted on and stay in the
  // message; the participants are also told whom it's for.
  const a = readAddress(typed, settings.seats);
  const everyone = a.everyone && a.call && roundOrder().length ? a.call : undefined;
  if (a.everyone && !everyone) {
    // "…, team" with everyone asleep: add the message; no one replies.
    const files = takePending();
    if (a.text || files) addHumanEntry(a.text, undefined, files, undefined, false, typed);
    els.composerText.value = "";
    updateComposerState();
    return;
  }
  if (!a.seats.length && !everyone) {
    const next = previousSpeaker();
    if (next) await followHandOffs(await speak(next.id)); // Speak adds what you've typed first
    else submitComposer();
    return;
  }
  if (!ensureKey(everyone ? roundOrder() : a.seats)) return;
  const unready = a.seats.find((s) => !s.model.trim());
  if (unready) {
    alert(`Choose a model for ${unready.name} first.`);
    return;
  }
  const to: Addressee = everyone
    ? { everyone }
    : a.seats.length === 1
      ? { seatId: a.seats[0]!.id, name: a.seats[0]!.name }
      : { seats: a.seats.map((s) => ({ id: s.id, name: s.name })), how: a.call ?? "in turn" };
  const files = takePending();
  if (a.text || files) addHumanEntry(a.text, undefined, files, to, false, typed);
  els.composerText.value = "";
  updateComposerState();
  if (everyone) await followHandOffs(await runRound(everyone)); // "…, team"
  else if (a.seats.length > 1) await followHandOffs(await runRound(a.call ?? "in turn", a.seats)); // "…, Claude and Grok"
  else await followHandOffs(await speak(a.seats[0]!.id)); // "…, Grok"
}

/**
 * A name at the end of your message that looks misspelled: ask. OK puts it right in the box,
 * so that it is read like the name itself; Cancel leaves the message as you wrote it.
 */
function askAboutNameSlips(): void {
  const typed = els.composerText.value;
  const slips = nameSlips(typed, settings.seats);
  if (!slips.length) return;
  const names = nameList(slips.map((s) => s.seat.name.trim()));
  const words = nameList(slips.map((s) => `“${typed.slice(s.start, s.end)}”`));
  if (confirm(`Did you mean ${names} instead of ${words}?\n\nOK reads it as ${names}. Cancel sends your message as you wrote it.`)) {
    els.composerText.value = withCorrectNames(typed, slips);
  }
}

/** Put a line break at the caret, as typing one would (undoable where the browser allows). */
function insertNewline(box: HTMLTextAreaElement): void {
  let done = false;
  try {
    done = document.execCommand("insertText", false, "\n");
  } catch {
    done = false;
  }
  if (!done) {
    box.setRangeText("\n", box.selectionStart, box.selectionEnd, "end");
    box.dispatchEvent(new Event("input", { bubbles: true }));
  }
}

/** The same as pressing Add to conversation (or Send privately). */
function submitComposer(): void {
  if (typeof els.composer.requestSubmit === "function") els.composer.requestSubmit();
  else els.composerSend.click();
}

async function onComposerSubmit(): Promise<void> {
  const aside = typedAside();
  if (aside !== undefined) return addAside(aside);
  const to = els.composerTo.value;
  // Just adding reads no names, unless the message says it is private to them.
  if (!to && !occupied() && readAddress(els.composerText.value, settings.seats).privately) askAboutNameSlips();
  const text = els.composerText.value.trim();
  if (!text && !pending.length) return;
  if (!to) {
    const a = readAddress(text, settings.seats);
    if (a.privately) {
      // ⌘↩ or Add: just add it, privately to whom it's for; no one is asked to reply.
      // With no one to keep it private to, it isn't added at all.
      const seats = privateTargets(a);
      if (!seats.length || occupied() || (!a.text && !pending.length)) return;
      addHumanEntry(a.text, privateWithFor(seats.map((s) => s.id)), takePending(), privateAddressee(seats, a), false, text);
      els.composerText.value = "";
      updateComposerState();
      return;
    }
    addHumanEntry(text, undefined, takePending());
    els.composerText.value = "";
    updateComposerState();
    return;
  }
  if (busy.size || !ensureKey(settings.seats.filter((s) => s.id === to))) return;
  addHumanEntry(text, to, takePending());
  els.composerText.value = "";
  await speak(to, [to]);
}

// ---------------------------------------------------------------------------
// Attaching files (paste, drag and drop, or the Attach button)

/** Files waiting to go out with your next entry. */
let pending: Attachment[] = [];
/** Things worth knowing about waiting files (by id), such as what a Word or Pages document's text leaves out. */
const pendingNotes = new Map<string, string>();
/** Files still being read, if any: a message sent meanwhile waits for them. */
let reading: Promise<void> | null = null;

/** Do something that sends your message: at once, or as soon as files just added have been read. */
function whenFilesRead(send: () => void): void {
  if (reading) void reading.then(send);
  else send();
}

function takePending(): Attachment[] | undefined {
  const files = pending;
  pending = [];
  if (files.length) showAttachMessage(""); // an earlier refusal has served its purpose
  renderPending();
  return files.length ? files : undefined;
}

function renderPending(): void {
  updateSpeakLabels();
  els.attachTray.hidden = pending.length === 0;
  els.attachTray.replaceChildren(
    ...pending.map((a) =>
      h(
        "span",
        { class: "chip" },
        a.kind === "image" && a.data ? h("img", { src: a.data, alt: "" }) : null,
        h("span", {}, describeAttachment(a)),
        h(
          "button",
          {
            type: "button",
            class: "chip-x",
            "aria-label": `Remove ${a.name}`,
            title: "Don't attach this file",
            onclick: () => {
              pending = pending.filter((p) => p !== a);
              showAttachMessage("");
              renderPending();
            },
          },
          "×",
        ),
      ),
    ),
  );
}

/** The lines above the input box: a problem with a file, and what's worth knowing about each file still waiting. */
function showAttachMessage(problem: string): void {
  const notes = pending.flatMap((a) => pendingNotes.get(a.id) ?? []);
  els.attachStatus.replaceChildren(problem, ...notes.map((n) => h("span", { class: "attach-note" }, n)));
  els.attachStatus.hidden = !problem && !notes.length;
}

function addFiles(files: File[]): Promise<void> {
  if (!files.length) return Promise.resolve();
  // One batch after another, so files keep the order they were added in.
  const batch: Promise<void> = (reading ?? Promise.resolve()).then(() => readFiles(files)).finally(() => {
    if (reading === batch) reading = null;
  });
  reading = batch;
  return batch;
}

async function readFiles(files: File[]): Promise<void> {
  const problems: string[] = [];
  for (const file of files) {
    try {
      let note = "";
      const a = await readAttachment(file, (m) => confirm(m), (m) => (note = m));
      if (note) pendingNotes.set(a.id, note);
      pending.push(a);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg) problems.push(msg);
    }
  }
  showAttachMessage(problems.join(" "));
  renderPending();
  els.composerText.focus();
}

/**
 * Paste files (⌘V) anywhere on the page: attach them. Pasting text is left to the browser, and
 * so is any paste into another field (a seat's name or role) or while a window is open.
 */
function wirePaste(): void {
  document.addEventListener("paste", (ev) => {
    const field = (ev.target as Element | null)?.closest?.("input, textarea, select");
    if ((field && field !== els.composerText) || document.querySelector("dialog[open]")) return;
    const files = pastedFiles(ev.clipboardData);
    if (!files.length) return;
    ev.preventDefault(); // or the file's name would be typed into the box
    void addFiles(files);
  });
}

/** Drag files over the conversation: show where to drop; drop: attach them. */
function wireDrop(): void {
  let depth = 0; // dragenter/dragleave fire for every child element crossed
  const hasFiles = (ev: DragEvent) => Array.from(ev.dataTransfer?.types ?? []).includes("Files");
  const zone = els.conversation;
  zone.addEventListener("dragenter", (ev) => {
    if (!hasFiles(ev)) return;
    ev.preventDefault();
    depth++;
    zone.classList.add("dropping");
  });
  zone.addEventListener("dragover", (ev) => {
    if (!hasFiles(ev)) return;
    ev.preventDefault();
    if (ev.dataTransfer) ev.dataTransfer.dropEffect = "copy";
  });
  zone.addEventListener("dragleave", () => {
    depth = Math.max(0, depth - 1);
    if (depth === 0) zone.classList.remove("dropping");
  });
  zone.addEventListener("drop", (ev) => {
    if (!hasFiles(ev)) return;
    ev.preventDefault();
    depth = 0;
    zone.classList.remove("dropping");
    void addFiles(Array.from(ev.dataTransfer?.files ?? []));
  });
  // A file dropped anywhere else shouldn't make the browser leave the page to show it.
  window.addEventListener("dragover", (ev) => ev.preventDefault());
  window.addEventListener("drop", (ev) => ev.preventDefault());
}

// ---------------------------------------------------------------------------
// Participants (seats)


interface SeatControls {
  card: HTMLElement;
  stop: HTMLButtonElement;
  sleep: HTMLInputElement;
  // A sleeping seat's folded card has none of these:
  grip?: HTMLElement;
  speak?: HTMLButtonElement;
  copy?: HTMLButtonElement;
  remove?: HTMLButtonElement;
  cost?: HTMLElement;
  context?: HTMLElement;
  /** Redraw the parts of the card that depend on the seat's model. */
  refreshModel?: () => void;
}
const seatControls = new Map<string, SeatControls>();

/** The Sleep box: a sleeping seat sits out "team" rounds, and its card folds up at the end of the list. */
function sleepBox(seat: Seat): HTMLInputElement {
  return h("input", {
    type: "checkbox",
    checked: Boolean(seat.asleep),
    onchange: (ev) => setAsleep(seat.id, (ev.target as HTMLInputElement).checked),
  });
}

/** A sleeping seat's card: just its name and the Sleep box (and Stop, should you ask it by name). */
function sleepingCard(seat: Seat): HTMLElement {
  const sleep = sleepBox(seat);
  const stopBtn = h("button", { class: "danger", type: "button", hidden: true, onclick: () => stopSeat(seat.id) }, "Stop");
  const card = h(
    "div",
    { class: "seat asleep", "data-seat": seat.id, style: `--seat-color: ${seat.color}` },
    h(
      "div",
      { class: "seat-head" },
      h("span", { class: "seat-name", title: seat.model }, seat.name),
      ...modelMarks(seat.model, modelInfo(seat.model)?.name),
      h("span", { class: "head-gap" }),
      stopBtn,
      h("label", { class: "sleep", title: "Uncheck to wake this participant and unfold its card." }, sleep, "Sleep"),
    ),
  );
  seatControls.set(seat.id, { card, stop: stopBtn, sleep });
  return card;
}

// Where a model runs, shown beside its maker's logo: on this computer (LM Studio) or in the cloud (OpenRouter).
const COMPUTER_ICON =
  '<svg viewBox="0 0 16 16" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><rect x="1.5" y="2.5" width="13" height="8.5" rx="1.2"/><path d="M5.5 14h5M8 11v3"/></svg>';
const CLOUD_ICON =
  '<svg viewBox="0 0 16 16" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><path d="M4.6 12.5h7.1a2.8 2.8 0 0 0 .4-5.6 4 4 0 0 0-7.7-.9 3.25 3.25 0 0 0 .2 6.5z"/></svg>';

/** The maker's logo, then a small computer (LM Studio, on this computer) or cloud (OpenRouter). */
function modelMarks(modelId: string, modelName?: string): HTMLElement[] {
  if (!modelId.trim()) return [];
  const local = isLocalModel(modelId);
  const place = h("span", {
    class: `model-place ${local ? "local" : "cloud"}`,
    title: local ? "Runs in LM Studio, on this computer" : "Runs in the cloud, through OpenRouter",
    role: "img",
    "aria-label": local ? "On this computer" : "In the cloud",
  });
  place.innerHTML = local ? COMPUTER_ICON : CLOUD_ICON;
  return [makerLogo(makerOf(modelId, modelName)), place];
}

/**
 * The logo of a model's maker, as OpenRouter shows it (see makers.ts), on a small white
 * plate so dark logos show in dark mode. The maker's initial instead if Dialog knows no logo
 * for it, or the logo doesn't load.
 */
function makerLogo(maker: Maker): HTMLElement {
  const unknown = maker.initial === "?" ? " unknown" : ""; // no maker to name: a larger question mark
  const initial = () => h("span", { class: `maker-logo initial${unknown}`, "aria-hidden": "true" }, maker.initial);
  if (!maker.logo) return initial();
  const img = h("img", { class: "maker-logo", src: maker.logo, alt: "", width: 20, height: 20, referrerpolicy: "no-referrer" });
  img.addEventListener("error", () => img.replaceWith(initial()), { once: true });
  return img;
}

function seatCard(seat: Seat): HTMLElement {
  if (seat.asleep) return sleepingCard(seat);
  const modelBtn = h("button", { type: "button", class: "model-button", title: "Choose a model", onclick: () => openModelPicker(seat.id) });
  const info = h("div", { class: "seat-model-info" });
  const logoSlot = h("span", { class: "maker-slot" });
  const effortSelect = h("select", {
    "aria-label": "Thinking level",
    onchange: (ev) => {
      seat.effort = (ev.target as HTMLSelectElement).value;
      persist();
    },
  });

  const refreshModel = () => {
    const m = modelInfo(seat.model);
    // The maker's logo on the card's top line, to the right of the seat's name, and where the model runs.
    logoSlot.replaceChildren(...modelMarks(seat.model, m?.name));
    modelBtn.replaceChildren(
      h("span", { class: "model-name" }, m?.name ?? (seat.model || "Choose a model…")),
      h("span", { class: "chev", "aria-hidden": "true" }, "▾"),
    );
    info.classList.remove("warn");
    if (m?.local) {
      info.replaceChildren(
        h("span", { class: "id" }, m.id),
        h("span", {}, m.local.loaded ? "In LM Studio on this computer, loaded" : "In LM Studio on this computer; it loads the model when asked"),
        h("span", { class: "no-tools" }, "No web search or page reading"),
      );
    } else if (isLocalModel(seat.model)) {
      // An LM Studio model not in its list: LM Studio would answer with whichever model it has loaded.
      info.textContent = localFetched && !localError ? `${seat.model} is not among LM Studio’s models` : seat.model;
      info.classList.toggle("warn", localFetched && !localError);
    } else if (m) {
      const varies = m.inputPrice < 0 || m.outputPrice < 0;
      info.replaceChildren(
        // An id that follows a family's newest model ("~…-latest"): the model it stands for now.
        m.aliasOf
          ? h("span", { class: "id alias", title: `${m.id} stands for this model now; OpenRouter moves it to each newer one` }, m.aliasOf.id)
          : h("span", { class: "id" }, m.id),
        h("span", {}, varies ? "Price varies: it passes each request to a model it chooses" : `${priceText(m.inputPrice)} in, ${priceText(m.outputPrice)} out per million tokens`),
      );
      if (m.tools === false) info.append(h("span", { class: "no-tools" }, "Can't use tools, so no web search or page reading"));
    } else if (models.length && seat.model) {
      info.textContent = `${seat.model} is not in OpenRouter’s current list`;
      info.classList.add("warn");
    } else {
      info.textContent = seat.model;
    }

    // The Thinking menu offers exactly this model's levels, its default marked.
    const choices = thinkingChoices(m);
    if (m && !choices.some((c) => c.value === seat.effort)) {
      seat.effort = "default"; // e.g. after switching to a model without that level
      persistSoon();
    }
    if (!m && seat.effort !== "default") choices.push({ value: seat.effort, label: seat.effort });
    effortSelect.replaceChildren(...choices.map((c) => h("option", { value: c.value }, c.label)));
    effortSelect.value = seat.effort;
    effortSelect.disabled = choices.length < 2;
  };
  refreshModel();

  const roleSummary = h("summary", {}, seat.role.trim() ? "Role (set)" : "Role (none)");

  const speakBtn = h("button", { class: "speak primary", type: "button", onclick: () => whenFilesRead(() => void speak(seat.id).then(followHandOffs)) }, "Speak");
  const stopBtn = h("button", { class: "danger", type: "button", hidden: true, onclick: () => stopSeat(seat.id) }, "Stop");
  const copyBtn = h(
    "button",
    {
      type: "button",
      title: "Add a second seat with the same model",
      onclick: () => {
        settings.seats.splice(seatIndex(seat.id) + 1, 0, copySeat(seat, settings.seats));
        persist();
        renderSeats();
        renderComposerTo();
      },
    },
    "+ copy",
  );
  const removeBtn = h(
    "button",
    { type: "button", class: "danger", title: "Remove this seat", "aria-label": "Remove seat", onclick: () => removeSeat(seat.id) },
    "×",
  );
  const cost = h("span", { class: "seat-cost", title: "This seat's cost in this conversation" });
  const context = h("span", { class: "seat-context" });
  const sleep = sleepBox(seat);

  // The handle for reordering: drag it, or focus it and press ↑ or ↓.
  // (A span, not a button: some browsers won't start a drag from a button.)
  const grip = h(
    "span",
    {
      class: "grip",
      role: "button",
      tabindex: 0,
      draggable: "true",
      title: "Drag to move this participant up or down (or click here and press ↑ or ↓)",
      "aria-label": `Move ${seat.name || "this participant"} up or down`,
      onkeydown: (ev) => {
        const key = (ev as KeyboardEvent).key;
        if (key !== "ArrowUp" && key !== "ArrowDown") return;
        ev.preventDefault();
        moveAmongAwake(seat.id, key === "ArrowUp" ? -1 : 1);
      },
    },
    "⠿",
  );

  const card = h(
    "div",
    { class: "seat", "data-seat": seat.id, style: `--seat-color: ${seat.color}` },
    h(
      "div",
      { class: "seat-head" },
      grip,
      // The name box is as wide as the name (its hidden copy, in data-text, sets the width),
      // so the maker's logo comes straight after the name.
      h(
        "span",
        { class: "name-fit", "data-text": seat.name },
        h("input", {
          type: "text",
          value: seat.name,
          size: "1", // no built-in width; the name sets it
          "aria-label": "Seat name",
          spellcheck: "false",
          oninput: (ev) => {
            const input = ev.target as HTMLInputElement;
            seat.name = input.value;
            input.parentElement!.dataset.text = input.value;
            renderComposerTo();
            persistSoon();
          },
          onchange: (ev) => {
            const input = ev.target as HTMLInputElement;
            if (!input.value.trim()) {
              seat.name = "Unnamed";
              input.value = seat.name;
              input.parentElement!.dataset.text = input.value;
              renderComposerTo();
            }
            persist();
          },
        }),
      ),
      logoSlot,
      h("span", { class: "head-gap" }),
      copyBtn,
      removeBtn,
    ),
    modelBtn,
    info,
    h(
      "div",
      { class: "seat-opts" },
      h("label", {}, "Thinking", effortSelect),
      h(
        "label",
        { class: "sleep", title: "Sleep: this participant sits out “team” rounds and isn’t asked by Return unless you name it. Its card folds up at the end of the list." },
        sleep,
        "Sleep",
      ),
    ),
    h(
      "details",
      {},
      roleSummary,
      h(
        "textarea",
        {
          rows: 4,
          placeholder: "Standing instructions for this participant, e.g. “Argue the skeptic’s side.”",
          oninput: (ev) => {
            seat.role = (ev.target as HTMLTextAreaElement).value;
            roleSummary.textContent = seat.role.trim() ? "Role (set)" : "Role (none)";
            persistSoon();
          },
          onchange: () => persist(),
        },
        seat.role,
      ),
    ),
    h("div", { class: "seat-actions" }, speakBtn, stopBtn, context, cost),
  );

  seatControls.set(seat.id, { card, grip, sleep, speak: speakBtn, stop: stopBtn, copy: copyBtn, remove: removeBtn, cost, context, refreshModel });
  return card;
}

const seatIndex = (id: string) => settings.seats.findIndex((s) => s.id === id);

/** The cards' order on screen: awake participants in their order, then the sleeping ones. */
function displayOrder(): Seat[] {
  return [...settings.seats.filter((s) => !s.asleep), ...settings.seats.filter((s) => s.asleep)];
}

/** Put the cards in display order (moving them, so nothing typed or opened is lost). */
function arrangeSeatCards(): void {
  els.seatList.append(...displayOrder().flatMap((s) => seatControls.get(s.id)?.card ?? []));
}

/**
 * Put a participant to sleep or wake it. A sleeping participant keeps its place in the
 * order, so waking it puts its card back where it was. A reply it is giving goes on
 * regardless: the change counts from the next turn.
 */
function setAsleep(id: string, asleep: boolean): void {
  const seat = seatById(id);
  if (!seat) return;
  if (asleep) seat.asleep = true;
  else delete seat.asleep;
  // Woken for the reply it is giving, it has its line already; if it's to sleep again, that line comes after the reply.
  if (busy.get(id)?.woken) recordAsleep(id, asleep);
  persist();
  const old = seatControls.get(id)?.card;
  const fresh = seatCard(seat);
  if (old) old.replaceWith(fresh);
  else els.seatList.append(fresh);
  arrangeSeatCards();
  seatControls.get(id)?.sleep.focus(); // the box was redrawn; keep the keyboard on it
  updateSeatStatus();
  updateComposerState(); // who Return or "team" would ask may have changed
}

/** Set whether the conversation's record has a participant asleep, so that no line reports it. */
function recordAsleep(id: string, asleep: boolean): void {
  const seat = session.cast?.seats.find((s) => s.id === id);
  if (!seat) return;
  if (asleep) seat.asleep = true;
  else delete seat.asleep;
}

/** ↑ or ↓ on a card's handle: swap places with the next awake participant above or below. */
function moveAmongAwake(id: string, step: -1 | 1): void {
  const awake = settings.seats.filter((s) => !s.asleep);
  const neighbor = awake[awake.findIndex((s) => s.id === id) + step];
  if (neighbor) moveSeat(id, seatIndex(neighbor.id), true);
}

/**
 * Move a participant to another place in the list. The order is the order of the To menu,
 * of the list every participant is given, and of Participants in saved files. The cards
 * are moved, not redrawn, so an open Role box or a half-typed name survives.
 */
function moveSeat(id: string, to: number, keepFocus = false): void {
  const from = seatIndex(id);
  if (from < 0) return;
  const target = Math.max(0, Math.min(to, settings.seats.length - 1));
  if (target === from) return;
  const [seat] = settings.seats.splice(from, 1);
  settings.seats.splice(target, 0, seat!);
  persist();
  arrangeSeatCards();
  renderComposerTo();
  if (keepFocus) seatControls.get(id)?.grip?.focus();
}

/** Dragging a card by its handle: a line shows where it will land. */
let draggingSeat: string | null = null;

function clearDropMarks(): void {
  for (const c of seatControls.values()) c.card.classList.remove("drop-before", "drop-after");
}

/** The card under the pointer, and whether the pointer is in its upper half. */
function dropSpot(ev: DragEvent): { id: string; before: boolean } | null {
  const card = (ev.target as Element | null)?.closest?.<HTMLElement>(".seat");
  const id = card?.dataset.seat;
  if (!card || !id || card.classList.contains("asleep")) return null; // sleeping cards stay at the end
  const r = card.getBoundingClientRect();
  return { id, before: ev.clientY < r.top + r.height / 2 };
}

function wireSeatDragging(): void {
  const list = els.seatList;
  list.addEventListener("dragstart", (ev) => {
    const grip = (ev.target as Element | null)?.closest?.(".grip");
    const card = grip?.closest<HTMLElement>(".seat");
    if (!grip || !card?.dataset.seat) return;
    draggingSeat = card.dataset.seat;
    if (ev.dataTransfer) {
      ev.dataTransfer.effectAllowed = "move";
      ev.dataTransfer.setData("text/plain", seatById(draggingSeat)?.name ?? "");
      const r = card.getBoundingClientRect();
      ev.dataTransfer.setDragImage?.(card, ev.clientX - r.left, ev.clientY - r.top); // drag the whole card
    }
    card.classList.add("dragging");
  });
  list.addEventListener("dragover", (ev) => {
    if (!draggingSeat) return; // not one of ours (e.g. a file)
    ev.preventDefault();
    if (ev.dataTransfer) ev.dataTransfer.dropEffect = "move";
    const spot = dropSpot(ev);
    clearDropMarks();
    if (spot && spot.id !== draggingSeat) seatControls.get(spot.id)?.card.classList.add(spot.before ? "drop-before" : "drop-after");
  });
  list.addEventListener("drop", (ev) => {
    if (!draggingSeat) return;
    ev.preventDefault();
    const spot = dropSpot(ev);
    const id = draggingSeat;
    if (spot && spot.id !== id) {
      let to = seatIndex(spot.id) + (spot.before ? 0 : 1);
      if (seatIndex(id) < to) to -= 1; // the card leaves its old place first
      moveSeat(id, to);
    }
  });
  list.addEventListener("dragend", () => {
    for (const c of seatControls.values()) c.card.classList.remove("dragging");
    clearDropMarks();
    draggingSeat = null;
  });
}

function renderSeats(): void {
  seatControls.clear();
  els.seatList.replaceChildren(
    ...(settings.seats.length
      ? displayOrder().map((s) => seatCard(s))
      : [h("p", { class: "seats-empty" }, "No participants yet. Press + Add a seat below and choose a model.")]),
  );
  els.btnAddSeat.classList.toggle("primary", settings.seats.length === 0); // the obvious next step
  els.btnAddSeat.classList.toggle("subtle", settings.seats.length > 0);
  updateSeatStatus();
}

/**
 * A card's Speak reads "Reply privately" while that participant owes your private message an
 * answer and the box is empty (anything typed or attached would go in first).
 */
function updateSpeakLabels(): void {
  const empty = !els.composerText.value.trim() && !pending.length && !els.composerTo.value;
  for (const seat of settings.seats) {
    const btn = seatControls.get(seat.id)?.speak;
    if (!btn) continue;
    const group = empty ? unansweredPrivate(seat.id, session.entries) : undefined;
    btn.textContent = group ? "Reply privately" : "Speak";
    btn.title = group
      ? `${seat.name} answers your private message, privately: only ${nameList([settings.humanName, ...group.filter((id) => id !== seat.id).map((id) => seatById(id)?.name ?? "a removed seat")])} will see the reply`
      : "";
  }
}

function updateSeatStatus(): void {
  updateSpeakLabels();
  for (const seat of settings.seats) {
    const c = seatControls.get(seat.id);
    if (!c) continue;
    const speakingNow = busy.has(seat.id);
    if (c.speak) {
      c.speak.hidden = speakingNow;
      c.speak.disabled = occupied();
    }
    c.stop.hidden = !speakingNow;
    if (c.remove) c.remove.disabled = speakingNow;
    c.card.classList.toggle("speaking", speakingNow);
    if (c.cost) {
      const spent = seatCost(seat.id);
      c.cost.textContent = spent > 0 ? formatCost(spent) : "";
    }
    if (c.context) showContext(c.context, seat.id);
  }
  els.btnAddSeat.disabled = false;
}

/**
 * How much of its model's context window a seat used: the tokens it read for its latest
 * reply ("Context: 42,310 (21%)"), amber past 80%, red past 95%. Empty before it has replied.
 */
function showContext(el: HTMLElement, seatId: string): void {
  const last = [...session.entries].reverse().find((e) => e.speaker === seatId && e.usage && e.usage.promptTokens > 0);
  el.classList.remove("near-full", "full");
  if (!last?.usage) {
    el.textContent = "";
    el.removeAttribute("title");
    return;
  }
  const read = last.usage.promptTokens;
  const limit = modelInfo(last.seatModel ?? seatById(seatId)?.model ?? "")?.contextLength ?? 0;
  const n = (x: number) => x.toLocaleString("en-US");
  if (limit > 0) {
    const share = read / limit;
    const pct = share < 0.01 ? "<1%" : `${Math.round(share * 100)}%`;
    el.textContent = `Context: ${n(read)} (${pct})`;
    el.title = `At its last reply it read ${n(read)} of the ${n(limit)} tokens its model can take`;
    el.classList.add(share > 0.95 ? "full" : share > 0.8 ? "near-full" : "ok");
  } else {
    el.textContent = `Context: ${n(read)}`;
    el.title = `At its last reply it read ${n(read)} tokens (the model's limit isn't known)`;
  }
}

function removeSeat(id: string): void {
  const seat = seatById(id);
  if (!seat || busy.has(id)) return;
  if (!confirm(`Remove ${seat.name}? Its earlier contributions stay in the conversation.`)) return;
  settings.seats = settings.seats.filter((s) => s.id !== id);
  persist();
  renderSeats();
  renderComposerTo();
  renderTranscript();
}

/** Add a seat and go straight to choosing its model; the seat is then named after the model. */
function addSeat(): void {
  const seat: Seat = {
    id: newId(),
    name: NEW_SEAT_NAME,
    model: "",
    role: "",
    effort: "default",
    color: seatColorFor(NEW_SEAT_NAME, settings.seats),
  };
  settings.seats.push(seat);
  persist();
  renderSeats();
  renderComposerTo();
  if (!session.entries.length) renderTranscript(); // the welcome steps depend on whether there are seats
  openModelPicker(seat.id);
}

// ---------------------------------------------------------------------------
// Model list and the model picker

/** Every model Dialog knows of: LM Studio's first, then OpenRouter's. */
const allModels = (): ModelInfo[] => [...localModels, ...models];
const modelInfo = (id: string): ModelInfo | undefined => allModels().find((m) => m.id === id.trim());

function refreshModelDisplays(): void {
  for (const c of seatControls.values()) c.refreshModel?.();
}

/**
 * Get OpenRouter's model list again, and keep it. Asked again while a fetch is under way, it
 * waits for that one. If the fetch fails, the list Dialog had stays (the list is a
 * convenience: a model id can always be typed into the picker in full).
 */
function refreshModels(): Promise<void> {
  if (!modelsLoading) {
    modelsError = "";
    modelsLoading = fetchAndKeepModels().finally(() => {
      modelsLoading = null;
      if (pickerSeatId) renderPicker(true); // the new list (or the trouble) in the open picker
    });
    if (pickerSeatId) renderPicker(true); // "Refreshing…"
  }
  return modelsLoading;
}

async function fetchAndKeepModels(): Promise<void> {
  try {
    models = await fetchModels();
    modelsAt = Date.now();
    store.saveCachedModels(models, modelsAt);
    refreshModelDisplays();
  } catch (err) {
    modelsError = err instanceof Error ? err.message : String(err);
  }
}

/**
 * Get LM Studio's list of models again (if its address is set). Asked again while a fetch is
 * under way, it waits for that one. If it fails, the list is emptied and the trouble shown.
 */
function refreshLocalModels(): Promise<void> {
  if (!localLoading) {
    const address = settings.localServer;
    localLoading = (async () => {
      try {
        localModels = address.trim() ? await fetchLocalModels(address) : [];
        localError = "";
      } catch (err) {
        localModels = [];
        localError = err instanceof Error ? err.message : String(err);
      }
      localFetched = address.trim() !== "";
    })().finally(() => {
      localLoading = null;
      refreshModelDisplays();
      if (pickerSeatId) renderPicker(true);
    });
    if (pickerSeatId) renderPicker(true);
  }
  return localLoading;
}

/** After the LM Studio address changes: forget the old list, and get one from the new address if any seat uses LM Studio. */
function localServerChanged(): void {
  localModels = [];
  localFetched = false;
  localError = "";
  if (hasLocal() && settings.seats.some((s) => isLocalModel(s.model))) void refreshLocalModels();
  else refreshModelDisplays();
}

/**
 * When the page opens: show the saved list at once, and get a new one if it's too old (or
 * there is none). LM Studio's list too, if a seat uses one of its models.
 */
function loadModels(): void {
  refreshModelDisplays();
  if (store.modelsAreStale(modelsAt)) void refreshModels();
  if (hasLocal() && settings.seats.some((s) => isLocalModel(s.model))) void refreshLocalModels();
}

let pickerSeatId: string | null = null;
let pickerRows: { id: string; el: HTMLElement }[] = [];
let pickerActive = 0;
/** How many of OpenRouter's models match the picker's search words. */
let pickerFound = 0;
/** How many of LM Studio's. */
let pickerLocalFound = 0;

function openModelPicker(seatId: string): void {
  const seat = seatById(seatId);
  if (!seat) return;
  pickerSeatId = seatId;
  els.modelTitle.textContent = `Choose a model for ${seat.name}`;
  els.modelSearch.value = "";
  renderPicker();
  if (typeof els.modelDialog.showModal === "function") els.modelDialog.showModal();
  else els.modelDialog.setAttribute("open", "");
  els.modelSearch.focus();
  const current = pickerRows.findIndex((r) => r.id === seat.model);
  if (current >= 0) setPickerActive(current, "center");
  // A list kept open for more than 12 hours is out of date: get a new one while you look.
  if (store.modelsAreStale(modelsAt)) void refreshModels();
  // LM Studio's list changes as you download and load models: get it every time.
  if (hasLocal()) void refreshLocalModels();
}

function closeModelPicker(): void {
  if (els.modelDialog.open && typeof els.modelDialog.close === "function") els.modelDialog.close();
  else els.modelDialog.removeAttribute("open");
  pickerSeatId = null;
}

function setPickerActive(i: number, scroll: ScrollLogicalPosition | null = "nearest"): void {
  if (!pickerRows.length) return;
  pickerActive = Math.max(0, Math.min(i, pickerRows.length - 1));
  pickerRows.forEach((r, k) => r.el.classList.toggle("active", k === pickerActive));
  const el = pickerRows[pickerActive]?.el;
  if (scroll && el && typeof el.scrollIntoView === "function") el.scrollIntoView({ block: scroll });
}

/**
 * Redraw the list for the current search words (every word must appear in the name or id).
 * With `keep` (a new list has come while the picker is open), the highlighted model stays
 * highlighted and the list stays where it was scrolled to.
 */
function renderPicker(keep = false): void {
  const keepId = keep ? pickerRows[pickerActive]?.id : undefined;
  const keepScroll = els.modelResults.scrollTop;
  const seat = pickerSeatId ? seatById(pickerSeatId) : undefined;
  const q = els.modelSearch.value.trim();
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (m: ModelInfo) => {
    const hay = `${m.name} ${m.id}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  };
  // LM Studio's models first, by name; then OpenRouter's, in the order chosen.
  const localFound = sortModels(localModels.filter(matches), "name");
  const found = [...localFound, ...sortModels(models.filter(matches), modelSort)];

  pickerRows = [];
  // Any id typed in full can be used, e.g. a model newer than the cached list.
  if (q.includes("/") && !/\s/.test(q) && !allModels().some((m) => m.id === q)) {
    pickerRows.push({
      id: q,
      el: h("div", { class: "model-row custom", role: "option" }, h("span", { class: "m-name" }, `Use “${q}” as typed`)),
    });
  }
  for (const m of found) {
    pickerRows.push({
      id: m.id,
      el: h(
        "div",
        { class: "model-row" + (seat && m.id === seat.model ? " current" : ""), role: "option" },
        h("span", { class: "m-name" }, m.name),
        h("span", { class: "m-id" }, m.id),
        h("span", { class: "m-price" }, m.local ? (m.local.loaded ? "loaded" : "this computer") : `${priceText(m.inputPrice)} / ${priceText(m.outputPrice)}`),
      ),
    });
  }
  pickerRows.forEach((r, i) => {
    r.el.addEventListener("click", () => chooseModel(r.id));
    r.el.addEventListener("mousemove", () => {
      if (pickerActive !== i) setPickerActive(i, null);
    });
  });

  const empty = allModels().length
    ? "No models match. For a model that has only just appeared, press Refresh list. To use an id that isn’t listed, type it in full (it contains a “/”)."
    : modelsLoading
      ? "Getting OpenRouter’s list of models…"
      : "OpenRouter’s model list hasn’t loaded. Type a model id in full, e.g. anthropic/claude-opus-5.5.";
  els.modelResults.replaceChildren(...(pickerRows.length ? pickerRows.map((r) => r.el) : [h("div", { class: "model-empty" }, empty)]));
  pickerFound = found.length - localFound.length;
  pickerLocalFound = localFound.length;
  updatePickerFoot();
  const kept = keepId === undefined ? -1 : pickerRows.findIndex((r) => r.id === keepId);
  if (kept >= 0) {
    els.modelResults.scrollTop = keepScroll;
    setPickerActive(kept, "nearest");
  } else {
    setPickerActive(0, "nearest");
  }
}

/** The line under the picker's list: how many models, how old the list is, any trouble getting a new one. */
function updatePickerFoot(): void {
  const loading = modelsLoading !== null;
  els.modelRefresh.disabled = loading;
  els.modelRefresh.textContent = loading ? "Refreshing…" : "Refresh list";
  let text = "";
  if (models.length) {
    text = `${pickerFound} of ${models.length} models, from OpenRouter’s list as of ${formatAsOf(new Date(modelsAt))}.`;
    // (While a new list is coming, the price note gives way, so the line stays one line long.)
    if (loading) text += " Getting a newer one…";
    else text += (modelsError ? ` A newer list couldn’t be fetched. ${modelsError}` : "") + " Prices are dollars per million tokens, in / out.";
  } else if (!loading && modelsError) {
    text = `OpenRouter’s list of models couldn’t be fetched. ${modelsError}`;
  }
  // LM Studio's part: how many of its models, or why they couldn't be listed.
  if (localLoading) text += " Asking LM Studio for its models…";
  else if (localError) text += ` ${localError}`;
  else if (localFetched) text += ` ${pickerLocalFound} of ${localModels.length} from LM Studio, listed first.`;
  text = text.trim();
  els.modelCount.textContent = text;
  els.modelCount.classList.toggle("problem", (Boolean(modelsError) && !loading) || (Boolean(localError) && !localLoading));
}

function chooseModel(id: string): void {
  const seat = pickerSeatId ? seatById(pickerSeatId) : undefined;
  closeModelPicker();
  if (!seat) return;
  seat.model = id.trim();
  if (seat.name.trim() === NEW_SEAT_NAME) {
    // A seat that hasn't been named yet is named after its model ("Claude", "Grok", ...).
    seat.name = uniqueSeatName(friendlySeatName(seat.model, modelInfo(seat.model)?.name), settings.seats, seat.id);
    seat.color = seatColorFor(seat.name, settings.seats, seat.id);
    persist();
    renderSeats();
    renderComposerTo();
    return;
  }
  persist();
  seatControls.get(seat.id)?.refreshModel?.();
}

// ---------------------------------------------------------------------------
// Key balance

async function refreshKeyInfo(): Promise<void> {
  const tasks: Promise<void>[] = [];
  if (!hasKey()) {
    keyInfo = null;
    keyInfoFailed = false;
  } else {
    tasks.push(
      fetchKeyInfo(settings.apiKey.trim()).then(
        (info) => {
          keyInfo = info;
          keyInfoFailed = false;
        },
        () => {
          keyInfo = null;
          keyInfoFailed = true;
        },
      ),
    );
  }
  await Promise.all(tasks);
  renderTopbar();
}

// ---------------------------------------------------------------------------
// Settings dialog

function openSettings(): void {
  localServerBefore = settings.localServer;
  fillSettingsForm();
  els.setIncludeKeys.checked = false; // keys go into a file only when asked for each time
  showFileStatus("");
  if (typeof els.dialog.showModal === "function") els.dialog.showModal();
  else els.dialog.setAttribute("open", "");
}

/** Put the current settings into the Settings window's fields. */
function fillSettingsForm(): void {
  els.setKey.value = settings.apiKey;
  checkKeyField();
  els.setKey.type = "password";
  els.setKeyShow.textContent = "Show";
  els.setLocal.value = settings.localServer;
  els.setName.value = settings.humanName;
  els.setAbout.value = settings.aboutHuman;
  els.setRules.value = settings.houseRules;
}

/** Say under the key's box what is wrong with the form of the key in it, if anything; true if it's fine (or empty). */
function checkKeyField(): boolean {
  const problem = keyProblem(els.setKey.value);
  els.setKeyProblem.textContent = problem;
  els.setKeyProblem.hidden = !problem;
  els.setKey.setAttribute("aria-invalid", String(problem !== ""));
  return !problem;
}

function showFileStatus(message: string, isError = false): void {
  els.setFileStatus.textContent = message;
  els.setFileStatus.hidden = !message;
  els.setFileStatus.classList.toggle("error", isError);
}

/** "Dialog settings 2026 10 09 1722.json" */
function settingsFileName(at: Date): string {
  return `Dialog settings ${fileStamp(at)}.json`;
}

/** Save the settings (and the key, if ticked) as a file. */
function saveSettingsFile(): void {
  const at = new Date();
  const name = settingsFileName(at);
  const withKeys = els.setIncludeKeys.checked;
  void download(store.settingsFileText(settings, withKeys, at), name, "application/json", "Dialog settings").then((saved) => {
    if (!saved) return; // cancelled
    showFileStatus(
      withKeys
        ? `Saved “${saved}”, with your key. Keep it private: anyone who has it could spend your credit.`
        : `Saved “${saved}”, without your key.`,
    );
  });
}

/** Restore settings from a file chosen with "Restore from a file…". */
function restoreSettingsFile(file: File): void {
  if (occupied()) {
    showFileStatus("Wait until the current reply has finished, then try again.", true);
    return;
  }
  const reader = new FileReader();
  reader.onerror = () => showFileStatus(`Couldn't read “${file.name}”.`, true);
  reader.onload = () => {
    let restored: store.RestoredSettings;
    try {
      restored = store.settingsFromFile(String(reader.result), settings);
    } catch (err) {
      showFileStatus(err instanceof Error ? err.message : String(err), true);
      return;
    }
    const next = restored.settings;
    const when = restored.savedAt ? `, saved ${formatDate(restored.savedAt)} at ${formatTime(restored.savedAt)}` : "";
    const who = next.seats.length ? `${next.seats.length}: ${next.seats.map((s) => s.name).join(", ")}` : "none";
    const ok = confirm(
      `Replace your current settings with those in “${file.name}”${when}?\n\n` +
        `Your name (${next.humanName}), About you, the house rules and the participants (${who}) will be replaced. ` +
        (restored.hasKeys ? "The file includes a key, which will replace yours. " : "Your key stays as it is. ") +
        "The conversation itself isn't changed.",
    );
    if (!ok) return;
    const localBefore = settings.localServer;
    settings = next;
    persist();
    if (settings.localServer !== localBefore) localServerChanged();
    fillSettingsForm();
    updateBanner();
    renderSeats();
    renderComposerTo();
    renderTranscript();
    renderTopbar();
    void refreshKeyInfo();
    showFileStatus(`Restored the settings from “${file.name}”.`);
  };
  reader.readAsText(file);
}

function closeSettings(): void {
  if (typeof els.dialog.close === "function") els.dialog.close(); // fires "close", below
  else {
    els.dialog.removeAttribute("open");
    onSettingsClosed();
  }
}

/**
 * Close a dialog when you click the dimmed area around it. Only a click that starts and
 * ends outside counts, so dragging out of it (selecting text, say) doesn't close it.
 */
function closeOnClickOutside(dialog: HTMLDialogElement, close: () => void): void {
  const outside = (ev: MouseEvent) => {
    if (ev.target !== dialog) return false; // a click inside lands on something in the dialog
    const r = dialog.getBoundingClientRect();
    return ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom;
  };
  let startedOutside = false;
  dialog.addEventListener("mousedown", (ev) => {
    startedOutside = outside(ev);
  });
  dialog.addEventListener("click", (ev) => {
    if (startedOutside && outside(ev)) close();
    startedOutside = false;
  });
}

/** The LM Studio address when Settings opened, to tell whether it changed. */
let localServerBefore = "";

function onSettingsClosed(): void {
  if (settings.localServer !== localServerBefore) localServerChanged();
  persist();
  updateBanner();
  renderTranscript();
  renderComposerTo();
  void refreshKeyInfo();
}

// ---------------------------------------------------------------------------
// Save and New

/** The parts of the browser's file-saving interface Dialog uses (Chrome and Edge have it; Safari doesn't). */
interface SaveFilePicker {
  (options: { id?: string; suggestedName?: string; types?: { description: string; accept: Record<string, string[]> }[] }): Promise<{
    name: string;
    createWritable(): Promise<{ write(data: Blob): Promise<void>; close(): Promise<void> }>;
  }>;
}

/**
 * Save a file. Where the browser lets a page open the system's Save dialog (Chrome, Edge),
 * you choose the folder and name there. Elsewhere it's an ordinary download: Safari puts it
 * in Downloads or, with "Ask for each download" set, shows the same Save dialog itself.
 * Resolves to the name the file was saved under, or null if you cancelled. `pickerId`: the
 * browser's Save dialog opens in the folder last used by a dialog with the same id.
 */
async function download(content: string, fileName: string, type = "text/html;charset=utf-8", description = "Web page", pickerId?: string): Promise<string | null> {
  const blob = new Blob([content], { type });
  const picker = (window as unknown as { showSaveFilePicker?: SaveFilePicker }).showSaveFilePicker;
  if (typeof picker === "function") {
    const ext = fileName.slice(fileName.lastIndexOf("."));
    try {
      const handle = await picker.call(window, {
        id: pickerId,
        suggestedName: fileName,
        types: [{ description, accept: { [type.split(";")[0]!]: [ext] } }],
      });
      const out = await handle.createWritable();
      await out.write(blob);
      await out.close();
      return handle.name;
    } catch (err) {
      if ((err as { name?: string } | null)?.name === "AbortError") return null; // you pressed Cancel
      // Anything else (e.g. the browser refusing for a page opened from a file): an ordinary download.
    }
  }
  const url = URL.createObjectURL(blob);
  const a = h("a", { href: url, download: fileName });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return fileName;
}

function exportOptions(): ExportOptions {
  const logo = document.querySelector<HTMLImageElement>(".topbar .medallion")?.src;
  // Replies whose particulars or thinking are open on screen are saved with them too.
  return { models: allModels(), render: renderMarkdown, logo, savedAt: new Date(), details: opened, thinking: thinkingOpen };
}

/**
 * Save the whole conversation, or just the ticked turns, as one HTML file that can be resumed.
 * Once the ticked turns are saved, their ticks are cleared, so the next save is of everything
 * again (they stay if you press Cancel).
 */
async function saveConversation(): Promise<void> {
  updateSaveButton(); // forget ticks on turns that are gone
  const only = picked.size ? new Set(picked) : undefined;
  const opts = { ...exportOptions(), only };
  const page = store.withConversationData(prettyHtml(conversationHtml(session, settings, opts)), session, settings, opts.only, opts.savedAt);
  const saved = await download(page, conversationFileName(opts.savedAt, only !== undefined), undefined, undefined, SAVES_PICKER);
  if (!only || saved === null) return;
  for (const id of only) picked.delete(id);
  for (const box of els.transcript.querySelectorAll<HTMLInputElement>("input.pick")) box.checked = picked.has(box.closest<HTMLElement>("article.entry")?.dataset.id ?? "");
  updateSaveButton();
}

/**
 * Resume a conversation from a file saved with Save All or Save Selected (offered only while
 * the conversation is empty, so nothing is in progress): its turns, and its participants, house rules,
 * name and About you in place of the current ones. The key and LM Studio address stay.
 * False if it wasn't resumed: the file couldn't be read, or you pressed Cancel.
 */
async function resumeConversation(file: File): Promise<boolean> {
  let text: string;
  try {
    text = await file.text();
  } catch {
    alert(`Couldn't read “${file.name}”.`);
    return false;
  }
  let resumed: store.ResumedConversation;
  try {
    resumed = store.conversationFromFile(text, settings);
  } catch (err) {
    alert(err instanceof Error ? err.message : String(err));
    return false;
  }
  const when = resumed.savedAt ? `, saved ${formatDate(resumed.savedAt)} at ${formatTime(resumed.savedAt)}` : "";
  return resume(resumed, `in “${file.name}”${when}`);
}

/**
 * After asking, carry on with a conversation (`which` says which, after "Resume the
 * conversation"), kept from now on as the recent one `recentId`, or as a new one.
 * False if you pressed Cancel.
 */
function resume(resumed: store.ResumedConversation, which: string, recentId?: string): boolean {
  const n = resumed.session.entries.length;
  const seats = resumed.settings.seats;
  const who = seats.length ? seats.map((s) => s.name).join(", ") : "no participants";
  const ok = confirm(
    `Resume the conversation ${which}? It has ${n} ${n === 1 ? "turn" : "turns"}, with ${who}.\n\n` +
      "Your participants, house rules, name and About you will be replaced with the ones saved with it. Your key stays as it is.",
  );
  if (!ok) return false;
  stopAll();
  settings = resumed.settings;
  session = resumed.session;
  store.setRecentId(recentId);
  picked.clear();
  opened.clear();
  persist();
  fillSettingsForm();
  updateBanner();
  renderSeats();
  renderComposerTo();
  renderTranscript(true);
  renderTopbar();
  updateSeatStatus();
  return true;
}

// Restore… (offered only while the conversation is empty): the conversations kept in this
// browser (see recent.ts) and those in the files and folders you add, in one list, newest first.

/** A conversation Restore… lists: kept in this browser (by id), or saved in a file. `key` tells rows apart. */
type Restorable = { key: string; title: string; savedAt: string } & ({ id: string } | { file: File });

/** Safari: the files you've added (the web pages directly in a folder, or a single file), by path. Kept while the page is open. */
const addedFiles = new Map<string, File>();
/** Chrome and Edge: the folders you've added, remembered in the browser's database (read from it when first needed). */
let addedFolders: recent.SavesFolder[] | undefined;
/** The saved conversations last found in what you've added. */
let found: Restorable[] = [];

/** Save All and Add from… share this, so the folder chooser opens where you last saved (Chrome, Edge). */
const SAVES_PICKER = "saves";

/** Chrome and Edge let a page pick a folder and keep it; Safari has only the folder input, each time. */
type DirectoryPicker = (options: { id?: string; mode?: "read" }) => Promise<recent.SavesFolder>;
const directoryPicker = () => (window as unknown as { showDirectoryPicker?: DirectoryPicker }).showDirectoryPicker;

async function openRestore(): Promise<void> {
  els.restoreStatus.textContent = "";
  await showRestoreList();
  if (typeof els.restoreDialog.showModal === "function") els.restoreDialog.showModal();
  else els.restoreDialog.setAttribute("open", "");
  // Read what you've added again, in case something has changed since.
  await findAdded();
  await showRestoreList();
}

async function showRestoreList(): Promise<void> {
  const kept: Restorable[] = (await recent.listRecent()).map((r) => ({ key: `kept:${r.id}`, id: r.id, title: r.title, savedAt: r.savedAt }));
  const all = [...kept, ...found].sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  // The row you're on stays the one you're on, wherever it moves to.
  const focused = document.activeElement?.closest<HTMLElement>(".restore-item")?.dataset.key;
  els.restoreList.replaceChildren(
    ...(all.length
      ? all.map(restoreRow)
      : [h("p", { class: "model-empty" }, "No conversations are kept in this browser now, and none are listed from files or folders you've added.")]),
  );
  if (focused) [...els.restoreList.querySelectorAll<HTMLElement>(".restore-item")].find((el) => el.dataset.key === focused)?.querySelector<HTMLElement>(".restore-row")?.focus();
}

/** "15:28 today  What is time?", with an × to delete one kept in this browser. */
function restoreRow(item: Restorable): HTMLElement {
  const row = h(
    "button",
    { type: "button", class: "restore-row", title: "file" in item ? `Saved as “${item.file.name}”` : "Kept in this browser", onclick: () => void restoreOne(item) },
    h("span", { class: "r-when" }, formatAsOf(new Date(item.savedAt))),
    h("span", { class: "r-title" + (item.title ? "" : " untitled") }, item.title || "(nothing from you yet)"),
  );
  if (!("id" in item)) return h("div", { class: "restore-item", "data-key": item.key }, row);
  const del = h("button", { type: "button", class: "r-del", title: "Delete it from this browser", "aria-label": "Delete", onclick: () => void deleteKept(item) }, "×");
  return h("div", { class: "restore-item", "data-key": item.key }, row, del);
}

/** ↑ and ↓ move through the list (from outside it, to its first or last row). */
function moveInRestoreList(ev: KeyboardEvent): void {
  if (ev.key !== "ArrowDown" && ev.key !== "ArrowUp") return;
  const rows = [...els.restoreList.querySelectorAll<HTMLElement>(".restore-row")];
  if (!rows.length) return;
  ev.preventDefault();
  const down = ev.key === "ArrowDown";
  const at = rows.findIndex((row) => row.parentElement?.contains(document.activeElement));
  const next = at === -1 ? (down ? 0 : rows.length - 1) : Math.max(0, Math.min(rows.length - 1, at + (down ? 1 : -1)));
  rows[next]!.focus();
}

function closeRestore(): void {
  if (els.restoreDialog.open && typeof els.restoreDialog.close === "function") els.restoreDialog.close();
  else els.restoreDialog.removeAttribute("open");
}

/** The list stays open while Dialog asks, and closes only once the conversation is resumed: Cancel goes back to it. */
async function restoreOne(item: Restorable): Promise<void> {
  const resumed = "file" in item ? await resumeConversation(item.file) : await resumeRecent(item);
  if (resumed) closeRestore();
}

/** False if it wasn't resumed: it's no longer kept, or you pressed Cancel. */
async function resumeRecent(r: { id: string; title: string; savedAt: string }): Promise<boolean> {
  const data = await recent.loadRecent(r.id);
  if (!data) {
    alert("That conversation is no longer kept in this browser.");
    return false;
  }
  const title = r.title ? `“${r.title}”` : "without a message from you";
  return resume(store.conversationFromData(data, settings), `${title}, last kept ${formatAsOf(new Date(r.savedAt))}`, r.id);
}

async function deleteKept(r: { id: string; title: string; savedAt: string }): Promise<void> {
  const title = r.title ? `“${r.title}”` : "the conversation without a message from you";
  if (!confirm(`Delete ${title}, last kept ${formatAsOf(new Date(r.savedAt))}, from this browser? This can't be undone.`)) return;
  await recent.deleteRecent(r.id);
  await showRestoreList();
}

/**
 * Add from…: Chrome and Edge open their folder chooser where you last saved, and remember the
 * folder you choose. Safari's chooser takes a folder or a single file (see the folder input's change event).
 */
async function addFrom(): Promise<void> {
  const pick = directoryPicker();
  if (!pick) {
    els.folderInput.click();
    return;
  }
  let folder: recent.SavesFolder;
  try {
    folder = await pick.call(window, { id: SAVES_PICKER, mode: "read" });
  } catch {
    return; // you pressed Cancel
  }
  addedFolders ??= await recent.rememberedFolders();
  const same = await Promise.all(addedFolders.map((f) => f.isSameEntry(folder).catch(() => false)));
  let at = same.indexOf(true);
  if (at === -1) {
    at = addedFolders.push(folder) - 1;
    void recent.rememberFolders(addedFolders);
  }
  await showAdded(folder.name, await folderFiles(folder, at));
}

/** Read the files and folders you've added again, for the saved conversations in them now. */
async function findAdded(): Promise<void> {
  const files = new Map(addedFiles);
  if (directoryPicker()) {
    addedFolders ??= await recent.rememberedFolders();
    for (const [at, folder] of addedFolders.entries()) if (await mayRead(folder)) for (const [key, file] of await folderFiles(folder, at)) files.set(key, file);
  }
  found = await conversationsIn(files);
}

/** May Dialog read a remembered folder? If not yet on this visit, the browser asks you. */
async function mayRead(folder: recent.SavesFolder): Promise<boolean> {
  try {
    if ((await folder.queryPermission({ mode: "read" })) === "granted") return true;
    return (await folder.requestPermission({ mode: "read" })) === "granted";
  } catch {
    return false;
  }
}

/** The web pages directly in a folder (the `at`-th you've added), by a key of their own. */
async function folderFiles(folder: recent.SavesFolder, at: number): Promise<Map<string, File>> {
  const files = new Map<string, File>();
  try {
    for await (const item of folder.values()) if (item.kind === "file" && isPageName(item.name) && item.getFile) files.set(`${at}/${item.name}`, await item.getFile());
  } catch {
    // The folder has gone, or can't be read now: what was found.
  }
  return files;
}

const isPageName = (name: string) => /\.html?$/i.test(name);

/** The saved conversations in these files; the others (and any that can no longer be read) are left out. */
async function conversationsIn(files: Map<string, File>): Promise<Restorable[]> {
  const all = await Promise.all(
    [...files].map(async ([key, file]): Promise<Restorable | null> => {
      const data = store.savedConversationData(await file.text().catch(() => ""));
      return data ? { key: `file:${key}`, title: recent.recentSummary(file.name, data).title, savedAt: data.savedAt, file } : null;
    }),
  );
  return all.filter((f) => f !== null);
}

/** Add to the list what Add from… brought: the web pages in the folder `name`, or the single file `name`. */
async function showAdded(name: string, files: Map<string, File>, single = false): Promise<void> {
  els.restoreStatus.textContent = `Reading “${name}”…`;
  const now = await conversationsIn(files);
  found = [...found.filter((f) => !now.some((n) => n.key === f.key)), ...now];
  const n = now.length;
  els.restoreStatus.textContent = n
    ? `Added ${single ? `“${name}”` : `${n} saved ${n === 1 ? "conversation" : "conversations"} from “${name}”`}`
    : single
      ? `“${name}” isn't a conversation saved by Dialog`
      : `No saved conversations in “${name}”`;
  await showRestoreList();
}

function newConversation(ev: MouseEvent): void {
  // ⌘-click: the new conversation in a new tab (with the latest settings), this one left as it is.
  // Opened as a link clicked with ⌘ held, which Safari puts in a tab (with Option held, or
  // through window.open, it made a new window).
  if (ev.metaKey || ev.ctrlKey) {
    const a = h("a", { href: `${location.pathname}${location.search}#${NEW_TAB}`, target: "_blank", rel: "noopener" });
    document.body.append(a);
    a.click();
    a.remove();
    return;
  }
  stopAll();
  keepRecentNow(); // the one being cleared, before it goes
  session = newSession();
  store.setRecentId();
  picked.clear();
  persist();
  renderTranscript();
  renderTopbar();
  updateSeatStatus();
}

// ---------------------------------------------------------------------------
// Copying

/** The part of `range` that lies within `el`, if it takes in any of its text. */
function partWithin(range: Range, el: Element | null): Range | null {
  if (!el) return null;
  const part = document.createRange();
  part.selectNodeContents(el);
  if (range.compareBoundaryPoints(Range.START_TO_START, part) > 0) part.setStart(range.startContainer, range.startOffset);
  if (range.compareBoundaryPoints(Range.END_TO_END, part) < 0) part.setEnd(range.endContainer, range.endOffset);
  return part.toString().trim() ? part : null;
}

function htmlOf(range: Range): string {
  const box = document.createElement("div");
  box.append(range.cloneContents());
  return box.innerHTML;
}

/** The turns a selection takes in, each with the parts of it that are selected (a failed reply's error too). Replies still arriving are left out. */
function copiedTurns(range: Range): CopiedTurn[] {
  const turns: CopiedTurn[] = [];
  for (const article of els.transcript.querySelectorAll<HTMLElement>("article.entry")) {
    const e = session.entries.find((x) => x.id === article.dataset.id);
    if (!e || !isFinished(e) || !range.intersectsNode(article)) continue;
    const text = partWithin(range, article.querySelector(":scope > .body"));
    const thinking = partWithin(range, article.querySelector(":scope > .thinking .thought"));
    const turn: CopiedTurn = {
      entry: e,
      html: text ? htmlOf(text) : "",
      text: text?.toString() ?? "",
      thinking: thinking ? htmlOf(thinking) : undefined,
      sources: partWithin(range, article.querySelector(":scope > .sources")) !== null,
      files: partWithin(range, article.querySelector(":scope > .files")) !== null,
      made: partWithin(range, article.querySelector(":scope > .made")) !== null,
      error: partWithin(range, article.querySelector(":scope > .err")) !== null,
    };
    if (turn.html || turn.thinking || turn.sources || turn.files || turn.made || turn.error) turns.push(turn);
  }
  return turns;
}

/**
 * Copying more than a piece of one turn's text (or everything, with Select All): just the
 * turns, as they look on screen but without the page's buttons and tick boxes, or the cost
 * and speed, so they paste into an email as they look here. A piece of one turn's text is
 * left to the browser, which copies that well.
 */
function onCopy(ev: ClipboardEvent): void {
  const selection = document.getSelection();
  if (!ev.clipboardData || !selection || selection.rangeCount === 0 || selection.isCollapsed) return;
  if (ev.target instanceof Element && ev.target.closest("input, textarea")) return;
  const range = selection.getRangeAt(0);
  const turns = copiedTurns(range);
  if (!turns.length) return;
  const [first] = turns;
  const justText = turns.length === 1 && !first!.thinking && !first!.sources && !first!.files && !first!.made && !first!.error;
  const margins = [...els.transcript.querySelectorAll("article.entry > header")];
  if (justText && !margins.some((m) => partWithin(range, m))) return;
  ev.clipboardData.setData("text/html", copiedHtml(turns, settings));
  ev.clipboardData.setData("text/plain", copiedText(turns, settings));
  ev.preventDefault();
}

// ---------------------------------------------------------------------------
// Wiring

function wire(): void {
  els.transcript.addEventListener("scroll", followScrolling);
  for (const yours of ["wheel", "touchstart", "pointerdown", "keydown"]) {
    els.transcript.addEventListener(yours, () => (settlingUntil = 0), { passive: true });
  }
  document.addEventListener("copy", onCopy);
  els.composer.addEventListener("submit", (ev) => {
    ev.preventDefault();
    whenFilesRead(() => void onComposerSubmit());
  });
  els.composerTo.addEventListener("change", updateComposerState);
  els.composerText.addEventListener("input", updateComposerState); // who Return would ask follows your typing
  els.composerText.placeholder = `Your contribution… (${NEWLINE_KEY} for a new line)`;
  els.composerText.addEventListener("keydown", (ev) => {
    if (ev.key !== "Enter") return;
    // Leave alone: Return that finishes composing a character in an input method (Safari
    // reports that one as key code 229), and Shift-Return, which the box turns into a new line.
    if (ev.isComposing || ev.keyCode === 229 || ev.shiftKey) return;
    ev.preventDefault();
    if (ev.altKey) {
      insertNewline(els.composerText); // Option-Return: a new line too (browsers differ on their own)
      return;
    }
    if (ev.metaKey || ev.ctrlKey) submitComposer(); // ⌘↩: just add
    else whenFilesRead(() => void sendAndAsk()); // Return: add, and a participant replies
  });

  // Clicking the medallion or the name shows the version under the name, then a link to the
  // README in its place, then neither again.
  els.brandVersion.textContent = `Version ${VERSION}`;
  for (const button of els.brand.querySelectorAll("button")) {
    button.addEventListener("click", () => {
      versionUntilTurn = false;
      setBrandStep((brandStep + 1) % 3);
    });
  }
  els.btnSave.addEventListener("click", () => void saveConversation());
  els.btnNew.addEventListener("click", newConversation);
  els.btnRestore.addEventListener("click", () => void openRestore());
  els.restoreCancel.addEventListener("click", closeRestore);
  closeOnClickOutside(els.restoreDialog, closeRestore);
  els.restoreAdd.addEventListener("click", () => void addFrom());
  els.restoreDialog.addEventListener("keydown", moveInRestoreList);
  // The row under the mouse becomes the one ↑ and ↓ move from, so only one row is ever highlighted.
  els.restoreList.addEventListener("mousemove", (ev) => {
    const row = ev.target instanceof Element ? ev.target.closest<HTMLElement>(".restore-row") : null;
    if (row && row !== document.activeElement) row.focus({ preventScroll: true });
  });
  // Safari's chooser for Add from…: a folder brings every file in it and in the folders inside
  // it, each with its path (only the web pages in the folder itself are read); a file, just that one.
  els.folderInput.addEventListener("change", () => {
    const files = [...(els.folderInput.files ?? [])];
    els.folderInput.value = ""; // so the same one can be chosen again
    const first = files[0];
    if (!first) return; // cancelled, or an empty folder
    const path = (f: File) => f.webkitRelativePath || f.name;
    const pages = new Map(files.filter((f) => path(f).split("/").length <= 2 && isPageName(f.name)).map((f) => [path(f), f]));
    for (const [key, file] of pages) addedFiles.set(key, file);
    const single = files.length === 1 && !path(first).includes("/");
    void showAdded(single ? first.name : path(first).split("/")[0]!, pages, single);
  });
  els.btnSettings.addEventListener("click", openSettings);
  els.btnAddSeat.addEventListener("click", addSeat);
  wireSeatDragging();
  els.banner.addEventListener("click", () => {
    if (!hasKey()) openSettings();
  });

  els.setKey.addEventListener("input", () => {
    if (!checkKeyField()) return; // not saved: any key saved before stays
    settings.apiKey = els.setKey.value.trim();
    persistSoon();
  });
  // Done (or Return in a field) keeps Settings open while the key is malformed; Escape still closes it.
  els.dialog.addEventListener("submit", (ev) => {
    if (checkKeyField()) return;
    ev.preventDefault();
    els.setKey.focus();
    els.setKey.select();
  });
  els.setVersion.textContent = `Version ${VERSION}`;
  els.setLocal.placeholder = LOCAL_EXAMPLE;
  // Clicking into the empty box fills in the usual address, selected so typing replaces it.
  // Only a click: tabbing through it on the way to Your name must leave it empty, or Dialog
  // would take LM Studio as set up and stop asking for an OpenRouter key.
  els.setLocal.addEventListener("click", () => {
    if (els.setLocal.value.trim()) return;
    els.setLocal.value = LOCAL_EXAMPLE;
    els.setLocal.select();
    settings.localServer = LOCAL_EXAMPLE;
    persistSoon();
  });
  els.setLocal.addEventListener("input", () => {
    settings.localServer = els.setLocal.value.trim();
    persistSoon();
  });
  els.setKeyShow.addEventListener("click", () => {
    const show = els.setKey.type === "password";
    els.setKey.type = show ? "text" : "password";
    els.setKeyShow.textContent = show ? "Hide" : "Show";
  });
  els.setAbout.addEventListener("input", () => {
    settings.aboutHuman = els.setAbout.value;
    persistSoon();
  });
  els.attachButton.addEventListener("click", () => els.attachInput.click());
  els.attachInput.addEventListener("change", () => {
    const files = Array.from(els.attachInput.files ?? []);
    els.attachInput.value = ""; // so the same file can be picked again
    void addFiles(files);
  });
  wireDrop();
  wirePaste();
  els.setName.addEventListener("input", () => {
    settings.humanName = els.setName.value.trim() || defaultSettings().humanName;
    persistSoon();
    renderComposerTo(); // "Aside: <your name>"
  });
  els.setRules.addEventListener("input", () => {
    settings.houseRules = els.setRules.value;
    persistSoon();
  });
  els.setRulesReset.addEventListener("click", () => {
    if (!confirm("Replace the house rules with the defaults?")) return;
    settings.houseRules = DEFAULT_HOUSE_RULES;
    els.setRules.value = DEFAULT_HOUSE_RULES;
    persist();
  });
  els.dialog.addEventListener("close", onSettingsClosed);
  els.setSaveFile.addEventListener("click", saveSettingsFile);
  els.setRestoreFile.addEventListener("click", () => els.setRestoreInput.click());
  els.setRestoreInput.addEventListener("change", () => {
    const file = els.setRestoreInput.files?.[0];
    els.setRestoreInput.value = ""; // so the same file can be chosen again
    if (file) restoreSettingsFile(file);
  });
  closeOnClickOutside(els.dialog, closeSettings);

  // Model picker: type to filter; arrow keys move; Return chooses; Escape or Cancel closes.
  els.modelSearch.addEventListener("input", () => renderPicker());
  els.modelSearch.addEventListener("keydown", (ev) => {
    const step: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: 20, PageUp: -20 };
    const delta = step[ev.key];
    if (delta !== undefined) {
      ev.preventDefault();
      setPickerActive(pickerActive + delta);
    } else if (ev.key === "Enter") {
      ev.preventDefault();
      const row = pickerRows[pickerActive];
      if (row) chooseModel(row.id);
    }
  });
  els.modelSort.value = modelSort;
  els.modelSort.addEventListener("change", () => {
    modelSort = MODEL_SORTS.find((x) => x === els.modelSort.value) ?? "name";
    store.saveModelSort(modelSort);
    renderPicker(); // from the top, in the new order
    els.modelSearch.focus();
  });
  els.modelRefresh.addEventListener("click", () => {
    void refreshModels();
    if (hasLocal()) void refreshLocalModels();
    els.modelSearch.focus(); // so typing, the arrow keys and Return carry on working
  });
  els.modelCancel.addEventListener("click", closeModelPicker);
  // Escape closes the picker even from the search field, where Safari would otherwise
  // only clear the text.
  els.modelDialog.addEventListener("keydown", (ev) => {
    if (ev.key !== "Escape") return;
    ev.preventDefault();
    closeModelPicker();
  });
  els.modelDialog.addEventListener("close", () => {
    pickerSeatId = null;
  });
  closeOnClickOutside(els.modelDialog, closeModelPicker);

  window.addEventListener("beforeunload", persist);
  // Keep the conversation among the recent ones before the page may go: hidden (another tab
  // or app, which on an iPad may be the last chance) or closed.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") keepRecentNow();
  });
  window.addEventListener("pagehide", keepRecentNow);
}

function start(): void {
  wire();
  renderTopbar();
  updateBanner();
  renderSeats();
  renderComposerTo();
  renderTranscript(true);
  loadModels();
  void refreshKeyInfo();
}

start();
