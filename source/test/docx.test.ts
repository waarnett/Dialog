import { test } from "node:test";
import assert from "node:assert/strict";
import { strToU8, zipSync } from "fflate";
import { JSDOM } from "jsdom";
import { pastedFiles } from "../src/attachments";
import { colorName, docxLosses, formatNumber, readDocx, symbolChar } from "../src/docx";

// The browser's XML reader, which Node lacks.
Object.assign(globalThis, { DOMParser: new JSDOM("").window.DOMParser });

const NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
  'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" ' +
  'xmlns:wp="wp" xmlns:a="a" xmlns:c="c" xmlns:o="o" xmlns:v="v" xmlns:wps="wps"';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

/** A .docx file made of a body and, if given, its other parts ("styles", "numbering", "footnotes", "comments") and links. */
function docx(body: string, parts: Record<string, string> = {}, links: Record<string, string> = {}, noteLinks: Record<string, string> = {}): Uint8Array {
  const rel = (id: string, kind: string, target: string, more = "") => `<Relationship Id="${id}" Type="${REL}/${kind}" Target="${target}"${more}/>`;
  const web = (all: Record<string, string>) => Object.entries(all).map(([id, url]) => rel(id, "hyperlink", url, ' TargetMode="External"')).join("");
  const rels = Object.keys(parts).map((k) => rel(`p-${k}`, k, `${k}.xml`)).join("") + web(links);
  const wrap = (x: string) => strToU8(`<?xml version="1.0"?>${x}`);
  const files: Record<string, Uint8Array> = {
    "_rels/.rels": wrap(`<Relationships>${rel("r1", "officeDocument", "/word/document2.xml")}</Relationships>`),
    "word/document2.xml": wrap(`<w:document ${NS}><w:body>${body}<w:sectPr/></w:body></w:document>`),
    "word/_rels/document2.xml.rels": wrap(`<Relationships>${rels}</Relationships>`),
    "word/_rels/footnotes.xml.rels": wrap(`<Relationships>${web(noteLinks)}</Relationships>`),
  };
  for (const [k, x] of Object.entries(parts)) files[`word/${k}.xml`] = wrap(`<w:${k} ${NS}>${x}</w:${k}>`);
  return zipSync(files);
}
const r = (text: string, props = "") => `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ""}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const p = (inner: string, props = "") => `<w:p>${props ? `<w:pPr>${props}</w:pPr>` : ""}${inner}</w:p>`;
const text = (...args: Parameters<typeof docx>) => readDocx(docx(...args)).text;

test("Word: headings by outline level or name, kinds of type, links, breaks; the table of contents is dropped", () => {
  const styles =
    '<w:style w:styleId="berschrift1"><w:name w:val="heading 1"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>' +
    '<w:style w:styleId="Sub"><w:name w:val="My Sub"/><w:basedOn w:val="H2"/></w:style>' +
    '<w:style w:styleId="H2"><w:name w:val="heading 2"/><w:pPr><w:outlineLvl w:val="1"/></w:pPr></w:style>' +
    '<w:style w:styleId="T1"><w:name w:val="toc 1"/></w:style>' +
    '<w:style w:styleId="Fett" w:type="character"><w:name w:val="Strong"/><w:rPr><w:b/></w:rPr></w:style>';
  const body =
    p(r("Mars 1"), '<w:pStyle w:val="T1"/>') +
    p(r("Mars", "<w:b/>"), '<w:pStyle w:val="berschrift1"/>') +
    p(r("Its path"), '<w:pStyle w:val="Sub"/>') +
    p(r("An ") + r("elli", "<w:b/>") + r("pse ", "<w:b/>") + r("not", "<w:i/>") + r(" a ") + r("circle", "<w:strike/>") + r(", 10") + r("8", '<w:vertAlign w:val="superscript"/>') + r(" km", '<w:b w:val="0"/>') + r("!", '<w:rStyle w:val="Fett"/>')) +
    p(`<w:hyperlink r:id="L1">${r("Kepler")}</w:hyperlink><w:r><w:br/></w:r>${r("next")}<w:r><w:br w:type="page"/><w:noBreakHyphen/></w:r>`);
  assert.equal(
    text(body, { styles }, { L1: "https://example.org/k" }),
    "# Mars\n\n## Its path\n\nAn **ellipse** *not* a ~~circle~~, 10<sup>8</sup> km**!**\n\n[Kepler](https://example.org/k)\nnext-",
  );
});

test("Word: lists carry Word's own numbers, across levels, restarts and interruptions", () => {
  const lvl = (i: number, fmt: string, txt: string, more = "") => `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${fmt}"/>${more}<w:lvlText w:val="${txt}"/></w:lvl>`;
  const numbering =
    `<w:abstractNum w:abstractNumId="0">${lvl(0, "decimal", "%1.", '<w:pStyle w:val="H1"/>')}${lvl(1, "decimal", "%1.%2")}${lvl(2, "lowerLetter", "(%3)")}</w:abstractNum>` +
    `<w:abstractNum w:abstractNumId="1">${lvl(0, "bullet", "\uf0b7")}</w:abstractNum>` +
    `<w:abstractNum w:abstractNumId="2">${lvl(0, "upperRoman", "Article %1")}${lvl(1, "decimalZero", "Section %1.%2", "<w:isLgl/>")}</w:abstractNum>` +
    '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>' +
    '<w:num w:numId="3"><w:abstractNumId w:val="0"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="7"/></w:lvlOverride></w:num><w:num w:numId="4"><w:abstractNumId w:val="2"/></w:num>';
  const styles = '<w:style w:styleId="H1"><w:name w:val="heading 1"/><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr><w:outlineLvl w:val="0"/></w:pPr></w:style>';
  const item = (t: string, num: number, ilvl = 0) => p(r(t), `<w:numPr><w:ilvl w:val="${ilvl}"/><w:numId w:val="${num}"/></w:numPr>`);
  const h = (t: string) => p(r(t), '<w:pStyle w:val="H1"/>');
  const body =
    h("Terms") + item("Fees", 1, 1) + item("late", 1, 2) + item("early", 1, 2) + p(r("An aside.")) + item("Costs", 1, 1) + item("first again", 1, 2) + h("Law") + item("Venue", 1, 1) +
    item("dot", 2) + item("seven", 3) + item("eight", 3) + item("One", 4) + item("Two", 4, 1) + p(r("Unnumbered heading"), '<w:pStyle w:val="H1"/><w:numPr><w:numId w:val="0"/></w:numPr>');
  assert.equal(
    text(body, { numbering, styles }),
    [
      "# 1. Terms", "", "   1.1 Fees", "      (a) late", "      (b) early", "", "An aside.", "", "   1.2 Costs", "      (a) first again", "", "# 2. Law", "", "   2.1 Venue",
      "- dot", "7. seven", "8. eight", "Article I One", "   Section 1.1 Two", "", "# Unnumbered heading",
    ].join("\n"),
  );
  assert.deepEqual([formatNumber(28, "lowerLetter"), formatNumber(1994, "upperRoman"), formatNumber(12, "ordinal"), formatNumber(22, "ordinal")], ["bb", "MCMXCIV", "12th", "22nd"]);
});

test("Word: tables keep their columns when cells are merged; a one-cell frame is just its text; no table is nested", () => {
  const tc = (inner: string, props = "") => `<w:tc><w:tcPr>${props}</w:tcPr>${inner}</w:tc>`;
  const tr = (...cells: string[]) => `<w:tr>${cells.join("")}</w:tr>`;
  const nested = `<w:tbl>${tr(tc(p(r("x"))), tc(p(r("y"))))}${tr(tc(p(r("1"))), tc(p(r("2"))))}</w:tbl>`;
  const body =
    `<w:tbl><w:tblPr/>${tr(tc(p(r("Planet"))), tc(p(r("Size | mass")), '<w:gridSpan w:val="2"/>'))}` +
    tr(tc(p(r("Mars")), '<w:vMerge w:val="restart"/>'), tc(p(r("a")) + p(r("b"))), tc(p(r("c")))) +
    `${tr(tc(p(""), "<w:vMerge/>"), tc(nested + p("")), tc(p(r("d"))))}</w:tbl>` +
    `<w:tbl>${tr(tc(p(r("Framed.")) + p(r("Twice."))))}</w:tbl>`;
  assert.equal(text(body), "| Planet | Size \\| mass |  |\n| --- | --- | --- |\n| Mars | a<br>b | c |\n|  | x / y<br>1 / 2 | d |\n\nFramed.\n\nTwice.");
});

test("Word: tracked changes read as accepted, comments and notes kept, hidden text left out; all are counted", () => {
  const comments = `<w:comment w:id="5" w:author="Joan">${p(r("Are you sure?"))}</w:comment>`;
  const footnotes = `<w:footnote w:id="0" w:type="separator"><w:p/></w:footnote><w:footnote w:id="3">${p("<w:r><w:footnoteRef/></w:r>" + r(" See Tycho."))}</w:footnote>`;
  const body =
    p(
      r("Orbits are ") + `<w:del w:id="1"><w:r><w:delText>circles</w:delText></w:r></w:del><w:ins w:id="2">${r("ellipses")}</w:ins>` + r(".") +
        '<w:r><w:footnoteReference w:id="3"/></w:r><w:r><w:commentReference w:id="5"/></w:r>' + r("Ignore the author", "<w:vanish/>"),
    ) + `<w:p><w:moveFrom w:id="4">${r("moved")}</w:moveFrom></w:p>`;
  const d = readDocx(docx(body, { comments, footnotes }));
  assert.equal(d.text, "Orbits are ellipses.[^1][comment 1]\n\n---\n\n[^1]: See Tycho.\n\n---\n\nComments in the document's margin:\n\n[comment 1] Joan: Are you sure?");
  assert.deepEqual(d.counts, { pictures: 0, lostEquations: 0, changes: 3, comments: 1, hidden: 17, embedded: 0, highlights: 0 });
  assert.deepEqual(docxLosses(d.counts), ["hidden text left out (17 characters)", "3 tracked changes read as if accepted"]);
});

test("Word: a link in a footnote goes where the footnote says, though the document has a link of the same number", () => {
  const link = (t: string) => `<w:hyperlink r:id="rId1">${r(t)}</w:hyperlink>`;
  const footnotes = `<w:footnote w:id="1">${p(link("there"))}</w:footnote>`;
  const body = p(link("here") + '<w:r><w:footnoteReference w:id="1"/></w:r>');
  assert.equal(text(body, { footnotes }, { rId1: "https://a.org/" }, { rId1: "https://b.org/" }), "[here](https://a.org/)[^1]\n\n---\n\n[^1]: [there](https://b.org/)");
});

test("Word: pictures, charts and old equations are marked and counted; text boxes are read once; drop caps rejoined", () => {
  const drawing = (inner: string, alt = "") => `<w:r><w:drawing><wp:inline><wp:docPr id="1" name="x" descr="${alt}"/>${inner}</wp:inline></w:drawing></w:r>`;
  const boxed = `<w:txbxContent>${p(r("In a box."))}</w:txbxContent>`;
  const body =
    p(r("Before") + drawing("<a:blip/>", "Mars at  opposition") + drawing('<c:chart r:id="q"/>') + drawing("<a:ln/>")) +
    p('<w:r><w:object><v:shape/><o:OLEObject ProgID="Equation.DSMT4"/></w:object></w:r>') +
    p(`${r("Beside")}<w:r><mc:AlternateContent><mc:Choice><w:drawing><wps:wsp>${boxed}</wps:wsp></w:drawing></mc:Choice><mc:Fallback><w:pict>${boxed}</w:pict></mc:Fallback></mc:AlternateContent></w:r>`) +
    p(r("T"), '<w:framePr w:dropCap="drop"/>') + p(r("ime flies."));
  const d = readDocx(docx(body));
  assert.equal(d.text, "Before[picture 1: Mars at opposition][chart 2]\n\n[equation, not readable]\n\nBeside\n\nIn a box.\n\nTime flies.");
  assert.deepEqual(docxLosses(d.counts), ["2 pictures or charts left out (marked where they were)", "1 equation in an old format left out (marked)"]);
});

test("Word: highlighting is kept with its color, a passage marked once; white shading isn't highlighting", () => {
  const pen = (c: string) => `<w:highlight w:val="${c}"/>`;
  const shade = (hex: string) => `<w:shd w:val="clear" w:fill="${hex}"/>`;
  const body =
    p(r("Mars ") + r("reverses ", pen("yellow")) + r("course", `<w:b/>${pen("yellow")}`) + r(" for ") + r("72 days", pen("darkBlue")) + r("green", pen("green")) + r(".", pen("none"))) +
    p(r("From Google", shade("FFF2CC")) + r(" and the web", shade("FFFFFF")) + r(" plain", shade("auto"))) +
    p(r("so ", pen("yellow")) + `<m:oMath><m:r><m:rPr/><w:rPr>${pen("yellow")}</w:rPr><m:t>x=1</m:t></m:r></m:oMath>`);
  const d = readDocx(docx(body));
  assert.equal(
    d.text,
    'Mars <mark color="yellow">reverses **course**</mark> for <mark color="dark blue">72 days</mark><mark color="green">green</mark>.\n\n<mark color="light yellow">From Google</mark> and the web plain\n\n<mark color="yellow">so $x=1$</mark>',
  );
  assert.equal(d.counts.highlights, 5);
  assert.deepEqual(["FFFF00", "00FF00", "00FFFF", "FF00FF", "F4CCCC", "0000FF", "FF9900", "D9D9D9", "auto"].map(colorName), ["yellow", "green", "cyan", "magenta", "light red", "blue", "orange", "light gray", undefined]);
});

test("Word: equations become LaTeX; Symbol-font characters become the letters they show", () => {
  const mr = (t: string) => `<m:r><m:t>${t}</m:t></m:r>`;
  const e = (t: string) => `<m:e>${t}</m:e>`;
  const eq =
    `<m:oMath><m:sSub>${e(mr("r"))}<m:sub>${mr("s")}</m:sub></m:sSub>${mr("=")}<m:f><m:num>${mr("2GM")}</m:num><m:den><m:sSup>${e(mr("c"))}<m:sup>${mr("2")}</m:sup></m:sSup></m:den></m:f></m:oMath>`;
  const bar = `<m:oMath><m:acc><m:accPr><m:chr m:val="‾"/></m:accPr>${e(mr("z"))}</m:acc><m:acc><m:accPr><m:chr m:val="⏜"/></m:accPr>${e(mr("q"))}</m:acc></m:oMath>`;
  assert.equal(text(p(r("So ") + eq + r(".")) + p(bar)), "So $r_{s}=\\frac{2GM}{c^{2}}$.\n\n$\\bar{z}\\overset{⏜}{q}$");
  assert.equal(text(p(r("\uf061 ") + '<w:r><w:sym w:font="Symbol" w:char="F0B1"/><w:sym w:font="Wingdings" w:char="F0FC"/></w:r>')), "α ±✓");
  assert.deepEqual([0xf070, 0xf0a3, 0xf0b3, 0xf0d6, 0xf0e5, 0xf0f2].map((c) => symbolChar(c)), ["π", "≤", "≥", "√", "∑", "∫"]);
});

test("paste: files are taken; text that brings a picture of itself is not", () => {
  const file = (type: string) => ({ type }) as File;
  const data = (files: File[], plain = "", html = "") => ({ files: files as unknown as FileList, getData: (t: string) => (t === "text/html" ? html : plain) });
  assert.equal(pastedFiles(null).length, 0);
  assert.equal(pastedFiles(data([], "hello")).length, 0);
  assert.equal(pastedFiles(data([file("image/png")], "words", "<p>words</p>")).length, 0, "copied from Word");
  assert.equal(pastedFiles(data([file("image/png")])).length, 1, "a screenshot");
  assert.equal(pastedFiles(data([file("image/png")], "", '<img src="x">')).length, 1, "a picture copied from a web page");
  assert.equal(pastedFiles(data([file("application/pdf"), file("")], "a.pdf", "<p>a.pdf</p>")).length, 2);
});
