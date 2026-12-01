# 0012: A4 document mode is an explicit, flow-rendered document kind

- Status: Accepted
- Date: 2026-07-08
- Supersedes: none
- Superseded by: none

## Context

MarkdStage models every Markdown file as a 16:9 deck. A line of `---` splits
slides, each fragment renders into a fixed 1280×720 box that clips overflow, and
PDF, PNG, PPTX, inspection, and presentation all assume that geometry. Authors
also want to read and share ordinary prose (specifications, reports, handouts)
with the same themes, code highlighting, Mermaid, Architecture DSL, Archify, and
Adaptive Cards, and to print them on A4 paper.

Two constraints shape the decision:

- Existing decks, their outputs, and the byte-level PowerPoint goldens must not
  change. Inferring "document-ness" from content would silently change how
  existing files that contain thematic breaks are split.
- All supported surfaces (Canvas, npm CLI, packaged CLI, Desktop) share the
  renderer, the parser, and the output runtime. A new kind must behave the same
  on every surface or be rejected explicitly, never produce degraded output.

Chromium's print layout already paginates flowing content according to CSS
`@page`, `break-*`, orphans, and widows rules; every PDF path drives Chromium
through the shared output runtime.

## Decision

- A file is a **document** only when its leading front matter contains
  `format: document`. Any other value or no value means a slide deck. Content is
  never inspected to choose the kind.
- A document is one continuous Markdown flow. The parser keeps the whole body as
  a single fragment: `---` is a thematic break, setext headings keep their normal
  meaning, and only the leading front matter is metadata. Slide-only automation
  (slide splitting, automatic page numbers, automatic back cover, reveals) does
  not apply.
- Documents reuse the shared Markdown renderer, themes, and diagram/card
  renderers. They render into a fixed A4-width column (210 mm), not into a
  1280×720 slide box. Wide content scales down to the column; it is not clipped.
- PDF output of a document is A4 portrait with page margins. Pagination is
  delegated to Chromium print layout; MarkdStage does not run its own pagination
  engine. The screen preview is a continuous scroll and is not page-perfect: it
  does not show or guarantee the PDF page breaks.
- Slide-only operations — PowerPoint export, PNG slide capture, 16:9 layout
  inspection, presentation and audience windows, and slide-only preview modes —
  reject documents with the shared error code `unsupported_for_document` before
  any output is written. UI surfaces hide or disable the corresponding controls.
  The rejection lives in the shared output runtime so every surface behaves the
  same way.
- Paper size and orientation are fixed to A4 portrait. Adding other paper sizes
  or a DOCX output requires a new decision.

## Alternatives considered

- Fixed A4 "slides" (each fragment a clipped A4 page): keeps slide semantics,
  forces manual pagination, and does not produce a readable document.
- Detecting documents from content (no slide-only front matter, long prose):
  ambiguous and would change existing decks.
- A JavaScript pagination engine (Paged.js-style) for a page-perfect preview:
  adds a second layout engine and a large dependency to a size-budgeted
  distribution for a property the user explicitly did not require.
- Allowing PPTX or PNG output of documents by slicing the flow: produces output
  that does not correspond to anything the author wrote.

## Consequences

### Positive

- Existing decks and every slide output are unchanged.
- One renderer and one theme system serve both kinds; diagrams and cards work in
  documents without a separate implementation.
- Every surface rejects unsupported operations with the same explicit code.

### Negative

- The screen preview does not show page breaks; authors must check the PDF for
  exact pagination.
- Only A4 portrait is available, and documents have no PowerPoint or PNG output.

### Follow-up

- Consider explicit page-break hints, headers/footers, or other paper sizes only
  with a new decision.
