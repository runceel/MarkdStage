// Document mode (ADR 0012): a file whose leading front matter declares
// `format: document` is one continuous A4 portrait flow instead of a slide deck.
// Shared by the parser, renderer, output runtime, and hosts so every surface
// classifies a deck the same way.

import { splitFrontMatter } from "./slide-title.mjs";

export const DOCUMENT_FORMAT = "document";
export const UNSUPPORTED_FOR_DOCUMENT = "unsupported_for_document";

// A4 portrait in CSS pixels (96 dpi) and inches, plus the print page margin.
export const DOCUMENT_PAGE_WIDTH_PX = 794;
export const DOCUMENT_PAGE_HEIGHT_PX = 1123;
export const DOCUMENT_PAPER_WIDTH_IN = 8.2677;
export const DOCUMENT_PAPER_HEIGHT_IN = 11.6929;

/** True when a front-matter value selects document mode. */
export function isDocumentFormat(value) {
  return typeof value === "string" && value.trim().replace(/^["']+|["']+$/g, "").toLowerCase() === DOCUMENT_FORMAT;
}

/** True when one Markdown fragment's leading front matter selects document mode. */
export function isDocumentMarkdown(markdown) {
  if (typeof markdown !== "string") return false;
  const { meta } = splitFrontMatter(markdown);
  for (const [key, value] of Object.entries(meta)) {
    if (key.toLowerCase() === "format") return isDocumentFormat(value);
  }
  return false;
}

/** True when a parsed deck (array of fragments) is a document. */
export function isDocumentDeck(slides) {
  return Array.isArray(slides) && slides.length > 0 && isDocumentMarkdown(slides[0]);
}

/** Reject a document marker combined with additional slide fragments. */
export function assertValidDocumentDeck(slides) {
  if (!isDocumentDeck(slides) || slides.length === 1) return;
  const error = new Error("A document (format: document) must contain exactly one Markdown fragment.");
  error.code = "invalid_document_deck";
  throw error;
}

const UNSUPPORTED_LABELS = Object.freeze({
  pptx: "PowerPoint export",
  capture: "PNG slide capture",
  inspect: "16:9 layout inspection",
  present: "Presentation",
});

/** Message for a slide-only operation requested on a document. */
export function unsupportedForDocumentMessage(operation) {
  const label = UNSUPPORTED_LABELS[operation] || "This operation";
  return `${label} is not available for documents (format: document). ` +
    "Documents support the continuous preview and A4 PDF export only.";
}
