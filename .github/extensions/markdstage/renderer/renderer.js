import { powerPointDashStyle, renderArchitectureBlock } from "./architecture.mjs";
import { architectureSnapshotToScene } from "./architecture-scene.mjs";
import { collectArchitectureLayout, ARCHITECTURE_LAYOUT_ELEMENT_LIMIT } from "./architecture-layout.mjs";
import { mermaidSvgToScene } from "./mermaid-scene.mjs";
import { captureSvgTree, sceneToSvg } from "./scene-svg.mjs";
import { sceneToPptxElements } from "./scene-pptx.mjs";
import { placePptxElement } from "./pptx-placement.mjs";
import { SceneGraphError } from "./scene-graph.mjs";
import { attachArchitectureEditor } from "./architecture-editor.mjs";
import {
  ArchifyError,
  archifySvgToScene,
  derivePalette,
  MAX_ARCHIFY_SVG_BYTES,
  parseArchifySource,
  parseArchifySvg,
} from "./archify.mjs";
import {
  DEFAULT_THEME,
  mermaidC4ThemeVariables,
  mermaidThemeVariables,
  normalizeTheme,
  parseFrontMatter,
  resolveThemeBackground,
} from "./theme.mjs";
import { parseSlideBackground } from "./slide-background.mjs";
import {
  extractSpeakerNotes,
  speakerNotesToPlainText,
  stripSpeakerNotes,
} from "./speaker-notes.mjs";
import { splitImportPath } from "./import-path.mjs";
import { deriveTitle, splitFrontMatter } from "./slide-title.mjs";
import { createSlideViewport, OUTPUT_WIDTH, OUTPUT_HEIGHT } from "./slide-viewport.mjs";
import {
  adjacentIssueIndex,
  createScrollView,
  describeIssue,
  issueIndexes,
  issueSeverity,
} from "./scroll-view.mjs";
import { DEFAULT_VIEW_MODE, parseViewMode } from "./view-mode.mjs";
import { parseSlideMarkdown } from "./fenced-blocks.mjs";
import {
  DOCUMENT_PAGE_HEIGHT_PX,
  DOCUMENT_PAGE_WIDTH_PX,
  UNSUPPORTED_FOR_DOCUMENT,
  assertValidDocumentDeck,
  isDocumentDeck,
  unsupportedForDocumentMessage,
} from "./document-mode.mjs";

// Client-side slide renderer for the MarkdStage canvas.
//
// The extension server pushes the *current slide* as a small markdown fragment
// (optional front matter + body). This script parses the front matter, renders
// the body with marked, sanitizes the HTML with DOMPurify, turns ```mermaid
// fences into diagrams, and assembles the themed deck DOM. Logic and styling
// are self-contained in this extension (renderer.js + slides.css).

const PLACEHOLDER = [
  "---",
  "layout: title",
  "title: MarkdStage",
  "kicker: MarkdStage",
  "---",
  "# Markdown, ready for the stage.",
  "",
  "Open Markdown to start presenting immediately.",
].join("\n");

// --- front matter ----------------------------------------------------------
// Split a leading `---` fenced block of `key: value` deck metadata from the
// body; everything after the closing `---` is the body.
function nonEmpty(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function localAssetUrl(path, documentRef = document) {
  const normalized = String(path || "").replace(/^\/+/, "");
  try {
    const base = new URL(documentRef.baseURI);
    if (base.protocol === "http:" || base.protocol === "https:") {
      return new URL(normalized, base).pathname;
    }
  } catch (_) {}
  return `/${normalized}`;
}

// --- themes ----------------------------------------------------------------
// The deck theme is chosen by the agent (load_deck `theme`) and delivered via
// /state; slide front matter may override it unless the deck theme was explicit.
// Anything unrecognized falls back to the default so a slide is never unstyled.
const SIZE_MODES = new Set(["auto", "compact", "normal", "large", "xlarge"]);
// A custom theme that sets its own type scale owns the slide density, so the
// automatic enlargement stays out of its way.
const THEME_SIZE_TOKEN = /--slide-(?:h1|h2|h3|body|code)-size\s*:/;
const DEFAULT_SIZE_MODE = "auto";
let deckTheme = DEFAULT_THEME;
let deckThemeLocked = false;
let customThemeCss = "";
let customThemeSizesSlides = false;
let customThemeMeta = null;
// Bumped on every render so a late mermaid finish from a previous slide can't
// reveal a newer, still-rendering one.
let renderToken = 0;
let lastMermaidThemeVariables = null;
let pptxFallbackSequence = 0;
const pptxFallbackCaptureElements = new Map();
// Editing mode is available only in normal view, not presenter or print mode.
// Print mode returns early in init, so presenterMode is the effective branch here.
let architectureEditMode = false;
let architectureEditAvailable = false;
let restoreFixedPreviewAfterEdit = false;
let architectureDetailedEdit = false;
let architectureDetailedEditTarget = "";
let architectureDetailedEditTargetOverride = "";
let presenterMode = false;
let previewMode = false;
let previewOffset = 0;
let previewBuildNext = false;
let navigationEnabled = true;
let externalLinkAvailable = false;
let fixedPreviewMode = false;
let surfaceMode = false;
let surfaceRevealEnabled = false;
let outputViewport = null;
let currentViewport = null;
let nextViewport = null;
let surfaceDiagnostic = null;
// Preview layout: "scroll" stacks every slide in one column, "slide" pages. The
// server owns the value for hosts that support /view-mode; hosts without it
// (Desktop) keep the choice for the lifetime of the page.
let viewMode = DEFAULT_VIEW_MODE;
let viewModeOverride = null;
let lastServerViewMode = null;
let scrollView = null;
let scrollIssues = new Map();
let issuesPanelOpen = false;
// Scroll frames are read-only surfaces: clicking a slide must not page it.
let pointerNavigationEnabled = true;
let moreControlsOpen = false;
// Markdown for the most recently rendered slide, retained for editing-mode rerenders.
let lastMarkdown = "";
let deckFormat = "slides";
// Editing UI attached to the rendered slide; destroyed on every rerender.
let architectureEditors = [];
// Serialize saves from every Architecture block so each request uses the deck
// version returned by the previous save.
let architectureSaveQueue = Promise.resolve();
// `layoutTarget` is the slide currently on screen (cover and back cover
// included); `autoSize` says whether it also takes part in the font auto-fit.
let layoutTarget = null;
let layoutFrame = 0;
// True while the current deck is an A4 document (frontmatter `format: document`).
let documentDeck = false;
// Set for the duration of each createSlide call; documents never hide reveal steps.
let documentRenderActive = false;
// Overflow below this many pixels is treated as "it fits". Fractional line
// heights and display scaling routinely push scrollHeight a fraction of a pixel
// past clientHeight, which is invisible but still enough for `overflow:auto` to
// draw a scrollbar.
const SCROLL_EPSILON = 2;
const PPTX_LAYOUT_NAMES = ["title", "default", "center", "section", "backcover"];
const LAYOUT_HINT_LIMIT = 5;

// Custom themes are injected into the `markdstage.theme` cascade layer declared
// at the top of slides.css. Layer order (base < theme < size) decides the
// winner, so theme tokens such as --slide-body-size also apply to the fixed
// 1280x720 output surface (PNG capture, PDF, PPTX, fixed preview), whose rules
// are more specific but live in the earlier `markdstage.base` layer.
function applyCustomThemeCss(css) {
  customThemeCss = typeof css === "string" ? css : "";
  customThemeSizesSlides = THEME_SIZE_TOKEN.test(customThemeCss);
  let style = document.getElementById("custom-theme-style");
  if (!customThemeCss) {
    style?.remove();
    return;
  }

  if (!style) {
    style = document.createElement("style");
    style.id = "custom-theme-style";
    document.head.appendChild(style);
  }
  style.textContent =
    `@layer markdstage.theme{:root[data-theme="custom"], .deck[data-theme="custom"]` +
    `{${customThemeCss}}}`;
}

function themeImage(entry, className, { decorative = false } = {}) {
  if (!entry?.image) return null;
  const image = document.createElement("img");
  image.className = className;
  image.src = entry.image;
  image.alt = decorative ? "" : entry.alt || "";
  if (decorative) image.setAttribute("aria-hidden", "true");
  return image;
}

function normalizeSizeMode(value) {
  const size = typeof value === "string" ? value.trim().toLowerCase() : "";
  return SIZE_MODES.has(size) ? size : DEFAULT_SIZE_MODE;
}

function setSizeLevel(deck, level) {
  deck.classList.remove("size-compact", "size-large", "size-xlarge");
  if (level === "compact" || level === "large" || level === "xlarge") {
    deck.classList.add(`size-${level}`);
  }
}

function measureBodyContent(bodyEl) {
  const container = bodyEl.getBoundingClientRect();
  if (container.width <= 0 || container.height <= 0) return null;

  const children = [...bodyEl.children].filter((child) => {
    const rect = child.getBoundingClientRect();
    return rect.width > 0 || rect.height > 0;
  });
  if (!children.length) return null;

  let top = Number.POSITIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (const child of children) {
    const rect = child.getBoundingClientRect();
    top = Math.min(top, rect.top);
    bottom = Math.max(bottom, rect.bottom);
  }

  return {
    contentHeight: bottom - top,
    containerHeight: container.height,
    fits:
      bodyEl.scrollHeight <= bodyEl.clientHeight + SCROLL_EPSILON &&
      bodyEl.scrollWidth <= bodyEl.clientWidth + SCROLL_EPSILON,
  };
}

function canUseSizeLevel(bodyEl) {
  const metrics = measureBodyContent(bodyEl);
  if (!metrics || !metrics.fits) return false;
  return metrics.contentHeight <= metrics.containerHeight * 0.86;
}

function applyAutoSize(deck, bodyEl) {
  setSizeLevel(deck, "normal");
  if (
    (customThemeSizesSlides && deck.dataset.theme === "custom") ||
    !bodyEl.textContent.trim() ||
    bodyEl.querySelector("pre, table, img, .mermaid, .adaptive-card-host, svg, video, iframe")
  ) {
    return;
  }

  let accepted = "normal";
  for (const candidate of ["large", "xlarge"]) {
    setSizeLevel(deck, candidate);
    if (!canUseSizeLevel(bodyEl)) {
      setSizeLevel(deck, accepted);
      break;
    }
    accepted = candidate;
  }
}

// Auto sizing has to see the finished slide. An Archify fence is only an empty
// `.archify-diagram` placeholder until renderDeferredDiagrams fills it in, and a
// bare <div> matches none of the opt-out selectors above, so measuring too early
// makes the body look short enough to promote a diagram slide to size-xlarge.
// The preview reaches the right answer because it re-runs applyAutoSize once the
// deferred pass settles (see refreshLayout); export has to size just as late.
// applyAutoSize resets the deck to "normal" before deciding, so running it once
// against the settled DOM is enough.
function autoSizeSlides(slides) {
  for (const slide of slides) {
    if (
      slide.sizeMode === "auto" &&
      !slide.titleSlide &&
      !slide.sectionSlide &&
      !slide.backcoverSlide
    ) {
      applyAutoSize(slide.deck, slide.bodyEl);
    }
  }
}

// Slides that fit must not show a scrollbar, but genuinely tall or wide content
// still has to stay reachable. The body is `overflow:hidden` by default and only
// becomes scrollable once the overflow is larger than SCROLL_EPSILON. Measuring
// while hidden keeps the result stable: scrollHeight/scrollWidth still report the
// full content, and no scrollbar is present to shrink the box and skew the next
// measurement.
function updateBodyScroll(bodyEl) {
  if (!bodyEl || !bodyEl.isConnected) return;
  bodyEl.classList.remove("is-scrollable");
  const overflows =
    bodyEl.scrollHeight - bodyEl.clientHeight > SCROLL_EPSILON ||
    bodyEl.scrollWidth - bodyEl.clientWidth > SCROLL_EPSILON;
  if (overflows) bodyEl.classList.add("is-scrollable");
}

function roundedMetric(value) {
  return Math.round(Math.max(0, Number(value) || 0) * 10) / 10;
}

function elementPath(element, root) {
  const parts = [];
  let current = element;
  while (current && current !== root && current.nodeType === Node.ELEMENT_NODE) {
    let part = current.tagName.toLowerCase();
    const classes = [...current.classList]
      .filter((name) => name !== "is-scrollable")
      .slice(0, 2);
    if (classes.length) part += `.${classes.join(".")}`;
    const parent = current.parentElement;
    if (parent) {
      const siblings = [...parent.children].filter((child) => child.tagName === current.tagName);
      if (siblings.length > 1) part += `:nth-of-type(${siblings.indexOf(current) + 1})`;
    }
    parts.unshift(part);
    current = parent;
  }
  return parts.join(" > ");
}

// Normalize any content-authored transform before combining rect and scroll metrics.
// Display scaling happens outside the fixed browsing context and is not measured here.
function layoutScale(deck) {
  const width = deck.offsetWidth;
  if (!width) return 1;
  const scale = deck.getBoundingClientRect().width / width;
  return scale > 0 ? scale : 1;
}

function elementHint(element, root, bounds, kind, scale = 1) {
  const rect = element.getBoundingClientRect();
  const verticalOverflow = Math.max(
    (rect.bottom - bounds.bottom) / scale,
    element.scrollHeight - element.clientHeight,
    0,
  );
  const horizontalOverflow = Math.max(
    (rect.right - bounds.right) / scale,
    element.scrollWidth - element.clientWidth,
    0,
  );
  const text = (element.textContent || "").replace(/\s+/g, " ").trim();
  return {
    kind,
    path: elementPath(element, root),
    tag: element.tagName.toLowerCase(),
    classes: [...element.classList].slice(0, 4),
    ...(text ? { text: text.slice(0, 96) } : {}),
    verticalOverflowPx: roundedMetric(verticalOverflow),
    horizontalOverflowPx: roundedMetric(horizontalOverflow),
  };
}

function collectSlideLayout(slide, index, architectureLimit = ARCHITECTURE_LAYOUT_ELEMENT_LIMIT) {
  const { deck, bodyEl } = slide;
  const scale = layoutScale(deck);
  const deckRect = deck.getBoundingClientRect();
  const bodyRect = bodyEl.getBoundingClientRect();
  const bodyVertical = Math.max(bodyEl.scrollHeight - bodyEl.clientHeight, 0);
  const bodyHorizontal = Math.max(bodyEl.scrollWidth - bodyEl.clientWidth, 0);

  let deckVertical = 0;
  let deckHorizontal = 0;
  for (const child of deck.children) {
    const rect = child.getBoundingClientRect();
    deckVertical = Math.max(deckVertical, (rect.bottom - deckRect.bottom) / scale);
    deckHorizontal = Math.max(deckHorizontal, (rect.right - deckRect.right) / scale);
  }

  const hints = [];
  const seen = new Set();
  const addHint = (element, bounds, kind) => {
    if (!element || seen.has(element) || hints.length >= LAYOUT_HINT_LIMIT) return;
    seen.add(element);
    hints.push(elementHint(element, deck, bounds, kind, scale));
  };

  for (const child of bodyEl.children) {
    const rect = child.getBoundingClientRect();
    if (
      (rect.bottom - bodyRect.bottom) / scale > SCROLL_EPSILON ||
      (rect.right - bodyRect.right) / scale > SCROLL_EPSILON
    ) {
      addHint(child, bodyRect, "outside-body");
    }
  }

  const scrollContainers = [];
  for (const element of bodyEl.querySelectorAll("*")) {
    if (element.clientWidth <= 0 || element.clientHeight <= 0) continue;
    // Diagram internals (Mermaid foreignObject labels, architecture nodes) live in SVG user
    // space and are clipped by design. Their sub-pixel scroll deltas depend on how the label
    // text was measured while rendering and therefore differ between the scaled live preview
    // and the headless output pass. The diagram box itself is still measured through its HTML
    // container, so genuine clipping is not missed.
    if (element.closest("svg")) continue;
    const style = getComputedStyle(element);
    const clipsVertical = ["auto", "scroll", "hidden", "clip"].includes(style.overflowY);
    const clipsHorizontal = ["auto", "scroll", "hidden", "clip"].includes(style.overflowX);
    const vertical = element.scrollHeight - element.clientHeight;
    const horizontal = element.scrollWidth - element.clientWidth;
    if (
      (!clipsVertical || vertical <= SCROLL_EPSILON) &&
      (!clipsHorizontal || horizontal <= SCROLL_EPSILON)
    ) {
      continue;
    }
    const hint = elementHint(
      element,
      deck,
      element.getBoundingClientRect(),
      "scroll-container",
      scale,
    );
    scrollContainers.push(hint);
    addHint(element, element.getBoundingClientRect(), "scroll-container");
    if (scrollContainers.length >= LAYOUT_HINT_LIMIT) break;
  }

  for (const child of deck.children) {
    if (child === bodyEl) continue;
    const rect = child.getBoundingClientRect();
    if (
      (rect.bottom - deckRect.bottom) / scale > SCROLL_EPSILON ||
      (rect.right - deckRect.right) / scale > SCROLL_EPSILON
    ) {
      addHint(child, deckRect, "outside-slide");
    }
  }

  const nestedVertical = scrollContainers.reduce(
    (max, hint) => Math.max(max, hint.verticalOverflowPx),
    0,
  );
  const nestedHorizontal = scrollContainers.reduce(
    (max, hint) => Math.max(max, hint.horizontalOverflowPx),
    0,
  );
  const verticalOverflow = Math.max(bodyVertical, deckVertical, nestedVertical, 0);
  const horizontalOverflow = Math.max(bodyHorizontal, deckHorizontal, nestedHorizontal, 0);
  const hasIssue =
    verticalOverflow > SCROLL_EPSILON || horizontalOverflow > SCROLL_EPSILON;
  const { elements: architectureElements, ...architectureDetails } =
    collectArchitectureLayout(deck, scale, architectureLimit);

  return {
    index,
    page: index + 1,
    title: slide.title,
    status: hasIssue ? "pdf-clipped" : "fits",
    pdfClipped: hasIssue,
    screenScrollable:
      bodyVertical > SCROLL_EPSILON ||
      bodyHorizontal > SCROLL_EPSILON ||
      scrollContainers.length > 0,
    verticalOverflowPx: roundedMetric(verticalOverflow),
    horizontalOverflowPx: roundedMetric(horizontalOverflow),
    availableWidthPx: roundedMetric(bodyEl.clientWidth),
    availableHeightPx: roundedMetric(bodyEl.clientHeight),
    contentWidthPx: roundedMetric(bodyEl.scrollWidth),
    contentHeightPx: roundedMetric(bodyEl.scrollHeight),
    scrollContainers,
    elements: [...hints, ...architectureElements],
    ...architectureDetails,
    ...(adaptiveCardModule && deck.querySelector(".adaptive-card-host") ? {
      adaptiveCards: [...deck.querySelectorAll(".adaptive-card-host")]
        .map((host) => adaptiveCardModule.getAdaptiveCardDiagnostics(host)).filter(Boolean),
    } : {}),
  };
}

function collectDeckLayout(rendered, requestedIndex) {
  let remaining = ARCHITECTURE_LAYOUT_ELEMENT_LIMIT;
  const slides = rendered.map((slide, index) => {
    const layout = collectSlideLayout(slide, index,
      requestedIndex === undefined || requestedIndex === index ? remaining : 0);
    remaining -= layout.elements.filter((element) => element.kind === "architecture").length;
    return layout;
  });
  return {
    width: OUTPUT_WIDTH,
    height: OUTPUT_HEIGHT,
    total: slides.length,
    issueCount: slides.filter((slide) => slide.pdfClipped).length,
    slides,
  };
}

// Scale the A4 page down to the panel width without reflowing it, so line
// wrapping in the preview matches the printed page width.
function fitDocumentPage(deck) {
  const stage = document.getElementById("stage");
  if (!stage) return;
  const style = getComputedStyle(stage);
  const available = stage.clientWidth -
    (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
  const scale = available > 0 ? Math.min(1, available / DOCUMENT_PAGE_WIDTH_PX) : 1;
  deck.style.zoom = scale < 1 ? String(Math.round(scale * 1000) / 1000) : "";
}

function updateFixedPreviewWarning() {
  const warning = document.getElementById("layoutWarning");
  const button = document.getElementById("navFixedPreview");
  const empty = document.body.classList.contains("markdstage-empty");
  const diagnostic = !documentDeck && fixedPreviewMode && !presenterMode && !scrollViewActive() &&
    (surfaceDiagnostic || (layoutTarget && collectSlideLayout(layoutTarget, navIndex)));
  if (!fixedPreviewMode || !diagnostic || empty || presenterMode) {
    document.body.classList.remove("fixed-preview-overflow");
    if (warning) {
      warning.hidden = true;
      warning.textContent = "";
    }
    if (button) button.dataset.state = fixedPreviewMode && !empty ? "active" : "";
    syncMoreControls();
    return;
  }

  document.body.classList.toggle("fixed-preview-overflow", diagnostic.pdfClipped);
  if (button) button.dataset.state = diagnostic.pdfClipped ? "error" : "active";
  syncMoreControls();
  if (!warning) return;
  if (!diagnostic.pdfClipped) {
    warning.hidden = true;
    warning.textContent = "";
    return;
  }
  const details = [];
  if (diagnostic.verticalOverflowPx > SCROLL_EPSILON) {
    details.push(`vertical ${diagnostic.verticalOverflowPx}px`);
  }
  if (diagnostic.horizontalOverflowPx > SCROLL_EPSILON) {
    details.push(`horizontal ${diagnostic.horizontalOverflowPx}px`);
  }
  warning.textContent = `PDF layout clips page ${diagnostic.page}: ${details.join(", ")}.`;
  warning.hidden = false;
}

function refreshLayout() {
  const target = layoutTarget;
  if (!target || !target.deck.isConnected) return;
  if (target.documentPage) {
    // Measure diagram labels at the unzoomed A4 width.
    if (document.body.classList.contains("mermaid-loading")) return;
    fitDocumentPage(target.deck);
    updateFixedPreviewWarning();
    return;
  }
  if (document.body.classList.contains("mermaid-loading") && target.deck.querySelector(".adaptive-card-host")) return;
  if (target.autoSize) applyAutoSize(target.deck, target.bodyEl);
  updateBodyScroll(target.bodyEl);
  updateFixedPreviewWarning();
  if (surfaceMode && !document.body.classList.contains("mermaid-loading")) {
    window.frameElement?.dispatchEvent(new CustomEvent("slide-layout", {
      detail: collectSlideLayout(target, navIndex),
    }));
  }
}

// Coalesce the (re)layout into one frame: several triggers — render, resize,
// font load, mermaid, images — can land back to back.
function scheduleLayoutRefresh() {
  if (!layoutTarget) return;
  if (layoutFrame) cancelAnimationFrame(layoutFrame);
  layoutFrame = requestAnimationFrame(() => {
    layoutFrame = 0;
    refreshLayout();
  });
}

// --- emoji shortcodes ------------------------------------------------------
// Best-effort `:name:` → emoji shortcode support for the shortcodes most
// useful in slides. Applied only to text nodes outside code.
const EMOJI = {
  rocket: "\uD83D\uDE80", sparkles: "\u2728", tada: "\uD83C\uDF89",
  fire: "\uD83D\uDD25", star: "\u2B50", star2: "\uD83C\uDF1F",
  zap: "\u26A1", bulb: "\uD83D\uDCA1", memo: "\uD83D\uDCDD",
  books: "\uD83D\uDCDA", book: "\uD83D\uDCD6", computer: "\uD83D\uDCBB",
  desktop_computer: "\uD83D\uDDA5\uFE0F", mag: "\uD83D\uDD0D",
  wrench: "\uD83D\uDD27", hammer: "\uD83D\uDD28", gear: "\u2699\uFE0F",
  white_check_mark: "\u2705", heavy_check_mark: "\u2714\uFE0F",
  check: "\u2714\uFE0F", x: "\u274C", warning: "\u26A0\uFE0F",
  bell: "\uD83D\uDD14", point_right: "\uD83D\uDC49", point_left: "\uD83D\uDC48",
  point_up: "\u261D\uFE0F", point_down: "\uD83D\uDC47", arrow_right: "\u27A1\uFE0F",
  thumbsup: "\uD83D\uDC4D", "+1": "\uD83D\uDC4D", thumbsdown: "\uD83D\uDC4E",
  clap: "\uD83D\uDC4F", wave: "\uD83D\uDC4B", eyes: "\uD83D\uDC40",
  rocket_ship: "\uD83D\uDE80", bug: "\uD83D\uDC1B", lock: "\uD83D\uDD12",
  key: "\uD83D\uDD11", calendar: "\uD83D\uDCC5", chart_with_upwards_trend: "\uD83D\uDCC8",
  bar_chart: "\uD83D\uDCCA", clipboard: "\uD83D\uDCCB", pushpin: "\uD83D\uDCCC",
  paperclip: "\uD83D\uDCCE", link: "\uD83D\uDD17", question: "\u2753",
  exclamation: "\u2757", heart: "\u2764\uFE0F", globe_with_meridians: "\uD83C\uDF10",
  hourglass: "\u231B", coffee: "\u2615", smile: "\uD83D\uDE04",
  package: "\uD83D\uDCE6", art: "\uD83C\uDFA8", construction: "\uD83D\uDEA7",
  100: "\uD83D\uDCAF", ok_hand: "\uD83D\uDC4C", raised_hands: "\uD83D\uDE4C",
  pray: "\uD83D\uDE4F", muscle: "\uD83D\uDCAA", crown: "\uD83D\uDC51",
  trophy: "\uD83C\uDFC6", dart: "\uD83C\uDFAF", balloon: "\uD83C\uDF88",
};

function applyEmojiShortcodes(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (parent && parent.closest("code, pre")) return NodeFilter.FILTER_REJECT;
      return node.nodeValue.indexOf(":") === -1
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT;
    },
  });
  const targets = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) targets.push(n);
  for (const node of targets) {
    node.nodeValue = node.nodeValue.replace(
      /:([a-z0-9_+-]+):/gi,
      (m, name) => EMOJI[name.toLowerCase()] || m,
    );
  }
}

// --- syntax highlighting ----------------------------------------------------
// Highlight fenced code blocks after marked + DOMPurify have produced a safe
// DOM. Mermaid fences are converted separately and must not be highlighted.
function hasCodeLanguage(code, language) {
  const expected = `language-${language}`.toLowerCase();
  return [...code.classList].some((name) => name.toLowerCase() === expected);
}

function codeBlocksForLanguage(root, language) {
  return [...root.querySelectorAll("pre code")].filter((code) =>
    hasCodeLanguage(code, language),
  );
}

function applySyntaxHighlighting(root) {
  if (!window.hljs) return;
  root.querySelectorAll("pre code").forEach((code) => {
    if (
      hasCodeLanguage(code, "mermaid") ||
      hasCodeLanguage(code, "architecture") ||
      hasCodeLanguage(code, "archify")
    ) {
      return;
    }
    try {
      window.hljs.highlightElement(code);
    } catch (e) {
      console.error("Syntax highlighting failed", e);
    }
  });
}

// --- archify ---------------------------------------------------------------
// Import a diagram exported by Archify (https://github.com/tt-a1i/archify).
//
// The fence names an SVG file; this pass reads it, converts it through
// archify.mjs into a shared scene, and renders that scene with the same
// scene -> SVG path the architecture DSL uses. Because the result is a scene and
// not a pasted picture, it repaints with the deck theme and exports to PowerPoint
// as native shapes.

function archifyErrorElement(error, documentRef = document) {
  const wrapper = documentRef.createElement("div");
  wrapper.className = "architecture-error";
  wrapper.setAttribute("role", "alert");
  const heading = documentRef.createElement("strong");
  heading.textContent = "Archify diagram error";
  const detail = documentRef.createElement("span");
  detail.textContent = error?.message || "The diagram could not be imported.";
  wrapper.appendChild(heading);
  wrapper.appendChild(detail);
  return wrapper;
}

/** The first family of a computed `font-family`, as PowerPoint wants it named. */
function primaryFontFace(element) {
  return getComputedStyle(element).fontFamily
    .split(",")[0]
    .trim()
    .replace(/^["']|["']$/g, "");
}

// The palette is derived from the deck's own custom properties, so a custom theme
// drives imported diagrams exactly as it drives the built-in ones.
function archifyThemeTokens(deckEl) {
  const style = getComputedStyle(deckEl);
  const read = (name) => resolveModelColor(style.getPropertyValue(name).trim(), deckEl);
  return {
    accent: read("--accent"),
    accentStrong: read("--accent-strong"),
    surface: read("--surface"),
    fg: read("--fg"),
    muted: read("--muted"),
    border: read("--border"),
    primary: read("--primary"),
    secondary: read("--secondary"),
    success: read("--success"),
    info: read("--info"),
    warning: read("--warning"),
    danger: read("--danger"),
    light: read("--light"),
    dark: read("--dark"),
    surfaceSuccess: read("--surface-success"),
    surfaceInfo: read("--surface-info"),
    surfaceWarning: read("--surface-warning"),
    surfaceDanger: read("--surface-danger"),
    borderSuccess: read("--border-success"),
    borderInfo: read("--border-info"),
    borderWarning: read("--border-warning"),
    borderDanger: read("--border-danger"),
  };
}

async function readArchifySvg(src) {
  const response = await fetch(localAssetUrl(src));
  if (!response.ok) {
    throw new ArchifyError(`"${src}" could not be read (HTTP ${response.status})`);
  }
  const markup = await response.text();
  // Guard after reading rather than trusting Content-Length: the check must hold
  // for every transport, including the file-backed harness used by the tests.
  if (markup.length > MAX_ARCHIFY_SVG_BYTES) {
    throw new ArchifyError(`"${src}" is larger than the ${MAX_ARCHIFY_SVG_BYTES} byte import limit`);
  }
  return markup;
}

async function renderArchifyBlock(host, deckEl) {
  const src = host.dataset.archifySrc;
  const scene = archifySvgToScene(parseArchifySvg(await readArchifySvg(src)), {
    palette: derivePalette(archifyThemeTokens(deckEl)),
    path: src,
  }).scene;
  const svg = sceneToSvg(scene, {
    attributes: {
      class: "archify-svg",
      role: "img",
      "aria-label": scene.accessibility?.title || "Imported diagram",
      preserveAspectRatio: "xMidYMid meet",
    },
  });
  host.replaceChildren(svg);
  // The PowerPoint pass reuses this scene instead of converting a second time, so
  // the exported deck and the rendered slide can never disagree.
  host.__archifyScene = scene;
}

// Surfaces tell the hosting page about failed diagrams so the scroll preview can
// flag the slide; the slide itself already shows its own inline error.
function reportRenderError(message) {
  if (!surfaceMode) return;
  const text = String(message || "Render failed").slice(0, 200);
  window.frameElement?.dispatchEvent(new CustomEvent("slide-render-error", { detail: text }));
}

function renderArchifyBlocks(scope, deckEl, token) {
  const hosts = [...scope.querySelectorAll(".archify-diagram[data-archify-src]")];
  return Promise.all(
    hosts.map((host) =>
      renderArchifyBlock(host, deckEl).catch((error) => {
        if (token !== renderToken) return;
        console.error("Archify import failed", error);
        reportRenderError(`Imported diagram failed: ${error?.message || error}`);
        host.replaceWith(archifyErrorElement(error));
      }),
    ),
  );
}

/**
 * Run every diagram pass that cannot finish synchronously.
 *
 * Archify runs first: it inserts real geometry, and auto-sizing and layout
 * diagnostics must measure that geometry rather than an empty placeholder.
 */
let adaptiveCardModule;

async function renderDeferredDiagrams(scope, deckEl, token, revealWhenDone = true, cardResources = {}) {
  await renderArchifyBlocks(scope, deckEl, token);
  const cards = [...scope.querySelectorAll(".adaptive-card-host")];
  if (cards.length) {
    adaptiveCardModule ??= await import("./adaptive-card.mjs");
    cardResources.context ??= adaptiveCardModule.createAdaptiveCardResourceContext();
    const palette = { ...archifyThemeTokens(deckEl), fontFamily: getComputedStyle(deckEl).fontFamily };
    for (const host of cards) {
      await adaptiveCardModule.renderAdaptiveCard(host, host.__adaptiveCardSource, palette, cardResources.context);
    }
    if (scope.querySelector('.adaptive-card-host[data-adaptive-card-state="error"]')) {
      reportRenderError("Adaptive Card could not be rendered.");
    }
  }
  return runMermaid(scope, deckEl, token, revealWhenDone);
}

// --- mermaid ---------------------------------------------------------------
// Render every <pre class="mermaid"> in `scope` to SVG. Resilient: a slide with
// no diagrams, a missing library, or an invalid diagram must never leave the
// slide blank, so the body is always revealed in the end. Mermaid's palette is
// derived from the rendered deck's theme custom properties (see
// theme.mjs#mermaidThemeVariables) so diagrams match the slide instead of
// picking the closest built-in Mermaid theme, and it is re-initialized only
// when the resolved colors actually change.
function runMermaid(scope, deckEl, token, revealWhenDone = true) {
  // Only the latest render may lift the loading veil; a stale finish is ignored.
  const reveal = () => {
    if (revealWhenDone && token === renderToken) {
      document.body.classList.remove("mermaid-loading");
    }
  };
  const nodes = scope.querySelectorAll("pre.mermaid, .mermaid");
  if (!nodes.length || !window.mermaid) {
    reveal();
    return Promise.resolve();
  }
  try {
    const sources = [...nodes].map((node) => node.textContent || "");
    const themeVariables = mermaidThemeVariables(
      getComputedStyle(deckEl),
      (value) => resolveModelColor(value, deckEl),
    );
    const c4ThemeVariables = mermaidC4ThemeVariables(themeVariables);
    const serializedThemeVariables = JSON.stringify(themeVariables);
    if (serializedThemeVariables !== lastMermaidThemeVariables) {
      window.mermaid.initialize({
        startOnLoad: false,
        theme: "base",
        themeVariables,
        c4: c4ThemeVariables,
        securityLevel: "strict",
      });
      lastMermaidThemeVariables = serializedThemeVariables;
    }
    return Promise.resolve(window.mermaid.run({ nodes }))
      .catch((e) => {
        console.error("Mermaid render failed", e);
        reportRenderError(`Mermaid diagram failed: ${e?.message || e}`);
      })
      .then(() => {
        for (const [index, host] of [...nodes].entries()) {
          const source = host.querySelector("svg");
          if (!source || source.hasAttribute("data-scene-backend")) continue;
          try {
            repairC4ThemeDefaults(source, sources[index], themeVariables);
            renderMermaidScene(source, deckEl, index);
          } catch (e) {
            console.error("Mermaid scene render failed", e);
            reportRenderError(`Mermaid diagram failed: ${e?.message || e}`);
          }
        }

        // Mermaid 11.15.0 does not expose theme variables for C4 boundary/relation
        // paint or its arrow markers. Repair only those known renderer defaults, and
        // leave diagrams with explicit C4 style updates untouched so source colors
        // remain authoritative.
        function repairC4ThemeDefaults(svg, source, themeVariables) {
          if (svg.getAttribute("aria-roledescription") !== "c4") return;
          const commands = source.replace(/^\s*%%.*$/gm, "");
          const hasElementStyles = /\bUpdateElementStyle\s*\(/i.test(commands);
          const hasRelationStyles = /\bUpdateRelStyle\s*\(/i.test(commands);
          const boundaryGroups = new Set(
            [...svg.querySelectorAll('rect[stroke-dasharray="7.0,7.0"], rect[fill="none"]')]
              .map((element) => element.parentElement),
          );
          const relationGroups = new Set(
            [...svg.querySelectorAll("[marker-end], [marker-start]")].map((element) => element.parentElement),
          );
          const boundaryPaint = new Set(["#444", "#444444", "rgb(68, 68, 68)"]);
          const relationPaint = new Set(["#444", "#444444", "rgb(68, 68, 68)"]);
          const setDefaultPaint = (element, property, defaults, value) => {
            const current = element.getAttribute(property)?.trim().toLowerCase();
            if (!defaults.has(current)) return;
            element.setAttribute(property, value);
            if (element.style?.getPropertyValue(property)) {
              element.style.setProperty(property, value);
            }
          };

          for (const element of svg.querySelectorAll("rect, line, path, text")) {
            const parent = element.parentElement;
            if (!hasElementStyles && boundaryGroups.has(parent)) {
              setDefaultPaint(element, "stroke", boundaryPaint, themeVariables.lineColor);
              setDefaultPaint(element, "fill", boundaryPaint, themeVariables.textColor);
            }
            if (!hasRelationStyles && relationGroups.has(parent)) {
              setDefaultPaint(element, "stroke", relationPaint, themeVariables.lineColor);
              setDefaultPaint(element, "fill", relationPaint, themeVariables.textColor);
            }
          }
          if (!hasRelationStyles) {
            for (const marker of svg.querySelectorAll("marker")) {
              for (const element of marker.querySelectorAll("path, polygon, line")) {
                setDefaultPaint(element, "stroke", new Set(["black", "#000", "#000000", "rgb(0, 0, 0)"]), themeVariables.lineColor);
                setDefaultPaint(element, "fill", new Set([undefined, "black", "#000", "#000000", "rgb(0, 0, 0)"]), themeVariables.lineColor);
              }
            }
          }
        }
      })
      .finally(reveal);
  } catch (e) {
    console.error("Mermaid init failed", e);
    reportRenderError(`Mermaid diagram failed: ${e?.message || e}`);
    reveal();
    return Promise.resolve();
  }
}

function withoutMermaidLoadingVeil(callback) {
  const loading = document.body.classList.contains("mermaid-loading");
  if (loading) document.body.classList.remove("mermaid-loading");
  try {
    return callback();
  } finally {
    if (loading) document.body.classList.add("mermaid-loading");
  }
}

function renderMermaidScene(svg, deck, blockIndex) {
  const result = withoutMermaidLoadingVeil(() =>
    mermaidSvgToScene(svg, {
      path: `mermaid[${blockIndex}]`,
      deck,
      includeSourceElements: true,
      resolveColor: (value) => resolveModelColor(value, deck),
    }),
  );
  let { scene } = result;
  const capture = (element, options) =>
    withoutMermaidLoadingVeil(() => captureSvgTree(element, options));
  const slots = new Map();
  try {
    for (const [index, node] of scene.nodes.entries()) {
      const exactSource = result.sourceElements?.get(node.sourcePath) ||
        mermaidElementForSourcePath(svg, node.sourcePath);
      const owner = scene.nodes.find((candidate) => {
        if (candidate === node || !node.sourcePath.startsWith(`${candidate.sourcePath}.`)) return false;
        const candidateSource = result.sourceElements?.get(candidate.sourcePath) ||
          mermaidElementForSourcePath(svg, candidate.sourcePath);
        return candidateSource && (!exactSource || candidateSource.contains(exactSource));
      });
      if (owner) {
        node.meta = { ...node.meta, svgOwner: owner.sourcePath };
        continue;
      }
      const source = exactSource ||
        mermaidFallbackElementForBounds(svg, deck, node.bounds);
      if (!source) throw new Error(`Mermaid SVG source unavailable: ${node.sourcePath}`);
      if (slots.has(source)) {
        node.meta = { ...node.meta, svgOwner: slots.get(source) };
        continue;
      }
      node.meta = { ...node.meta, svg: capture(source) };
      slots.set(source, index);
    }
    for (const [source, index] of slots) {
      const ancestor = [...slots.keys()].find((candidate) => candidate !== source && candidate.contains(source));
      if (ancestor) {
        scene.nodes[index].meta.svgOwner = slots.get(ancestor);
        slots.delete(source);
      }
    }
  } catch (error) {
    // A new Mermaid structure must stay visible even if its source mapping is
    // not yet understood. Preserve the full safe artwork and report the reason.
    const reason = `mermaid-svg-source-fallback: ${error.message}`;
    console.warn(reason);
    scene = { ...scene, nodes: [{
      kind: "fallback", sourcePath: "svg", z: 0,
      bounds: { x: 0, y: 0, width: scene.width, height: scene.height },
      capability: { pptx: "fallback", reason }, reason,
      meta: { svg: capture(svg) },
    }] };
    slots.clear();
    slots.set(svg, 0);
  }
  const template = slots.has(svg)
    ? { sceneNode: slots.get(svg) }
    : capture(svg, { slots });
  scene.meta = { ...scene.meta, svgRoot: template };
  svg.replaceWith(sceneToSvg(scene, { document, template }));
}

// --- slide rendering -------------------------------------------------------
function moveLeadingSlideTitle(header, bodyEl, specialLayout) {
  if (specialLayout) return null;
  const title = bodyEl.firstElementChild;
  if (!title || (title.tagName !== "H1" && title.tagName !== "H2")) return null;
  title.classList.add("slide-title");
  header.appendChild(title);
  return title;
}

function presentationRevealActive() {
  return surfaceMode ? surfaceRevealEnabled : presenterMode;
}

function setRevealVisibility(element, step) {
  element.dataset.revealStep = String(step);
  const hidden = !documentRenderActive && presentationRevealActive() && step > navRevealStep;
  element.classList.toggle("markdstage-reveal-hidden", hidden);
  if (hidden) {
    element.setAttribute("aria-hidden", "true");
    element.setAttribute("inert", "");
  } else {
    element.removeAttribute("aria-hidden");
    element.removeAttribute("inert");
  }
}

function blockRevealMetadata(element) {
  for (let current = element; current; current = current.parentElement) {
    if (Number.isInteger(current.__presentationBlockRevealStep)) {
      return { revealStep: current.__presentationBlockRevealStep };
    }
  }
  return {};
}

function transferBlockReveal(source, target) {
  if (!Number.isInteger(source.__presentationBlockRevealStep)) return;
  target.__presentationBlockRevealStep = source.__presentationBlockRevealStep;
  target.dataset.markdstageRevealBlock = source.dataset.markdstageRevealBlock;
  setRevealVisibility(target, target.__presentationBlockRevealStep);
}

function applyListRevealSchedule(body, revealSchedule) {
  const lists = [...body.querySelectorAll("ul, ol")];
  const stepsByList = new Map();
  revealSchedule.schedule.forEach((step, index) => {
    if (step.kind !== "list") return;
    let itemSteps = stepsByList.get(step.listIndex);
    if (!itemSteps) {
      itemSteps = new Map();
      stepsByList.set(step.listIndex, itemSteps);
    }
    for (const itemIndex of step.targets) itemSteps.set(itemIndex, index + 1);
  });
  for (const [listIndex, itemSteps] of stepsByList) {
    const list = lists[listIndex];
    if (!list) throw new Error(`The Markdown list bound to reveal directive ${listIndex + 1} could not be rendered.`);
    const items = [...list.querySelectorAll("li")];
    for (const [itemIndex, step] of itemSteps) {
      const item = items[itemIndex];
      if (!item) throw new Error(`A list reveal target in list ${listIndex + 1} could not be rendered.`);
      setRevealVisibility(item, step);
    }
  }
}

function applyArchitectureReveal(wrapper, blockIndex, revealSchedule) {
  const stepsByTarget = new Map();
  revealSchedule.schedule.forEach((step, index) => {
    if (step.kind !== "architecture" || step.blockIndex !== blockIndex) return;
    for (const id of step.targets) stepsByTarget.set(id, index + 1);
  });
  for (const [id, step] of stepsByTarget) {
    const targets = [...wrapper.querySelectorAll("[data-architecture-id]")]
      .filter((element) => element.getAttribute("data-architecture-id") === id);
    if (!targets.length) {
      throw new Error(`Architecture reveal target "${id}" in diagram ${blockIndex + 1} could not be rendered.`);
    }
    targets.forEach((target) => setRevealVisibility(target, step));
  }
}

function createSlide(
  markdown,
  fallbackTheme,
  themeLocked = deckThemeLocked,
  { backgroundImage: backgroundOverride, documentPage: isDocumentPage = false } = {},
) {
  const placeholder = !nonEmpty(markdown);
  const md = placeholder ? PLACEHOLDER : markdown;
  // Documents are one continuous A4 page flow: slide layouts, size presets,
  // backgrounds, footers, and reveal steps do not apply.
  const documentPage = !placeholder && isDocumentPage;
  documentRenderActive = documentPage;
  const parsed = parseSlideMarkdown(md, window.marked, { document: documentPage });
  const { meta } = parsed;

  const layout = documentPage ? "" : (meta.layout || "").toLowerCase();
  const titleSlide = layout === "title";
  const sectionSlide = layout === "section";
  // Back cover, equivalent to the .thmx "Closing logo slide". Treat it as a
  // dedicated layout because its logo and copyright are composed separately from the body.
  const backcoverSlide = layout === "backcover";
  // Standard slides align to the top. Only `layout: center` vertically centers
  // the heading and body as a unit; heading extraction and automatic sizing still apply.
  const centerSlide = layout === "center";
  const sizeMode = documentPage ? "normal" : normalizeSizeMode(meta.size || parsed.size);

  // A slide-level `theme:` overrides the deck theme. Keep it on the deck element
  // as well as <html> so print mode can render differently themed pages together.
  const theme = normalizeTheme(themeLocked ? fallbackTheme : meta.theme || fallbackTheme);
  const themeMetadata = theme === "custom" ? customThemeMeta : null;
  const backgroundImage = documentPage
    ? null
    : parseSlideBackground(backgroundOverride ?? meta["background-image"]);
  const backgroundUrl = backgroundImage
    ? localAssetUrl(backgroundImage.replace(/^\/assets\//, "/background-assets/")
        .split("/").map(encodeURIComponent).join("/"))
    : "";

  const deck = document.createElement("div");
  deck.className = "deck";
  deck.dataset.theme = theme;
  if (titleSlide) deck.className = "deck title-slide";
  else if (sectionSlide) deck.className = "deck section-slide";
  else if (backcoverSlide) deck.className = "deck backcover-slide";
  else if (centerSlide) deck.className = "deck center-slide";
  else if (documentPage) deck.className = "deck document-page";
  if (placeholder) deck.classList.add("markdstage-placeholder");
  if (sizeMode !== "auto" && !documentPage) setSizeLevel(deck, sizeMode);

  const background = documentPage ? null : themeImage(
    backgroundUrl
      ? { image: backgroundUrl }
      : resolveThemeBackground(themeMetadata, layout),
    titleSlide ? "slide-background theme-cover-background" : "slide-background",
    { decorative: true },
  );
  if (background) {
    deck.classList.add("has-slide-background");
    deck.appendChild(background);
  }
  if (titleSlide) {
    const logo = themeImage(themeMetadata?.cover?.logo, "theme-cover-logo");
    if (logo) deck.appendChild(logo);
  }

  if (backcoverSlide) {
    if ("logo" in meta && nonEmpty(meta.logo)) {
      const logo = document.createElement("div");
      logo.className = "theme-backcover-logo theme-backcover-logo-text";
      logo.textContent = meta.logo;
      deck.appendChild(logo);
    } else if (!("logo" in meta)) {
      const logo = themeImage(
        themeMetadata?.backcover?.logo,
        "theme-backcover-logo",
      );
      if (logo) deck.appendChild(logo);
    }
  }

  const header = document.createElement("header");
  if (nonEmpty(meta.kicker)) {
    const kicker = document.createElement("div");
    kicker.className = "kicker";
    kicker.textContent = meta.kicker;
    header.appendChild(kicker);
  }
  deck.appendChild(header);

  const bodyEl = document.createElement("div");
  bodyEl.className = "body";
  // marked renders the markdown; DOMPurify strips anything dangerous (scripts,
  // event handlers, javascript: URLs) while keeping safe formatting such as the
  // <br> tags the title slide relies on.
  const cardMarkers = new Map();
  for (const card of parsed.cards) {
    const marker = crypto.randomUUID();
    cardMarkers.set(marker, card);
    card.token.type = "html";
    card.token.text = `<div data-markdstage-card="${marker}"></div>\n`;
    card.token.block = true;
  }
  const alertMarkers = new Map();
  for (const alert of parsed.alerts) {
    const marker = crypto.randomUUID();
    alertMarkers.set(marker, alert);
    alert.token.tokens.unshift({
      type: "html",
      block: true,
      pre: false,
      raw: "",
      text: `<div data-markdstage-alert="${marker}"></div>\n`,
    });
  }
  const blockMarkers = new Map();
  for (const block of parsed.revealBlocks) {
    const marker = crypto.randomUUID();
    const tokenIndex = parsed.tokens.indexOf(block.token);
    const step = parsed.revealSchedule.schedule.findIndex((entry) =>
      entry.kind === "block" && entry.blockIndex === block.blockIndex) + 1;
    if (tokenIndex < 0 || step < 1) throw new Error("The Markdown reveal block token is missing.");
    blockMarkers.set(marker, { block, step });
    const markerToken = (edge) => ({
      type: "html", block: true, raw: "",
      text: `<span hidden data-markdstage-block-${edge}="${marker}"></span>\n`,
    });
    parsed.tokens.splice(tokenIndex, 1, markerToken("start"), block.token, markerToken("end"));
  }
  bodyEl.innerHTML = window.DOMPurify.sanitize(window.marked.parser(parsed.tokens));
  for (const [marker, { block, step }] of blockMarkers) {
    const start = bodyEl.querySelector(`[data-markdstage-block-start="${marker}"]`);
    const end = bodyEl.querySelector(`[data-markdstage-block-end="${marker}"]`);
    const target = start?.nextElementSibling;
    const selector = { paragraph: "p", list: "ul, ol", table: "table", code: "pre" }[block.blockType];
    if (!start || !end || !target || target !== end.previousElementSibling || !target.matches(selector)) {
      throw new Error(`The Markdown block bound to reveal directive ${block.blockIndex + 1} could not be rendered as one block.`);
    }
    target.__presentationBlockRevealStep = step;
    target.dataset.markdstageRevealBlock = String(block.blockIndex);
    setRevealVisibility(target, step);
    start.remove();
    end.remove();
  }
  applyListRevealSchedule(bodyEl, parsed.revealSchedule);
  bodyEl.querySelectorAll('img[src^="/assets/"]').forEach((image) => {
    image.setAttribute("src", localAssetUrl(image.getAttribute("src")));
  });
  for (const [marker, alert] of alertMarkers) {
    const placeholder = bodyEl.querySelector(`[data-markdstage-alert="${marker}"]`);
    const quote = placeholder?.parentElement;
    if (quote?.tagName !== "BLOCKQUOTE") throw new Error("The Markdown alert token placeholder is missing.");
    quote.classList.add("markdown-alert", `markdown-alert-${alert.type}`);
    quote.dataset.alert = alert.type;
    const title = document.createElement("p");
    title.className = "markdown-alert-title";
    title.textContent = alert.label;
    placeholder.replaceWith(title);
  }
  applyEmojiShortcodes(bodyEl);
  const slideTitle = documentPage ? null : moveLeadingSlideTitle(
    header,
    bodyEl,
    titleSlide || sectionSlide || backcoverSlide,
  );
  if (slideTitle) deck.classList.add("has-slide-title");

  for (const [marker, card] of cardMarkers) {
    const placeholder = bodyEl.querySelector(`[data-markdstage-card="${marker}"]`);
    if (!placeholder) throw new Error("The Adaptive Card token placeholder is missing.");
    const host = document.createElement("div");
    host.className = "adaptive-card adaptive-card-host";
    host.dataset.adaptiveCardBlock = String(card.index);
    host.dataset.adaptiveCardState = "loading";
    host.__adaptiveCardSource = card.body;
    host.__adaptiveCardFenceClosed = card.closed;
    placeholder.replaceWith(host);
  }
  // marked emits ```mermaid fences as <pre><code class="language-mermaid">.
  // Convert them to the <pre class="mermaid"> shape mermaid.run expects.
  codeBlocksForLanguage(bodyEl, "mermaid").forEach((code) => {
    const target = code.closest("pre") || code;
    const graph = document.createElement("pre");
    graph.className = "mermaid";
    graph.textContent = code.textContent;
    transferBlockReveal(target, graph);
    target.replaceWith(graph);
  });
  // Architecture fences contain a constrained JSON DSL. The renderer builds its
  // SVG with createElementNS/textContent instead of injecting generated markup.
  codeBlocksForLanguage(bodyEl, "architecture").forEach((code, blockIndex) => {
    const target = code.closest("pre") || code;
    const source = code.textContent;
    const slideIndex = navIndex;
    if (!architectureEditMode) {
      const wrapper = renderArchitectureBlock(source, document);
      wrapper.dataset.architectureBlock = String(blockIndex);
      applyArchitectureReveal(wrapper, blockIndex, parsed.revealSchedule);
      const title = wrapper.__presentationPptxSnapshot?.title;
      if (title) wrapper.dataset.architectureTitle = title;
      transferBlockReveal(target, wrapper);
      target.replaceWith(wrapper);
      return;
    }
    // Insert the editing UI only in editing mode. Normal view never takes this path,
    // so the toolbar and tabindex cannot leak into production rendering.
    const host = document.createElement("div");
    host.className = "architecture-edit-host";
    host.setAttribute("data-architecture-block", String(blockIndex));
    transferBlockReveal(target, host);
    target.replaceWith(host);
    const editorRenderToken = renderToken;
    const editor = attachArchitectureEditor(host, {
      source,
      documentRef: document,
      canOpenDetail: architectureDetailedEdit,
      onOpenDetail: () => openDetailedArchitectureEditor(slideIndex, blockIndex),
      // Return the save result to the editor; omitting it makes failures look successful.
      onCommit: (next) =>
        saveArchitectureBlock(slideIndex, blockIndex, next, editorRenderToken),
    });
    if (!editor) {
      // Do not edit invalid DSL; fall back to the standard error display.
      const wrapper = renderArchitectureBlock(source, document);
      transferBlockReveal(host, wrapper);
      host.replaceWith(wrapper);
      return;
    }
    architectureEditors.push(editor);
  });
  // Archify fences name an SVG exported by https://github.com/tt-a1i/archify.
  // Reading the file is asynchronous, so only a placeholder is produced here and
  // renderArchifyBlocks fills it in during the same deferred pass as Mermaid.
  codeBlocksForLanguage(bodyEl, "archify").forEach((code, blockIndex) => {
    const target = code.closest("pre") || code;
    let src;
    try {
      ({ src } = parseArchifySource(code.textContent));
    } catch (error) {
      target.replaceWith(archifyErrorElement(error));
      return;
    }
    const host = document.createElement("div");
    host.className = "archify-diagram";
    host.dataset.archifyBlock = String(blockIndex);
    host.dataset.archifySrc = src;
    target.replaceWith(host);
  });
  applySyntaxHighlighting(bodyEl);
  deck.appendChild(bodyEl);

  // Footer: only shown when there's a deck name and/or a page/total pair,
  // matching the C# Render() logic.
  const deckName = nonEmpty(meta.deck) ? meta.deck : "";
  const page = nonEmpty(meta.page) ? meta.page : "";
  const total = nonEmpty(meta.total) ? meta.total : "";
  const showFooter = !documentPage && !(deckName === "" && (page === "" || total === ""));
  if (backcoverSlide) {
    const notice =
      "copyright" in meta
        ? meta.copyright
        : themeMetadata?.backcover?.copyright || "";
    if (nonEmpty(notice)) {
      const small = document.createElement("div");
      small.className = "theme-backcover-copyright";
      small.textContent = notice;
      deck.appendChild(small);
    }
  } else if (showFooter) {
    const footer = document.createElement("footer");
    const left = document.createElement("span");
    left.textContent = deckName;
    footer.appendChild(left);
    if (page && total) {
      const pageEl = document.createElement("span");
      pageEl.className = "page";
      pageEl.textContent = `${page} / ${total}`;
      footer.appendChild(pageEl);
    } else {
      footer.appendChild(document.createElement("span"));
    }
    deck.appendChild(footer);
  }

  return {
    deck,
    bodyEl,
    theme,
    backgroundImage,
    sizeMode,
    titleSlide,
    sectionSlide,
    centerSlide,
    backcoverSlide,
    documentPage,
    speakerNotes: parsed.notes,
    revealSchedule: parsed.revealSchedule,
    title: meta.title || meta.deck || (documentPage ? "Document" : "Slide"),
  };
}

function renderSlide(markdown) {
  closeArchitecturePicker();
  lastMarkdown = typeof markdown === "string" ? markdown : "";
  document.body.classList.toggle("markdstage-empty", !nonEmpty(markdown));
  // Always detach the previous slide's editing UI because it owns document listeners.
  architectureEditors.forEach((editor) => editor.destroy());
  architectureEditors = [];
  applyCustomThemeCss(customThemeCss);
  const token = ++renderToken;
  const documentPage = !surfaceMode && deckFormat === "document";
  const documentChanged = documentDeck !== documentPage;
  documentDeck = documentPage;
  document.body.classList.toggle("document-mode", documentPage);
  if (documentPage && presenterViewOpen) {
    presenterViewOpen = false;
    document.body.classList.remove("presenter-view-mode");
    const view = document.getElementById("presenterView");
    if (view) view.hidden = true;
    currentViewport?.dispose();
    nextViewport?.dispose();
    currentViewport = null;
    nextViewport = null;
  }
  if (documentChanged) {
    updateHostActionButtons();
    updateViewModeButton();
  }
  if (documentPage) {
    outputViewport?.dispose();
    outputViewport = null;
    document.getElementById("stage").classList.remove("slide-viewport");
    document.body.classList.remove("fixed-preview-overflow");
    surfaceDiagnostic = null;
  }
  if (!documentPage && !surfaceMode && (fixedPreviewMode || presenterViewOpen)) {
    const { meta } = splitFrontMatter(lastMarkdown);
    document.title = meta.title || meta.deck || "Slide";
    document.documentElement.setAttribute("data-theme",
      deckThemeLocked ? deckTheme : normalizeTheme(meta.theme || deckTheme));
    layoutTarget = null;
    surfaceDiagnostic = null;
    if (layoutFrame) cancelAnimationFrame(layoutFrame);
    layoutFrame = 0;
    if (!presenterViewRequested || !presenterViewAvailable || navTotal <= 0) {
      if (scrollViewActive()) {
        updateScrollView();
      } else {
        disposeScrollView();
        updateSlideViewports();
      }
    }
    updateFixedPreviewWarning();
    return;
  }
  disposeScrollView();
  const slide = createSlide(markdown, deckTheme, deckThemeLocked, { documentPage });
  document.title = slide.title;
  document.documentElement.setAttribute("data-theme", slide.theme);

  document.body.classList.add("mermaid-loading");
  document.getElementById("stage").replaceChildren(slide.deck);
  if (documentPage) fitDocumentTables(slide.deck);
  updateArchitectureEditButton();
  if (layoutFrame) {
    cancelAnimationFrame(layoutFrame);
    layoutFrame = 0;
  }
  layoutTarget = {
    deck: slide.deck,
    bodyEl: slide.bodyEl,
    title: slide.title,
    documentPage: slide.documentPage,
    autoSize:
      slide.sizeMode === "auto" &&
      !slide.titleSlide &&
      !slide.sectionSlide &&
      !slide.backcoverSlide,
  };
  scheduleLayoutRefresh();
  // Mermaid diagrams and images resolve their size asynchronously, so the
  // scroll decision has to be revisited once they have settled.
  //
  // The loading veil is lifted only once *both* have settled: it is the signal
  // that the slide is fully painted, and PDF export and the visual regression
  // suite rely on it. Revealing while an architecture icon under `assets/` is
  // still loading would capture a half-drawn slide.
  const images = waitForImages(slide.deck)
    .then(() => {
      if (token === renderToken) scheduleLayoutRefresh();
    })
    .catch((error) => {
      if (token !== renderToken) return;
      console.error(error.message);
      if (surfaceMode) {
        window.frameElement?.dispatchEvent(new CustomEvent("slide-error", { detail: error.message }));
      } else {
        showExportNotification("error", error.message);
      }
    });
  const mermaid = Promise.resolve(document.fonts?.ready).then(() => {
    if (token === renderToken) return renderDeferredDiagrams(slide.bodyEl, slide.deck, token, false);
  }).finally(() => {
    if (token === renderToken) scheduleLayoutRefresh();
  });
  Promise.all([mermaid, images]).finally(async () => {
    await afterLayout();
    if (token === renderToken) {
      document.body.classList.remove("mermaid-loading");
      refreshLayout();
    }
  });
}

function fitDocumentTables(deck) {
  for (const table of deck.querySelectorAll(".body table")) {
    const firstRow = table.rows[0];
    if (!firstRow) continue;
    const columns = [...firstRow.cells].reduce((total, cell) => total + cell.colSpan, 0);
    if (columns > 0) {
      table.style.setProperty("--document-table-scale", String(Math.min(1, 40 / columns)));
    }
  }
}

function afterLayout() {
  return new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  });
}

function waitForImages(root) {
  const pending = [...root.querySelectorAll("img")]
    .filter((image) => !image.complete)
    .map(
      (image) =>
        new Promise((resolve) => {
          image.addEventListener("load", resolve, { once: true });
          image.addEventListener("error", resolve, { once: true });
        }),
    );
  // SVG <image> is not an HTMLImageElement and has no complete / load properties.
  // Preload the same URL with an HTMLImageElement and wait for it; the second request
  // uses the HTTP cache. Otherwise PDF or visual-regression capture can run before
  // architecture diagram icons render.
  for (const image of root.querySelectorAll("image")) {
    const href = image.getAttribute("href") || image.getAttribute("xlink:href");
    if (!href) continue;
    pending.push(
      new Promise((resolve) => {
        const probe = new Image();
        probe.addEventListener("load", resolve, { once: true });
        probe.addEventListener("error", resolve, { once: true });
        probe.src = href;
        if (probe.complete) resolve();
      }),
    );
  }
  return Promise.all(pending).then(() => {
    const failedBackground = [...root.querySelectorAll("img.slide-background")].find(
      (image) => !image.naturalWidth,
    );
    if (failedBackground) {
      throw new Error(`Could not load slide background: ${failedBackground.getAttribute("src")}`);
    }
  });
}

async function reportOutputStatus(token, status, error = "", layout = null) {
  const response = await fetch(`./export-status?token=${encodeURIComponent(token)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status, error, ...(layout ? { layout } : {}) }),
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`Could not report output status (${response.status}).`);
}

const PPTX_DIRECT_IMAGE = /\.(?:png|jpe?g|gif|svg)(?:$|[?#])/i;

function normalizeCssColor(value) {
  const text = String(value || "").trim();
  if (!text || text === "none" || text === "transparent") return null;
  const shortHex = text.match(/^#([\da-f])([\da-f])([\da-f])$/i);
  if (shortHex) {
    return `#${shortHex.slice(1).map((part) => part.repeat(2)).join("")}`.toUpperCase();
  }
  const hex = text.match(/^#([\da-f]{6})(?:[\da-f]{2})?$/i);
  if (hex) return `#${text.slice(1).toUpperCase()}`;
  const rgb = text.match(
    /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i,
  );
  if (!rgb) return text;
  if (rgb[4] === "0" || rgb[4] === "0%") return null;
  const channels = rgb
    .slice(1, 4)
    .map((part) => Math.max(0, Math.min(255, Math.round(Number(part)))));
  if (rgb[4] !== undefined) {
    const alpha = rgb[4].endsWith("%") ? Number.parseFloat(rgb[4]) / 100 : Number(rgb[4]);
    if (Number.isFinite(alpha) && alpha < 1) {
      return `rgba(${channels.join(", ")}, ${Math.max(0, alpha)})`;
    }
  }
  return `#${channels
    .map((part) => part.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase()}`;
}

function resolveModelColor(value, context) {
  if (!value || value === "none" || value === "transparent") return null;
  const probe = document.createElement("span");
  probe.style.color = String(value);
  probe.style.position = "absolute";
  probe.style.visibility = "hidden";
  context.appendChild(probe);
  const resolved = normalizeCssColor(getComputedStyle(probe).color);
  probe.remove();
  return resolved;
}

function relativeBounds(element, deck) {
  const rect = element.getBoundingClientRect();
  const slide = deck.getBoundingClientRect();
  return {
    x: roundedMetric(rect.left - slide.left),
    y: roundedMetric(rect.top - slide.top),
    width: roundedMetric(rect.width),
    height: roundedMetric(rect.height),
  };
}

function positiveCssMetric(value) {
  const number = Number.parseFloat(String(value || "").trim());
  return Number.isFinite(number) && number > 0 ? number : null;
}

function validColumnWidths(widths, columnCount) {
  return (
    Array.isArray(widths) &&
    widths.length === columnCount &&
    widths.every((width) => Number.isFinite(width) && width > 0)
  );
}

function variedColumnWidths(widths) {
  return Math.max(...widths) - Math.min(...widths) > 0.5;
}

function explicitTableColumnWidths(table, columnCount) {
  const colWidths = [...table.querySelectorAll(":scope > colgroup > col")].map((col) =>
    positiveCssMetric(
      col.style.width || col.getAttribute("width") || getComputedStyle(col).width,
    ),
  );
  if (validColumnWidths(colWidths, columnCount) && variedColumnWidths(colWidths)) {
    return colWidths;
  }

  const firstRow = table.rows[0];
  const inlineWidths = [...firstRow.cells].map((cell) =>
    positiveCssMetric(cell.style.width || cell.getAttribute("width")),
  );
  if (validColumnWidths(inlineWidths, columnCount) && variedColumnWidths(inlineWidths)) {
    return inlineWidths;
  }

  return null;
}

function tableColumnWidths(table, rows, columnCount) {
  const renderedWidths = rows[0]?.cells.map((cell) => cell.width) || [];
  const explicitWidths = explicitTableColumnWidths(table, columnCount);
  if (
    explicitWidths &&
    (!validColumnWidths(renderedWidths, columnCount) || !variedColumnWidths(renderedWidths))
  ) {
    return explicitWidths;
  }
  return validColumnWidths(renderedWidths, columnCount)
    ? renderedWidths
    : explicitWidths || undefined;
}

function textContentBounds(element, deck) {
  const range = document.createRange();
  range.selectNodeContents(element);
  const rect = range.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return relativeBounds(element, deck);
  const slide = deck.getBoundingClientRect();
  return {
    x: roundedMetric(rect.left - slide.left),
    y: roundedMetric(rect.top - slide.top),
    width: roundedMetric(rect.width),
    height: roundedMetric(rect.height),
  };
}

function listItemTextBounds(element, deck) {
  const rects = [];
  const visit = (node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      if (!node.nodeValue) return;
      const range = document.createRange();
      range.selectNodeContents(node);
      rects.push(
        ...[...range.getClientRects()].filter(
          (rect) => rect.width > 0 && rect.height > 0,
        ),
      );
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    if (node !== element && node.matches("ul, ol")) return;
    node.childNodes.forEach(visit);
  };
  element.childNodes.forEach(visit);
  if (rects.length === 0) return relativeBounds(element, deck);
  const slide = deck.getBoundingClientRect();
  // Text-node ranges exclude inline padding and borders. That made list items
  // beginning with inline code appear indented in PPTX, even though the CSS
  // marker belongs to the list item rather than its first child.
  const itemRect = element.getBoundingClientRect();
  const left = itemRect.left;
  const top = Math.min(...rects.map((rect) => rect.top));
  const right = Math.max(...rects.map((rect) => rect.right));
  const bottom = Math.max(...rects.map((rect) => rect.bottom));
  return {
    x: roundedMetric(left - slide.left),
    y: roundedMetric(top - slide.top),
    width: roundedMetric(right - left),
    height: roundedMetric(bottom - top),
  };
}

function textInsetsFor(element) {
  const style = getComputedStyle(element);
  const metric = (padding, border) => {
    const paddingValue = Number.parseFloat(style[padding]);
    const borderValue = Number.parseFloat(style[border]);
    return roundedMetric(
      Math.max(0, Number.isFinite(paddingValue) ? paddingValue : 0) +
        Math.max(0, Number.isFinite(borderValue) ? borderValue : 0),
    );
  };
  const insets = {
    left: metric("paddingLeft", "borderLeftWidth"),
    top: metric("paddingTop", "borderTopWidth"),
    right: metric("paddingRight", "borderRightWidth"),
    bottom: metric("paddingBottom", "borderBottomWidth"),
  };
  return Object.values(insets).some((value) => value > 0) ? insets : null;
}

function singleLineTextLayout(element, deck, bounds, textInsets, alignment) {
  const content = textContentBounds(element, deck);
  const fontSize = Number.parseFloat(getComputedStyle(element).fontSize);
  const widthBuffer = Math.max(2, (Number.isFinite(fontSize) ? fontSize : 0) * 0.5);
  const fittedInsets = textInsets ? { ...textInsets } : null;
  const requiredWidth = () =>
    content.width +
    (fittedInsets?.left || 0) +
    (fittedInsets?.right || 0) +
    widthBuffer;
  const resolvedAlignment =
    alignment || pptxAlignment(getComputedStyle(element).textAlign);
  // Keep the leading CSS inset, but release a trailing inset when browser and
  // PowerPoint font metrics would otherwise force a visually single line to wrap.
  if (fittedInsets && requiredWidth() > bounds.width) {
    if (resolvedAlignment === "right") fittedInsets.left = 0;
    if (resolvedAlignment === "left") fittedInsets.right = 0;
  }
  const extraWidth = Math.max(0, requiredWidth() - bounds.width);
  const offset =
    resolvedAlignment === "right"
      ? extraWidth
      : resolvedAlignment === "center"
        ? extraWidth / 2
        : 0;
  return {
    bounds: {
      ...bounds,
      x: roundedMetric(bounds.x - offset),
      width: roundedMetric(bounds.width + extraWidth),
    },
    textInsets: fittedInsets,
  };
}

// A shrink-to-fit paragraph - a flex item, an inline-block, or `width:
// max-content` - is exactly as wide as the browser's own glyph advances, with
// no room to spare. PowerPoint measures the same string a little wider, so
// exporting that width alone pushes the last word, or the last character of a
// long URL, onto a line the deck never shows. Restate the room the browser
// actually had, which is what chose the wrap points to begin with: the
// containing block's content box. Native lists already do this through
// `availableBounds`. The text keeps its visual edge, so only slides where the
// paragraph is narrower than its container change at all.
function availableTextWidth(element, deck, bounds) {
  const parent = element.parentElement;
  if (!parent) return null;
  const style = getComputedStyle(parent);
  const edge = (padding, border) => {
    const paddingValue = Number.parseFloat(style[padding]);
    const borderValue = Number.parseFloat(style[border]);
    return (
      (Number.isFinite(paddingValue) ? paddingValue : 0) +
      (Number.isFinite(borderValue) ? borderValue : 0)
    );
  };
  const rect = parent.getBoundingClientRect();
  const slide = deck.getBoundingClientRect();
  const left = rect.left - slide.left + edge("paddingLeft", "borderLeftWidth");
  const right = rect.right - slide.left - edge("paddingRight", "borderRightWidth");
  const leftRoom = Math.max(0, bounds.x - left);
  const rightRoom = Math.max(0, right - (bounds.x + bounds.width));
  const alignment = pptxAlignment(getComputedStyle(element).textAlign);
  // Grow away from the edge the text is pinned to, so nothing moves on screen.
  // Centred text grows symmetrically for the same reason.
  const grow =
    alignment === "right"
      ? { x: -leftRoom, width: leftRoom }
      : alignment === "center"
        ? { x: -Math.min(leftRoom, rightRoom), width: Math.min(leftRoom, rightRoom) * 2 }
        : { x: 0, width: rightRoom };
  if (grow.width <= 0) return null;
  return {
    ...bounds,
    x: roundedMetric(bounds.x + grow.x),
    width: roundedMetric(bounds.width + grow.width),
  };
}

function directImageSupported(image) {
  const source = image.currentSrc || image.getAttribute("src") || "";
  if (["cover", "none"].includes(getComputedStyle(image).objectFit)) return false;
  if (/^data:image\/(?:png|jpeg|gif|svg\+xml)[;,]/i.test(source)) return true;
  try {
    const url = new URL(source, window.location.href);
    return url.origin === window.location.origin && PPTX_DIRECT_IMAGE.test(url.href);
  } catch (_) {
    return false;
  }
}

function runStyle(element) {
  const style = getComputedStyle(element);
  const numericWeight = Number.parseInt(style.fontWeight, 10);
  return {
    fontFace: style.fontFamily.split(",")[0].trim().replace(/^["']|["']$/g, ""),
    fontSize: roundedMetric(parseFloat(style.fontSize)),
    bold: Number.isFinite(numericWeight) ? numericWeight >= 600 : style.fontWeight === "bold",
    italic: style.fontStyle !== "normal",
    underline: style.textDecorationLine.includes("underline"),
    color: normalizeCssColor(style.color),
  };
}

function normalizedTextNodeValue(text, element) {
  const whiteSpace = getComputedStyle(element).whiteSpace;
  if (whiteSpace === "normal" || whiteSpace === "nowrap") {
    return text.replace(/[ \t\n\f\r]+/g, " ");
  }
  if (whiteSpace === "pre-line") {
    return text.replace(/\r\n?/g, "\n").replace(/[ \t\f]+/g, " ");
  }
  return text;
}

function collectTextRuns(root, { omitNestedLists = false } = {}) {
  const runs = [];
  const append = (text, element) => {
    if (!text) return;
    const anchor = element.closest("a[href]");
    const run = {
      text,
      ...runStyle(element),
      ...(anchor ? { href: anchor.getAttribute("href") || anchor.href } : {}),
    };
    const previous = runs.at(-1);
    const previousStyle = previous && { ...previous, text: undefined };
    const nextStyle = { ...run, text: undefined };
    if (previous && JSON.stringify(previousStyle) === JSON.stringify(nextStyle)) {
      previous.text += text;
    } else {
      runs.push(run);
    }
  };
  const visit = (node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const element = node.parentElement || root;
      append(normalizedTextNodeValue(node.nodeValue || "", element), element);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    if (node.tagName === "BR") {
      append("\n", node.parentElement || root);
      return;
    }
    if (
      node !== root &&
      (node.matches("pre, table, .architecture-diagram, .architecture-error, .mermaid") ||
        (omitNestedLists && node.matches("ul, ol")))
    ) {
      return;
    }
    node.childNodes.forEach(visit);
  };
  root.childNodes.forEach(visit);
  return runs;
}

function pptxAlignment(value) {
  if (value === "center" || value === "right" || value === "justify") return value;
  if (value === "end") return "right";
  return "left";
}

function paragraphFor(element, options = {}) {
  const style = getComputedStyle(element);
  const runs = collectTextRuns(element, options);
  const lineSpacing = roundedMetric(Number.parseFloat(style.lineHeight));
  return {
    alignment: pptxAlignment(style.textAlign),
    runs: runs.length ? runs : [{ text: "", ...runStyle(element) }],
    ...(lineSpacing > 0 ? { lineSpacing } : {}),
    ...(options.level !== undefined ? { level: options.level } : {}),
    ...(options.bullet ? { bullet: options.bullet } : {}),
    ...(options.bulletOffsetPx !== undefined
      ? { bulletOffsetPx: options.bulletOffsetPx }
      : {}),
  };
}

function listBulletOffsetFor(element) {
  const list = element.parentElement;
  if (!list?.matches("ul, ol")) return undefined;
  const style = getComputedStyle(list);
  const paddingLeft = Number.parseFloat(style.paddingLeft);
  if (!Number.isFinite(paddingLeft) || paddingLeft <= 0) return undefined;
  return roundedMetric(paddingLeft);
}

function listBulletFor(element) {
  const parentList = element.parentElement;
  const ordered = parentList?.tagName === "OL";
  const start = Number(parentList?.getAttribute("start") || 1);
  const itemIndex = parentList
    ? [...parentList.children].filter((child) => child.tagName === "LI").indexOf(element)
    : 0;
  const number = start + Math.max(0, itemIndex);
  return {
    type: ordered ? "number" : "bullet",
    character: ordered ? `${number}.` : "•",
    color: normalizeCssColor(getComputedStyle(element, "::marker").color),
    ...(ordered ? { start: number } : {}),
  };
}

function outermostListFor(element) {
  let list = element.parentElement;
  while (list?.matches("ul, ol")) {
    const parentItem = list.parentElement?.closest("li");
    const parentList = parentItem?.parentElement;
    if (!parentItem || !parentList?.matches("ul, ol")) return list;
    list = parentList;
  }
  return null;
}

function trimListItemRuns(runs) {
  const trimmed = runs.map((run) => ({ ...run }));
  while (trimmed.length > 0 && /^[ \t\r\n]*$/.test(trimmed[0].text)) {
    trimmed.shift();
  }
  while (trimmed.length > 0 && /^[ \t\r\n]*$/.test(trimmed.at(-1).text)) {
    trimmed.pop();
  }
  if (trimmed.length > 0) {
    trimmed[0].text = trimmed[0].text.replace(/^[ \t\r\n]+/, "");
    trimmed.at(-1).text = trimmed.at(-1).text.replace(/[ \t\r\n]+$/, "");
  }
  return trimmed.filter((run) => run.text);
}

function nativeListTextElement(list, deck, eligibleItems, allLists, revealStepsByList) {
  const allItems = [...list.querySelectorAll("li")];
  const items = allItems.filter((item) =>
    eligibleItems.has(item),
  );
  if (items.length === 0) return null;
  const entries = items
    .map((item) => {
      const paragraph = paragraphFor(item, {
        omitNestedLists: true,
        level: Math.max(
          0,
          [...item.closest(".body").querySelectorAll("ul, ol")].filter((candidate) =>
            candidate.contains(item),
          ).length - 1,
        ),
        bullet: listBulletFor(item),
        bulletOffsetPx: listBulletOffsetFor(item),
      });
      paragraph.runs = trimListItemRuns(paragraph.runs);
      return {
        item,
        paragraph,
        bounds: listItemTextBounds(item, deck),
        availableBounds: relativeBounds(item, deck),
      };
    })
    .filter(({ paragraph }) => paragraph.runs.length > 0);
  if (entries.length === 0) return null;
  const x = Math.min(...entries.map(({ bounds }) => bounds.x));
  const y = Math.min(...entries.map(({ bounds }) => bounds.y));
  const right = Math.max(
    ...entries.map(({ availableBounds }) => availableBounds.x + availableBounds.width),
  );
  const bottom = Math.max(
    ...entries.map(({ bounds }) => bounds.y + bounds.height),
  );
  const paragraphs = entries.map(({ item, paragraph, bounds }, index) => {
    const style = getComputedStyle(item);
    const lineSpacing = roundedMetric(Number.parseFloat(style.lineHeight));
    const nextBounds = entries[index + 1]?.bounds;
    const leftMargin = roundedMetric(Math.max(0, bounds.x - x));
    const spaceAfter = roundedMetric(
      Math.max(0, nextBounds ? nextBounds.y - (bounds.y + bounds.height) : 0),
    );
    return {
      ...paragraph,
      ...(lineSpacing > 0 ? { lineSpacing } : {}),
      ...(leftMargin > 0 ? { leftMargin } : {}),
      spaceBefore: 0,
      spaceAfter,
    };
  });
  const paragraphRevealSteps = entries.map(({ item }) => {
    for (const candidate of allLists) {
      if (!candidate.contains(item)) continue;
      const step = revealStepsByList.get(allLists.indexOf(candidate))
        ?.get([...candidate.querySelectorAll("li")].indexOf(item));
      if (step) return step;
    }
    return 0;
  });
  for (const { item } of entries) item.setAttribute("data-pptx-native", "text");
  list.setAttribute("data-pptx-native", "text");
  return {
    type: "text",
    path: elementPath(list, deck),
    x,
    y,
    width: roundedMetric(right - x),
    height: roundedMetric(bottom - y),
    zOrder: Math.max(
      Number(list.dataset.pptxZOrder) || 0,
      ...items.map((item) => Number(item.dataset.pptxZOrder) || 0),
    ),
    paragraphs,
    ...blockRevealMetadata(list),
    ...(paragraphRevealSteps.some((step) => step > 0) ? { paragraphRevealSteps } : {}),
    opacity: Number(getComputedStyle(list).opacity) || 1,
  };
}

function codeParagraphsFor(element) {
  const style = getComputedStyle(element);
  const baseRun = { text: "", ...runStyle(element) };
  const lines = [[]];
  for (const run of collectTextRuns(element)) {
    const segments = run.text.replace(/\r\n?/g, "\n").split("\n");
    segments.forEach((text, index) => {
      if (text) lines.at(-1).push({ ...run, text });
      if (index < segments.length - 1) lines.push([]);
    });
  }
  // marked terminates fenced code with one newline. Remove that synthetic line
  // while retaining deliberate blank lines before the closing fence.
  if (lines.length > 1 && lines.at(-1).length === 0) lines.pop();
  const lineSpacing = roundedMetric(Number.parseFloat(style.lineHeight));
  return lines.map((runs) => ({
    alignment: "left",
    runs: runs.length ? runs : [{ ...baseRun }],
    ...(lineSpacing > 0 ? { lineSpacing } : {}),
    spaceBefore: 0,
    spaceAfter: 0,
  }));
}

function renderedTextLineCount(element) {
  const range = document.createRange();
  range.selectNodeContents(element);
  const lines = [];
  for (const rect of range.getClientRects()) {
    if (rect.width <= 0 || rect.height <= 0) continue;
    // Consecutive lines overlap whenever the line height is tighter than the
    // font's own box - a 36px heading on a 1.14 line height advances 41px but
    // paints a 48px rect - so a plain box intersection merges a wrapped
    // paragraph into one line and exports it as unwrappable. Group by how far
    // apart the rects sit instead, measured near the baseline so that a smaller
    // run sharing a line still lands in the same group.
    const line = lines.find(
      (candidate) =>
        Math.abs(rect.bottom - candidate.bottom) <
        Math.min(rect.height, candidate.height) / 2,
    );
    if (line) {
      line.bottom = Math.max(line.bottom, rect.bottom);
      line.height = Math.max(line.height, rect.height);
    } else {
      lines.push({ bottom: rect.bottom, height: rect.height });
    }
  }
  return Math.max(1, lines.length);
}

function unsupportedEffects(element) {
  const style = getComputedStyle(element);
  const effects = [];
  if (style.textShadow && style.textShadow !== "none") effects.push("text-shadow");
  if (style.boxShadow && style.boxShadow !== "none") effects.push("box-shadow");
  if (style.filter && style.filter !== "none") effects.push("filter");
  if (style.backdropFilter && style.backdropFilter !== "none") effects.push("backdrop-filter");
  if (style.mixBlendMode && style.mixBlendMode !== "normal") effects.push("mix-blend-mode");
  if (style.transform && style.transform !== "none") effects.push("transform");
  if (Number(style.opacity) < 1) effects.push("opacity");
  return effects;
}

function effectPaintPadding(element, effects) {
  if (
    !effects.some((effect) =>
      ["text-shadow", "box-shadow", "filter", "backdrop-filter"].includes(effect),
    )
  ) {
    return 0;
  }
  const style = getComputedStyle(element);
  const values = [
    effects.includes("text-shadow") ? style.textShadow : "",
    effects.includes("box-shadow") ? style.boxShadow : "",
    effects.includes("filter") ? style.filter : "",
    effects.includes("backdrop-filter") ? style.backdropFilter : "",
  ];
  const lengths = values.flatMap((value) =>
    [...String(value).matchAll(/-?\d+(?:\.\d+)?px/g)].map((match) =>
      Math.abs(Number.parseFloat(match[0])),
    ),
  );
  return Math.min(
    256,
    Math.max(32, Math.ceil(lengths.reduce((sum, value) => sum + value, 0) * 2)),
  );
}

function subtreeEffectPaintPadding(element) {
  return Math.max(
    0,
    ...[element, ...element.querySelectorAll("*")].map((candidate) => {
      const effects = unsupportedEffects(candidate);
      return effectPaintPadding(candidate, effects);
    }),
  );
}

function assignPptxPaintOrder(deck) {
  const elements = [...deck.querySelectorAll("*")];
  const domOrders = new Map(elements.map((element, index) => [element, index]));
  const styles = new Map([deck, ...elements].map((element) => [element, getComputedStyle(element)]));
  const entries = elements.map((element, domOrder) => {
    const stacking = [];
    const ancestors = [];
    let positioned = false;
    for (let current = element; current && current !== deck; current = current.parentElement) {
      ancestors.push(current);
    }
    for (const current of ancestors.reverse()) {
      const style = styles.get(current);
      const flexOrGridItem = ["flex", "inline-flex", "grid", "inline-grid"].includes(styles.get(current.parentElement)?.display);
      if (style.zIndex !== "auto" && Number.isFinite(Number(style.zIndex)) &&
          (style.position !== "static" || flexOrGridItem)) {
        const z = Number(style.zIndex);
        // Positioned zero paints after in-flow content. Equal-z sibling
        // contexts keep their entire subtrees together in source order.
        stacking.push(z < 0 ? z : z + 1, domOrders.get(current));
        positioned = false;
      } else if (style.position !== "static") {
        positioned = true;
      }
    }
    stacking.push(positioned ? 1 : 0, domOrder);
    return { element, domOrder, stacking };
  });
  entries.sort((left, right) => {
    const length = Math.max(left.stacking.length, right.stacking.length);
    for (let index = 0; index < length; index += 1) {
      const difference = (left.stacking[index] || 0) - (right.stacking[index] || 0);
      if (difference) return difference;
    }
    return left.domOrder - right.domOrder;
  });
  entries.forEach(({ element }, zOrder) => {
    element.dataset.pptxZOrder = String(zOrder);
  });
}

function effectFallbackRoot(element) {
  return element.closest(
    "p, li, blockquote, table, img, h1, h2, h3, h4, h5, h6, div, section, article, aside, details, video, audio, iframe, canvas, object, embed, .kicker, .slide-title, .theme-backcover-logo-text, .theme-backcover-copyright, .body, header, footer",
  );
}

function fallbackBounds(element, deck, padding = 0, includeDescendants = false) {
  const candidates = (
    includeDescendants ? [element, ...element.querySelectorAll("*")] : [element]
  ).filter((candidate) => {
    const style = getComputedStyle(candidate);
    return style.display !== "none";
  });
  const slide = deck.getBoundingClientRect();
  const relativeRect = (rect) => ({
    x: rect.left - slide.left,
    y: rect.top - slide.top,
    width: rect.width,
    height: rect.height,
  });
  const bounds = candidates.map((candidate) =>
    relativeRect(candidate.getBoundingClientRect()),
  );
  for (const candidate of candidates) {
    for (const node of candidate.childNodes) {
      if (node.nodeType !== Node.TEXT_NODE || !node.textContent?.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      bounds.push(
        ...[...range.getClientRects()]
          .filter((rect) => rect.width > 0 && rect.height > 0)
          .map(relativeRect),
      );
    }
  }
  const left = Math.min(
    OUTPUT_WIDTH,
    Math.max(0, Math.min(...bounds.map((candidate) => candidate.x)) - padding),
  );
  const top = Math.min(
    OUTPUT_HEIGHT,
    Math.max(0, Math.min(...bounds.map((candidate) => candidate.y)) - padding),
  );
  const right = Math.min(
    OUTPUT_WIDTH,
    Math.max(
      0,
      Math.max(...bounds.map((candidate) => candidate.x + candidate.width)) + padding,
    ),
  );
  const bottom = Math.min(
    OUTPUT_HEIGHT,
    Math.max(
      0,
      Math.max(...bounds.map((candidate) => candidate.y + candidate.height)) + padding,
    ),
  );
  return {
    x: roundedMetric(left),
    y: roundedMetric(top),
    width: roundedMetric(Math.max(0, right - left)),
    height: roundedMetric(Math.max(0, bottom - top)),
  };
}

function pptxFallback(type, element, deck, reason, options = {}) {
  const reveal = blockRevealMetadata(element);
  if (reveal.revealStep === undefined &&
      [...element.querySelectorAll("[data-markdstage-reveal-block]")].some((target) =>
        Number.isInteger(target.__presentationBlockRevealStep))) {
    throw new Error("PowerPoint cannot preserve block reveals in artwork that combines independently scheduled content.");
  }
  const bounds = fallbackBounds(
    element,
    deck,
    options.padding,
    options.includeDescendants,
  );
  const artwork = options.artwork !== false && bounds.width > 0 && bounds.height > 0;
  const captureElement = options.captureElement || element;
  let captureId;
  if (artwork) {
    captureId = `pptx-fallback-${++pptxFallbackSequence}`;
    const ids = new Set(
      (captureElement.getAttribute("data-pptx-fallback-ids") || "")
        .split(/\s+/)
        .filter(Boolean),
    );
    ids.add(captureId);
    captureElement.setAttribute("data-pptx-fallback-ids", [...ids].join(" "));
    pptxFallbackCaptureElements.set(captureId, captureElement);
  }
  const sourceOrder = Number(element.dataset.pptxZOrder);
  const zOrder = Number.isFinite(sourceOrder)
    ? sourceOrder - (options.behindNative ? 0.25 : 0)
    : undefined;
  return {
    type,
    path: elementPath(element, deck),
    reason,
    ...reveal,
    ...bounds,
    ...(captureId ? { captureId } : {}),
    ...(zOrder !== undefined ? { zOrder } : {}),
    ...(options.behindNative ? { behindNative: true } : {}),
    ...(!artwork ? { artwork: false } : {}),
  };
}

function styleHasVisualDecoration(style) {
  const backgroundVisible =
    style.backgroundImage !== "none" ||
    !["transparent", "rgba(0, 0, 0, 0)"].includes(style.backgroundColor);
  const borderVisible = ["Top", "Right", "Bottom", "Left"].some(
    (side) =>
      Number.parseFloat(style[`border${side}Width`]) > 0 &&
      style[`border${side}Style`] !== "none" &&
      !["transparent", "rgba(0, 0, 0, 0)"].includes(style[`border${side}Color`]),
  );
  return backgroundVisible || borderVisible;
}

function hasVisualDecoration(element) {
  return styleHasVisualDecoration(getComputedStyle(element));
}

function hasVisiblePseudoElement(element) {
  return ["::before", "::after"].some((pseudo) => {
    const style = getComputedStyle(element, pseudo);
    const contentVisible = !["none", "normal", '""', "''"].includes(style.content);
    const paintedEmptyContent =
      styleHasVisualDecoration(style) &&
      Number.parseFloat(style.width) > 0 &&
      Number.parseFloat(style.height) > 0;
    return (
      style.display !== "none" &&
      style.visibility !== "hidden" &&
      (contentVisible || paintedEmptyContent)
    );
  });
}

function collectPptxLayoutElements(deck) {
  const elements = [];
  for (const image of deck.querySelectorAll(":scope > .theme-cover-logo")) {
    const style = getComputedStyle(image);
    if (
      !directImageSupported(image) ||
      unsupportedEffects(image).length > 0 ||
      Number.parseFloat(style.borderRadius) > 0
    ) {
      continue;
    }
    const opacity = Number(style.opacity);
    elements.push({
      type: "image",
      path: elementPath(image, deck),
      ...relativeBounds(image, deck),
      src: image.currentSrc || image.src,
      alt: image.alt || "",
      fit: style.objectFit || "contain",
      opacity: Number.isFinite(opacity) ? opacity : 1,
      naturalWidth: image.naturalWidth,
      naturalHeight: image.naturalHeight,
    });
    image.setAttribute("data-pptx-native", "image");
  }
  return elements;
}

function preserveBoxShadow(element, deck) {
  const style = getComputedStyle(element);
  if (!style.boxShadow || style.boxShadow === "none") return null;
  element.setAttribute("data-pptx-shadow-fallback", "true");
  const bounds = relativeBounds(element, deck);
  const decoration = document.createElement("div");
  decoration.className = "pptx-effect-fallback";
  Object.assign(decoration.style, {
    position: "absolute",
    left: `${bounds.x}px`,
    top: `${bounds.y}px`,
    width: `${bounds.width}px`,
    height: `${bounds.height}px`,
    borderRadius: style.borderRadius,
    boxShadow: style.boxShadow,
    pointerEvents: "none",
  });
  decoration.setAttribute("aria-hidden", "true");
  deck.appendChild(decoration);
  return decoration;
}

function blobDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => resolve(String(reader.result || "")), {
      once: true,
    });
    reader.addEventListener(
      "error",
      () => reject(reader.error || new Error("Could not encode Architecture artwork.")),
      { once: true },
    );
    reader.readAsDataURL(blob);
  });
}

function freezeSvgPaint(source, clone) {
  const sourceNodes = [source, ...source.querySelectorAll("*")];
  const cloneNodes = [clone, ...clone.querySelectorAll("*")];
  sourceNodes.forEach((node, index) => {
    const target = cloneNodes[index];
    if (!target) return;
    const style = getComputedStyle(node);
    for (const property of ["fill", "stroke", "color"]) {
      if (style[property]) target.setAttribute(property, style[property]);
    }
  });
}

async function inlineSvgImageSources(root) {
  for (const image of root.querySelectorAll("image")) {
    const href = image.getAttribute("href") || image.getAttribute("xlink:href");
    if (!href || href.startsWith("data:")) continue;
    const response = await fetch(new URL(href, window.location.href), { cache: "no-store" });
    if (!response.ok) {
      throw new Error(`Could not load Architecture image artwork (${response.status}).`);
    }
    const dataUrl = await blobDataUrl(await response.blob());
    image.setAttribute("href", dataUrl);
    image.removeAttribute("xlink:href");
  }
}

async function architectureForegroundPng(svg, sources, width, height, crop) {
  if (!sources.length) return "";
  const clone = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  const viewBox = svg.viewBox?.baseVal;
  clone.setAttribute("viewBox", svg.getAttribute("viewBox") || "0 0 1 1");
  clone.setAttribute("width", String(viewBox?.width || 1));
  clone.setAttribute("height", String(viewBox?.height || 1));
  clone.setAttribute("preserveAspectRatio", "xMidYMid meet");
  const defs = svg.querySelector(":scope > defs");
  if (defs) clone.appendChild(defs.cloneNode(true));
  for (const source of sources) {
    const copy = source.cloneNode(true);
    freezeSvgPaint(source, copy);
    const ownOpacityValue = Number(getComputedStyle(source).opacity);
    const ownOpacity = Number.isFinite(ownOpacityValue) ? ownOpacityValue : 1;
    const node = source.closest('[data-architecture-type="node"]');
    const parentOpacityAttribute =
      node && node !== source ? node.getAttribute("opacity") : null;
    const parentOpacityValue =
      parentOpacityAttribute === null ? 1 : Number(parentOpacityAttribute);
    const parentOpacity = Number.isFinite(parentOpacityValue) ? parentOpacityValue : 1;
    copy.setAttribute("opacity", String(ownOpacity * parentOpacity));
    clone.appendChild(copy);
  }
  await inlineSvgImageSources(clone);
  const markup = new XMLSerializer().serializeToString(clone);
  const url = URL.createObjectURL(new Blob([markup], { type: "image/svg+xml" }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.ceil(width));
    canvas.height = Math.max(1, Math.ceil(height));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Could not create Architecture artwork canvas.");
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    if (!crop) return canvas.toDataURL("image/png");
    const cropped = document.createElement("canvas");
    cropped.width = Math.max(1, Math.ceil(crop.width));
    cropped.height = Math.max(1, Math.ceil(crop.height));
    const croppedContext = cropped.getContext("2d");
    if (!croppedContext) throw new Error("Could not crop Architecture artwork.");
    croppedContext.drawImage(
      canvas,
      crop.x,
      crop.y,
      crop.width,
      crop.height,
      0,
      0,
      cropped.width,
      cropped.height,
    );
    return cropped.toDataURL("image/png");
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function collectArchitectureObjects(wrapper, deck, blockIndex) {
  const snapshot = wrapper.__presentationPptxSnapshot;
  const svg = wrapper.querySelector("svg.architecture-svg");
  if (!snapshot || !svg) {
    return {
      elements: [],
      fallbacks: [pptxFallback("architecture", wrapper, deck, "architecture-model-unavailable")],
    };
  }
  const svgRect = svg.getBoundingClientRect();
  const deckRect = deck.getBoundingClientRect();
  const scale = Math.min(
    svgRect.width / snapshot.canvas.width,
    svgRect.height / snapshot.canvas.height,
  );
  const usedWidth = snapshot.canvas.width * scale;
  const usedHeight = snapshot.canvas.height * scale;
  const originX = svgRect.left - deckRect.left + (svgRect.width - usedWidth) / 2;
  const originY = svgRect.top - deckRect.top + (svgRect.height - usedHeight) / 2;
  const mapBounds = (object) => ({
    x: roundedMetric(originX + object.x * scale),
    y: roundedMetric(originY + object.y * scale),
    width: roundedMetric(object.width * scale),
    height: roundedMetric(object.height * scale),
  });
  const fallbacks = [];
  const architectureGroups = [...wrapper.querySelectorAll("[data-architecture-type]")];
  const findById = (id) =>
    architectureGroups.find((element) => element.getAttribute("data-architecture-id") === id);
  const foregroundCandidates = [];
  for (const icon of snapshot.icons || []) {
    const group = findById(icon.id);
    const source = group?.querySelector("[data-architecture-icon]");
    if (source) {
      const rawBounds = mapBounds(icon);
      const padding = Math.max(
        0,
        Math.min(2, rawBounds.x - originX, rawBounds.y - originY),
      );
      const bounds = {
        x: rawBounds.x - padding,
        y: rawBounds.y - padding,
        width: rawBounds.width + padding * 2,
        height: rawBounds.height + padding * 2,
      };
      foregroundCandidates.push({
        key: `icon:${icon.id}`,
        source,
        alt: `${icon.icon} icon`,
        bounds,
        crop: {
          x: bounds.x - originX,
          y: bounds.y - originY,
          width: bounds.width,
          height: bounds.height,
        },
      });
    }
  }
  for (const object of snapshot.objects.filter((entry) => entry.type === "image")) {
    const source = findById(object.architecture.id);
    if (source) {
      const rawBounds = mapBounds(object);
      const padding = Math.max(
        0,
        Math.min(2, rawBounds.x - originX, rawBounds.y - originY),
      );
      const bounds = {
        x: rawBounds.x - padding,
        y: rawBounds.y - padding,
        width: rawBounds.width + padding * 2,
        height: rawBounds.height + padding * 2,
      };
      foregroundCandidates.push({
        key: `image:${object.architecture.id}`,
        source,
        alt: `${object.architecture.id} image`,
        bounds,
        crop: {
          x: bounds.x - originX,
          y: bounds.y - originY,
          width: bounds.width,
          height: bounds.height,
        },
      });
    }
  }
  const foregroundLayers = new Map();
  const expectedForegrounds =
    (snapshot.icons?.length || 0) +
    snapshot.objects.filter((object) => object.type === "image").length;
  let foregroundReady = foregroundCandidates.length === expectedForegrounds;
  try {
    if (foregroundReady) {
      const generated = await Promise.all(
        foregroundCandidates.map(async (candidate) => ({
          ...candidate,
          src: await architectureForegroundPng(
            svg,
            [candidate.source],
            usedWidth,
            usedHeight,
            candidate.crop,
          ),
        })),
      );
      generated.forEach((layer) => foregroundLayers.set(layer.key, layer));
    } else {
      throw new Error("Architecture foreground source was not found.");
    }
  } catch (error) {
    foregroundReady = false;
    foregroundLayers.clear();
    fallbacks.push(
      pptxFallback(
        "architecture-foreground",
        wrapper,
        deck,
        `foreground-picture-failed: ${error?.message || "unknown error"}`,
        { artwork: false },
      ),
    );
  }
  if (!foregroundReady) {
    fallbacks.push(
      pptxFallback(
        "architecture",
        wrapper,
        deck,
        "architecture-rendered-as-artwork-after-foreground-failure",
      ),
    );
    return { elements: [], fallbacks };
  }

  for (const sourceObject of snapshot.objects) {
    if (sourceObject.type === "image") {
      const layer = foregroundLayers.get(`image:${sourceObject.architecture.id}`);
      fallbacks.push({
        type: "architecture-image",
        path: `architecture[${blockIndex}].${sourceObject.architecture.sourcePath}`,
        architecture: sourceObject.architecture,
        reason: layer
          ? "architecture-image-rendered-as-foreground-picture"
          : "architecture-image-rendered-as-artwork",
        ...mapBounds(sourceObject),
        ...(layer ? { artwork: false } : {}),
      });
    }
    const architecture = sourceObject.architecture;
    if (!architecture) continue;
    if (architecture.kind === "group" || architecture.kind === "node") {
      const group = findById(architecture.id);
      if (!group) continue;
      [...group.children]
        .filter((child) => child.matches("rect, ellipse, text"))
        .forEach((child) => child.setAttribute("data-pptx-native", sourceObject.type));
    } else if (architecture.kind === "connector") {
      architectureGroups
        .filter(
          (element) =>
            element.getAttribute("data-architecture-type") === "connector" &&
            element.getAttribute("data-architecture-order") === String(architecture.order),
        )
        .forEach((group) =>
          [...group.children]
            .filter((child) => child.matches("path"))
            .forEach((child) => child.setAttribute("data-pptx-native", "connector")),
        );
    } else if (architecture.kind.startsWith("connector-label")) {
      wrapper
        .querySelectorAll(
          `[data-architecture-connector-label][data-architecture-label-layer]`,
        )
        .forEach((label) => label.setAttribute("data-pptx-native", sourceObject.type));
    }
  }
  for (const icon of snapshot.icons || []) {
    const layer = foregroundLayers.get(`icon:${icon.id}`);
    fallbacks.push({
      type: "architecture-icon",
      path: `architecture[${blockIndex}].${icon.sourcePath}`,
      architecture: { id: icon.id, kind: "icon" },
      reason: layer
        ? "icon-rendered-as-foreground-picture"
        : "icon-rendered-as-artwork",
      icon: icon.icon,
      ...mapBounds(icon),
      ...(layer ? { artwork: false } : {}),
    });
  }
  foregroundCandidates.forEach((candidate) => {
    if (foregroundLayers.has(candidate.key)) {
      candidate.source.setAttribute("data-pptx-native", "image");
    }
  });
  if (snapshot.routing.degraded) {
    fallbacks.push(
      pptxFallback(
        "architecture-routing",
        wrapper,
        deck,
        "routing-warning-rendered-as-artwork",
      ),
    );
  }

  const fontFace = primaryFontFace(svg);
  const { scene } = architectureSnapshotToScene(snapshot, {
    path: `architecture[${blockIndex}]`,
    resolveColor: (value) => resolveModelColor(value, deck),
    resolveDash: powerPointDashStyle,
    resolveImage: (entry, kind) => {
      const key = kind === "icon-picture"
        ? `icon:${entry.id}`
        : `image:${entry.architecture?.id || entry.id}`;
      return foregroundLayers.get(key) || "";
    },
    fontFace,
    scale,
    originX,
    originY,
  });
  const mapped = sceneToPptxElements(scene, {
    pathPrefix: `architecture[${blockIndex}]`,
    emitPath: false,
    emitZOrder: false,
  });
  return { elements: mapped.elements, fallbacks: [...fallbacks, ...mapped.fallbacks] };
}

function unprefixScenePath(path, prefix) {
  return typeof path === "string" && path.startsWith(`${prefix}.`)
    ? path.slice(prefix.length + 1)
    : path;
}

function mermaidEdgeLabelElement(svg, id) {
  if (!id) return null;
  const root = svg.querySelector("g.root");
  const labels = root ? [...root.querySelectorAll(":scope > g.edgeLabels > g.edgeLabel")] : [];
  return labels.find((label) => {
    const labelGroup = label.querySelector(":scope > g.label");
    return labelGroup?.getAttribute("data-id") === id;
  }) || null;
}

function mermaidElementForSourcePath(svg, sourcePath) {
  const root = svg.querySelector("g.root");
  if (!root) return sourcePath === "svg" ? svg : null;
  const indexed = /^(nodes|clusters|edges)\[(\d+)\]$/.exec(sourcePath || "");
  if (indexed) {
    const [, kind, rawIndex] = indexed;
    const index = Number(rawIndex);
    const selectors = {
      nodes: ":scope > g.nodes > g.node",
      clusters: ":scope > g.clusters > g.cluster",
      edges: ":scope > g.edgePaths > path.flowchart-link",
    };
    return [...root.querySelectorAll(selectors[kind])][index] || null;
  }
  if (sourcePath === "svg") return svg;
  return null;
}

function mermaidFallbackElementForBounds(svg, deck, bounds) {
  const ignored = new Set(["defs", "desc", "filter", "linearGradient", "marker", "metadata", "script", "style"]);
  const containerClasses = new Set(["root", "clusters", "edgePaths", "edgeLabels", "edgeLabel", "label", "nodes"]);
  const candidates = [...svg.querySelectorAll("circle, ellipse, foreignObject, g, image, line, path, polygon, polyline, rect, text, use")]
    .filter((candidate) => {
      if (candidate.closest("[data-pptx-native]")) return false;
      if (ignored.has(String(candidate.localName || candidate.tagName).toLowerCase())) return false;
      if (Array.from(candidate.classList || []).some((name) => containerClasses.has(name))) return false;
      const rect = candidate.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    });
  return candidates.find((candidate) => {
    const candidateBounds = fallbackBounds(candidate, deck);
    return (
      Math.abs(candidateBounds.x - bounds.x) <= 1 &&
      Math.abs(candidateBounds.y - bounds.y) <= 1 &&
      Math.abs(candidateBounds.width - bounds.width) <= 1 &&
      Math.abs(candidateBounds.height - bounds.height) <= 1
    );
  }) || null;
}

function markMermaidNativeElements(svg, mappedElements, pathPrefix, sourceElements) {
  for (const element of mappedElements) {
    const sourcePath = unprefixScenePath(element.path, pathPrefix);
    let source = sourceElements?.get(sourcePath) || mermaidElementForSourcePath(svg, sourcePath);
    let ownerPath = sourcePath;
    while (!source && sourceElements && ownerPath.includes(".")) {
      ownerPath = ownerPath.slice(0, ownerPath.lastIndexOf("."));
      source = sourceElements.get(ownerPath);
    }
    if (source && !source.hasAttribute("data-pptx-native")) {
      const nativeKind = element.mermaid?.nativeMask || (element.type === "shape" ? "shape" : element.type);
      source.setAttribute("data-pptx-native", nativeKind);
    }
    if (!sourceElements && element.type === "connector") {
      const id = element.mermaid?.id || source?.getAttribute("data-id") || source?.getAttribute("id") || "";
      mermaidEdgeLabelElement(svg, id)?.setAttribute("data-pptx-native", "text");
    }
  }
}

function mermaidWholeElementFallbackRequired(scene, diagnostics) {
  const nodes = Array.isArray(scene?.nodes) ? scene.nodes : [];
  const reason = nodes[0]?.reason || diagnostics.find((entry) => entry?.reason)?.reason || "";
  return (
    nodes.length === 1 &&
    nodes[0]?.kind === "fallback" &&
    nodes[0]?.sourcePath === "svg" &&
    (
      reason.startsWith("mermaid-scene-adapter-failed:") ||
      reason.startsWith("mermaid-scene-limit-exceeded:") ||
      reason === "unsupported-mermaid-svg-structure"
    )
  );
}

/**
 * Name the deck's font on exported runs that do not carry one.
 *
 * This is an export-only concern. The rendered SVG inherits the deck's whole
 * font stack through CSS, so Japanese labels fall back within it; writing a
 * single family onto the scene would override that stack on the slide as well.
 * PowerPoint needs one `latin` family instead, and pptx-package already pairs it
 * with an East Asian typeface.
 */
function withExportFontFace(element, fontFace) {
  if (!fontFace) return element;
  const applyToRuns = (paragraphs) =>
    paragraphs.map((paragraph) => ({
      ...paragraph,
      runs: paragraph.runs.map((run) =>
        (run.fontFace === undefined ? { ...run, fontFace } : run)),
    }));
  const next = { ...element };
  if (Array.isArray(next.paragraphs)) next.paragraphs = applyToRuns(next.paragraphs);
  for (const key of ["text", "label"]) {
    if (Array.isArray(next[key]?.paragraphs)) {
      next[key] = { ...next[key], paragraphs: applyToRuns(next[key].paragraphs) };
    }
  }
  return next;
}

/**
 * Map an imported Archify diagram onto native PowerPoint objects.
 *
 * The scene was already built when the slide rendered, so this only has to place
 * it: scene units are converted to deck coordinates through the rendered SVG's
 * box, exactly as the architecture collector does.
 */
function collectArchifyObjects(host, deck, blockIndex) {
  const scene = host.__archifyScene;
  const svg = host.querySelector("svg.archify-svg");
  if (!scene || !svg) {
    return {
      elements: [],
      fallbacks: [pptxFallback("archify", host, deck, "archify-diagram-unavailable")],
    };
  }
  const svgRect = svg.getBoundingClientRect();
  const deckRect = deck.getBoundingClientRect();
  const scale = Math.min(svgRect.width / scene.width, svgRect.height / scene.height);
  if (!(scale > 0)) {
    return {
      elements: [],
      fallbacks: [pptxFallback("archify", host, deck, "archify-diagram-unavailable")],
    };
  }
  // preserveAspectRatio="xMidYMid meet" centres the scene inside the SVG box.
  const originX = svgRect.left - deckRect.left + (svgRect.width - scene.width * scale) / 2;
  const originY = svgRect.top - deckRect.top + (svgRect.height - scene.height * scale) / 2;
  const pathPrefix = `archify[${blockIndex}]`;
  const fontFace = primaryFontFace(svg);
  const mapped = sceneToPptxElements(scene, {
    pathPrefix,
    zOrderBase: Number(host.dataset.pptxZOrder),
  });
  return {
    elements: mapped.elements.map((element) =>
      withExportFontFace(placePptxElement(element, { originX, originY, scale }), fontFace)),
    fallbacks: mapped.fallbacks.map((fallback) =>
      pptxFallback("archify", svg, deck, fallback.reason, { artwork: fallback.artwork }),
    ),
  };
}

function collectMermaidObjects(element, deck, blockIndex) {
  const svg = element.querySelector("svg");
  if (!svg) {
    return {
      elements: [],
      fallbacks: [pptxFallback("mermaid", element, deck, "mermaid-rendered-as-artwork")],
    };
  }
  const pathPrefix = `mermaid[${blockIndex}]`;
  const { scene, diagnostics, sourceElements } = mermaidSvgToScene(svg, {
    path: pathPrefix,
    deck,
    resolveColor: (value) => resolveModelColor(value, deck),
    includeSourceElements: true,
  });
  if (mermaidWholeElementFallbackRequired(scene, diagnostics)) {
    return {
      elements: [],
      fallbacks: [pptxFallback("mermaid", element, deck, "mermaid-rendered-as-artwork")],
    };
  }
  const mapped = sceneToPptxElements(scene, {
    pathPrefix,
    groupPreset: "rect",
    zOrderBase: Number(element.dataset.pptxZOrder),
  });
  markMermaidNativeElements(svg, mapped.elements, pathPrefix, sourceElements);
  const fallbackNodes = new Map(
    scene.nodes
      .filter((node) => node.kind === "fallback")
      .map((node) => [node.sourcePath, node]),
  );
  const fallbacks = mapped.fallbacks.map((fallback) => {
    const sourcePath = fallback.sourcePath || unprefixScenePath(fallback.path, pathPrefix);
    const node = fallbackNodes.get(sourcePath);
    const source =
      sourceElements?.get(sourcePath) ||
      mermaidElementForSourcePath(svg, sourcePath) ||
      mermaidFallbackElementForBounds(svg, deck, fallback) ||
      svg;
    const sourceBounds = fallbackBounds(source, deck, 0, true);
    const inferredPadding = Math.max(
      0,
      (fallback.width - sourceBounds.width) / 2,
      (fallback.height - sourceBounds.height) / 2,
    );
    const geometryPadding = ["path", "line", "polyline"].includes(source.localName)
      ? Math.max(1, inferredPadding)
      : inferredPadding;
    const effectPadding = subtreeEffectPaintPadding(source);
    const padding = Math.max(geometryPadding, effectPadding);
    const captured = pptxFallback("mermaid", source, deck, fallback.reason, {
      captureElement: source,
      includeDescendants: true,
      artwork: fallback.artwork,
      behindNative: fallback.behindNative,
      padding,
    });
    return {
      ...captured,
      path: fallback.path,
      sourcePath,
      reason: fallback.reason,
      ...(effectPadding
        ? {}
        : {
            x: fallback.x,
            y: fallback.y,
            width: fallback.width,
            height: fallback.height,
          }),
      zOrder: fallback.zOrder,
      ...(node?.id ? { id: node.id } : {}),
      ...(fallback.artwork === false ? { artwork: false } : {}),
    };
  });
  return {
    elements: mapped.elements.map((entry) => ({ ...entry, ...blockRevealMetadata(element) })),
    fallbacks: fallbacks.map((entry) => ({ ...entry, ...blockRevealMetadata(element) })),
  };
}

async function collectPptxSlide(slide, index, options = {}) {
  const { deck } = slide;
  assignPptxPaintOrder(deck);
  const elements = [];
  const fallbacks = [];
  const revealStepsByList = new Map();
  const architectureStepsByBlock = new Map();
  slide.revealSchedule?.schedule?.forEach((step, scheduleIndex) => {
    const stepNumber = scheduleIndex + 1;
    if (step.kind === "list") {
      let itemSteps = revealStepsByList.get(step.listIndex);
      if (!itemSteps) {
        itemSteps = new Map();
        revealStepsByList.set(step.listIndex, itemSteps);
      }
      for (const itemIndex of step.targets) itemSteps.set(itemIndex, stepNumber);
    } else if (step.kind === "architecture") {
      let targetSteps = architectureStepsByBlock.get(step.blockIndex);
      if (!targetSteps) {
        targetSteps = new Map();
        architectureStepsByBlock.set(step.blockIndex, targetSteps);
      }
      for (const id of step.targets) targetSteps.set(id, stepNumber);
    }
  });
  const fallbackRoots = new Set();
  const fallbackByRoot = new Map();
  const removeFallback = (root) => {
    const fallback = fallbackByRoot.get(root);
    if (!fallback) return;
    fallbackByRoot.delete(root);
    fallbackRoots.delete(root);
    const index = fallbacks.indexOf(fallback);
    if (index >= 0) fallbacks.splice(index, 1);
    if (!fallback.captureId) return;
    const captureElement = pptxFallbackCaptureElements.get(fallback.captureId);
    pptxFallbackCaptureElements.delete(fallback.captureId);
    if (!captureElement) return;
    const ids = (captureElement.getAttribute("data-pptx-fallback-ids") || "")
      .split(/\s+/)
      .filter((id) => id && id !== fallback.captureId);
    if (ids.length) captureElement.setAttribute("data-pptx-fallback-ids", ids.join(" "));
    else captureElement.removeAttribute("data-pptx-fallback-ids");
  };
  const addFallback = (type, element, reason, options) => {
    if (fallbackRoots.has(element)) return;
    if ([...fallbackRoots].some((root) => root.contains(element))) return;
    [...fallbackRoots]
      .filter((root) => element.contains(root) && fallbackByRoot.get(root)?.type !== "adaptive-card")
      .forEach(removeFallback);
    fallbackRoots.add(element);
    const fallback = pptxFallback(type, element, deck, reason, options);
    fallbackByRoot.set(element, fallback);
    fallbacks.push(fallback);
  };

  const effectFallbacks = new Map();
  const genericShadowElements = new Map();
  const cardHosts = [...deck.querySelectorAll(".adaptive-card-host")];
  const adaptiveCards = [];
  if (cardHosts.length) {
    const { assertAdaptiveCardCaptureSafe, getAdaptiveCardDiagnostics, collectAdaptiveCardPptx,
      setAdaptiveCardCapture } = await import("./adaptive-card.mjs");
    window.__markdStageSetPptxCardCapture = (active) => {
      for (const host of document.querySelectorAll(".adaptive-card-host")) setAdaptiveCardCapture(host, active);
    };
    // Host-side paint effects belong to their compositing context, not to SDK
    // semantics. Flatten that context once, including any neighboring HTML,
    // rather than applying opacity/filter separately to each card fragment.
    const contextCandidates = new Set();
    for (const host of cardHosts) {
      let context;
      for (let current = host; current && current !== deck; current = current.parentElement) {
        const effects = unsupportedEffects(current).filter((effect) => effect !== "box-shadow" || current === host);
        if (effects.length) context = current;
      }
      if (context) contextCandidates.add(context);
    }
    const paintContexts = [...contextCandidates].filter((candidate) =>
      ![...contextCandidates].some((other) => other !== candidate && other.contains(candidate)));
    const contextOwners = new Map();
    for (const host of cardHosts) {
      assertAdaptiveCardCaptureSafe(host);
      const card = getAdaptiveCardDiagnostics(host);
      const paintContext = paintContexts.find((context) => context.contains(host));
      if (paintContext) {
        const sourcePath = `adaptive-card[${host.dataset.adaptiveCardBlock}]$`;
        const existing = contextOwners.get(paintContext);
        if (!existing) {
          addFallback("adaptive-card", paintContext, "adaptive-card-paint-context", {
            includeDescendants: true, padding: subtreeEffectPaintPadding(paintContext),
          });
          const fallback = fallbackByRoot.get(paintContext);
          fallback.path = sourcePath;
          fallback.sourcePath = sourcePath;
          fallback.cardSources = [];
          const ownedHosts = cardHosts.filter((candidate) => paintContext.contains(candidate));
          fallback.zOrder = Math.min(...ownedHosts.map((candidate) => Number(candidate.dataset.pptxZOrder)));
          contextOwners.set(paintContext, fallback);
        }
        const fallback = contextOwners.get(paintContext);
        fallback.cardSources.push(sourcePath);
        if (fallback.captureId && host !== paintContext) {
          host.setAttribute("data-pptx-fallback-ids", fallback.captureId);
        }
        adaptiveCards.push({ ...card, nativeObjectCount: 0, rasterizedSubtreeCount: !existing && fallback.artwork !== false ? 1 : 0,
          conversions: [{ sourcePath, sourceType: "AdaptiveCard", mode: "rasterized", reason: fallback.reason,
            nativeObjects: 0, impact: "content", sharedCapturePath: fallback.path }] });
        continue;
      }
      const converted = await collectAdaptiveCardPptx(host, deck);
      if (converted) {
        elements.push(...converted.elements);
        for (const entry of converted.fallbacks) {
          const capture = pptxFallback("adaptive-card", entry.element, deck, entry.reason, { artwork: entry.artwork });
          const { element: _element, ...data } = entry;
          fallbacks.push({ ...capture, ...data,
            ...(entry.reason === "adaptive-card-diagnostic-note" ? { diagnostics: card.diagnostics } : {}) });
        }
        for (const [element, kind] of converted.nativeElements) element.setAttribute("data-pptx-native", kind);
        adaptiveCards.push({ ...card, conversions: converted.conversions,
          nativeObjectCount: converted.elements.length, rasterizedSubtreeCount: converted.fallbacks.filter((entry) => entry.artwork !== false).length });
        fallbackRoots.add(host);
      } else {
        addFallback("adaptive-card", host, `adaptive-card-${card.diagnostics.at(-1).code}`);
        const fallback = fallbackByRoot.get(host);
        fallback.path = `adaptive-card[${host.dataset.adaptiveCardBlock}]`;
        fallback.sourcePath = fallback.path;
        if (fallback.artwork === false) fallback.reason = "adaptive-card-outside-slide";
        if (card.diagnostics.length) fallback.diagnostics = card.diagnostics;
        adaptiveCards.push({ ...card, nativeObjectCount: 0, rasterizedSubtreeCount: fallback.artwork === false ? 0 : 1,
          conversions: [{ sourcePath: `${fallback.path}$`, sourceType: "AdaptiveCard", mode: "rasterized",
            reason: fallback.reason, nativeObjects: 0, impact: "content" }] });
      }
    }
  }
  for (const element of deck.querySelectorAll("header *, .body, .body *, footer *")) {
    if (element.closest("pre, .architecture-diagram, .architecture-error, .adaptive-card-host")) continue;
    const allEffects = unsupportedEffects(element);
    if (
      allEffects.includes("box-shadow") &&
      !element.closest("table, img")
    ) {
      genericShadowElements.set(
        element,
        effectPaintPadding(element, ["box-shadow"]),
      );
    }
    const effects = allEffects.filter((effect) => effect !== "box-shadow");
    if (!effects.length) continue;
    const root = effectFallbackRoot(element);
    if (root) {
      const pending = effectFallbacks.get(root) || { effects: new Set(), padding: 0 };
      effects.forEach((effect) => pending.effects.add(effect));
      pending.padding = Math.max(pending.padding, effectPaintPadding(element, allEffects));
      effectFallbacks.set(root, pending);
    }
  }
  for (const [root, pending] of effectFallbacks) {
    addFallback(
      "effect",
      root,
      `element-rendered-as-artwork: ${[...pending.effects].join(", ")}`,
      { padding: pending.padding, includeDescendants: true },
    );
  }

  deck.querySelectorAll("pre:not(.mermaid)").forEach((element) => {
    const effects = unsupportedEffects(element);
    const artworkEffects = effects.filter(
      (effect) => effect !== "box-shadow",
    );
    if (artworkEffects.length) {
      addFallback(
        "code",
        element,
        `code-block-rendered-as-artwork: ${artworkEffects.join(", ")}`,
        {
          padding: effectPaintPadding(element, effects),
          includeDescendants: true,
        },
      );
    }
  });
  deck.querySelectorAll(".architecture-error").forEach((element) =>
    addFallback("architecture", element, "architecture-error-rendered-as-artwork"),
  );
  deck
    .querySelectorAll(
      ".body div:not(.architecture-diagram):not(.architecture-error):not(.architecture-routing-warning):not(.archify-diagram):not(.adaptive-card-host), .body section, .body article, .body aside, .body details, .body video, .body audio, .body iframe, .body canvas, .body object, .body embed",
    )
    .forEach((element) => {
      const covered = [...fallbackRoots].some(
        (root) => root === element || root.contains(element),
      );
      if (!element.closest("pre, .architecture-diagram, .archify-diagram") && !covered) {
        addFallback("html", element, "arbitrary-html-rendered-as-artwork", {
          includeDescendants: true,
          padding: subtreeEffectPaintPadding(element),
        });
      }
    });
  for (const [blockIndex, element] of [...deck.querySelectorAll("pre.mermaid")].entries()) {
    const covered = [...fallbackRoots].some((root) => root === element || root.contains(element));
    if (covered) continue;
    if (options.mermaidImageFallback === true) {
      // The scroll container clips the diagram; SVG definitions have no painted bounds.
      // The capture pipeline trims transparent space inside this safe envelope.
      addFallback("mermaid", element, "mermaid-rendered-as-artwork");
      continue;
    }
    try {
      const mermaid = collectMermaidObjects(element, deck, blockIndex);
      elements.push(...mermaid.elements);
      fallbacks.push(...mermaid.fallbacks);
    } catch (_) {
      addFallback("mermaid", element, "mermaid-rendered-as-artwork");
    }
  }

  const insideFallback = (element) =>
    [...fallbackRoots].some((root) => root === element || root.contains(element));
  const textCandidates = [
    ...deck.querySelectorAll(
      ".kicker, .slide-title, .body h1, .body h2, .body h3, .body h4, .body h5, .body h6, .body p, .body blockquote, .body li, footer > span, .theme-backcover-logo-text, .theme-backcover-copyright",
    ),
  ].filter(
    (element) =>
      !insideFallback(element) &&
      !element.closest(".architecture-diagram") &&
      !element.closest(".archify-diagram") &&
      !element.closest("pre.mermaid, .mermaid") &&
      !element.closest("table") &&
      !element.matches("blockquote.markdown-alert") &&
      !(
        element.matches("p") &&
        element.closest("blockquote, li") &&
        !element.parentElement.matches("blockquote.markdown-alert")
      ),
  );
  const listItems = textCandidates.filter((element) => element.matches("li"));
  const eligibleListItems = new Set(listItems);
  const listRoots = [
    ...new Set(listItems.map(outermostListFor).filter(Boolean)),
  ];
  const allLists = [...deck.querySelectorAll("ul, ol")];
  for (const list of listRoots) {
    const textElement = nativeListTextElement(list, deck, eligibleListItems, allLists, revealStepsByList);
    if (textElement) elements.push(textElement);
  }
  for (const element of textCandidates.filter((candidate) => !candidate.matches("li"))) {
    const paragraph = paragraphFor(element, {
      omitNestedLists: false,
    });
    if (!paragraph.runs.some((run) => run.text.trim())) continue;
    const disableTextWrap = renderedTextLineCount(element) === 1;
    const textInsets = textInsetsFor(element);
    const baseBounds = element.classList.contains("kicker")
      ? textContentBounds(element, deck)
      : relativeBounds(element, deck);
    const singleLineLayout = disableTextWrap
      ? singleLineTextLayout(
          element,
          deck,
          baseBounds,
          textInsets,
          element.classList.contains("kicker") ? "left" : undefined,
        )
      : null;
    const bounds =
      singleLineLayout?.bounds ||
      (disableTextWrap ? null : availableTextWidth(element, deck, baseBounds)) ||
      baseBounds;
    const fittedTextInsets = singleLineLayout?.textInsets || textInsets;
    elements.push({
      type: "text",
      path: elementPath(element, deck),
      ...bounds,
      zOrder: Number(element.dataset.pptxZOrder),
      paragraphs: [paragraph],
      ...blockRevealMetadata(element),
      opacity: Number(getComputedStyle(element).opacity) || 1,
      ...(fittedTextInsets ? { textInsets: fittedTextInsets } : {}),
      ...(disableTextWrap ? { textWrap: "none" } : {}),
    });
    element.setAttribute("data-pptx-native", "text");
  }
  for (const element of textCandidates) {
    const pseudoElementVisible = hasVisiblePseudoElement(element);
    if (
      element.closest("footer") ||
      element.classList.contains("kicker") ||
      (!hasVisualDecoration(element) && !pseudoElementVisible)
    ) {
      continue;
    }
    fallbacks.push(
      pptxFallback(
        "decoration",
        element,
        deck,
        "native-text-decoration-rendered-as-artwork",
        { behindNative: true, padding: pseudoElementVisible ? 32 : 0 },
      ),
    );
  }
  deck.querySelectorAll(".body blockquote.markdown-alert").forEach((element) => {
    if (insideFallback(element)) return;
    // Alert text exports as native paragraphs; the tinted box and accent rule are artwork.
    fallbacks.push(
      pptxFallback("decoration", element, deck, "alert-decoration-rendered-as-artwork", {
        behindNative: true,
      }),
    );
  });
  deck.querySelectorAll(".kicker").forEach((element) => {
    if (insideFallback(element)) return;
    fallbacks.push(
      pptxFallback("decoration", element, deck, "kicker-mark-rendered-as-artwork", {
        behindNative: true,
      }),
    );
  });
  deck.querySelectorAll("footer").forEach((element) => {
    if (insideFallback(element)) return;
    fallbacks.push(
      pptxFallback("decoration", element, deck, "footer-decoration-rendered-as-artwork", {
        behindNative: true,
      }),
    );
  });
  deck.querySelectorAll(".body hr").forEach((element) => {
    if (insideFallback(element)) return;
    fallbacks.push(
      pptxFallback("decoration", element, deck, "horizontal-rule-rendered-as-artwork"),
    );
  });
  for (const [element, padding] of genericShadowElements) {
    if (insideFallback(element)) continue;
    const decoration = preserveBoxShadow(element, deck);
    fallbacks.push(
      pptxFallback("effect", element, deck, "native-element-approximates: box-shadow", {
        padding,
        behindNative: true,
        captureElement: decoration || element,
      }),
    );
  }

  for (const pre of deck.querySelectorAll("pre:not(.mermaid)")) {
    if (insideFallback(pre)) continue;
    const code = pre.querySelector("code") || pre;
    const style = getComputedStyle(pre);
    const bounds = relativeBounds(pre, deck);
    const borderRadius = roundedMetric(Number.parseFloat(style.borderRadius));
    const borderWidth = roundedMetric(Number.parseFloat(style.borderTopWidth));
    const textInsets = textInsetsFor(pre);
    elements.push({
      type: "shape",
      path: elementPath(pre, deck),
      shape: borderRadius > 0 ? "roundedRect" : "rect",
      ...(borderRadius > 0 ? { cornerRadius: borderRadius } : {}),
      ...bounds,
      zOrder: Number(pre.dataset.pptxZOrder),
      fill: normalizeCssColor(style.backgroundColor),
      stroke: normalizeCssColor(style.borderTopColor),
      strokeWidth: borderWidth || 1,
      opacity: Number(style.opacity) || 1,
      paragraphs: codeParagraphsFor(code),
      ...blockRevealMetadata(pre),
      verticalAlignment: "top",
      ...(textInsets ? { textInsets } : {}),
      textWrap: "none",
    });
    const accentWidth = roundedMetric(Number.parseFloat(style.borderLeftWidth));
    const accentColor = normalizeCssColor(style.borderLeftColor);
    if (accentWidth > borderWidth && accentColor) {
      const accentInset = Math.min(borderRadius, Math.max(0, (bounds.height - accentWidth) / 2));
      elements.push({
        type: "shape",
        path: `${elementPath(pre, deck)}.accent`,
        shape: borderRadius > 0 ? "roundedRect" : "rect",
        ...(borderRadius > 0 ? { cornerRadius: borderRadius } : {}),
        x: bounds.x,
        y: bounds.y + accentInset,
        width: accentWidth,
        height: bounds.height - accentInset * 2,
        fill: accentColor,
        stroke: null,
        ...blockRevealMetadata(pre),
        zOrder: Number(pre.dataset.pptxZOrder) + 0.01,
      });
    }
    if (style.boxShadow && style.boxShadow !== "none") {
      const decoration = preserveBoxShadow(pre, deck);
      fallbacks.push(
        pptxFallback(
          "effect",
          pre,
          deck,
          "native-code-approximates: box-shadow",
          {
            padding: effectPaintPadding(pre, ["box-shadow"]),
            behindNative: true,
            captureElement: decoration || pre,
          },
        ),
      );
    }
    pre.setAttribute("data-pptx-native", "code");
  }

  for (const table of deck.querySelectorAll(".body table")) {
    if (insideFallback(table)) continue;
    const descendantEffects = new Set();
    for (const descendant of table.querySelectorAll("*")) {
      for (const effect of unsupportedEffects(descendant)) descendantEffects.add(effect);
    }
    if (descendantEffects.size) {
      addFallback(
        "effect",
        table,
        `element-rendered-as-artwork: ${[...descendantEffects].join(", ")}`,
      );
      continue;
    }
    const effects = unsupportedEffects(table);
    if (parseFloat(getComputedStyle(table).borderRadius) > 0) effects.push("border-radius");
    const artworkEffects = effects.filter(
      (effect) => effect !== "box-shadow" && effect !== "border-radius",
    );
    if (artworkEffects.length) {
      addFallback(
        "effect",
        table,
        `element-rendered-as-artwork: ${effects.join(", ")}`,
      );
      continue;
    }
    const domRows = [...table.rows];
    const columnCount = domRows[0]?.cells.length || 0;
    if (
      !columnCount ||
      domRows.some(
        (row) =>
          row.cells.length !== columnCount ||
          [...row.cells].some((cell) => cell.colSpan !== 1 || cell.rowSpan !== 1),
      )
    ) {
      addFallback("table", table, "merged-table-rendered-as-artwork");
      continue;
    }
    const rows = domRows.map((row) => ({
      height: roundedMetric(row.getBoundingClientRect().height),
      cells: [...row.cells].map((cell) => {
        const style = getComputedStyle(cell);
        return {
          ...relativeBounds(cell, deck),
          header: cell.tagName === "TH",
          colspan: cell.colSpan,
          rowspan: cell.rowSpan,
          fill: normalizeCssColor(style.backgroundColor),
          color: normalizeCssColor(style.color),
          stroke: normalizeCssColor(style.borderColor),
          strokeWidth: roundedMetric(parseFloat(style.borderWidth)) || 1,
          alignment: pptxAlignment(style.textAlign),
          paragraphs: [paragraphFor(cell)],
        };
      }),
    }));
    elements.push({
      type: "table",
      path: elementPath(table, deck),
      ...relativeBounds(table, deck),
      zOrder: Number(table.dataset.pptxZOrder),
      columnWidths: tableColumnWidths(table, rows, columnCount),
      rows,
      ...blockRevealMetadata(table),
    });
    if (effects.length) {
      const decoration = effects.includes("box-shadow") ? preserveBoxShadow(table, deck) : null;
      fallbacks.push(
        pptxFallback(
          "effect",
          table,
          deck,
          `native-table-approximates: ${effects.join(", ")}`,
          {
            padding: effectPaintPadding(table, effects),
            behindNative: true,
            captureElement: decoration || table,
          },
        ),
      );
    }
    table.setAttribute("data-pptx-native", "table");
  }

  for (const image of deck.querySelectorAll("img")) {
    if (
      image.closest(".architecture-diagram") ||
      image.classList.contains("slide-background") ||
      image.classList.contains("theme-cover-logo") ||
      insideFallback(image)
    ) {
      continue;
    }
    if (!directImageSupported(image)) {
      const fit = getComputedStyle(image).objectFit;
      const effects = unsupportedEffects(image);
      addFallback(
        "image",
        image,
        ["cover", "none"].includes(fit) ? "unsupported-image-fit" : "unsupported-image-format",
        {
          padding: effectPaintPadding(image, effects),
          includeDescendants: true,
        },
      );
      continue;
    }
    const style = getComputedStyle(image);
    const effects = unsupportedEffects(image);
    const borderRadius = parseFloat(style.borderRadius);
    const artworkEffects = effects.filter((effect) => effect !== "box-shadow");
    if (artworkEffects.length) {
      addFallback(
        "effect",
        image,
        `element-rendered-as-artwork: ${effects.join(", ")}`,
      );
      continue;
    }
    elements.push({
      type: "image",
      path: elementPath(image, deck),
      ...relativeBounds(image, deck),
      zOrder: Number(image.dataset.pptxZOrder),
      src: image.currentSrc || image.src,
      alt: image.alt || "",
      fit: style.objectFit || "contain",
      opacity: Number(style.opacity) || 1,
      shape: borderRadius > 0 ? "roundedRect" : "rect",
      ...(borderRadius > 0 ? { cornerRadius: borderRadius } : {}),
      naturalWidth: image.naturalWidth,
      naturalHeight: image.naturalHeight,
      ...blockRevealMetadata(image),
    });
    image.setAttribute("data-pptx-native", "image");
    if (effects.length) {
      const decoration = effects.includes("box-shadow") ? preserveBoxShadow(image, deck) : null;
      fallbacks.push(
        pptxFallback(
          "effect",
          image,
          deck,
          `native-image-approximates: ${effects.join(", ")}`,
          {
            padding: effectPaintPadding(image, effects),
            behindNative: true,
            captureElement: decoration || image,
          },
        ),
      );
    }
  }

  const architectureWrappers = [...deck.querySelectorAll(".architecture-diagram")];
  for (const [blockIndex, wrapper] of architectureWrappers.entries()) {
    if (insideFallback(wrapper)) continue;
    const architecture = await collectArchitectureObjects(wrapper, deck, blockIndex);
    const targetSteps = architectureStepsByBlock.get(blockIndex);
    if (targetSteps?.size) {
      const represented = new Set([
        ...architecture.elements.map((element) => element.architecture?.id).filter(Boolean),
        ...architecture.fallbacks
          .filter((fallback) => fallback.artwork !== false)
          .map((fallback) => fallback.architecture?.id)
          .filter(Boolean),
      ]);
      const missing = [...targetSteps.keys()].filter((id) => !represented.has(id));
      if (missing.length || architecture.fallbacks.some((fallback) =>
        fallback.type === "architecture" && fallback.artwork !== false && !fallback.architecture?.id)) {
        throw new Error(
          `PowerPoint cannot preserve Architecture reveal targets on slide ${index + 1}: ${missing.join(", ") || "diagram artwork combines independently scheduled targets"}.`,
        );
      }
    }
    const zOrder = Number(wrapper.dataset.pptxZOrder);
    elements.push(
      ...architecture.elements.map((element, elementIndex) => ({
        ...element,
        ...blockRevealMetadata(wrapper),
        ...(targetSteps?.has(element.architecture?.id)
          ? { revealStep: targetSteps.get(element.architecture.id) }
          : {}),
        zOrder: zOrder + elementIndex / 1000,
      })),
    );
    fallbacks.push(...architecture.fallbacks.map((fallback) => ({
      ...fallback,
      ...blockRevealMetadata(wrapper),
      ...(targetSteps?.has(fallback.architecture?.id)
        ? { revealStep: targetSteps.get(fallback.architecture.id) }
        : {}),
    })));
  }

  for (const [blockIndex, host] of [...deck.querySelectorAll(".archify-diagram")].entries()) {
    if (insideFallback(host)) continue;
    try {
      const archify = collectArchifyObjects(host, deck, blockIndex);
      elements.push(...archify.elements);
      fallbacks.push(...archify.fallbacks);
    } catch (_) {
      fallbacks.push(pptxFallback("archify", host, deck, "archify-rendered-as-artwork"));
    }
  }

  const layout = slide.titleSlide
    ? "title"
    : slide.sectionSlide
      ? "section"
      : slide.centerSlide
        ? "center"
        : slide.backcoverSlide
          ? "backcover"
          : "default";
  const visibleTitle = deck.querySelector("h1, h2")?.textContent?.trim();
  const notes = speakerNotesToPlainText(slide.speakerNotes, window.marked, document);
  return {
    index,
    layout,
    layoutId: `${slide.theme}:${layout}`,
    theme: slide.theme,
    title: visibleTitle || slide.title,
    width: OUTPUT_WIDTH,
    height: OUTPUT_HEIGHT,
    ...(notes ? { notes } : {}),
    elements,
    fallbacks,
    revealSchedule: slide.revealSchedule,
    ...(adaptiveCards.length ? { adaptiveCards } : {}),
  };
}

function createPptxLayoutTemplate(theme, layout, id = `${theme}:${layout}`, backgroundImage) {
  const markdown = `---
layout: ${layout}
theme: ${theme}
---
`;
  const slide = createSlide(markdown, theme, true, { backgroundImage });
  if (layout === "backcover") {
    slide.deck
      .querySelectorAll(".theme-backcover-logo, .theme-backcover-copyright")
      .forEach((element) => element.remove());
  }
  slide.deck.classList.add("pptx-layout-template");
  slide.deck.dataset.pptxLayoutId = id;
  return slide;
}

async function renderPptxDeck(
  slides,
  theme,
  customCss = "",
  themeMetadata = null,
  themeLocked = false,
  options = {},
) {
  assertValidDocumentDeck(slides);
  if (isDocumentDeck(slides)) {
    throw new Error(`${UNSUPPORTED_FOR_DOCUMENT}: ${unsupportedForDocumentMessage("pptx")}`);
  }
  deckTheme = normalizeTheme(theme);
  deckThemeLocked = Boolean(themeLocked);
  customThemeMeta = themeMetadata && typeof themeMetadata === "object" ? themeMetadata : null;
  applyCustomThemeCss(customCss);
  document.documentElement.setAttribute("data-theme", deckTheme);
  document.body.classList.add("pptx-mode", "fixed-output-mode", "mermaid-loading");
  pptxFallbackSequence = 0;
  pptxFallbackCaptureElements.clear();
  const rendered = slides.map((markdown) => createSlide(markdown, deckTheme));
  const stage = document.getElementById("stage");
  stage.replaceChildren(...rendered.map((slide) => slide.deck));
  document.title = rendered[0]?.title || "MarkdStage";

  if (document.fonts?.ready) await document.fonts.ready;
  await afterLayout();
  const token = ++renderToken;
  const cardResources = {};
  for (const slide of rendered) {
    await renderDeferredDiagrams(slide.bodyEl, slide.deck, token, false, cardResources);
  }
  await waitForImages(stage);
  await afterLayout();
  autoSizeSlides(rendered);
  await afterLayout();

  const pptxSlides = [];
  for (const [index, slide] of rendered.entries()) {
    try {
      pptxSlides.push(await collectPptxSlide(slide, index, options));
    } catch (error) {
      if (!(error instanceof SceneGraphError)) throw error;
      throw new SceneGraphError(`PowerPoint slide ${index + 1}: ${error.message}`);
    }
  }
  const themes = [...new Set(rendered.map((slide) => slide.theme))];
  const layoutTemplates = themes.flatMap((slideTheme) =>
    PPTX_LAYOUT_NAMES.map((layout) => ({
      id: `${slideTheme}:${layout}`,
      name: layout,
      theme: slideTheme,
      slide: createPptxLayoutTemplate(slideTheme, layout),
    })),
  );
  // Per-slide overrides need their own layout artwork, not a background shared
  // with every slide of the same theme and layout.
  const backgroundLayouts = new Map();
  for (const [index, slide] of rendered.entries()) {
    if (!slide.backgroundImage) continue;
    const model = pptxSlides[index];
    const key = JSON.stringify([slide.theme, model.layout, slide.backgroundImage]);
    let id = backgroundLayouts.get(key);
    if (!id) {
      id = `${model.layoutId}:background-${backgroundLayouts.size + 1}`;
      backgroundLayouts.set(key, id);
      layoutTemplates.push({
        id,
        name: model.layout,
        theme: slide.theme,
        slide: createPptxLayoutTemplate(slide.theme, model.layout, id, slide.backgroundImage),
      });
    }
    model.layoutId = id;
  }
  stage.append(...layoutTemplates.map((layout) => layout.slide.deck));
  await waitForImages(stage);
  await afterLayout();
  const pptxLayouts = layoutTemplates.map(({ id, name, theme: slideTheme, slide }, index) => ({
    id,
    name,
    theme: slideTheme,
    captureIndex: rendered.length + index,
    elements: collectPptxLayoutElements(slide.deck),
  }));
  const model = {
    version: 1,
    width: OUTPUT_WIDTH,
    height: OUTPUT_HEIGHT,
    masters: themes.map((slideTheme) => ({
      id: slideTheme,
      theme: slideTheme,
      layoutIds: pptxLayouts.filter((layout) => layout.theme === slideTheme).map((layout) => layout.id),
    })),
    layouts: pptxLayouts,
    slides: pptxSlides,
  };
  window.__presentationPptxModel = JSON.parse(JSON.stringify(model));
  document.body.classList.add("pptx-artwork-mode", "pptx-layout-artwork-mode");
  document.body.setAttribute("data-pptx-artwork", "ready");
  document.body.classList.remove("mermaid-loading");
  document.documentElement.setAttribute("data-pptx-ready", "true");
  return {
    model: window.__presentationPptxModel,
    layout: collectDeckLayout(rendered),
  };
}

async function initPptx(params) {
  const token = params.get("token") || "";
  if (!token) throw new Error("Missing PowerPoint export token.");
  try {
    const response = await fetch(`./export-data?token=${encodeURIComponent(token)}`, {
      cache: "no-store",
    });
    if (!response.ok) throw new Error(`Could not load PowerPoint export data (${response.status}).`);
    const data = await response.json();
    if (
      !Array.isArray(data.slides) ||
      data.slides.length === 0 ||
      !data.slides.every((slide) => typeof slide === "string")
    ) {
      throw new Error("PowerPoint export data does not contain a valid deck.");
    }
    const output = await renderPptxDeck(
      data.slides,
      data.theme,
      data.customThemeCss,
      data.customThemeMeta,
      data.themeLocked,
      { mermaidImageFallback: data.mermaidImageFallback === true },
    );
    await reportOutputStatus(token, "ready", "", output.layout);
  } catch (error) {
    const message = error?.message || "PowerPoint rendering failed.";
    console.error(message);
    document.body.classList.remove("mermaid-loading");
    document.documentElement.setAttribute("data-pptx-error", "true");
    await reportOutputStatus(token, "error", message).catch(() => {});
  }
}

async function renderPrintDeck(
  slides,
  theme,
  customCss = "",
  themeMetadata = null,
  themeLocked = false,
  requestedIndex,
  format,
) {
  assertValidDocumentDeck(slides);
  const actualFormat = isDocumentDeck(slides) ? "document" : "slides";
  if (format && format !== actualFormat) {
    throw new Error("PDF export format does not match the document front matter.");
  }
  deckTheme = normalizeTheme(theme);
  deckThemeLocked = Boolean(themeLocked);
  customThemeMeta = themeMetadata && typeof themeMetadata === "object" ? themeMetadata : null;
  applyCustomThemeCss(customCss);
  document.documentElement.setAttribute("data-theme", deckTheme);
  if (actualFormat === "document") {
    return renderPrintDocument(slides, requestedIndex);
  }
  document.body.classList.add("print-mode", "fixed-output-mode", "mermaid-loading");
  const rendered = slides.map((markdown) => createSlide(markdown, deckTheme));
  const stage = document.getElementById("stage");
  stage.replaceChildren(...rendered.map((slide) => slide.deck));
  document.title = rendered[0]?.title || "MarkdStage";

  if (document.fonts?.ready) await document.fonts.ready;
  await afterLayout();
  const cardResources = {};
  for (const slide of rendered) {
    await renderDeferredDiagrams(slide.bodyEl, slide.deck, renderToken, false, cardResources);
  }
  await waitForImages(stage);
  await afterLayout();
  autoSizeSlides(rendered);
  await afterLayout();

  const layout = collectDeckLayout(rendered, requestedIndex);
  document.body.classList.remove("mermaid-loading");
  document.documentElement.setAttribute("data-print-ready", "true");
  window.__presentationPrintReady = true;
  return layout;
}

// A4 documents flow as one continuous element; Chromium paginates it under the
// injected @page rule. Layout diagnostics report horizontal overflow only,
// because vertical growth simply continues onto the next printed page.
async function renderPrintDocument(slides, requestedIndex) {
  document.body.classList.add("print-mode", "document-mode", "mermaid-loading");
  let pageStyle = document.getElementById("markdstage-document-page");
  if (!pageStyle) {
    pageStyle = document.createElement("style");
    pageStyle.id = "markdstage-document-page";
    pageStyle.textContent = "@page{size:A4 portrait;margin:18mm 16mm;background:var(--print-slide-bg,var(--bg));}";
    document.head.appendChild(pageStyle);
  }
  const slide = createSlide(slides[0], deckTheme, deckThemeLocked, { documentPage: true });
  const stage = document.getElementById("stage");
  stage.replaceChildren(slide.deck);
  fitDocumentTables(slide.deck);
  document.title = slide.title || "MarkdStage";
  document.documentElement.setAttribute("data-theme", slide.theme);

  if (document.fonts?.ready) await document.fonts.ready;
  await afterLayout();
  await renderDeferredDiagrams(slide.bodyEl, slide.deck, renderToken, false, {});
  await waitForImages(stage);
  await afterLayout();

  const page = collectSlideLayout(slide, 0,
    requestedIndex === undefined || requestedIndex === 0 ? ARCHITECTURE_LAYOUT_ELEMENT_LIMIT : 0);
  const horizontal = page.horizontalOverflowPx;
  const clipped = horizontal > SCROLL_EPSILON;
  const layout = {
    width: DOCUMENT_PAGE_WIDTH_PX,
    height: DOCUMENT_PAGE_HEIGHT_PX,
    format: "document",
    total: 1,
    issueCount: clipped ? 1 : 0,
    slides: [{
      ...page,
      status: clipped ? "pdf-clipped" : "fits",
      pdfClipped: clipped,
      verticalOverflowPx: 0,
    }],
  };
  document.body.classList.remove("mermaid-loading");
  document.documentElement.setAttribute("data-print-ready", "true");
  window.__presentationPrintReady = true;
  return layout;
}

async function initPrint(params) {
  const token = params.get("token") || "";
  if (!token) throw new Error("Missing PDF export token.");
  try {
    const response = await fetch(`./export-data?token=${encodeURIComponent(token)}`, {
      cache: "no-store",
    });
    if (!response.ok) throw new Error(`Could not load PDF export data (${response.status}).`);
    const data = await response.json();
    if (
      !Array.isArray(data.slides) ||
      data.slides.length === 0 ||
      !data.slides.every((slide) => typeof slide === "string")
    ) {
      throw new Error("PDF export data does not contain a valid deck.");
    }
    assertValidDocumentDeck(data.slides);
    const layout = await renderPrintDeck(
      data.slides,
      data.theme,
      data.customThemeCss,
      data.customThemeMeta,
      data.themeLocked,
      params.has("layout-index") && /^\d+$/.test(params.get("layout-index"))
        ? Number(params.get("layout-index")) : undefined,
      data.format,
    );
    await reportOutputStatus(token, "ready", "", layout);
  } catch (error) {
    const message = error?.message || "Print rendering failed.";
    console.error(message);
    document.body.classList.remove("mermaid-loading");
    document.documentElement.setAttribute("data-print-error", "true");
    await reportOutputStatus(token, "error", message).catch(() => {});
  }
}

async function renderCaptureSlide(
  markdown,
  index,
  total,
  theme,
  customCss = "",
  themeMetadata = null,
  themeLocked = false,
) {
  window.__captureDiagnostic = "setup";
  deckTheme = normalizeTheme(theme);
  deckThemeLocked = Boolean(themeLocked);
  customThemeMeta = themeMetadata && typeof themeMetadata === "object" ? themeMetadata : null;
  applyCustomThemeCss(customCss);
  document.documentElement.setAttribute("data-theme", deckTheme);
  document.body.classList.add("capture-mode", "fixed-output-mode", "mermaid-loading");

  const slide = createSlide(markdown, deckTheme);
  const stage = document.getElementById("stage");
  stage.replaceChildren(slide.deck);
  document.title = slide.title;
  document.documentElement.setAttribute("data-theme", slide.theme);

  window.__captureDiagnostic = "fonts";
  if (document.fonts?.ready) await document.fonts.ready;
  window.__captureDiagnostic = "first-layout";
  await afterLayout();

  const token = ++renderToken;
  window.__captureDiagnostic = "deferred-diagrams";
  await renderDeferredDiagrams(slide.bodyEl, slide.deck, token, false);
  window.__captureDiagnostic = "images";
  await waitForImages(stage);
  window.__captureDiagnostic = "second-layout";
  await afterLayout();
  window.__captureDiagnostic = "auto-size";
  autoSizeSlides([slide]);
  window.__captureDiagnostic = "third-layout";
  await afterLayout();

  window.__captureDiagnostic = "collect-layout";
  const diagnostic = collectSlideLayout(slide, index);
  const layout = {
    width: OUTPUT_WIDTH,
    height: OUTPUT_HEIGHT,
    total,
    issueCount: diagnostic.pdfClipped ? 1 : 0,
    slides: [diagnostic],
  };
  document.body.classList.remove("mermaid-loading");
  document.documentElement.setAttribute("data-capture-ready", "true");
  window.__presentationCaptureReady = true;
  return layout;
}

async function initCapture(params) {
  const token = params.get("token") || "";
  if (!token) throw new Error("Missing PNG capture token.");
  try {
    window.__captureDiagnostic = "fetch-export-data";
    const response = await fetch(`./export-data?token=${encodeURIComponent(token)}`, {
      cache: "no-store",
    });
    if (!response.ok) throw new Error(`Could not load PNG capture data (${response.status}).`);
    window.__captureDiagnostic = "parse-export-data";
    const data = await response.json();
    if (
      !Array.isArray(data.slides) ||
      data.slides.length === 0 ||
      !data.slides.every((slide) => typeof slide === "string")
    ) {
      throw new Error("PNG capture data does not contain a valid deck.");
    }
    assertValidDocumentDeck(data.slides);
    if (data.format === "document" || isDocumentDeck(data.slides)) {
      throw new Error(`${UNSUPPORTED_FOR_DOCUMENT}: ${unsupportedForDocumentMessage("capture")}`);
    }
    const index = Number.parseInt(params.get("index") || "", 10);
    if (!Number.isInteger(index) || index < 0 || index >= data.slides.length) {
      throw new Error(`PNG capture index is outside the loaded range 0-${data.slides.length - 1}.`);
    }
    window.__captureDiagnostic = "render-slide";
    const layout = await renderCaptureSlide(
      data.slides[index],
      index,
      data.slides.length,
      data.theme,
      data.customThemeCss,
      data.customThemeMeta,
      data.themeLocked,
    );
    window.__captureDiagnostic = "report-status";
    await reportOutputStatus(token, "ready", "", layout);
    window.__captureDiagnostic = "complete";
  } catch (error) {
    const message = error?.message || "PNG capture rendering failed.";
    console.error(message);
    document.body.classList.remove("mermaid-loading");
    document.documentElement.setAttribute("data-capture-error", "true");
    await reportOutputStatus(token, "error", message).catch(() => {});
  }
}

/**
 * Final fallback when initPrint itself fails (#12).
 *
 * initPrint catches body failures internally and sets data-print-error, but
 * **throws a missing token outside the try block**. Without a caller-side catch,
 * this becomes only an unhandled Promise rejection with no persistent failure signal.
 *
 * A browser given an empty token exits 0 after producing a one-page blank PDF
 * (verified empirically), so data-print-error is the only external signal of failure.
 */
function reportPrintBootstrapFailure(error) {
  const message = error?.message || "Print rendering failed.";
  console.error(message);
  document.body.classList.remove("mermaid-loading");
  document.documentElement.setAttribute("data-print-error", "true");
}

function reportCaptureBootstrapFailure(error) {
  const message = error?.message || "PNG capture rendering failed.";
  console.error(message);
  document.body.classList.remove("mermaid-loading");
  document.documentElement.setAttribute("data-capture-error", "true");
}

function reportPptxBootstrapFailure(error) {
  const message = error?.message || "PowerPoint rendering failed.";
  console.error(message);
  document.body.classList.remove("mermaid-loading");
  document.documentElement.setAttribute("data-pptx-error", "true");
}

// --- live update -----------------------------------------------------------
// /state is the single source of truth for *what to show* (latest slide markdown
// + a monotonic version + the deck position). SSE is just a low-latency "version
// changed" nudge, and a slow poll is a safety net for missed ticks / SSE drops.
// The full deck (for the overview / titles) is fetched separately from /deck and
// only when deckVersion changes, so the polling /state stays small.
let currentVersion = -1;
let knownDeckVersion = -1;
let deckSlides = [];
let deckTitles = [];
let deckLayouts = [];
let navIndex = 0;
let navTotal = 0;
let navRevealStep = 0;
let navRevealTotal = 0;
let navMode = "deck";
let overviewOpen = false;
let importOpen = false;
let architecturePickerOpen = false;
let importPending = false;
let importFiles = [];
let sourceBacked = false;
let sourceModeAvailable = false;
let sourceMode = "snapshot";
let sourceWatchStatus = "inactive";
let sourceWatchError = "";
let presenterRequestPending = false;
let presenterRunning = false;
let presenterWindowAvailable = false;
let presenterViewAvailable = false;
let pdfExportAvailable = false;
let pptxExportAvailable = false;
let markdownImportAvailable = false;
let presenterViewOpen = false;
let presenterViewRequested = false;
let exportPending = false;
let exportNotificationTimer = null;
let exportNotificationRemaining = 0;
let exportNotificationStarted = 0;

// Derive a short overview title from a slide fragment: first heading, else first
// non-empty body line, trimmed. Mirrors the skill's title rule.
function deriveLayout(md) {
  const { meta } = splitFrontMatter(typeof md === "string" ? md : "");
  return typeof meta.layout === "string" ? meta.layout.trim().toLowerCase() : "";
}

async function fetchDeck() {
  try {
    const res = await fetch("./deck", { cache: "no-store" });
    if (!res.ok) return;
    const data = await res.json();
    if (Array.isArray(data.slides)) {
      deckSlides = data.slides;
      deckTitles = deckSlides.map(deriveTitle);
      deckLayouts = deckSlides.map(deriveLayout);
    }
    if (typeof data.deckVersion === "number") knownDeckVersion = data.deckVersion;
    buildOverview();
  } catch (_) {
    /* keep last known deck */
  }
}

/**
 * Toggle editing mode. It is always disabled in presenter view; print mode returns
 * early in init and never reaches this code. Return true only when the state changes.
 */
function setArchitectureEditMode(enabled) {
  const next = Boolean(enabled) && architectureEditAvailable && !presenterMode;
  if (next === architectureEditMode) return false;
  if (next && fixedPreviewMode) {
    restoreFixedPreviewAfterEdit = true;
    setFixedPreviewMode(false, { rerender: false });
  } else if (!next && restoreFixedPreviewAfterEdit) {
    restoreFixedPreviewAfterEdit = false;
    setFixedPreviewMode(true, { rerender: false });
  }
  architectureEditMode = next;
  document.body.classList.toggle("architecture-edit-mode", next);
  updateArchitectureEditButton(next);
  return true;
}

function updateArchitectureEditButton(enabled = architectureEditMode) {
  const button = document.getElementById("navEdit");
  if (!button) return;
  button.hidden = presenterMode || !architectureEditAvailable;
  const unavailableOnCurrentSlide =
    !button.hidden && !enabled && architectureDiagramOptions().length === 0;
  button.disabled = unavailableOnCurrentSlide;
  button.setAttribute("aria-disabled", unavailableOnCurrentSlide ? "true" : "false");
  button.dataset.state = enabled && !presenterMode ? "active" : "";
  button.title = unavailableOnCurrentSlide
    ? "Shape editing is unavailable because the current slide has no Architecture diagram"
    : architectureDetailedEdit
      ? "Open Architecture Designer"
      : enabled
        ? "Exit shape editing mode"
        : "Shape editing mode";
  button.setAttribute("aria-label", button.title);
  syncMoreControls();
}

function sourceWatchErrorMessage(code) {
  if (code === "empty_markdown") return "Keeping the last display because the Markdown is empty";
  if (code === "source_file_too_large") return "Keeping the last display because the Markdown is too large";
  if (code === "source_file_unavailable") return "Cannot identify the Markdown save location";
  if (code === "watch_failed") return "Could not start monitoring Markdown saves";
  if (code === "source_file_not_found") return "Keeping the last display because the Markdown was not found";
  return "Keeping the last display because the Markdown could not be reloaded";
}

function updateSourceModeButton() {
  const button = document.getElementById("navSourceMode");
  const status = document.getElementById("sourceStatus");
  if (!button) return;
  button.hidden = presenterMode || !sourceBacked || !sourceModeAvailable;
  if (!sourceBacked) {
    button.dataset.state = "";
    if (status) status.textContent = "";
    syncMoreControls();
    return;
  }
  if (sourceMode === "live" && sourceWatchStatus === "error") {
    const message = sourceWatchErrorMessage(sourceWatchError);
    button.dataset.state = "error";
    button.title = `${message}. Click to pin the display to the loaded snapshot`;
    button.setAttribute("aria-label", button.title);
    if (status) status.textContent = message;
    syncMoreControls();
    return;
  }
  const live = sourceMode === "live";
  button.dataset.state = live ? "active" : "";
  button.title = live
    ? "Stop automatic Markdown refresh and pin the current display"
    : "Automatically refresh when Markdown is saved";
  button.setAttribute("aria-label", button.title);
  if (status) {
    status.textContent = live
      ? "Slides refresh automatically when Markdown is saved"
      : "Markdown retains the display from the loaded snapshot";
  }
  syncMoreControls();
}

async function requestSourceMode(mode) {
  try {
    const response = await fetch("./source-mode", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.ok) {
      const status = document.getElementById("sourceStatus");
      if (status) status.textContent = data.error || "Could not change the Markdown display mode";
      return;
    }
    await fetchState();
  } catch (_) {
    const status = document.getElementById("sourceStatus");
    if (status) status.textContent = "Could not change the Markdown display mode";
  }
}

async function toggleSourceMode() {
  if (presenterMode || !sourceBacked || !sourceModeAvailable) return;
  await requestSourceMode(sourceMode === "live" ? "snapshot" : "live");
}

/**
 * Request that the server enable or disable editing mode. Server state is
 * authoritative, so do not modify client state directly; /state polling applies it.
 */
async function requestArchitectureEditMode(enabled) {
  try {
    await fetch("./edit-mode", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: Boolean(enabled) }),
    });
  } catch (_) {
    /* Editing cannot start while the server is unavailable; the next poll reconciles state. */
  }
}

function architectureDiagramOptions() {
  if (scrollViewActive()) {
    // Scroll frames render lazily, so count the fences in the source instead.
    const count = (String(deckSlides[navIndex] ?? "").match(/^[ \t]*(`{3,}|~{3,})[ \t]*architecture\b/gim) || []).length;
    const frameDocument = document.querySelector('.scroll-item[data-current="true"] iframe')?.contentDocument;
    return Array.from({ length: count }, (_, block) => ({
      block,
      title:
        frameDocument?.querySelector(`.architecture-diagram[data-architecture-block="${block}"]`)
          ?.dataset.architectureTitle || `Diagram ${block + 1}`,
    }));
  }
  const slideDocument =
    document.querySelector('.scroll-item[data-current="true"] iframe')?.contentDocument ||
    document.getElementById("outputFrame")?.contentDocument ||
    document;
  return [...slideDocument.querySelectorAll(".architecture-diagram[data-architecture-block]")].map(
    (wrapper, index) => ({
      block: Number(wrapper.dataset.architectureBlock),
      title: wrapper.dataset.architectureTitle || `Diagram ${index + 1}`,
    }),
  );
}

function closeArchitecturePicker({ restoreFocus = false } = {}) {
  architecturePickerOpen = false;
  const picker = document.getElementById("architecturePicker");
  if (picker) picker.hidden = true;
  if (restoreFocus) document.getElementById("navEdit")?.focus();
}

async function openArchitectureDesigner(block) {
  const status = document.getElementById("sourceStatus");
  if (status) status.textContent = "Opening the Architecture Designer.";
  const result = await openDetailedArchitectureEditor(navIndex, block);
  if (status) {
    if (result?.openedByHost === true) {
      status.textContent = "Opened the Architecture Designer in a separate tab.";
    } else if (!result?.ok) {
      status.textContent = result?.message || "Could not open the Architecture Designer.";
    }
  }
  return result;
}

function openArchitecturePicker(options) {
  const picker = document.getElementById("architecturePicker");
  const list = document.getElementById("architecturePickerList");
  if (!picker || !list) return;
  list.replaceChildren();
  for (const [index, option] of options.entries()) {
    const item = document.createElement("li");
    item.className = "overview-item";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "overview-link";
    const number = document.createElement("span");
    number.className = "overview-num";
    number.textContent = String(index + 1);
    const label = document.createElement("span");
    label.className = "overview-label";
    label.textContent = option.title;
    button.append(number, label);
    button.addEventListener("click", () => {
      closeArchitecturePicker();
      void openArchitectureDesigner(option.block);
    });
    item.appendChild(button);
    list.appendChild(item);
  }
  architecturePickerOpen = true;
  picker.hidden = false;
  list.querySelector("button")?.focus();
}

function handleArchitecturePickerKey(event) {
  const picker = document.getElementById("architecturePicker");
  const list = document.getElementById("architecturePickerList");
  if (!picker || !list) return;
  const focusable = [...picker.querySelectorAll("button:not([disabled])")];
  const options = [...list.querySelectorAll("button:not([disabled])")];
  if (event.key === "Tab") {
    const current = focusable.indexOf(document.activeElement);
    if (current < 0 || (!event.shiftKey && current === focusable.length - 1)) {
      event.preventDefault();
      focusable[0]?.focus();
    } else if (event.shiftKey && current === 0) {
      event.preventDefault();
      focusable.at(-1)?.focus();
    }
    return;
  }
  const current = options.indexOf(document.activeElement);
  let next = null;
  if (event.key === "ArrowDown" || event.key === "ArrowRight") {
    next = options[(Math.max(current, -1) + 1) % options.length];
  } else if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
    next = options[(current <= 0 ? options.length : current) - 1];
  } else if (event.key === "Home") {
    next = options[0];
  } else if (event.key === "End") {
    next = options.at(-1);
  } else if (event.key === "PageDown" || event.key === "PageUp") {
    event.preventDefault();
    return;
  }
  if (next) {
    event.preventDefault();
    next.focus();
  }
}

async function toggleArchitectureEditMode() {
  if (presenterMode || !architectureEditAvailable) return;
  if (architectureDetailedEdit) {
    const options = architectureDiagramOptions();
    if (options.length === 1) {
      await openArchitectureDesigner(options[0].block);
    } else if (options.length > 1) {
      openArchitecturePicker(options);
    }
    return;
  }
  await requestArchitectureEditMode(!architectureEditMode);
  await fetchState();
}

/**
 * Write an edited diagram back to the server. The server replaces the nth
 * ```architecture fence in the source slide, directly updating the source DSL.
 *
 * Always return save success or failure to the caller. Swallowing it would make
 * an unsaved edit look successful, recreating the silent-ignore behavior fixed in Phase 5.
 */
function saveArchitectureBlock(index, block, source, editorRenderToken) {
  const pending = architectureSaveQueue
    .catch(() => {})
    .then(() => {
      if (editorRenderToken !== renderToken) {
        return {
          ok: false,
          message: "The displayed deck was replaced. Select the diagram again",
        };
      }
      return saveArchitectureBlockNow(index, block, source);
    });
  architectureSaveQueue = pending;
  return pending;
}

async function saveArchitectureBlockNow(index, block, source) {
  let res;
  try {
    res = await fetch("./edit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        index,
        block,
        source,
        deckVersion: knownDeckVersion,
      }),
    });
  } catch (e) {
    return { ok: false, message: "Could not connect to the server" };
  }
  if (!res.ok) {
    let error = `HTTP ${res.status}`;
    try {
      const failure = await res.json();
      if (failure?.error === "edit_mode_disabled") error = "Editing mode is disabled";
      else if (failure?.error === "source_changed") {
        error = "The source Markdown was modified externally. Reload it before editing";
      } else if (failure?.error === "deck_changed") {
        error = "The displayed deck was replaced. Select the diagram again";
      } else if (failure?.error === "source_file_not_found") {
        error = "The source Markdown was not found";
      } else if (failure?.error === "source_file_too_large") {
        error = "The source Markdown is too large to save";
      } else if (failure?.error === "source_file_unavailable") {
        error = "Cannot identify the source Markdown save location";
      } else if (failure?.error === "source_write_failed") {
        error = "Could not write to the source Markdown";
      } else if (typeof failure?.error === "string") error = failure.error;
    } catch (_) {
      /* If the body is not JSON, show the HTTP status directly. */
    }
    return { ok: false, message: error };
  }
  const data = await res.json();
  // Advance the version for this self-originated update so the SSE echo does not
  // rerender and lose the current editing selection and focus.
  if (typeof data.version === "number" && data.version > currentVersion) {
    currentVersion = data.version;
  }
  if (typeof data.deckVersion === "number" && data.deckVersion > knownDeckVersion) {
    knownDeckVersion = data.deckVersion;
  }
  if (typeof data.markdown === "string") lastMarkdown = data.markdown;
  return { ok: true, fileSaved: data.fileSaved === true };
}

async function openDetailedArchitectureEditor(index, block) {
  const pendingWindow =
    architectureDetailedEditTarget === "window" ? window.open("", "_blank") : null;
  if (pendingWindow) pendingWindow.opener = null;
  let response;
  try {
    response = await fetch("./architecture-editor/open", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ index, block }),
    });
  } catch (_) {
    pendingWindow?.close();
    return { ok: false, message: "Could not connect to the server." };
  }
  const result = await response.json().catch(() => ({}));
  if (response.ok && result.ok === true) {
    if (result.openedByHost === true) return result;
    if (typeof result.url === "string" && result.url) {
      if (architectureDetailedEditTarget === "same") {
        const editorUrl = new URL(result.url, window.location.href);
        editorUrl.searchParams.set(
          "returnTo",
          `${window.location.pathname}${window.location.search}${window.location.hash}`,
        );
        window.location.assign(editorUrl.href);
      } else if (pendingWindow) pendingWindow.location.replace(result.url);
      else if (!window.open(result.url, "_blank", "noopener")) {
        return { ok: false, message: "Allow pop-ups to open the Architecture Editor." };
      }
    } else {
      pendingWindow?.close();
    }
    return result;
  }
  pendingWindow?.close();
  if (result.error === "source_not_available") {
    return {
      ok: false,
      message:
        "Advanced editing requires a source Markdown association. Load Markdown with the canvas file picker.",
    };
  }
  return {
    ok: false,
    message: result.message || "Could not open the dedicated Architecture Editor.",
  };
}

async function fetchState() {
  const stateUrl = previewBuildNext
    ? "./state?build=next"
    : previewOffset ? `./state?offset=${previewOffset}` : "./state";
  const res = await fetch(stateUrl, { cache: "no-store" });
  if (!res.ok) return;
  const data = await res.json();
  if (typeof data.theme === "string") deckTheme = normalizeTheme(data.theme);
  if (typeof data.themeLocked === "boolean") deckThemeLocked = data.themeLocked;
  if (typeof data.customThemeCss === "string") applyCustomThemeCss(data.customThemeCss);
  customThemeMeta =
    data.customThemeMeta && typeof data.customThemeMeta === "object"
      ? data.customThemeMeta
      : null;
  if (typeof data.presenterWindowAvailable === "boolean") {
    presenterWindowAvailable = data.presenterWindowAvailable;
  }
  if (typeof data.presenterViewAvailable === "boolean") {
    presenterViewAvailable = data.presenterViewAvailable;
  }
  if (typeof data.pdfExportAvailable === "boolean") {
    pdfExportAvailable = data.pdfExportAvailable;
  }
  if (typeof data.pptxExportAvailable === "boolean") {
    pptxExportAvailable = data.pptxExportAvailable;
  }
  if (typeof data.markdownImportAvailable === "boolean") {
    markdownImportAvailable = data.markdownImportAvailable;
  }
  externalLinkAvailable = data.externalLinkAvailable === true;
  if (typeof data.presenterRunning === "boolean") {
    updatePresenterButton(data.presenterRunning);
  }
  updateHostActionButtons();
  if (typeof data.sourceBacked === "boolean") sourceBacked = data.sourceBacked;
  if (typeof data.sourceModeAvailable === "boolean") {
    sourceModeAvailable = data.sourceModeAvailable;
  }
  sourceMode = data.sourceMode === "live" ? "live" : "snapshot";
  sourceWatchStatus =
    data.sourceWatchStatus === "watching" || data.sourceWatchStatus === "error"
      ? data.sourceWatchStatus
      : "inactive";
  sourceWatchError = typeof data.sourceWatchError === "string" ? data.sourceWatchError : "";
  updateSourceModeButton();
  const serverViewMode = parseViewMode(data.viewMode);
  if (serverViewMode && serverViewMode !== lastServerViewMode) {
    const first = lastServerViewMode === null;
    lastServerViewMode = serverViewMode;
    // An explicit ?view= on the first load wins over the server's initial value.
    if (!(first && viewModeOverride)) setViewMode(serverViewMode, { persist: false });
  }
  const editAvailabilityChanged =
    typeof data.architectureEditAvailable === "boolean" &&
    data.architectureEditAvailable !== architectureEditAvailable;
  if (typeof data.architectureEditAvailable === "boolean") {
    architectureEditAvailable = data.architectureEditAvailable;
  }
  architectureDetailedEditTarget =
    architectureDetailedEditTargetOverride ||
    (data.architectureDetailedEditTarget === "same" ||
    data.architectureDetailedEditTarget === "host"
      ? data.architectureDetailedEditTarget
      : data.architectureDetailedEditTarget === "window"
        ? "window"
        : "canvas");
  const detailedEditChanged =
    typeof data.architectureDetailedEdit === "boolean" &&
    data.architectureDetailedEdit !== architectureDetailedEdit;
  if (typeof data.architectureDetailedEdit === "boolean") {
    architectureDetailedEdit = data.architectureDetailedEdit;
  }
  // Editing-mode changes do not increment the version, so process them before the version guard.
  let availabilityDisabledEditMode = false;
  if (editAvailabilityChanged) {
    if (!architectureEditAvailable) {
      availabilityDisabledEditMode = setArchitectureEditMode(false);
    }
  }
  if (editAvailabilityChanged || detailedEditChanged) {
    updateArchitectureEditButton();
  }
  if (
    availabilityDisabledEditMode ||
    (typeof data.architectureEdit === "boolean" &&
      setArchitectureEditMode(data.architectureEdit)) ||
    (architectureEditMode && detailedEditChanged)
  ) {
    renderSlide(lastMarkdown);
    updateNav();
  }
  // Refresh the deck (titles for the overview) when its content changed.
  if (typeof data.deckVersion === "number" && data.deckVersion !== knownDeckVersion) {
    await fetchDeck();
  }
  // Skip stale or already-applied versions so an out-of-order /state response
  // can't roll the slide backward, and our own POST→fetch + the SSE echo don't
  // double-render (which would re-trigger the mermaid loading veil).
  if (typeof data.version === "number" && data.version <= currentVersion) return;
  currentVersion = typeof data.version === "number" ? data.version : currentVersion;
  if (typeof data.format === "string") {
    deckFormat = data.format === "document" ? "document" : "slides";
  }
  if (typeof data.index === "number") navIndex = data.index;
  if (typeof data.total === "number") navTotal = data.total;
  if (typeof data.revealStep === "number") navRevealStep = data.revealStep;
  if (typeof data.revealTotal === "number") navRevealTotal = data.revealTotal;
  navMode = data.mode === "adhoc" ? "adhoc" : "deck";
  renderSlide(typeof data.markdown === "string" ? data.markdown : "");
  updateNav();
  if (presenterViewRequested) {
    presenterViewRequested = false;
    openPresenterView();
  }
}

// --- navigation ------------------------------------------------------------
// Server-authoritative: every nav action POSTs to /navigate, then immediately
// re-fetches /state for an instant update (without waiting for the SSE nudge).
let navigationQueue = Promise.resolve();
function navigate(payload) {
  if (!navigationEnabled) return;
  if (surfaceMode) {
    window.frameElement?.dispatchEvent(new CustomEvent("slide-navigate", { detail: payload }));
    return;
  }
  const request = navigationQueue.catch(() => {}).then(async () => {
    try {
      const res = await fetch("./navigate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.ok) await fetchState();
    } catch (_) {
      /* ignore; the safety poll will resync */
    }
  });
  navigationQueue = request;
  return request;
}

function goNext() {
  navigate({ action: "advance" });
}
function goPrev() {
  navigate({ action: "rewind" });
}
function goToIndex(i) {
  navigate({ index: i });
  closeOverview();
}

async function setPresenterRunning(running) {
  if (!presenterWindowAvailable || presenterRequestPending) return;
  presenterRequestPending = true;
  const button = document.getElementById("navPresent");
  const status = document.getElementById("presentStatus");
  if (button) button.disabled = true;
  if (status) {
    status.textContent = running
      ? "Opening the external presentation window."
      : "Closing the external presentation window.";
  }

  try {
    const response = await fetch("./present", {
      method: running ? "POST" : "DELETE",
      headers: { Accept: "application/json" },
      cache: "no-store",
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data.message || `External presenter failed (${response.status}).`);
    }
    const message = running
      ? data.alreadyRunning
        ? "The external presentation window is already open."
        : "Opened the external presentation window."
      : "Closed the external presentation window.";
    if (status) status.textContent = message;
    updatePresenterButton(running, message);
  } catch (error) {
    const message =
      error?.message ||
      (running
        ? "Could not open the external presentation window."
        : "Could not close the external presentation window.");
    console.error("External presenter update failed", error);
    if (status) status.textContent = message;
    if (button) {
      button.dataset.state = "error";
      button.title = message;
    }
    syncMoreControls();
  } finally {
    presenterRequestPending = false;
    if (button) button.disabled = false;
  }
}

function openPresenterWindow() {
  return setPresenterRunning(true);
}

function togglePresenterWindow() {
  return setPresenterRunning(!presenterRunning);
}

function visibleMoreControlButtons() {
  const panel = document.getElementById("navMorePanel");
  if (!panel) return [];
  return [...panel.querySelectorAll(".nav-more-item")].filter((button) => !button.hidden);
}

function setMoreControlsOpen(enabled, { focusFirst = false, restoreFocus = false } = {}) {
  const nav = document.getElementById("nav");
  const trigger = document.getElementById("navMore");
  const panel = document.getElementById("navMorePanel");
  if (!nav || !trigger || !panel) return;

  const next = Boolean(enabled) && !nav.classList.contains("nav-empty") && !trigger.hidden;
  moreControlsOpen = next;
  trigger.setAttribute("aria-expanded", next ? "true" : "false");
  panel.hidden = nav.classList.contains("nav-empty") ? !markdownImportAvailable : !next;

  if (next && focusFirst) {
    requestAnimationFrame(() => visibleMoreControlButtons()[0]?.focus());
  } else if (!next && restoreFocus) {
    trigger.focus();
  }
}

function toggleMoreControls() {
  setMoreControlsOpen(!moreControlsOpen, { focusFirst: !moreControlsOpen });
}

function syncMoreControls() {
  const nav = document.getElementById("nav");
  const trigger = document.getElementById("navMore");
  const panel = document.getElementById("navMorePanel");
  if (!nav || !trigger || !panel) return;

  panel.querySelectorAll(".nav-more-group").forEach((group) => {
    group.hidden = ![...group.querySelectorAll(".nav-more-item")].some(
      (button) => !button.hidden,
    );
  });

  const buttons = visibleMoreControlButtons();
  const hasError = buttons.some((button) => button.dataset.state === "error");
  const hasActive = buttons.some((button) => button.dataset.state === "active");
  trigger.dataset.state = hasError ? "error" : hasActive ? "active" : "";
  trigger.title = hasError
    ? "More controls (attention required)"
    : hasActive
      ? "More controls (an option is active)"
      : "More controls";
  trigger.setAttribute("aria-label", trigger.title);

  const empty = nav.classList.contains("nav-empty");
  trigger.hidden = empty || buttons.length === 0;
  if (trigger.hidden) moreControlsOpen = false;
  trigger.setAttribute("aria-expanded", moreControlsOpen ? "true" : "false");
  panel.hidden = empty ? !markdownImportAvailable : !moreControlsOpen;
}

function updateHostActionButtons() {
  // Slide-only actions are hidden for A4 documents; their hosts reject them too.
  const present = document.getElementById("navPresent");
  if (present) present.hidden = documentDeck || presenterMode || !presenterWindowAvailable;
  const presenterView = document.getElementById("navPresenterView");
  if (presenterView) presenterView.hidden = documentDeck || presenterMode || !presenterViewAvailable;
  const presenterToggle = document.getElementById("presenterToggleButton");
  if (presenterToggle) presenterToggle.hidden = documentDeck || !presenterWindowAvailable;
  const exportButton = document.getElementById("navExport");
  if (exportButton) exportButton.hidden = presenterMode || !pdfExportAvailable;
  const pptxButton = document.getElementById("navExportPptx");
  if (pptxButton) pptxButton.hidden = documentDeck || presenterMode || !pptxExportAvailable;
  for (const id of ["navViewMode", "navFixedPreview"]) {
    const button = document.getElementById(id);
    if (!button) continue;
    if (id === "navFixedPreview") button.hidden = documentDeck;
    else if (documentDeck) button.hidden = true;
  }
  const importButton = document.getElementById("navImport");
  if (importButton) importButton.hidden = presenterMode || !markdownImportAvailable;
  if (!presenterViewAvailable && presenterViewOpen) closePresenterView();
  if (!markdownImportAvailable && importOpen) closeImportPicker();
  if (!architectureDetailedEdit && architecturePickerOpen) closeArchitecturePicker();
  syncMoreControls();
}

function updatePresenterButton(running, message = "") {
  presenterRunning = running;
  const button = document.getElementById("navPresent");
  if (button) {
    button.dataset.state = running ? "active" : "";
    button.title =
      message ||
      (running ? "External presentation window is open" : "Open in external window (F11 for full screen)");
  }
  const toggle = document.getElementById("presenterToggleButton");
  if (toggle) {
    toggle.textContent = running ? "End presentation" : "Start presentation";
    toggle.dataset.state = running ? "active" : "";
  }
  syncMoreControls();
}

function pauseExportNotification() {
  if (exportNotificationTimer === null) return;
  clearTimeout(exportNotificationTimer);
  exportNotificationTimer = null;
  exportNotificationRemaining = Math.max(
    0,
    exportNotificationRemaining - (performance.now() - exportNotificationStarted),
  );
}

function dismissExportNotification() {
  const notification = document.getElementById("exportNotification");
  const restoreFocus = notification.contains(document.activeElement);
  pauseExportNotification();
  exportNotificationRemaining = 0;
  notification.hidden = true;
  document.getElementById("exportStatus").textContent = "";
  document.getElementById("exportErrorStatus").textContent = "";
  if (restoreFocus) {
    const more = document.getElementById("navMore");
    (more.getClientRects().length ? more : document.body).focus();
  }
}

function resumeExportNotification() {
  const notification = document.getElementById("exportNotification");
  if (
    notification.hidden ||
    notification.dataset.state !== "success" ||
    notification.matches(":hover, :focus-within") ||
    exportNotificationTimer !== null
  ) {
    return;
  }
  exportNotificationStarted = performance.now();
  exportNotificationTimer = setTimeout(dismissExportNotification, exportNotificationRemaining);
}

function showExportNotification(state, message, path = "", { openable = true } = {}) {
  pauseExportNotification();
  const notification = document.getElementById("exportNotification");
  const location = document.getElementById("exportNotificationPath");
  let link = document.getElementById("exportNotificationLink");
  if (!link) {
    link = document.createElement("a");
    link.id = "exportNotificationLink";
    link.href = "#";
    link.rel = "nofollow";
  }
  notification.dataset.state = state;
  document.getElementById("exportNotificationMessage").textContent = message;
  const displayPath = path.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\([a-z]:\\)/i, "$1");
  link.textContent = displayPath;
  link.dataset.path = path;
  // When the wrapping host offers to open the file, show the location as text.
  location.replaceChildren(openable ? link : displayPath);
  if (path) {
    location.prepend("Saved to: ");
  }
  location.hidden = !path;
  document.getElementById("exportNotificationClose").hidden = state === "pending";
  notification.hidden = false;
  const announcement = path ? `${message} Saved to: ${displayPath}` : message;
  document.getElementById("exportStatus").textContent = state === "error" ? "" : announcement;
  document.getElementById("exportErrorStatus").textContent = state === "error" ? announcement : "";
  exportNotificationRemaining = state === "success" ? 8000 : 0;
  resumeExportNotification();
}

// Delegate from the location container because the link is detached while the
// host owns opening the export.
document.getElementById("exportNotificationPath")?.addEventListener("click", async (event) => {
  const link = event.target instanceof Element ? event.target.closest("#exportNotificationLink") : null;
  if (!link) return;
  event.preventDefault();
  const path = link.dataset.path;
  if (!path) return;
  if (
    window.__markdstageNativeShell === true &&
    typeof window.chrome?.webview?.postMessage === "function"
  ) {
    window.chrome.webview.postMessage({ type: "shell:open-file", path });
    return;
  }
  try {
    const response = await fetch("./open-export", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ path }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data?.ok !== true) {
      throw new Error(data?.message || `Could not open the exported file (${response.status}).`);
    }
  } catch (error) {
    showExportNotification("error", error?.message || "Could not open the exported file.");
  }
});

let pptxOptionsPending = false;

async function requestPptxExport() {
  const dialog = document.getElementById("pptxExportDialog");
  if (exportPending || pptxOptionsPending || dialog.open || !pptxExportAvailable) return;
  pptxOptionsPending = true;
  let hasMermaid;
  try {
    const response = await fetch("./deck", { cache: "no-store" });
    if (!response.ok) throw new Error(`Could not load the export deck (${response.status}).`);
    const data = await response.json();
    if (!Array.isArray(data?.slides) || !data.slides.every((slide) => typeof slide === "string")) {
      throw new Error("The export deck is invalid.");
    }
    const slides = [...data.slides];
    if (navMode === "adhoc") slides[Math.max(0, Math.min(navIndex, slides.length - 1))] = lastMarkdown;
    hasMermaid = slides.some((markdown) => {
      const { body } = splitFrontMatter(markdown);
      const content = document.createElement("div");
      content.innerHTML = window.DOMPurify.sanitize(window.marked.parse(stripSpeakerNotes(body)));
      return codeBlocksForLanguage(content, "mermaid").length > 0 || Boolean(content.querySelector(".mermaid"));
    });
  } catch (error) {
    showExportNotification("error", `Could not save PowerPoint. ${error.message}`);
    return;
  } finally {
    pptxOptionsPending = false;
  }
  if (hasMermaid) {
    document.getElementById("pptxExportForm").reset();
    dialog.showModal();
  } else {
    await exportFromCanvas("pptx");
  }
}

function pptxContentFallbackNotice(fallbacks) {
  const content = Array.isArray(fallbacks)
    ? fallbacks.filter((fallback) => fallback?.impact === "content")
    : [];
  if (!content.length) return "";
  const pages = [...new Set(content.map((fallback) => fallback.page).filter(Number.isInteger))]
    .sort((a, b) => a - b);
  const location = pages.length === 1
    ? `slide ${pages[0]}`
    : `slides ${pages.join(", ")}`;
  const types = new Set(content.map((fallback) => fallback.type));
  const labels = {
    mermaid: ["Mermaid diagram", "Mermaid diagrams"],
    architecture: ["architecture diagram", "architecture diagrams"],
    archify: ["architecture diagram", "architecture diagrams"],
    code: ["code block", "code blocks"],
    table: ["table", "tables"],
    html: ["HTML element", "HTML elements"],
  };
  const [type] = types;
  const label = types.size === 1 ? labels[type] : undefined;
  if (label) {
    return content.length === 1
      ? `a ${label[0]} on ${location} is an image (not editable).`
      : `${content.length} ${label[1]} on ${location} are images (not editable).`;
  }
  return content.length === 1
    ? `an image on ${location} is not editable.`
    : `images on ${location} are not editable.`;
}

async function exportFromCanvas(format, { mermaidImageFallback = false } = {}) {
  const isPdf = format === "pdf";
  if (exportPending || pptxOptionsPending || !(isPdf ? pdfExportAvailable : pptxExportAvailable)) return;
  exportPending = true;
  const label = isPdf ? "PDF" : "PowerPoint";
  const pdfButton = document.getElementById("navExport");
  const pptxButton = document.getElementById("navExportPptx");
  const button = isPdf ? pdfButton : pptxButton;
  const idleTitle = button.title;
  pdfButton.disabled = true;
  pptxButton.disabled = true;
  delete button.dataset.state;
  button.title = `Saving ${label}.`;
  showExportNotification("pending", `Saving ${label}...`);
  syncMoreControls();

  try {
    const response = await fetch(isPdf ? "./export" : "./export-pptx", {
      method: "POST",
      headers: {
        Accept: "application/json",
        ...(isPdf ? {} : { "Content-Type": "application/json" }),
      },
      ...(isPdf ? {} : { body: JSON.stringify({ mermaidImageFallback }) }),
      cache: "no-store",
    });
    const data = await response.json();
    if (!response.ok || data?.ok !== true) {
      throw new Error(
        (typeof data?.message === "string" && data.message) ||
        `${label} export failed (${response.status}).`,
      );
    }
    if (typeof data.path !== "string" || !data.path.trim() || !data.path.split(/[\\/]/).pop()) {
      throw new Error(`${label} export returned an invalid save location.`);
    }
    const filename = data.path.split(/[\\/]/).pop();
    const fallback = isPdf ? "" : pptxContentFallbackNotice(data.fallbacks);
    const message = fallback
      ? `${label} saved: ${filename} — ${fallback}`
      : `${label} saved: ${filename}.`;
    showExportNotification("success", message, data.path, { openable: data.openedByHost !== true });
  } catch (error) {
    const message = `Could not save ${label}. ${error?.message || "Export failed."}`;
    console.error(`${label} export failed`, error);
    showExportNotification("error", message);
  } finally {
    exportPending = false;
    pdfButton.disabled = false;
    pptxButton.disabled = false;
    delete button.dataset.state;
    button.title = idleTitle;
    syncMoreControls();
  }
}

function setFixedPreviewMode(enabled, { rerender = true } = {}) {
  fixedPreviewMode = presenterMode || Boolean(enabled);
  document.body.classList.toggle("fixed-preview-mode", fixedPreviewMode);
  document.body.classList.toggle("responsive-preview-mode", !fixedPreviewMode);
  const button = document.getElementById("navFixedPreview");
  if (button) {
    button.setAttribute("aria-pressed", fixedPreviewMode ? "true" : "false");
    button.dataset.state = fixedPreviewMode ? "active" : "";
    button.title = fixedPreviewMode
      ? "Switch to responsive editing layout (not output-equivalent)"
      : "Preview PDF layout at 16:9";
    button.querySelector(".nav-more-label").textContent =
      fixedPreviewMode ? "Output preview" : "Responsive editing";
  }
  syncMoreControls();
  if (!fixedPreviewMode) {
    disposeScrollView();
    outputViewport?.dispose();
    outputViewport = null;
    document.getElementById("stage").classList.remove("slide-viewport");
    document.body.classList.remove("fixed-preview-overflow");
  }
  surfaceDiagnostic = null;
  if (rerender && currentVersion >= 0) renderSlide(lastMarkdown);
  updateFixedPreviewWarning();
}

function toggleFixedPreviewMode() {
  setFixedPreviewMode(!fixedPreviewMode);
}

function slideViewportState(markdown, index, interactive, revealStep = 0, revealTotal = 0) {
  return {
    markdown, index, total: navTotal, theme: deckTheme, themeLocked: deckThemeLocked,
    revealStep, revealTotal,
    revealEnabled: presenterMode || presenterViewOpen,
    customThemeCss, customThemeMeta, navigationEnabled: interactive, externalLinkAvailable,
  };
}

function wireExternalSlideLinks() {
  document.addEventListener("click", async (event) => {
    if (!externalLinkAvailable || event.defaultPrevented || event.button !== 0 ||
        event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const anchor = event.target instanceof Element ? event.target.closest(".deck a[href]") : null;
    if (!anchor) return;
    let target;
    try {
      target = new URL(anchor.href, window.location.href);
    } catch {
      return;
    }
    if (!["http:", "https:"].includes(target.protocol) ||
        target.origin === window.location.origin) return;
    event.preventDefault();
    try {
      const response = await fetch("./open-external", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: target.href }),
      });
      const result = await response.json();
      if (!response.ok || result.ok !== true) {
        throw new Error(result.message || `Could not open the link (${response.status}).`);
      }
    } catch (error) {
      const message = error?.message || "Could not open the link.";
      if (surfaceMode) {
        window.frameElement?.dispatchEvent(new CustomEvent("slide-error", { detail: message }));
      } else {
        showExportNotification("error", message);
      }
    }
  }, true);
}

function mountSlideViewport(host, id, title, interactive) {
  return createSlideViewport(host, {
    id, title,
    onNavigate: (payload) => { if (interactive) navigate(payload); },
    onPointer: () => { if (interactive) setMoreControlsOpen(false); },
    onError: (message) => showExportNotification("error", message),
    onKey: (detail) => {
      if (!interactive) return;
      const event = new KeyboardEvent("keydown", { ...detail, bubbles: true, cancelable: true });
      document.dispatchEvent(event);
      detail.handled = event.defaultPrevented;
    },
    onLayout: (diagnostic) => {
      if (id === "presenterNext") return;
      surfaceDiagnostic = diagnostic;
      document.body.classList.remove("mermaid-loading");
      updateArchitectureEditButton();
      updateFixedPreviewWarning();
    },
  });
}

function scrollViewActive() {
  return !documentDeck && !surfaceMode && !presenterMode && !previewMode && viewMode === "scroll" &&
    fixedPreviewMode && !presenterViewOpen && !presenterViewRequested &&
    navMode === "deck" && deckSlides.length > 0 && deckSlides.length === navTotal;
}

function mountScrollViewport(host, index, hooks) {
  return createSlideViewport(host, {
    id: `${hooks.scan ? "scrollScan" : "scrollFrame"}${index}`,
    title: `Slide ${index + 1}`,
    onNavigate: () => {},
    onPointer: () => setMoreControlsOpen(false),
    onError: hooks.onError,
    onRenderError: hooks.onError,
    onKey: hooks.scan ? undefined : (detail) => {
      const event = new KeyboardEvent("keydown", { ...detail, bubbles: true, cancelable: true });
      document.dispatchEvent(event);
      detail.handled = event.defaultPrevented;
    },
    onLayout: hooks.scan ? hooks.onLayout : (diagnostic) => {
      hooks.onLayout?.(diagnostic);
      updateArchitectureEditButton();
    },
  });
}

function scrollFrameState(index) {
  return {
    ...slideViewportState(deckSlides[index] ?? "", index, navigationEnabled),
    pointerNavigation: false,
  };
}

function updateScrollView() {
  const stage = document.getElementById("stage");
  document.body.classList.remove("mermaid-loading");
  if (outputViewport) {
    outputViewport.dispose();
    outputViewport = null;
  }
  if (!scrollView) {
    stage.replaceChildren();
    stage.classList.remove("slide-viewport");
    stage.classList.add("scroll-stage");
    scrollView = createScrollView(stage, {
      createViewport: mountScrollViewport,
      onCurrentChange: (index) => {
        navigate({ index });
        updateArchitectureEditButton();
      },
      onIssuesChange: (issues) => {
        scrollIssues = issues;
        updateIssueChip();
      },
    });
  }
  surfaceDiagnostic = null;
  scrollView.update({
    slides: deckSlides,
    titles: deckTitles,
    index: navIndex,
    state: scrollFrameState,
  });
  updateArchitectureEditButton();
}

function disposeScrollView() {
  if (!scrollView) return;
  scrollView.dispose();
  scrollView = null;
  scrollIssues = new Map();
  const stage = document.getElementById("stage");
  stage.classList.remove("scroll-stage");
  closeIssuesPanel();
  updateIssueChip();
}

function updateViewModeButton() {
  const button = document.getElementById("navViewMode");
  if (!button) return;
  const scroll = viewMode === "scroll";
  button.hidden = documentDeck || presenterMode || previewMode;
  button.setAttribute("aria-pressed", scroll ? "true" : "false");
  button.title = scroll
    ? "All slides in one scrolling column. Switch to one slide at a time"
    : "One slide at a time. Switch to a scrolling column of all slides";
  button.setAttribute("aria-label", button.title);
  const label = button.querySelector(".nav-more-label");
  if (label) label.textContent = "Scroll view";
  const hasError = scrollViewActive() && issueIndexes(scrollIssues).some(
    (index) => issueSeverity(scrollIssues.get(index)) === "error",
  );
  button.dataset.state = hasError ? "error" : scroll ? "active" : "";
  syncMoreControls();
}

async function requestViewMode(mode) {
  try {
    await fetch("./view-mode", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode }),
    });
  } catch (_) {
    /* Hosts without /view-mode keep the choice locally. */
  }
}

function setViewMode(mode, { persist = true } = {}) {
  const next = parseViewMode(mode) ?? DEFAULT_VIEW_MODE;
  const changed = next !== viewMode;
  viewMode = next;
  updateViewModeButton();
  if (!changed) return;
  if (!surfaceMode && !presenterMode && currentVersion >= 0) {
    renderSlide(lastMarkdown);
    updateNav();
  }
  if (persist) requestViewMode(next);
}

function toggleViewMode() {
  setViewMode(viewMode === "scroll" ? "slide" : "scroll");
}

function currentIssueIndexes() {
  return scrollViewActive() && scrollView ? issueIndexes(scrollIssues) : [];
}

function updateIssueChip() {
  const chip = document.getElementById("navIssues");
  if (!chip) return;
  const indexes = currentIssueIndexes();
  chip.hidden = indexes.length === 0;
  const hasError = indexes.some((index) => issueSeverity(scrollIssues.get(index)) === "error");
  chip.dataset.state = indexes.length ? (hasError ? "error" : "warning") : "";
  const noun = indexes.length === 1 ? "slide has" : "slides have";
  const text = `${indexes.length} ${noun} issues`;
  chip.textContent = `\u26A0 ${indexes.length}`;
  chip.title = `${text} (] next, [ previous)`;
  chip.setAttribute("aria-label", text);
  const status = document.getElementById("issuesStatus");
  if (status && status.dataset.count !== String(indexes.length)) {
    status.dataset.count = String(indexes.length);
    status.textContent = indexes.length ? text : "";
  }
  if (!indexes.length) closeIssuesPanel();
  else if (issuesPanelOpen) renderIssuesPanel();
  highlightOverview();
  updateViewModeButton();
}

function renderIssuesPanel() {
  const list = document.getElementById("issuesList");
  if (!list) return;
  list.replaceChildren();
  for (const index of currentIssueIndexes()) {
    const record = scrollIssues.get(index);
    const li = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "issues-item";
    button.dataset.severity = issueSeverity(record);
    const heading = document.createElement("strong");
    heading.textContent = `${index + 1}. ${deckTitles[index] || "Slide"}`;
    const detail = document.createElement("span");
    detail.textContent = describeIssue(record);
    button.append(heading, detail);
    button.addEventListener("click", () => {
      navigate({ index });
      scrollView?.scrollToIndex(index, { smooth: true });
      closeIssuesPanel();
    });
    li.appendChild(button);
    list.appendChild(li);
  }
}

function openIssuesPanel() {
  if (!currentIssueIndexes().length) return;
  issuesPanelOpen = true;
  renderIssuesPanel();
  const panel = document.getElementById("issuesPanel");
  if (panel) panel.hidden = false;
  document.getElementById("navIssues")?.setAttribute("aria-expanded", "true");
  document.querySelector("#issuesList .issues-item")?.focus();
}

function closeIssuesPanel({ restoreFocus = false } = {}) {
  issuesPanelOpen = false;
  const panel = document.getElementById("issuesPanel");
  if (panel) panel.hidden = true;
  const chip = document.getElementById("navIssues");
  chip?.setAttribute("aria-expanded", "false");
  if (restoreFocus) chip?.focus();
}

function toggleIssuesPanel() {
  if (issuesPanelOpen) closeIssuesPanel({ restoreFocus: true });
  else openIssuesPanel();
}

function goToAdjacentIssue(direction) {
  const target = adjacentIssueIndex(currentIssueIndexes(), navIndex, direction);
  if (target < 0) return false;
  navigate({ index: target });
  scrollView?.scrollToIndex(target, { smooth: true });
  return true;
}

function updateSlideViewports() {
  const stage = document.getElementById("stage");
  document.body.classList.add("mermaid-loading");
  if (presenterViewOpen) {
    stage.replaceChildren();
    currentViewport ??= mountSlideViewport(
      document.getElementById("presenterCurrentViewport"), "presenterCurrent", "Current slide", true,
    );
    currentViewport.setState(slideViewportState(lastMarkdown, navIndex, true, navRevealStep, navRevealTotal));
    const hasReveal = navRevealStep < navRevealTotal;
    const hasNext = hasReveal || navMode !== "deck" || navIndex < navTotal - 1;
    if (hasNext) {
      const index = hasReveal ? navIndex : Math.min(navIndex + 1, navTotal - 1);
      const markdown = hasReveal ? lastMarkdown : deckSlides[index] || "";
      const label = document.getElementById("presenterNextLabel");
      if (label) label.textContent = hasReveal ? "Next reveal" : "Next slide";
      nextViewport ??= mountSlideViewport(
        document.getElementById("presenterNextViewport"), "presenterNext", hasReveal ? "Next reveal" : "Next slide", false,
      );
      nextViewport.setState(slideViewportState(
        markdown, index, false, hasReveal ? navRevealStep + 1 : 0,
        hasReveal ? navRevealTotal : 0,
      ));
    }
  } else {
    if (!outputViewport) {
      stage.replaceChildren();
      stage.classList.add("slide-viewport");
      outputViewport = mountSlideViewport(stage, "outputFrame", "Slide", navigationEnabled);
    }
    outputViewport.setState(slideViewportState(lastMarkdown, navIndex, navigationEnabled, navRevealStep, navRevealTotal));
  }
}

function initSlideSurface() {
  surfaceMode = true;
  presenterMode = true;
  document.body.classList.add("surface-mode", "fixed-output-mode", "presenter-mode", "preview-mode");
  let previousState = "";
  window.__markdstageSurface = {
    render(state) {
      const key = JSON.stringify(state);
      if (key === previousState) {
        refreshLayout();
        return;
      }
      previousState = key;
      deckTheme = state.theme;
      deckThemeLocked = state.themeLocked;
      applyCustomThemeCss(state.customThemeCss);
      customThemeMeta = state.customThemeMeta;
      navIndex = state.index;
      navTotal = state.total;
      navRevealStep = Number(state.revealStep) || 0;
      navRevealTotal = Number(state.revealTotal) || 0;
      surfaceRevealEnabled = state.revealEnabled === true;
      navigationEnabled = state.navigationEnabled;
      pointerNavigationEnabled = state.pointerNavigation !== false;
      externalLinkAvailable = state.externalLinkAvailable === true;
      renderSlide(state.markdown);
    },
  };
  wirePointerNavigation();
  wireExternalSlideLinks();
  document.addEventListener("pointerdown", () => {
    window.frameElement?.dispatchEvent(new CustomEvent("slide-pointer"));
  });
  document.addEventListener("keydown", (event) => {
    if (!navigationEnabled || event.defaultPrevented) return;
    const target = event.target;
    if (target?.closest("input, textarea, select, [contenteditable], button, a")) return;
    const detail = {
      key: event.key, code: event.code, repeat: event.repeat,
      ctrlKey: event.ctrlKey, altKey: event.altKey, metaKey: event.metaKey, shiftKey: event.shiftKey,
    };
    window.frameElement?.dispatchEvent(new CustomEvent("slide-key", { detail }));
    if (detail.handled) event.preventDefault();
  });
  window.addEventListener("resize", scheduleLayoutRefresh);
  document.fonts?.addEventListener("loadingdone", scheduleLayoutRefresh);
}

function updateNav() {
  const nav = document.getElementById("nav");
  if (!nav) return;
  // Outside presenter view, show only the load button when the host supports
  // Markdown import before any slide has been loaded.
  const empty = navTotal <= 0;
  nav.hidden = previewMode || (empty && (presenterMode || !markdownImportAvailable));
  nav.classList.toggle("nav-empty", empty);
  const counter = document.getElementById("navCounter");
  if (counter) {
    counter.textContent =
      navMode === "adhoc" ? "—" : navTotal ? `${navIndex + 1} / ${navTotal}` : "";
  }
  const stepCounter = document.getElementById("navStepCounter");
  if (stepCounter) {
    stepCounter.textContent = navRevealTotal ? `Build ${navRevealStep} / ${navRevealTotal}` : "";
  }
  const prev = document.getElementById("navPrev");
  const next = document.getElementById("navNext");
  // In ad-hoc mode the buttons stay enabled so the user can resume the deck.
  if (prev) prev.disabled = navMode === "deck" && navIndex <= 0 && navRevealStep <= 0;
  if (next) next.disabled = navMode === "deck" && navIndex >= navTotal - 1 && navRevealStep >= navRevealTotal;
  if (prev) prev.setAttribute("aria-label", navRevealStep ? "Rewind reveal" : "Previous slide");
  if (next) next.setAttribute("aria-label", navRevealStep < navRevealTotal ? "Reveal next step" : "Next slide");
  if (prev) prev.title = navRevealStep ? "Rewind reveal (←)" : "Previous (←)";
  if (next) next.title = navRevealStep < navRevealTotal ? "Reveal next step (→)" : "Next (→)";
  highlightOverview();
  updateViewModeButton();
  updatePresenterView();
  syncMoreControls();
}

function openPresenterView() {
  if (documentDeck || presenterMode || !presenterViewAvailable || navTotal <= 0) return;
  presenterViewOpen = true;
  document.body.classList.add("presenter-view-mode");
  const view = document.getElementById("presenterView");
  if (view) view.hidden = false;
  outputViewport?.dispose();
  outputViewport = null;
  renderSlide(lastMarkdown);
  updatePresenterView();
}

function closePresenterView() {
  presenterViewOpen = false;
  document.body.classList.remove("presenter-view-mode");
  const view = document.getElementById("presenterView");
  if (view) view.hidden = true;
  currentViewport?.dispose();
  nextViewport?.dispose();
  currentViewport = null;
  nextViewport = null;
  renderSlide(lastMarkdown);
  document.getElementById("navMore")?.focus();
}

function updatePresenterView() {
  if (!presenterViewOpen) return;
  const counter = document.getElementById("presenterCounter");
  if (counter) counter.textContent = navTotal ? `${navIndex + 1} / ${navTotal}` : "";
  const stepCounter = document.getElementById("presenterStepCounter");
  if (stepCounter) stepCounter.textContent = navRevealTotal ? `Build ${navRevealStep} / ${navRevealTotal}` : "";
  const prev = document.getElementById("presenterPrevButton");
  const next = document.getElementById("presenterNextButton");
  if (prev) prev.disabled = navMode === "deck" && navIndex <= 0 && navRevealStep <= 0;
  if (next) next.disabled = navMode === "deck" && navIndex >= navTotal - 1 && navRevealStep >= navRevealTotal;
  const hasNext = navRevealStep < navRevealTotal || navMode !== "deck" || navIndex < navTotal - 1;
  const nextFrame = document.getElementById("presenterNextViewport");
  const nextEmpty = document.getElementById("presenterNextEmpty");
  const nextLabel = document.getElementById("presenterNextLabel");
  if (nextLabel) nextLabel.textContent = navRevealStep < navRevealTotal ? "Next reveal" : "Next slide";
  if (nextFrame) nextFrame.hidden = !hasNext;
  if (nextEmpty) nextEmpty.hidden = hasNext;
  const currentMarkdown =
    navMode === "deck" ? deckSlides[navIndex] ?? lastMarkdown : lastMarkdown;
  renderPresenterNotes(currentMarkdown);
}

function renderPresenterNotes(markdown) {
  const target = document.getElementById("presenterNotes");
  const empty = document.getElementById("presenterNotesEmpty");
  if (!target || !empty) return;

  const { body } = splitFrontMatter(typeof markdown === "string" ? markdown : "");
  const notes = extractSpeakerNotes(body);
  target.replaceChildren();
  empty.hidden = Boolean(notes);
  target.hidden = !notes;
  if (!notes) return;

  target.innerHTML = window.DOMPurify.sanitize(window.marked.parse(notes));
  target.querySelectorAll('img[src^="/assets/"]').forEach((image) => {
    image.setAttribute("src", localAssetUrl(image.getAttribute("src")));
  });
  applyEmojiShortcodes(target);
  applySyntaxHighlighting(target);
}

// --- overview --------------------------------------------------------------
function buildOverview() {
  const list = document.getElementById("overviewList");
  if (!list) return;
  list.replaceChildren();
  let insideSection = false;
  deckTitles.forEach((title, i) => {
    const layout = deckLayouts[i] || "";
    if (layout === "title" || layout === "backcover") insideSection = false;
    const sectionChild =
      insideSection && layout !== "title" && layout !== "section" && layout !== "backcover";

    const li = document.createElement("li");
    li.className = "overview-item";
    if (layout === "title" || layout === "section") {
      li.classList.add(`overview-item-${layout}`);
    }
    if (sectionChild) li.classList.add("overview-item-section-child");
    li.dataset.index = String(i);
    if (layout) li.dataset.layout = layout;

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "overview-link";
    btn.setAttribute(
      "aria-label",
      `${i + 1} ${title}${layout === "title" || layout === "section" ? `, ${layout} slide` : ""}`,
    );

    const num = document.createElement("span");
    num.className = "overview-num";
    num.textContent = String(i + 1);
    const label = document.createElement("span");
    label.className = "overview-label";
    label.textContent = title;

    btn.appendChild(num);
    if (layout === "title" || layout === "section") {
      const kind = document.createElement("span");
      kind.className = "overview-kind";
      kind.textContent = layout === "title" ? "Title" : "Section";
      kind.setAttribute("aria-hidden", "true");
      btn.appendChild(kind);
    }
    btn.appendChild(label);
    btn.addEventListener("click", () => goToIndex(i));
    li.appendChild(btn);
    list.appendChild(li);

    if (layout === "section") insideSection = true;
  });
  highlightOverview();
}

function highlightOverview() {
  const list = document.getElementById("overviewList");
  if (!list) return;
  const issueIdx = new Set(currentIssueIndexes());
  list.querySelectorAll(".overview-item").forEach((li) => {
    const isCurrent = navMode === "deck" && Number(li.dataset.index) === navIndex;
    li.classList.toggle("current", isCurrent);
    li.classList.toggle("has-issue", issueIdx.has(Number(li.dataset.index)));
  });
}

function openOverview() {
  if (!deckTitles.length) return;
  overviewOpen = true;
  const el = document.getElementById("overview");
  if (el) el.hidden = false;
  highlightOverview();
  const current = document.querySelector(".overview-item.current .overview-link");
  if (current) current.focus();
}

function closeOverview() {
  overviewOpen = false;
  const el = document.getElementById("overview");
  if (el) el.hidden = true;
}

function toggleOverview() {
  if (overviewOpen) closeOverview();
  else openOverview();
}

// --- markdown import -------------------------------------------------------
// Ask the extension to list workspace Markdown, then split and display the selected
// file in the extension. This lets users present their own Markdown without the agent.
function setImportMessage(text, state = "") {
  const el = document.getElementById("importMessage");
  if (!el) return;
  el.textContent = text;
  if (state) el.dataset.state = state;
  else delete el.dataset.state;
}

function renderImportList() {
  const list = document.getElementById("importList");
  if (!list) return;
  const filterEl = document.getElementById("importFilter");
  const needle = (filterEl?.value || "").trim().toLowerCase();
  const matches = needle
    ? importFiles.filter((path) => path.toLowerCase().includes(needle))
    : importFiles.slice();
  list.replaceChildren();
  for (const path of matches) {
    const li = document.createElement("li");
    li.className = "overview-item";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "overview-link import-file";
    btn.title = path;
    btn.setAttribute("aria-label", path);
    const { filename, parentPath } = splitImportPath(path);
    const filenameLabel = document.createElement("span");
    filenameLabel.className = "import-filename";
    filenameLabel.textContent = filename;
    btn.appendChild(filenameLabel);
    if (parentPath) {
      const parentLabel = document.createElement("span");
      parentLabel.className = "import-parent";
      parentLabel.textContent = parentPath;
      btn.appendChild(parentLabel);
    }
    btn.addEventListener("click", () => importMarkdown(path));
    li.appendChild(btn);
    list.appendChild(li);
  }
  if (!matches.length && importFiles.length) {
    setImportMessage("No matching files.");
  }
}

async function loadImportFiles() {
  setImportMessage("Searching for Markdown files.");
  try {
    const res = await fetch("./markdown-files", { cache: "no-store" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !Array.isArray(data.files)) {
      throw new Error(data.error || `Could not retrieve the list (${res.status}).`);
    }
    importFiles = data.files;
    if (!importFiles.length) {
      setImportMessage("No Markdown files were found in the workspace.");
    } else if (data.truncated) {
      setImportMessage(`Showing only the first ${importFiles.length} files because there are too many results.`);
    } else {
      setImportMessage("");
    }
    renderImportList();
  } catch (error) {
    console.error("Markdown file listing failed", error);
    importFiles = [];
    renderImportList();
    setImportMessage(error?.message || "Could not retrieve the list.", "error");
  }
}

async function importMarkdown(path) {
  if (importPending) return;
  importPending = true;
  setImportMessage(`Loading ${path}.`);
  try {
    const selectedMode =
      document.querySelector('input[name="importMode"]:checked')?.value === "live"
        ? "live"
        : "snapshot";
    const res = await fetch("./import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path, sourceMode: selectedMode }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      throw new Error(data.error || `Could not load the file (${res.status}).`);
    }
    closeImportPicker();
    await fetchState();
  } catch (error) {
    console.error("Markdown import failed", error);
    setImportMessage(error?.message || "Could not load the file.", "error");
  } finally {
    importPending = false;
  }
}

function openImportPicker() {
  if (presenterMode || !markdownImportAvailable) return;
  importOpen = true;
  const el = document.getElementById("importPicker");
  if (el) el.hidden = false;
  const filter = document.getElementById("importFilter");
  const snapshotMode = document.getElementById("importModeSnapshot");
  if (snapshotMode) snapshotMode.checked = true;
  if (filter) {
    filter.value = "";
    filter.focus();
  }
  loadImportFiles();
}

function closeImportPicker() {
  importOpen = false;
  const el = document.getElementById("importPicker");
  if (el) el.hidden = true;
}

function toggleImportPicker() {
  if (importOpen) closeImportPicker();
  else openImportPicker();
}

function isSlideWhitespaceTarget(target) {
  if (!(target instanceof Element)) return false;
  const deck = target.closest(".deck");
  if (!deck || !document.getElementById("stage")?.contains(deck)) return false;
  if (
    target.closest(
      "#nav, #overview, button, a, input, textarea, select, video, iframe, " +
        ".deck > header > *, .deck > footer > *, " +
        ".deck > .theme-cover-logo, " +
        ".deck > .theme-backcover-logo, .deck > .theme-backcover-copyright, " +
        ".body > *",
    )
  ) {
    return false;
  }
  return true;
}

// --- input wiring ----------------------------------------------------------
function pointerPagingAllowed() {
  if (documentDeck) return false;
  return surfaceMode ? pointerNavigationEnabled : !scrollViewActive();
}

function wirePointerNavigation() {
  document.addEventListener("click", (e) => {
    if (
      !pointerPagingAllowed() ||
      e.defaultPrevented ||
      e.button !== 0 ||
      e.ctrlKey ||
      e.metaKey ||
      e.altKey ||
      e.shiftKey ||
      !isSlideWhitespaceTarget(e.target)
    ) {
      return;
    }
    goNext();
  });

  document.addEventListener("contextmenu", (e) => {
    if (
      !pointerPagingAllowed() ||
      e.defaultPrevented ||
      e.ctrlKey ||
      e.metaKey ||
      e.altKey ||
      e.shiftKey ||
      !isSlideWhitespaceTarget(e.target)
    ) {
      return;
    }
    e.preventDefault();
    goPrev();
  });
}

function handleSlideNavigationKey(e) {
  const target = e.target;
  if (
    target &&
    (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
  ) {
    return false;
  }
  // A document is one scrolling page: leave paging keys to native scrolling.
  if (documentDeck) return false;

  const onButton = !!(
    target &&
    (target.tagName === "BUTTON" || target.getAttribute?.("role") === "button")
  );
  switch (e.key) {
    case " ":
    case "Spacebar":
      if (onButton) return false;
      goNext();
      break;
    case "ArrowRight":
    case "PageDown":
      goNext();
      break;
    case "ArrowLeft":
    case "PageUp":
      goPrev();
      break;
    case "ArrowDown":
      if (!scrollViewActive()) return false;
      goNext();
      break;
    case "ArrowUp":
      if (!scrollViewActive()) return false;
      goPrev();
      break;
    case "Home":
      navigate({ index: 0 });
      break;
    case "End":
      if (navTotal > 0) navigate({ index: navTotal - 1 });
      break;
    default:
      return false;
  }
  e.preventDefault();
  return true;
}

function wirePreviewKeyboardNavigation() {
  document.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    handleSlideNavigationKey(e);
  });
}

function wireControls() {
  const bind = (id, fn, { closeMore = false } = {}) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener("click", () => {
      if (closeMore) setMoreControlsOpen(false);
      fn();
      // Drop focus so a follow-up Space/Enter doesn't re-trigger the button on
      // top of the global keyboard handler.
      el.blur();
    });
  };
  bind("navPrev", goPrev);
  bind("navNext", goNext);
  bind("navList", toggleOverview);
  bind("navMore", toggleMoreControls);
  bind("navEdit", toggleArchitectureEditMode, { closeMore: true });
  bind("navPresent", openPresenterWindow, { closeMore: true });
  bind("navPresenterView", openPresenterView, { closeMore: true });
  bind("navFixedPreview", toggleFixedPreviewMode, { closeMore: true });
  bind("navViewMode", toggleViewMode, { closeMore: true });
  bind("navIssues", toggleIssuesPanel);
  bind("issuesClose", () => closeIssuesPanel({ restoreFocus: true }));
  bind("navExport", () => exportFromCanvas("pdf"), { closeMore: true });
  bind("navExportPptx", requestPptxExport, { closeMore: true });
  bind("navImport", toggleImportPicker, { closeMore: true });
  bind("navSourceMode", toggleSourceMode, { closeMore: true });
  bind("overviewClose", closeOverview);
  bind("importClose", closeImportPicker);
  bind("architecturePickerClose", () => closeArchitecturePicker({ restoreFocus: true }));
  bind("presenterPrevButton", goPrev);
  bind("presenterNextButton", goNext);
  bind("presenterListButton", openOverview);
  bind("presenterToggleButton", togglePresenterWindow);
  bind("presenterReturnButton", closePresenterView);

  const pptxDialog = document.getElementById("pptxExportDialog");
  pptxDialog.addEventListener("keydown", (event) => {
    if (event.key !== "Tab") return;
    const controls = [...pptxDialog.querySelectorAll("input:checked, button:not(:disabled)")];
    const first = controls[0];
    const last = controls.at(-1);
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });
  document.getElementById("pptxExportCancel").addEventListener("click", () => pptxDialog.close());
  pptxDialog.addEventListener("close", () => document.getElementById("navMore").focus());
  document.getElementById("pptxExportForm").addEventListener("submit", (event) => {
    event.preventDefault();
    const mermaidImageFallback = new FormData(event.currentTarget).get("mermaidOutput") === "images";
    pptxDialog.close();
    exportFromCanvas("pptx", { mermaidImageFallback });
  });

  const exportNotification = document.getElementById("exportNotification");
  document.getElementById("exportNotificationClose").addEventListener("click", dismissExportNotification);
  exportNotification.addEventListener("pointerenter", pauseExportNotification);
  exportNotification.addEventListener("pointerleave", resumeExportNotification);
  exportNotification.addEventListener("focusin", pauseExportNotification);
  exportNotification.addEventListener("focusout", () => queueMicrotask(resumeExportNotification));

  const importFilter = document.getElementById("importFilter");
  if (importFilter) {
    importFilter.addEventListener("input", renderImportList);
  }
  const importPicker = document.getElementById("importPicker");
  if (importPicker) {
    importPicker.addEventListener("click", (e) => {
      if (e.target === importPicker) closeImportPicker();
    });
  }

  const overview = document.getElementById("overview");
  if (overview) {
    // Click on the dimmed backdrop (outside the panel) closes the overview.
    overview.addEventListener("click", (e) => {
      if (e.target === overview) closeOverview();
    });
  }

  const architecturePicker = document.getElementById("architecturePicker");
  if (architecturePicker) {
    architecturePicker.addEventListener("click", (e) => {
      if (e.target === architecturePicker) closeArchitecturePicker({ restoreFocus: true });
    });
  }

  document.addEventListener("pointerdown", (e) => {
    if (!moreControlsOpen) return;
    const tools = document.getElementById("navTools");
    const panel = document.getElementById("navMorePanel");
    if (tools?.contains(e.target) || panel?.contains(e.target)) return;
    setMoreControlsOpen(false);
  });

  wirePointerNavigation();

  // The iframe must be focused to receive key events; grab focus up front and
  // whenever the user interacts with it.
  const grabFocus = () => {
    try {
      window.focus();
    } catch (_) {}
  };
  grabFocus();
  window.addEventListener("pointerdown", grabFocus);

  document.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    if (pptxDialog.open) return;
    const t = e.target;
    // Keep Esc active while an input has focus; otherwise filtering in the import
    // dialog could leave the user unable to close it.
    if (e.key === "Escape" && importOpen) {
      closeImportPicker();
      e.preventDefault();
      return;
    }
    if (e.key === "Escape" && architecturePickerOpen) {
      closeArchitecturePicker({ restoreFocus: true });
      e.preventDefault();
      return;
    }
    if (architecturePickerOpen) {
      handleArchitecturePickerKey(e);
      return;
    }
    if (e.key === "Escape" && issuesPanelOpen) {
      closeIssuesPanel({ restoreFocus: true });
      e.preventDefault();
      return;
    }
    if (e.key === "Escape" && moreControlsOpen) {
      setMoreControlsOpen(false, { restoreFocus: true });
      e.preventDefault();
      return;
    }
    if (handleSlideNavigationKey(e)) return;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
    switch (e.key) {
      case "o":
      case "O":
        setMoreControlsOpen(false);
        toggleOverview();
        e.preventDefault();
        break;
      case "i":
      case "I":
        setMoreControlsOpen(false);
        toggleImportPicker();
        e.preventDefault();
        break;
      case "]":
      case "[":
        if (goToAdjacentIssue(e.key === "]" ? 1 : -1)) e.preventDefault();
        break;
      case "Escape":
        if (importOpen) {
          closeImportPicker();
          e.preventDefault();
        } else if (architecturePickerOpen) {
          closeArchitecturePicker({ restoreFocus: true });
          e.preventDefault();
        } else if (overviewOpen) {
          closeOverview();
          e.preventDefault();
        } else if (presenterViewOpen) {
          closePresenterView();
          e.preventDefault();
        }
        break;
      default:
        break;
    }
  });
}

function connectEvents() {
  try {
    const es = new EventSource("./events");
    es.onmessage = () =>
      fetchState().catch((error) => console.error("MarkdStage state refresh failed", error));
    // On error EventSource auto-reconnects; the safety poll covers the gap.
  } catch (_) {
    // EventSource unavailable; the safety poll keeps us in sync.
  }
}

function init() {
  try {
    window.marked.setOptions({ gfm: true, breaks: false });
  } catch (_) {}
  try {
    window.mermaid.initialize({ startOnLoad: false, theme: "neutral", securityLevel: "strict" });
  } catch (_) {}

  const params = new URLSearchParams(window.location.search);
  if (params.get("surface") === "1") {
    initSlideSurface();
    return;
  }
  presenterViewRequested = params.get("presenter") === "1";
  if (params.get("pptx") === "1") {
    initPptx(params).catch(reportPptxBootstrapFailure);
    return;
  }
  if (params.get("capture") === "1") {
    initCapture(params).catch(reportCaptureBootstrapFailure);
    return;
  }
  if (params.get("print") === "1") {
    // Print mode renders one immutable output snapshot and never reaches editing,
    // SSE, or polling branches. The output runtime waits for its ready report
    // before asking Chromium to create the PDF.
    initPrint(params).catch(reportPrintBootstrapFailure);
    return;
  }
  wireExternalSlideLinks();
  architectureDetailedEditTargetOverride =
    params.get("architectureEditorTarget") === "same" ? "same" : "";
  viewModeOverride = parseViewMode(params.get("view"));
  if (viewModeOverride) viewMode = viewModeOverride;
  updateViewModeButton();
  if (params.get("preview") === "1") {
    previewMode = true;
    presenterMode = true;
    previewOffset = Math.max(-1, Math.min(1, Number(params.get("offset")) || 0));
    previewBuildNext = params.get("build") === "next";
    navigationEnabled = params.get("navigate") === "1" && previewOffset === 0;
    document.body.classList.add("presenter-mode", "preview-mode");
  } else if (params.get("present") === "1") {
    presenterMode = true;
    document.body.classList.add("presenter-mode");
  } else if (params.get("architectureEdit") === "1") {
    // Local verification path, mutually exclusive with presenter via else-if.
    // Updating only client state would let the next /state poll overwrite it with
    // the server's false value, disabling editing and causing /edit to return 409.
    // Notify the server first so its state remains authoritative. The enabled state
    // then returns through /state.
    requestArchitectureEditMode(true);
  }

  // Only the explicitly requested editing layout is responsive. Audience and
  // Desktop previews use the same isolated surface as Canvas and CLI previews.
  if (presenterMode || params.get("responsive") !== "1") {
    setFixedPreviewMode(true);
  } else {
    setFixedPreviewMode(false);
  }

  updateArchitectureEditButton();
  if (!previewMode) wireControls();
  else if (navigationEnabled) {
    wirePointerNavigation();
    wirePreviewKeyboardNavigation();
  }
  window.addEventListener("resize", () => {
    scheduleLayoutRefresh();
  });
  if (document.fonts?.ready) {
    document.fonts.ready.then(scheduleLayoutRefresh).catch(() => {});
  }

  fetchState()
    .catch((error) => console.error("Initial MarkdStage state load failed", error))
    .finally(() => {
      connectEvents();
      setInterval(
        () =>
          fetchState().catch((error) =>
            console.error("MarkdStage state poll failed", error),
          ),
        2000,
      );
    });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}
