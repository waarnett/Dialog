// Turning files you paste, drop or pick into attachments the models can read.
//
//   text files (Markdown, plain text, CSV, code, ...)  -> sent as text
//   conversations saved by Dialog                      -> sent as their turns in plain text
//   images (PNG, JPEG, WebP, GIF)                      -> sent as images; large ones scaled down
//   PDFs                                               -> sent as files
//   Word documents (.docx)                             -> read here (docx.ts) and sent as text
//   Pages documents (.pages)                          -> read here (pages.ts) and sent as text
// Anything else is refused with a suggestion.

import { DocxError, docxLosses, readDocx, type DocxText } from "./docx";
import { byteSize, DOCX_TYPE, formatBytes, newId, PAGES_TYPE, tokenRange, TOKENS_AT_MOST } from "./engine";
import { savedConversationText } from "./export";
import { OBJECT_MARKS, PagesError, pagesLosses, readPages, type PagesText } from "./pages";
import { savedConversationData } from "./storage";
import type { Attachment } from "./types";

/** Above this many tokens, for the models that count the most, ask before attaching a text file. */
export const LARGE_TEXT_TOKENS = 50_000;
const MAX_TEXT_BYTES = 2 * 1024 * 1024;
const MAX_PDF_BYTES = 20 * 1024 * 1024;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
/** Mostly pictures, in a document this size; only its text is kept. */
const MAX_DOCX_BYTES = 100 * 1024 * 1024;
/** A saved conversation's page holds its pictures and files too, so it may be this large. */
const MAX_SAVED_BYTES = 100 * 1024 * 1024;
/** Images are scaled so their longer side is at most this (models downscale anyway). */
const IMAGE_MAX_SIDE = 2000;

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const TEXT_EXTENSIONS = new Set(
  ("txt md markdown text csv tsv json jsonl xml yaml yml toml ini cfg conf log html htm css js mjs ts tsx jsx " +
    "py swift c h cpp hpp m mm java kt go rs rb php pl sh zsh bash sql r tex bib rtf srt vtt").split(" "),
);
const OFFICE_EXTENSIONS = new Set("doc odt xls xlsx numbers ods ppt pptx key odp".split(" "));

export class AttachError extends Error {}

const extOf = (name: string) => (/\.([^.]+)$/.exec(name)?.[1] ?? "").toLowerCase();

/**
 * Roughly how many tokens a text is for a model that counts few (see tokenRange for the others).
 * Four characters to a token holds for plain prose, but web addresses, digits and signs take many
 * more. The weights were fitted to exact counts by Gemma 4's vocabulary, of prose, code, tables
 * and Pages documents: most come out within 15%.
 */
export function estimateTokens(text: string): number {
  let web = 0;
  let rest = text.replace(/https?:\/\/[^\s)>\]"]+/g, (url) => {
    web += url.length;
    return " ";
  });
  const count = (what: RegExp) => rest.match(what)?.length ?? 0;
  const gaps = count(/\n+|\t+| {2,}/g);
  const eastAsian = count(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g); // (written without spaces)
  if (eastAsian) rest = rest.replace(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g, " ");
  const words = rest.match(/\p{L}+/gu) ?? [];
  const longer = words.reduce((n, w) => n + Math.max(0, w.length - 6), 0);
  const tokens = words.length + 0.27 * longer + 1.1 * count(/\p{N}/gu) + 0.6 * count(/[^\p{L}\p{N}\s]/gu) + 1.2 * gaps + 0.42 * web + 0.7 * eastAsian;
  return Math.max(1, Math.round(tokens));
}

function readAs<T extends string | ArrayBuffer>(file: Blob, how: "text" | "dataURL" | "buffer"): Promise<T> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result as T);
    r.onerror = () => reject(new AttachError(`Couldn't read ${(file as File).name ?? "the file"}.`));
    if (how === "text") r.readAsText(file);
    else if (how === "dataURL") r.readAsDataURL(file);
    else r.readAsArrayBuffer(file);
  });
}

/** Is this file text? Decide by type and extension, then by checking the bytes really are text. */
async function asText(file: File): Promise<string | null> {
  const ext = extOf(file.name);
  const typed = file.type.startsWith("text/") || /json|xml|javascript|yaml|x-sh|x-python/.test(file.type);
  if (!typed && !TEXT_EXTENSIONS.has(ext) && file.type !== "") return null;
  const bytes = new Uint8Array(await readAs<ArrayBuffer>(file, "buffer"));
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return text.includes("\u0000") ? null : text;
  } catch {
    return null; // not valid UTF-8: probably not text
  }
}

/** Scale a large image down and re-encode it; returns a data: URL and its byte size. */
async function prepareImage(file: File): Promise<{ data: string; mime: string; size: number }> {
  const original = async () => ({ data: await readAs<string>(file, "dataURL"), mime: file.type, size: file.size });
  if (file.type === "image/gif") return original(); // keep animation
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, IMAGE_MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    if (scale === 1 && file.size <= 1.5 * 1024 * 1024) return original();
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) return original();
    const keepPng = file.type === "image/png"; // may have transparency or sharp text
    if (!keepPng) {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const mime = keepPng ? "image/png" : "image/jpeg";
    const data = canvas.toDataURL(mime, 0.85);
    const size = Math.round(((data.length - data.indexOf(",") - 1) * 3) / 4);
    return size < file.size || scale < 1 ? { data, mime, size } : original();
  } catch {
    return original();
  }
}

/** The text parts of an attachment, once a very large text has been confirmed (or AttachError if declined). */
function textFile(name: string, text: string, confirmLarge: (message: string) => boolean): { name: string; kind: "text"; tokens: number; data: string } {
  const tokens = estimateTokens(text);
  if (
    tokens * TOKENS_AT_MOST > LARGE_TEXT_TOKENS &&
    !confirmLarge(
      `${name} is about ${tokenRange(tokens)} tokens, depending on the model. Every participant re-reads attached files ` +
        `each time it speaks, so a file this size adds noticeably to the cost of every turn. Attach it anyway?`,
    )
  ) {
    throw new AttachError(""); // declined; nothing to report
  }
  return { name, kind: "text", tokens, data: text };
}

/**
 * The files in what is being pasted. Copying a file in the Finder and pasting it gives that
 * file; so does pasting a screenshot. But text copied from Word or Excel comes with a picture
 * of itself: that is a paste of text, not of a file, so it gives none.
 */
export function pastedFiles(data: Pick<DataTransfer, "files" | "getData"> | null): File[] {
  const files = Array.from(data?.files ?? []);
  if (!data || !files.length) return [];
  const copiedText = data.getData("text/html").trim() !== "" && data.getData("text/plain").trim() !== "";
  return copiedText && files.every((f) => f.type.startsWith("image/")) ? [] : files;
}

/** Why a Word or Pages document couldn't be read: in the reader's own words (`Known`), or in general. */
function unreadable(name: string, err: unknown, Known: typeof DocxError | typeof PagesError): AttachError {
  const why = err instanceof Known ? err.message : "something in it is not as Dialog expects. Export it as a PDF and use that instead";
  return new AttachError(`Couldn't read ${name}: ${why}.`);
}

/**
 * The parts of an attachment made from a Word or Pages document's text. At its head the models
 * are told what is missing, so they don't take it for the author's omission; you are told too.
 */
function documentFile(
  name: string,
  app: "Word" | "Pages",
  text: string,
  counts: { pictures: number; highlights: number; comments: number },
  losses: string[],
  confirmLarge: (message: string) => boolean,
  tell: (message: string) => void,
): ReturnType<typeof textFile> & { size: number } {
  const { comments, pictures, highlights } = counts;
  // (A document that is only pictures, such as scanned pages, leaves nothing but their marks.)
  if (!/[\p{L}\p{N}]/u.test(text.replace(/\[diagram \d+[^\]]*\]/g, "").replace(OBJECT_MARKS, ""))) {
    throw new AttachError(`${name} has no text Dialog can read${pictures ? ", only pictures" : ""}. Export it as a PDF and use that instead.`);
  }
  const told = ["page layout, headers and footers left out", ...losses];
  if (highlights) told.push('the author\'s highlighting shown as <mark color="…">…</mark>');
  const data = `(A ${app} document, converted to text by Dialog: ${told.join("; ")}.)\n\n${text}`;
  const attached = textFile(name, data, confirmLarge); // (asks first if it's very long)
  const notes = [...losses];
  if (highlights) notes.push(`${highlights} highlighted ${highlights === 1 ? "passage" : "passages"} marked, with ${highlights === 1 ? "its color" : "their colors"}`);
  if (comments) notes.push(`${comments} margin ${comments === 1 ? "comment" : "comments"} included`);
  if (notes.length) tell(`${name}: ${notes.join("; ")}.${pictures ? " If the pictures matter, export it as a PDF and attach that." : ""}`);
  return { ...attached, size: byteSize(data) };
}

/**
 * Read one file into an attachment, or throw AttachError with a plain explanation.
 * A conversation saved by Dialog (Save All or Save Selected) is attached as its turns in plain
 * text, without the page and data around them.
 * `confirmLarge` is asked before a very large text file is accepted. `tell` is given
 * anything worth knowing about a file that was accepted.
 */
export async function readAttachment(
  file: File,
  confirmLarge: (message: string) => boolean,
  tell: (message: string) => void = () => {},
): Promise<Attachment> {
  const ext = extOf(file.name);
  const base = { id: newId(), name: file.name || "unnamed" };

  if (IMAGE_TYPES.includes(file.type)) {
    if (file.size > MAX_IMAGE_BYTES) throw new AttachError(`${file.name} is too large (${formatBytes(file.size)}).`);
    const img = await prepareImage(file);
    return { ...base, kind: "image", mime: img.mime, size: img.size, data: img.data };
  }

  if (file.type === "application/pdf" || ext === "pdf") {
    if (file.size > MAX_PDF_BYTES) throw new AttachError(`${file.name} is too large (${formatBytes(file.size)}); the limit for PDFs is ${formatBytes(MAX_PDF_BYTES)}.`);
    const raw = await readAs<string>(file, "dataURL");
    const data = raw.replace(/^data:[^;,]*/, "data:application/pdf");
    return { ...base, kind: "pdf", mime: "application/pdf", size: file.size, data };
  }

  if (file.type === DOCX_TYPE || ext === "docx") {
    if (file.size > MAX_DOCX_BYTES) throw new AttachError(`${file.name} is too large (${formatBytes(file.size)}); the limit for Word documents is ${formatBytes(MAX_DOCX_BYTES)}.`);
    const bytes = new Uint8Array(await readAs<ArrayBuffer>(file, "buffer"));
    let doc: DocxText;
    try {
      doc = readDocx(bytes);
    } catch (err) {
      throw unreadable(file.name, err, DocxError);
    }
    const attached = documentFile(file.name, "Word", doc.text, doc.counts, docxLosses(doc.counts), confirmLarge, tell);
    return { ...base, ...attached, mime: DOCX_TYPE };
  }

  if (file.type === PAGES_TYPE || ext === "pages") {
    let doc: PagesText;
    try {
      // (Only the parts with text are read: the pictures may take hundreds of megabytes.)
      doc = await readPages(file.size, async (start, end) => new Uint8Array(await readAs<ArrayBuffer>(file.slice(start, end), "buffer")));
    } catch (err) {
      if (err instanceof AttachError) throw new AttachError(`Couldn't read ${file.name}. Export it as a PDF and use that instead.`);
      throw unreadable(file.name, err, PagesError);
    }
    const attached = documentFile(file.name, "Pages", doc.text, doc.counts, pagesLosses(doc.counts), confirmLarge, tell);
    return { ...base, ...attached, mime: PAGES_TYPE };
  }

  if (OFFICE_EXTENSIONS.has(ext)) {
    throw new AttachError(`Dialog can't read .${ext} files. Export ${file.name} as a PDF and attach that instead.`);
  }

  // A page saved by Dialog may be large with the pictures in it; only its turns are attached.
  const mayBeSaved = (ext === "html" || ext === "htm") && file.size <= MAX_SAVED_BYTES;
  if (file.size <= MAX_TEXT_BYTES || mayBeSaved) {
    const text = await asText(file);
    const saved = text === null || !mayBeSaved ? null : savedConversationData(text);
    if (saved) {
      const transcript = savedConversationText(saved);
      const name = `${file.name.replace(/\.html?$/i, "")} (transcript).txt`;
      return { ...base, ...textFile(name, transcript, confirmLarge), mime: "text/plain", size: new TextEncoder().encode(transcript).length };
    }
    if (text !== null && file.size <= MAX_TEXT_BYTES) {
      return { ...base, ...textFile(file.name, text, confirmLarge), mime: file.type || "text/plain", size: file.size };
    }
  }
  if (file.size > MAX_TEXT_BYTES && (TEXT_EXTENSIONS.has(ext) || file.type.startsWith("text/"))) {
    throw new AttachError(`${file.name} is too large (${formatBytes(file.size)}); the limit for text files is ${formatBytes(MAX_TEXT_BYTES)}.`);
  }

  throw new AttachError(
    `Dialog can attach text files, PDFs, Word documents (.docx), Pages documents (.pages) and images (PNG, JPEG, WebP, GIF), but not ${file.name}.`,
  );
}
