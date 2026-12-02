import assert from "node:assert/strict";
import test from "node:test";

import { buildDeckSlides } from "../markdown-deck.mjs";
import { classifyOpenInput, ensureBackCover } from "../deck-state.mjs";
import { isDocumentDeck, isDocumentMarkdown } from "../renderer/document-mode.mjs";
import { parseSlideMarkdown } from "../renderer/fenced-blocks.mjs";
import { markedLexer } from "../renderer/marked-lexer.mjs";
import {
  assertSlideOutputSupported, createOutputSnapshot, pdfPaperSize,
} from "../runtime/output-model.mjs";
import { prepareSessionDeck, snapshotSession } from "../runtime/session-state.mjs";

const DOCUMENT = [
  "---",
  "format: document",
  "title: Report",
  "---",
  "",
  "# Report",
  "",
  "Intro.",
  "",
  "---",
  "",
  "Setext heading",
  "--------------",
  "",
  "```md",
  "---",
  "```",
  "",
  "<!-- markdstage: reveal=list-items -->",
  "",
  "- one",
  "- two",
].join("\n");

test("format: document keeps --- as a thematic break in one fragment", () => {
  const slides = buildDeckSlides(DOCUMENT);
  assert.equal(slides.length, 1);
  assert.ok(isDocumentDeck(slides));
  const body = slides[0].split("\n");
  assert.equal(body[0], "---");
  assert.ok(body.includes("format: document"));
  // Thematic break, setext underline, and fenced --- are all preserved verbatim.
  const text = slides[0];
  assert.match(text, /Intro\.\n\n---\n\nSetext heading\n--------------/);
  assert.match(text, /```md\n---\n```/);
  assert.doesNotMatch(text, /^page:/m);
});

test("slide decks without the opt-in keep splitting on ---", () => {
  const deck = DOCUMENT.replace("format: document\n", "");
  const slides = buildDeckSlides(deck);
  assert.ok(slides.length > 1);
  assert.equal(isDocumentDeck(slides), false);
  for (const value of ["slides", "", "documents"]) {
    assert.equal(isDocumentMarkdown(`---\nformat: ${value}\n---\n# x`), false, value);
  }
  assert.ok(isDocumentMarkdown("---\nFormat: \"Document\"\n---\n# x"));
  // The opt-in is only read from the leading front matter.
  assert.equal(buildDeckSlides("# Slide\n\n---\nformat: document\n---\n\n# Next").length, 2);
});

test("document format is file-level and slide-local overrides stay ordinary slides", () => {
  const markdown = [
    "---",
    "format: slides",
    "---",
    "",
    "---",
    "format: document",
    "---",
    "# First",
    "",
    "---",
    "",
    "# Second",
  ].join("\n");
  const slides = buildDeckSlides(markdown);
  assert.equal(slides.length, 2);
  assert.equal(isDocumentDeck(slides), false);
  assert.ok(slides.every((slide) => !/^format:/m.test(slide)));
  assert.equal(createOutputSnapshot({
    slides, mode: "deck", index: 0, theme: "dark", themeLocked: false,
  }).format, "slides");
});

test("document parsing skips reveal compilation and returns empty reveal structures", () => {
  const markdown = [
    "---",
    "format: document",
    "---",
    "",
    "<!-- markdstage: reveal=list-items -->",
    "",
    "No list follows the directive.",
  ].join("\n");
  const parsed = parseSlideMarkdown(markdown, markedLexer);
  assert.deepEqual(parsed.revealSchedule, {
    lists: [],
    listCount: 0,
    architectures: [],
    blocks: [],
    schedule: [],
  });
  assert.deepEqual(parsed.revealBlocks, []);
});

test("documents get no back cover and must be opened as one fragment", () => {
  const slides = buildDeckSlides(DOCUMENT);
  assert.deepEqual(ensureBackCover(slides), slides);
  assert.equal(ensureBackCover(["# Slide"]).length, 2);
  assert.equal(classifyOpenInput({ slides }).kind, "deck");
  const invalid = classifyOpenInput({ slides: [...slides, "# More"] });
  assert.equal(invalid.kind, "invalid");
  assert.match(invalid.message, /single Markdown string/);
  assert.throws(() => ensureBackCover([...slides, "# More"]), {
    code: "invalid_document_deck",
    message: /exactly one Markdown fragment/,
  });
  assert.throws(() => createOutputSnapshot({
    slides: [...slides, "# More"], mode: "deck", index: 0,
    theme: "dark", themeLocked: false,
  }), { code: "invalid_document_deck" });
});

test("slide-only outputs reject documents and PDF uses A4 paper", () => {
  const slides = buildDeckSlides(DOCUMENT);
  for (const operation of ["inspect", "capture", "pptx", "present"]) {
    assert.throws(() => assertSlideOutputSupported(slides, operation), {
      code: "unsupported_for_document",
      message: /not available for documents/,
    });
  }
  assert.doesNotThrow(() => assertSlideOutputSupported(["# Slide"], "pptx"));
  const a4 = pdfPaperSize(slides);
  assert.ok(Math.abs(a4.paperWidth * 25.4 - 210) < 0.01);
  assert.ok(Math.abs(a4.paperHeight * 25.4 - 297) < 0.01);
  assert.deepEqual(pdfPaperSize(["# Slide"]), { paperWidth: 13.3333333333, paperHeight: 7.5 });
});

test("document sessions report format and ignore slide reveal directives", async () => {
  const markdown = DOCUMENT;
  const session = {
    slides: [], revealSchedules: [], index: 0, revealStep: 0, version: 0, deckVersion: 0,
    customThemeAssets: new Set(), customThemeWarnings: [],
  };
  const prepared = await prepareSessionDeck(session, {}, "report.md", {}, {
    markdown, slides: buildDeckSlides(markdown),
  });
  assert.equal(prepared.slides.length, 1);
  assert.deepEqual(prepared.revealSchedules, [[]]);
  Object.assign(session, prepared);
  const snapshot = snapshotSession(session);
  assert.equal(snapshot.format, "document");
  assert.equal(snapshot.total, 1);
  assert.equal(snapshot.revealTotal, 0);
  assert.equal(createOutputSnapshot(session).format, "document");
  assert.equal(snapshotSession({ ...session, slides: ["# Slide"] }).format, "slides");
});
