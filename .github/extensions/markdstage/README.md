# MarkdStage canvas Extension

**Markdown, ready for the stage.**

MarkdStage renders Markdown slide fragments with themes in a **native Copilot
canvas**. The `markdstage` skill uses this extension to run presentations.

## How it works

```text
Agent
  | open_canvas("MarkdStage", { input: { sourcePath: "slides.md" } })
  |   opens the workspace Markdown file in live mode at startup
  | invoke_canvas_action("load_deck", { slides: [...] })
  |   replaces the deck during a presentation when an unsaved snapshot is explicit
  v
extension.mjs (Node / @github/copilot-sdk)
  | starts one loopback HTTP server per instance
  | applies input.sourcePath or input.slides before open returns its URL, avoiding a placeholder
  | stores the complete deck and current index and exposes the current slide at /state
  | accepts canvas navigation through POST /navigate
  | monitors Surface Pen Win+F20 / Win+F18 shortcuts on Windows
  | publishes updates through /events (SSE)
  v
Canvas iframe (renderer/)
  | renders Markdown with marked and sanitizes HTML with DOMPurify
  | highlights language-tagged code fences with highlight.js
  | converts ```mermaid blocks with mermaid.run
  | converts validated ```architecture JSON DSL into a safe SVG DOM
  | imports ```archify SVG asset references and repaints them with the deck theme
  | lazily renders secure static ```adaptive-card JSON with the pinned official SDK
  | keeps ◀ page ▶, ☰, and ⋯ visible in a compact control bar
  | groups editing, presentation, preview, import, refresh, and export under ⋯
  v
The themed slide is displayed and updates automatically
```

- **Open workspace Markdown at startup** with `sourcePath` in `open_canvas`
  `input`. This is the default authoring path: the open handler reads and splits
  the file before returning the URL, enables automatic refresh, associates the
  source for write-back, and makes the detailed Architecture designer available.
  Use `slides` or `show_slide` only when the user explicitly asks for an
  unsaved/in-memory display. Use `load_deck` only to replace content or theme
  during the presentation. Omit open input when only refocusing an existing
  instance. `sourceName` is resolution/output metadata for unsaved snapshots:
  it never reads or watches the named Markdown file by itself.
  Users navigate through ◀ ▶, left-click/right-click on empty slide margins,
  arrow keys, or ☰. The canvas posts navigation to `POST /navigate`, and every
  client stays synchronized. Left-click advances; right-click goes back.
  Content, links, images, navigation controls, and the slide list retain their
  normal interactions and context menus. No external server or manually
  started `localhost` port is required.
- On Windows, **one press of the Surface Pen tail button advances, and a long
  press goes back**. A small PowerShell keyboard-hook helper receives
  `Win+F20` and `Win+F18` and forwards them to the existing navigation path.
  `Win+F19` double press, pen connection, removal, or docking never launches
  the external presenter. The implementation does not depend on the packaged
  app identity required by the official `PenButtonListener`.
- Themes are **dark (default), light, microsoft, and custom**. Set a deck theme
  through open input or `load_deck`. The renderer sets `<html data-theme>` and
  `slides.css` supplies the palette. `microsoft` is built in. `custom` loads a
  custom-property-only CSS file from `themeFile` or front matter `theme-file`.
  Precedence is **explicit canvas theme > Markdown front matter > dark**.
  Theme-file lookup tries the source Markdown folder before the repository
  root, allowing a deck-local file to override a shared file with the same
  path. Files outside the workspace and arbitrary selectors are rejected.
  A sibling `theme.json` may define common and default/center backgrounds, cover
  background, cover/back-cover logos, and copyright. Per-slide `background-image`
  overrides all themes and layouts. **Every theme automatically receives a final
  `layout: backcover` slide** unless one already exists. Logo and copyright
  appear only when supplied by metadata or front matter.
- See [`docs/custom-theme-authoring.md`](docs/custom-theme-authoring.md) for
  custom themes. AI can retrieve the same guidance through `markdstage_guide`
  topics `custom-themes` and `theme-schema`. `schema/theme-v1.json` describes
  standard custom properties, and `schema/theme-metadata-v1.schema.json`
  describes `theme.json`.
- Content size has five levels: **auto (default), compact, normal, large, and
  xlarge**. `auto` measures standard slides without code, tables, images, or
  Mermaid and enlarges only when ample space remains; `compact` makes room for
  dense slides.
- **Import Archify SVG exports with an `archify` fence** containing one local
  path, such as `assets/checkout-architecture.svg` (no leading slash). The diagram
  keeps its exported geometry, adopts the deck theme, and exports supported
  shapes, connectors, and text as editable PowerPoint objects rather than one
  flat image. Re-export in Archify and refresh the slide to update it; the
  Architecture Editor edits `architecture` blocks, not imported SVGs. Request
  `markdstage_guide` topic `slide-format` or run `markdstage guide slide-format`
  for the fence example and asset rules.
- Put **speaker notes** in top-level HTML comments on each slide. Presenter view
  renders notes as Markdown and follows navigation. PowerPoint export includes
  readable plain-text notes. Notes are absent from regular slides, the external
  presenter, and PDF output.
- The **canvas renderer** owns the compact navigation controls, shape editing,
  the slide list, and current position. **More controls > Shape editing**
  opens the dedicated `architecture-editor` canvas directly for Markdown loaded
  with **More controls > Open Markdown**; slides with multiple diagrams first
  show a diagram picker. Decks without a source association retain the
  lightweight placement mode. The agent only opens the deck and does not run an
  `ask_user` loop. Margin clicks are installed only in normal canvas and
  presenter modes, never print mode. `goto_slide` remains available
  for an explicit page request from chat.
- **PDF Export is available from More controls > Export PDF.** When
  `sourceName` is passed
  to open / `load_deck`, the printer saves `<source-name>.pdf` in the workspace.
  It does not load or watch that file. AI may call `export_pdf` with another
  `outputPath`. Hidden print mode renders every page, then headless Edge/Chrome
  produces a 16:9 PDF with backgrounds, images, highlighted code, and Mermaid.
- **Hybrid editable PowerPoint export is available from More controls > Export
  PowerPoint.** It
  preserves supported text, lists, links, tables, fenced code blocks, raster
  images, and Architecture DSL objects as native PowerPoint content. Code blocks
  retain editable syntax-colored runs, whitespace, monospace typography, and
  block decoration; unsupported effects such as shadows remain cropped fallback
  pictures. Architecture nodes, groups, and connector-label pills are visible
  AutoShapes with integrated text; icons use a transparent foreground picture
  layer. Supported SVG files remain individual pictures. Mermaid, shadows, and
  other unsupported styling stay visible as cropped, positioned fallback
  pictures and are listed in the export report. Each theme used in the deck gets
  its own slide master with named `title`, `default`, `center`, `section`, and
  `backcover` layouts. Common backgrounds and top bars are stored in layout
  artwork; supported cover logos are separate layout pictures. Speaker
  notes are converted from Markdown to readable plain text in the corresponding
  PowerPoint notes pane. AI may call `export_pptx` with another
  workspace-confined `.pptx` path.
  Image assets are limited to 10 MiB each and 100 MiB in total after decoding.
  Embedded PNG, JPEG, GIF, and SVG data URLs use these byte limits rather than
  the 8,192-character limit for ordinary scene text and image references.
  Invalid encoding and oversized images report their slide/image or layout
  location without including the encoded image data.
- **PowerPoint export offers Mermaid output options when the deck contains diagrams.**
  Choose **Editable shapes** or **Images** in the export dialog, then **Export**.
  Each opening defaults to editable shapes. **Cancel** or **Esc** closes without
  exporting; decks without Mermaid export immediately. This choice is not saved
  in the deck. The CLI equivalent is `--mermaid-image-fallback` for image output.
- **Both export buttons show a visible notification outside More controls.**
  Progress remains visible while saving, and both buttons are disabled until
  the operation finishes. Export buttons return to their normal appearance and
  tooltips after success or failure; the notification carries the result.
  Success appears only after the file has been saved,
  with its file name and selectable save location. It dismisses after eight
  seconds, pausing while hovered or keyboard-focused. Errors remain until
  dismissed or another export starts. Success and error notifications also have
  a dismiss button and are announced to screen readers. Notifications never
  appear in exported files or the external presentation window.
- The canvas starts in **More controls > Output preview**, letterboxing the
  current slide with the same fixed 1280×720 typography, spacing, diagram
  limits, and clipping used by PDF output. Select **Output preview** to return
  to the retained responsive canvas layout. This preview is local to the canvas
  and does not change deck state. A visible and accessible warning identifies
  content that would be clipped. Entering lightweight Architecture editing also
  returns to the responsive layout so its placement controls remain available.
- AI should call **`inspect_layout` before exporting a non-scrolling deck**. It
  renders the currently registered in-memory output snapshot in headless
  Chromium; it does not read or validate the source file named by `sourceName`.
  The snapshot includes a temporary `show_slide` replacement. Prefer one
  whole-deck inspection, or serialize targeted inspections because PDF, layout,
  and PNG output jobs are intentionally exclusive. The result contains compact
  JSON for clipped pages and pages containing Architecture diagrams or Adaptive Cards, including
  vertical/horizontal overflow, bounded element measurements, and degraded
  connector routing.
  Call `capture_slides` only when visual inspection is needed;
  PNGs are fixed 1280×720 files and the action returns paths instead of inline
  image data.
- Open the **external presenter** with **More controls > External window** or
  `open_presenter`. Edge / Chrome /
  Chromium starts in a dedicated temporary profile as a movable, resizable
  1280×720 app-mode window. It shares `/state`, `/navigate`, and SSE with the
  canvas, so keyboard and Surface Pen position remain synchronized. Move it to
  the target monitor and use standard browser/OS full-screen controls (`F11`
  on Windows). Close it with `Alt+F4` or `close_presenter`. Closing the canvas
  also stops it.
- Local image lookup for `/assets/...` tries `assets/` beside the source
  Markdown, then workspace-root `assets/`. `sourceName` determines the source
  folder. This lets deck-local images override workspace-wide images.
- In other words, lookup checks `assets/` beside the Markdown before
  `assets/` at the workspace root, using `sourceName` as the resolution base.
- Add language names such as `csharp`, `json`, or `diff` to code fences for
  highlight.js syntax highlighting.
- **Static Adaptive Cards:** an `adaptive-card` fence accepts fully resolved
  schema-1.5 JSON and loads the official SDK 3.0.6 only when needed. Supported
  text, fills, images, separators and tables export as editable objects;
  unsupported subtrees use bounded PNGs without duplicating native neighbors. Invalid cards
  show error panels; blocked/missing images show deterministic placeholders while
  preserving the remaining content. Requirements, explicit static fallbacks,
  sanitization and content loss are diagnosed in validation, inspection and export.
  Inputs, actions and media use explicit static labels/posters. Remote assets,
  interactivity and templating are not enabled by projection or fallback.
  Read [the authoring and output contract](docs/adaptive-cards.md), also available
  as `markdstage_guide` / `markdstage guide` topic `adaptive-cards`.

## Markdown import

Users can load Markdown directly from the canvas without AI. Select **More
controls > Open Markdown** or press `I` to open a filtered list of workspace
`*.md` / `*.markdown` files. Selecting one loads it, splits it into slides, and
replaces the deck. Import also works from the initial waiting view. The control
is not shown in presenter or print mode.
The workspace root is the Git repository root when available, otherwise the
folder opened for the current session.

Import offers two update modes:

- **Keep imported snapshot (default):** retain the deck exactly as imported and
  ignore later saves.
- **Update automatically on save:** watch the Markdown and reload deck and
  front-matter theme while preserving the current page when possible.

For a source-backed deck, the toolbar update button can switch modes at any
time. Switching to live mode loads the latest file immediately. Switching to
snapshot preserves the current display. If the watched file becomes empty,
deleted, or unreadable, MarkdStage retains the last valid deck and marks the
button as an error. The next valid save recovers automatically.

Splitting follows **Slidev / Marp syntax** mechanically. Summarizing prose into
slides remains the AI's responsibility.

- A `---` line immediately after a blank line separates slides. Setext heading
  underlines and separators inside code fences do not split.
- **Initial front matter is deck configuration** inherited by all slides
  (`theme`, `theme-file`, `deck`, `kicker`, `size`, `logo`, `copyright`, and
  related keys). It is also slide one's own front matter, so
  `layout: title` affects slide one only. `background-image` is also per-slide
  and is never inherited by later slides.
- **Each page may have front matter.** When the block after the separator
  contains only `key: value` entries and is closed by `---`, it is treated as
  that page's front matter; the separator line also opens the block.
- Precedence is **page front matter > deck front matter > generated values**.
- `page` and `total` are generated only when absent and are not generated for
  `title`, `section`, or `backcover` layouts. Explicit values are preserved.

```markdown
---
title: Sample
theme: microsoft
layout: title
---

# Cover

---
kicker: Getting started
layout: section
---

## Slide two
```

The imported filename is retained as `sourceName`, enabling source-based PDF
naming, adjacent `assets/`, and Markdown-relative `theme-file` lookup with
workspace-root fallback. Files outside the workspace cannot be selected; no
OS file dialog is used.

## AI authoring guide

The extension provides `markdstage_guide`. Before authoring Markdown for the
MarkdStage canvas, AI should request the required `overview`, `slide-format`,
`themes`, `custom-themes`, `theme-schema`, `architecture-dsl`, or
`architecture-schema` topic. **Before drafting Architecture DSL, request
`architecture-schema` first.** It contains the schema-derived element fields,
fixed versus parent-managed placement requirements, and a self-contained example
within an 8 KiB UTF-8 response budget. Use `architecture-dsl` for detailed behavior.
Runtime guidance is generated from this README and the bundled schema contract,
so user-scoped extension installs expose the same vocabulary.

Use the standalone **`markdstage_validate`** tool before opening a newly authored
diagram. Its input is explicitly one of:

```json
{ "format": "dsl", "source": "{\"elements\":[]}" }
```

```json
{ "format": "slides", "slides": ["## Diagram\n\n```architecture\n{\"elements\":[]}\n```"] }
```

Each `slides` entry is one slide fragment, not an entire Markdown deck. The tool
does not require a canvas and never changes the displayed deck, page, files, or
editor save state. Optional `maxDiagnostics` is an integer from 1 to 100
(default 50). Inspection examines at most 200 slide positions and 200 blocks,
262,144 UTF-16 code units per source/slide input, and 2,097,152 code units across
slides. These inspection budgets do not replace the existing DSL source and
element limits. Reports distinguish API `ok`, content `valid`, validation `complete`,
and `truncated` collection, with per-block stage status and stable-coded
diagnostics. JSON Pointers identify fields; slide inputs add page/block positions.
Repair suggestions are contextual and never applied automatically.
For `format: "slides"`, the tool also runs the static Adaptive Card checks used by
`markdstage validate` and returns them in a separate `adaptiveCards` report
(`valid`, `complete`, `truncated`, `diagnostics`, `blocks`). The top-level
`valid`, `complete`, and `truncated` values cover both Architecture and card
results, while `stages`, `diagnostics`, and `blocks` remain Architecture-only.
Card diagnostics are bounded separately by the same `maxDiagnostics` value. When
that bound trims the returned list, errors are kept ahead of warnings,
`adaptiveCards.omittedDiagnostics` reports the dropped count, and `truncated` is
true; `valid` and `complete` still reflect every inspected card.

Fix reported independent problems together, then validate again and pass
**the same content** to saving and `open_canvas` or `load_deck`. Check
`inspect_layout` separately afterward. A valid DSL does not guarantee asset
existence, readable labels, or slide fit. Invalid JSON stops dependent checks in
that block, not other readable blocks; bounded checks never claim skipped work
succeeded. The existing canvas still permits invalid diagrams to appear as
inline errors rather than rejecting an entire load.

Authoring guidance is carried by tool/canvas descriptions, the overview, and
Agent Skills. The extension does not register advisory SDK session hooks:
some hosts cannot provide a hook processor, and optional guide reminders must
not prevent tools or canvases from starting. This does not change the host's
permission handling or file-hook settings.

### Markdown file syntax

A Markdown file represents the complete deck. At the top level, a line containing
only `---` after a blank line separates slides. A leading `---` block is file
front matter, and `---` inside a fenced code block is not a separator.

Use only the top-level `---` syntax for slide boundaries. Custom markers such as
`<!-- slide -->` are not slide separators and must not be used.

Do not place a top-level HTML comment immediately before a slide separator. End
the comment, leave a blank line, and then write `---`; without the blank line,
the separator may not be recognized as a slide boundary.

To have MarkdStage read and split a workspace Markdown file from chat, pass
`sourcePath` to `open_canvas`. Users can also use **More controls > Open
Markdown** in the canvas.

#### A4 document mode

Set `format: document` in the leading front matter to treat the whole file as
one A4 portrait document instead of a slide deck:

```md
---
format: document
title: Design review
theme: light
---

# Design review

Introduction.

---

Text after a horizontal rule.
```

In a document, `---` is a normal Markdown horizontal rule (or a setext heading
underline); it never splits slides. Only the leading front matter selects the
mode, and a document has no back cover, slide layouts, `size`, background
images, footers, or reveal steps. Markdown, themes, code, tables, Mermaid,
Architecture DSL, Archify, and Adaptive Cards use the same shared renderer.
Architecture diagrams keep their 1280x720 coordinate canvas and scale down to
the page width, including any empty canvas area. Wide tables stay within the page
width by scaling their cell text and spacing to fit; review very wide tables in
the PDF because dense columns may be hard to read.

The preview is one continuous A4-width page that scales down to fit narrow
panes. PDF export prints A4 portrait pages and Chromium chooses page breaks
automatically, so the preview does not show exact page boundaries. PowerPoint
export, PNG capture, 16:9 layout inspection, and presenter/audience views are
slide-only: they are hidden in the UI and rejected with the
`unsupported_for_document` error instead of producing slide output. Pass a
document to the Canvas `slides` input as a single Markdown string. Without
`format: document`, files remain slide decks exactly as before.

#### Click-driven incremental reveals

An HTML comment opts in only the immediately following supported block;
without one, content is visible from the start. The Markdown content remains complete
and readable when the comment is ignored.

Use `reveal=block` to show one entire top-level paragraph (including an image),
list, Markdown table, code block, Architecture diagram, or Mermaid diagram in
one click. All blocks and list/diagram steps share source order:

```md
This introduction is visible initially.

<!-- markdstage: reveal=list-items -->

- First point
- Second point

<!-- markdstage: reveal=block -->

This conclusion appears after both points.

<!-- markdstage: reveal=block -->

![Then show the image](assets/sample.svg)
```

Each block directive targets only the next block; paragraphs separated by blank
lines are separate blocks. An entire list includes its nested items, and an
entire diagram includes all text, nodes, connectors, icons and decorations.
Mermaid supports whole-diagram builds, not individual node builds. Native
PowerPoint output keeps all objects and any fallback pictures for a block on
the same Appear step, including Mermaid's editable-shapes and image modes.
Do not combine a whole-block directive with list-item or Architecture-element
directives on the same block. Nested block directives, headings, blockquotes,
raw HTML blocks, Adaptive Cards and Archify are not supported targets and produce
explicit errors; split content into supported top-level blocks instead.

Use `reveal=list-items` for separate logical list-item builds:

```md
<!-- markdstage: reveal=list-items nested=separate -->

- Plan
  - Requirements
    - Interviews
- Deliver
```

`nested` accepts `together` (the default) or `separate`. Together reveals each
top-level item with its entire descendant subtree. Separate reveals logical
items depth-first, parent before child, including at three or more nesting
levels. Ordered, unordered, and mixed lists retain their authored numbering and
formatting. A list may contain multiple paragraphs per item; empty items and
items containing images are rejected with an actionable error.

Architecture fences use block-local authored IDs:

```md
<!-- markdstage:
{
  "steps": [
    ["frontend"],
    ["backend", "request"]
  ]
}
-->
```architecture
{"version":1,"elements":[{"type":"node","id":"frontend","x":40,"y":80,"width":200,"height":100,"text":"Frontend"},{"type":"node","id":"backend","x":480,"y":80,"width":200,"height":100,"text":"Backend"},{"type":"connector","id":"request","from":"frontend","to":"backend"}]}
```

Each inner array is one click step. A group target includes its frame and
descendants. An untargeted connector appears with its last endpoint; an
explicitly targeted connector cannot precede its endpoints. Unknown or
conflicting targets and unsupported merged artwork are errors, not silently
discarded steps. Reserved directives are not speaker notes; fenced examples
remain literal.

In presentation mode, advance reveals the next step and rewind hides the most
recent step. After the final step, advance enters the next slide; rewinding from
the first step of a slide returns to the previous slide completed. Direct slide
jumps begin at the initial reveal state. Static reading, editing, inspection,
PDF, and PNG output always show the complete slide. Editable PowerPoint export
uses native click-triggered Appear builds for supported editable paragraphs and
diagram objects; if a requested target cannot be kept separate, export reports
an error instead of flattening it. PowerPoint playback should be checked in the
intended PowerPoint application; LibreOffice behavior is not guaranteed.

### Canvas API file and `slides` inputs

For canvas `open`, prefer `{ sourcePath: "slides.md" }` so MarkdStage reads a
workspace Markdown file, splits it into slides, opens it in live auto-refresh
mode, and enables source-backed Architecture editing. Pass `sourceMode:
"snapshot"` only when automatic refresh is explicitly not wanted.

Use the `slides` array for canvas `open` or `load_deck` only when an
unsaved/in-memory display is explicit. Each element of the `slides` array is
exactly one slide. The caller must read, split, or generate the deck before
invoking the `slides` path. Do not pass a complete multi-slide Markdown file as
one array element and expect its `---` lines to be split.

Each array element is one Markdown string. It may start with front matter
delimited by `---`, followed by GFM-compatible content.

| Front matter | Purpose |
| --- | --- |
| `deck` / `kicker` | Footer deck name / label above the heading |
| `page` / `total` | One-based current page / total page count |
| `title` | Browser-tab title |
| `layout` | `title` for a cover, `section` for a section divider, `backcover` for the back cover, or `center` to vertically center heading and body together. Standard slides omit it and align heading and body to the top. |
| `size` | `auto` (default), `compact`, `normal`, `large`, or `xlarge` |
| `theme` | Per-slide override; normally use the deck theme |
| `theme-file` | CSS for `custom`, resolved beside the Markdown before workspace root |
| `background-image` | Per-slide decorative image, e.g. `/assets/background.png`; overrides every layout and theme |
| `logo` / `copyright` | Override `backcover` metadata |

Make the first slide a `layout: title` cover. The extension appends a final
`layout: backcover`. Content may contain headings, lists, tables, images, code,
`mermaid`, `architecture`, and `archify`.

Put speaker notes in top-level HTML comments, as in Slidev / Marp. Comments may
contain Markdown, and multiple comments are displayed with a blank line between
them. Comments inside code fences and `<!-- slide-size: ... -->` directives are
not notes.

```markdown
## Demo

- Only this content appears on the slide

<!--
First explain the **prerequisites**.

1. Demonstrate the operation
2. Take questions
-->
```

On a standard slide, the first H1/H2 is fixed in the top title area, so its
position does not move with body length. Later headings remain in the body.
Specialized `title`, `section`, and `backcover` layouts retain their own
positioning.

The standard body begins **top-aligned** below the title. Use `layout: center`
only when a short slide should center heading and body together. The footer
remains fixed to the bottom.

```markdown
---
layout: center
deck: Presentation
page: 3
total: 8
---

## Center only this slide vertically

- The heading and body are centered as one block
```

For an intermediate chapter divider, use `layout: section`, normally with one
H1/H2. Add `kicker` or footer data only when needed. The background follows the
theme and contains no image, logo, or icon unless a per-slide `background-image`
is supplied.

```markdown
---
layout: section
---

## Key GitHub Copilot features
```

Use `background-image: /assets/background.png` (or the `assets/background.png`
alias without the leading slash) in a slide's front matter to
override its background, including `title`, `section`, and `backcover`, under
`dark`, `light`, `microsoft`, or `custom`. It applies only to that slide, even
when specified in the initial file front matter. Lookup tries `assets/` beside
the Markdown, then workspace-root `assets/`; without `sourceName`, it uses the
workspace root. Accepted extensions are `.svg`, `.png`, `.webp`, `.jpg`, and
`.jpeg`, at most 2 MiB per image. Remote and `data:` URLs are rejected.

Images are centered and cropped to fill the slide (`object-fit: cover`) behind
content and logos, preserving the existing background underneath. A custom
theme uses `layouts.default.background` or `layouts.center.background` before
its common root `background`; that common fallback applies to default/center
only. Without a per-slide override, `title` still uses `cover.background` and
section/back-cover colors and logos are unchanged. Only absent settings trigger
fallback: invalid paths, missing files, and oversized images fail explicitly.

#### Alerts

Use GitHub alert syntax to call out a block with a theme-colored tone. The first
line of a top-level block quote must contain only one marker:

```markdown
> [!WARNING]
> Rotate the signing keys before the release.
```

| Marker | Title | Theme tokens |
| --- | --- | --- |
| `[!NOTE]` | Note | `--info`, `--surface-info` |
| `[!TIP]` | Tip | `--success`, `--surface-success` |
| `[!IMPORTANT]` | Important | `--accent`, `--accent-soft` |
| `[!WARNING]` | Warning | `--warning`, `--surface-warning` |
| `[!CAUTION]` | Caution | `--danger`, `--surface-danger` |

Markers are case-insensitive. The alert body can contain any block Markdown,
including lists and code. Other markers such as `[!INFO]`, text after the marker
on the same line, alerts without content, and block quotes nested in lists or
other block quotes remain ordinary block quotes, as on GitHub. Alerts apply to
the slide body; speaker notes keep plain block quotes. PDF output matches the
slide, and PowerPoint export keeps the title and body as editable text over the
colored box.

#### Importing Archify diagrams

Use an `archify` fence to import an SVG exported by
[Archify](https://github.com/tt-a1i/archify). Save the export under `assets/`
beside the source Markdown or at the workspace root:

````markdown
```archify
assets/checkout-architecture.svg
```
````

The block contains exactly one `.svg` asset path, not JSON, inline SVG, or
Archify source code. Blank lines and lines starting with `#` are ignored.
Use `assets/...` without a leading slash, with ASCII filenames and `/`
separators; remote URLs, data URIs, spaces, backslashes, and `.` / `..` path
segments are rejected. Lookup tries Markdown-adjacent `assets/` before
workspace-root `assets/`. File-backed `open` derives this location from
`sourcePath`; for an explicit unsaved `slides` snapshot, pass `sourceName` with
canvas `open` / `load_deck` so adjacent assets resolve. It remains metadata and
does not load the Markdown by itself.

MarkdStage preserves the exported geometry but replaces Archify's colors,
preset styling, and embedded font with the deck theme. Role markers use
MarkdStage icons. Supported shapes, connectors, and text export as editable
PowerPoint objects, rather than a single SVG picture. Use a normal Markdown
image instead when the original SVG appearance should be preserved.

This import is separate from the JSON-based `architecture` fence and cannot be
edited in the Architecture Editor. Re-export in Archify and refresh the slide
to pick up changes. Preview the slide to check import errors:
`markdstage validate` and `markdstage_validate` do not validate imported Archify
SVGs. Invalid paths or unreadable/malformed SVGs appear as an **Archify diagram
error** on the slide.

### `sourceName` role

`sourceName` is workspace-relative metadata used to resolve adjacent themes and
images and to derive output filenames. It does not read, parse, split, or watch
Markdown content. Passing `sourceName` does not load a deck; use `sourcePath`
when MarkdStage should read a Markdown file, or pass the complete `slides` array
when an unsaved snapshot is explicit.

To have MarkdStage load a Markdown file, pass `sourcePath` to canvas `open` or
use **More controls > Open Markdown**.

Write local images as `![Alternative text](/assets/foo.png)`. With `sourceName`,
lookup tries `assets/` beside the Markdown before workspace-root `assets/`.
Architecture `icon`, `image.src`, and `archify` fence paths use `assets/foo.svg`
without a leading slash and follow the same lookup order.

### Choosing a theme

Set the deck-wide `theme`; use `dark` when omitted.

For `custom`, resolve `theme-file` first from the same folder as the source Markdown
and then from the workspace root. A shared `themes/brand/theme.css` may therefore be
overridden by `<Markdown folder>/themes/brand/theme.css`. AI must pass the
workspace-relative source path as `sourceName`.

| Theme | Selection guidance |
| --- | --- |
| `dark` | Dark, black-based, cool, or striking |
| `light` | Bright, white-based, clean, and neutral |
| `microsoft` | Microsoft, Fluent, Office, or the Microsoft four-color style |
| `custom` | Reproduce brand colors or an organizational template with CSS custom properties |

Custom `theme.json` may specify a common `background` and individual
`layouts.default.background` / `layouts.center.background` entries, each using
`{ "image": "assets/background.png", "alt": "Optional description" }`.
These theme-local images use the existing safe `assets/` grammar and 2 MiB
limit. For default/center, precedence is per-slide `background-image`, then
layout image, then common image, then the existing background. Common images
never replace `cover.background` on title slides or section/back-cover
backgrounds. Per-slide overrides work across all layouts and built-in themes.
See [Custom theme authoring](docs/custom-theme-authoring.md) for the full contract.

## Architecture DSL v1

An `architecture` code fence renders a position-stable JSON DSL as SVG. Canvas
dimensions use logical coordinates and a `viewBox`, so canvas, external
presenter, and PDF preserve the same proportions.

An empty fence is valid shorthand for a diagram with zero elements. The
dedicated Architecture Editor replaces it with canonical JSON based on
`{ "version": 1, "elements": [] }`. Non-empty invalid JSON remains an error.
Its changes affect source Markdown only when explicitly saved.

````markdown
```architecture
```
````

When writing explicit JSON, `elements` is required by the JSON Schema.

> **Architecture DSL v1 is stable.** The [placement editor](#placement-editing)
> is part of v1, not an experimental feature. A document accepted as v1 will
> continue to be accepted as v1, and diagram meaning—element placement and
> connections—is preserved. Compatibility guarantees and migration policy are
> documented in [`schema/README.md`](./schema/README.md).
>
> The guarantee excludes pixel-identical rendering, which can change with font
> metrics, theme tokens, or routing improvements, and excludes exact diagnostic
> wording. Continue to use Mermaid for complex automatic layout.

````markdown
```architecture
{
  "version": 1,
  "title": "Web application architecture",
  "description": "A client, application tier, and database.",
  "canvas": { "width": 1600, "height": 900 },
  "elements": [
    {
      "type": "group", "id": "cloud", "x": 480, "y": 90,
      "width": 1040, "height": 700, "title": "Cloud",
      "layout": { "type": "row", "gap": 60, "padding": 70 },
      "children": [
        {
          "type": "node", "id": "api", "shape": "rounded-rect",
          "text": "API", "icon": "api",
          "style": { "fill": "surface", "stroke": "accent" }
        },
        {
          "type": "node", "id": "db", "shape": "ellipse",
          "text": "Database", "icon": "database"
        }
      ]
    },
    {
      "type": "node", "id": "client", "shape": "rect",
      "x": 80, "y": 330, "width": 280, "height": 150, "text": "Client"
    },
    {
      "type": "connector", "from": "client", "to": "api",
      "fromPort": "right", "toPort": "left",
      "routing": "orthogonal", "label": "HTTPS", "arrow": true
    },
    {
      "type": "connector", "from": "api", "to": "db",
      "routing": "polyline", "points": [{ "x": 500, "y": 400 }],
      "label": "SQL", "arrow": true, "z": -10
    }
  ]
}
```
````

- A `node` has a unique `id`, multiline `text`, and shape `rect`,
  `rounded-rect`, `ellipse`, `diamond`, `triangle`, `hexagon`, or
  `parallelogram`. These additive shape values remain Architecture DSL v1 and
  export as native PowerPoint shapes.
  Node `width` and `height` also accept `"auto"` to hug estimated text and icon
  content, including padding and shape insets. Either dimension can be automatic;
  group and image dimensions remain numeric. Automatic node sizes are resolved
  before group placement and must fit the available layout cell.
- `icon` is a built-in name or a path under an adjacent or workspace-root
  `assets/` folder. See [Icons](#icons).
- An `image` places an `assets/` image as an independent element. `fit` is
  `contain` (default), `cover`, or `stretch`; use `ariaLabel` for its accessible
  name. Images participate in group layout, z-order, connector endpoints, and
  orthogonal-routing obstacles like nodes.
- Group-child coordinates are relative to the group's top left. Group border
  and title render before children. Without `layout`, explicit coordinates are
  used. `row`, `column`, and `grid` calculate positions and omitted dimensions
  from group interior size plus `gap` or `rowGap` / `columnGap`, `padding`, and
  `columns`. `layered` uses dependency direction. These are deterministic
  presentation helpers, not general graph auto-layout.
  A grid can specify `columnWidths` as positive ratios, for example
  `{ "type": "grid", "columns": 3, "columnWidths": [1, 2, 1] }`.
  The ratios divide the space remaining after padding and column gaps, and the
  array length must match `columns` (default `3`). Other layouts reject this field.
  In the Architecture Editor, **Column widths JSON** edits these ratios; clear it
  for equal-width columns. Changing **Columns** preserves retained ratios, adds
  new columns with ratio `1`, and removes trailing ratios when reducing the count.
  Selecting the current grid layout again preserves its ratios.
- A `connector` attaches to `from` / `to` boundaries and supports `straight`,
  `orthogonal`, and `polyline`, arrows, and labels. Ports are `auto`, `top`,
  `right`, `bottom`, or `left`. Parallel edges receive stable lanes, and
  branching exits separate. Orthogonal routing resolves short edges first and
  favors corridors that reduce overlap and crossings with nodes, images, and
  already routed connectors. A default 14-logical-pixel gap separates line
  endpoints from boxes; when facing boxes are closer, straight and orthogonal
  connectors shrink that gap first so the arrowhead and a shaft of two line
  widths stay visible. Connectors default to `strokeWidth: 3`, and an arrowhead
  is 4 × the line width (12 × 12 by default), matching Mermaid's flowchart
  proportions. An explicit `strokeWidth` scales the arrowhead with it.
  For complex diagrams, specify `lane` or polyline
  `points`. Long labels shrink based on Unicode display width and are visually
  omitted when they cannot fit, while the full value remains in `aria-label`.
  A label that would hide its own line is moved perpendicular to it.
  `labelLayer: "front"` (default) draws labels in front of boxes; `"behind"`
  leaves them in connector z-order.
  Either endpoint may instead be a coordinate point, such as
  `{ "type": "connector", "from": { "x": 40, "y": 100 },
  "to": { "x": 800, "y": 100 }, "arrow": false,
  "style": { "dash": "10 6" } }`.
  Points are relative to the containing group, do not need dummy nodes, and
  anchor exactly at their coordinates without the node-boundary gap. Points and
  element IDs can be mixed. Use these connectors for rules, underlines, arrows,
  and callouts. A stroked `rect` with width or height at most 2 still renders
  its rectangular outline; a diagnostic recommends a coordinate connector to
  avoid doubled strokes.
- Elements render from smaller `z` (`-100` to `100`) to larger, preserving
  declaration order for equal values. Defaults are group `-50`, connector
  `-10`, and node/image `0`, giving container → line → box order. Connector `z`
  applies to its line and `"behind"` label; `"front"` labels use a final layer.
- `style` supports `fill`, `stroke`, `textColor`, `strokeWidth`, `fontSize`,
  `opacity`, `dash`, `cornerRadius`, and the text controls below. Prefer theme tokens `accent`,
  `accentStrong`, `accentSoft`, `accentLine`, `surface`, `fg`, `muted`, `body`,
  `border`, and `bg`, or the semantic tokens `primary`, `secondary`, `success`,
  `info`, `warning`, `danger`, `light`, `dark`, `surfaceSuccess`, `surfaceInfo`,
  `surfaceWarning`, `surfaceDanger`, `borderSuccess`, `borderInfo`,
  `borderWarning`, and `borderDanger` (each falls back to `accent`/`surface`/
  `border` on a theme that does not define the matching CSS custom property).
  Literal colors are limited to hex, white, black, and
  transparent. Omit `dash` (or use an empty value) for a solid line, use
  `"dash": "1 5"` for a dotted line, or provide another space-separated numeric
  pattern such as `"10 6"` for dashed/custom output.

### Text sizing and alignment

| Style | Values / default |
| --- | --- |
| `textAlign` | Node text: `left`, `center` (default), `right` |
| `verticalAlign` | Node text: `top`, `middle` (default), `bottom` |
| `autoFit` | `shrink` (default) reduces estimated text width to fit; `none` retains the requested font size |
| `padding` | Node inset, 0–400 logical pixels; default `16` |
| `fontWeight` | 100–900; default `600` for nodes, `700` for group titles |
| `fontFamily` | Font family or fallback list; defaults to the theme font; install the font on the rendering system |
| `lineHeight` | Line-height multiplier, 0.5–4; default `1.2` |

For example, a left-aligned label can use
`"style": { "textAlign": "left", "verticalAlign": "top", "padding": 8,
"autoFit": "none", "fontWeight": 400, "lineHeight": 1.4 }`.
These controls are preserved in SVG and editable PowerPoint output.
Group titles retain their existing left/top placement and unshrunk font unless
text-layout controls are explicitly specified (for example, `autoFit: "shrink"`).

Auto-fit uses a deterministic width estimate, not browser font measurement.
For an icon-free rectangle, rounded rectangle, or ellipse with default padding,
the available width is `max(32, width - 32)`. Shrinking is unnecessary when
`fontSize × estimatedLineWidth <= availableWidth`. Character width units are
1 for non-ASCII, 0.35 for whitespace and narrow characters, 0.95 for
`mwMW@#%&`, 0.72 for other uppercase ASCII, and 0.6 otherwise.
Diamond/triangle insets are at least `width × 0.24`, hexagon `width × 0.14`,
and parallelogram `width × 0.16`; explicit padding cannot remove these shape
protections. Icons consume additional horizontal space.

Node text renders at most **8 newline-separated lines**. Extra lines are
retained in the source but omitted visually. Validation reports text shrinking,
overflow, and truncation as warnings, including requested and effective font
sizes where applicable. Use `autoFit: "none"` to prevent unexpected shrinking,
then inspect the rendered output for actual glyph bounds. Automatic sizing is
also estimate-based and does not guarantee that every installed font will fit.

### Measured Architecture layout

`inspect_layout` (clean Architecture slides are included by default), CLI
`inspect --all --json`, and capture layout reports include Architecture measurements:

- `elements` entries with `kind: "architecture"`, `blockIndex`, `id`, `type`,
  and a measured `bbox` (`x`, `y`, `width`, `height`) in fixed-slide pixels.
- Text `fontSize` in rendered slide pixels, plus `requestedFontSize` and
  `effectiveFontSize` in diagram logical pixels. `shrunk` and `truncated`
  distinguish fitting changes from the diagram's overall scaling.
- `architecture` block summaries with `effectiveScale`, measured `bbox`,
  `elementCount`, and `reportedElementCount`. A scale of `0.5` maps 24 logical
  font pixels to 12 slide pixels.
- `routing` on any block whose connectors could not be routed cleanly, with
  `count` and bounded `diagnostics` (`sourcePath`, `from`, `to`, `kind`,
  `reason`), plus per-slide and report-level `routingDegradedCount`. Degraded
  routing prints a visible warning banner under the diagram in PDF and PNG
  output, so treat it as a defect; it is reported separately from `issueCount`
  because it is not clipping. `markdstage_validate` reports the same degradation
  as `connector_routing_degraded` warnings before anything is rendered.

Measurements are bounded; compare element counts and `architectureBlockCount`
to detect omitted detail. These are browser measurements of the rendered output,
not a substitute for schema validation or a guarantee that a requested font is
installed.

### Validation and limits

- Invalid JSON, out-of-range numbers, duplicate IDs, unknown references, and
  unsupported elements, styles, or colors render an inline diagram error while
  preserving other slide content. DSL values never generate HTML, script, or
  event attributes. Generated asset URLs stay on same-origin `/assets/...`.
- `version` is currently `1` and defaults to v1. Limits include 65,536 source
  code units (UTF-16),
  200 total elements, 100 connectors, four nesting levels, 12 polyline
  intermediate points, 20,000 total text characters, and 200-character icon/src
  references.
- Diagnostics include a JSON path and remediation after `;`, for example:
  `elements[0].icon: must be a built-in icon name (cloud, database, ...) or a
  path under assets/; replace 'rocket' with a built-in name, or with a
  repository asset such as 'assets/icons/logo.svg' (...)`.
- A draft 2020-12 JSON Schema is provided at
  [`schema/architecture-v1.schema.json`](./schema/architecture-v1.schema.json).
  A relative `$schema` in a standalone `.architecture.json` enables editor
  completion and validation; the same JSON can be pasted into a fence. The
  parser accepts and ignores root `$schema`. The schema validates structure;
  the parser still validates references, ID uniqueness, flattened limits, and
  layout fit. See [`schema/README.md`](./schema/README.md).
- The SVG root has `<title>`, `<desc>`, and `aria-labelledby`. Group, node,
  image, and connector elements receive meaningful roles, `aria-label`, and SVG
  `<title>`. Use root `description` and element `ariaLabel` when needed.

### Accessibility

Automated checks in `test/a11y/` use axe-core and inspect Chromium's
accessibility tree through CDP.

**Exposed content**

- The diagram root exposes `<title>` and `<desc>` through `aria-labelledby`.
  `description` should summarize the diagram for readers who cannot see it.
- Groups, nodes, and connectors each have `aria-label`. A connector defaults to
  `<visible from label> to <visible to label>: <label>`. Endpoints use visible
  node `text` / group `title`, falling back to ID only when no visible label
  exists. Explicit `ariaLabel` overrides the complete name.
- Visible diagram text uses `aria-hidden="true"` to prevent duplicate reading
  as both accessible name and child text. This does not affect rendering.

**Reading order**

- Reading order is **DOM order = z-order rendering order**, not declaration
  order.
- With default z values, groups are read first, then connectors, then nodes.
- Declaration order is exposed as `data-architecture-order` for tooling but
  does not control assistive-technology order.
- **Use `z` for visual stacking, not reading or traversal order.**
- The implementation does not use `aria-flowto` or `aria-owns` because support
  varies across Windows WebView2, macOS WKWebView, and Linux WebKitGTK.

**Keyboard**

- In regular, presenter, and print modes, each diagram is exactly one tab stop.
  Individual diagram elements are not tab stops.
- Element-level traversal belongs to edit mode, where nodes and groups become
  tab stops and arrow keys move the selected element. The root tab stop is then
  removed.
- Edit-mode tab order still follows DOM/render order.

**Edit-mode announcements**

- The toolbar contains two `role="status"` / `aria-live="polite"` regions:
  one for operation results and one for save results.
- **Do not combine them.** An operation may replace the operation message, but
  a save failure means an edit may be lost and must remain until a later save
  succeeds. A combined region would let the next operation erase that warning.
- Both regions may update nearly simultaneously; some assistive technologies
  might overlap announcements. Preserve the independent failure lifetime when
  improving this behavior.

**Known limits**

- Real screen-reader speech has not been validated with NVDA, JAWS, VoiceOver,
  or Narrator. Evidence comes from Chromium's accessibility tree. Do not change
  role choices, such as `role="group"` for connectors, without device testing.
- Nested groups render visually but are flattened in the accessibility tree.
  Membership is not conveyed automatically; include it in `ariaLabel` when
  necessary.
- Automated WCAG 2.1 A/AA and diagram best-practice checks do not prove that a
  result is accessible.

**Rendering cost**

- A `MAX_ELEMENTS` (200-element) diagram takes approximately 10–12 ms from
  parse through layout, routing, and SVG generation on the development machine.
  `test/perf/` locks absolute time and scaling below 24× cost for 8× elements.

### Browser support

| Feature | Supported environment |
| --- | --- |
| Canvas slide rendering and placement editing | Tauri WebView: Windows WebView2 / Chromium, macOS WKWebView / WebKit, Linux WebKitGTK |
| External presenter | Edge / Chrome / Chromium only, because it starts with `--app` |
| PDF export | Edge / Chrome / Chromium only, because it uses headless `--print-to-pdf` |
| Automated tests | Playwright Chromium; visual baselines are separate for Linux and Windows |

Standalone Firefox and Safari are untested. Presenter and PDF workflows directly
depend on Chromium launch options.

### Icons

`node.icon` accepts a **built-in icon name** or an **image path under
Markdown-adjacent or workspace-root `assets/`**.

#### Built-in icons

Built-ins read no external asset. They use bundled 24×24 SVG primitives.

| Name | Intended concept |
| --- | --- |
| `cloud` | Cloud or managed service |
| `database` | Relational database or persistent store |
| `api` | API, endpoint, or contract |
| `user` | User, person, or actor |
| `server` | Server, host, or worker |
| `analytics` | Analytics, metrics, or dashboard |
| `browser` | Browser or web front end |
| `mobile` | Mobile application or device |
| `network` | Network, connection, or distributed system |
| `queue` | Queue, messaging, or asynchronous processing |
| `shield` | Authentication, authorization, security, or guardrail |

- Names use lowercase kebab-case
  (`^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$`) and generic concepts rather than product
  or vendor names. Unit tests enforce this rule.
- Built-ins are unfilled line drawings whose stroke uses node `textColor`
  (theme token `fg` by default), so all themes recolor them automatically.
  Tests enforce at least 3:1 contrast against each theme background under WCAG
  2.1 SC 1.4.11.
- Existing names and drawings are public v1 vocabulary. Additions are
  compatible; renaming or redrawing is breaking.

#### Using an `assets/` icon

Place an image under `assets/` beside the source Markdown or at workspace root,
and use an `assets/`-relative path. Adjacent assets take precedence. The
extension serves them on same-origin `/assets/...`, so canvas, presenter, and
PDF resolve them consistently.

````markdown
```architecture
{
  "elements": [
    {
      "type": "node", "id": "brand",
      "x": 80, "y": 80, "width": 260, "height": 140,
      "text": "Our service", "icon": "assets/sample.svg"
    }
  ]
}
```
````

Allowed extensions are `.svg`, `.png`, `.webp`, `.jpg`, and `.jpeg`,
case-insensitively.

Accepted paths:

- Start with `assets/`; no leading slash.
- Each segment starts with an alphanumeric character and then uses only
  alphanumeric characters, `_`, `-`, or `.`.
- Subfolders such as `assets/icons/brand/logo.svg` are allowed.
- Total length is at most 200 characters.

Rejected references:

```text
https://example.com/logo.svg   external URLs are prohibited
//example.com/logo.svg         protocol-relative URLs are prohibited
data:image/svg+xml;base64,...  data URIs are prohibited
assets/../secret.svg           .. is prohibited
/assets/logo.svg               absolute paths are prohibited
images/logo.svg                paths outside assets/ are prohibited
assets/logo.gif                unsupported extensions are prohibited
assets\logo.svg                backslashes are prohibited
assets/logo.svg?v=2            query strings are prohibited
```

The parser and JSON Schema enforce the same path shape. Rejection renders an
inline diagnostic with remediation.

#### User-provided icon limits

- User assets **do not follow theme colors**. They render as `<image>`, so the
  extension cannot replace internal colors, including in SVG. All themes show
  the same asset.
- The asset author must ensure readability on dark and light/microsoft
  backgrounds. Use colors with sufficient contrast, give the icon an opaque
  background, or present with one fixed theme.
- Secure static browser mode is expected to disable script in SVG, but only
  trusted assets should be stored.
- The parser does not inspect the filesystem. A missing file leaves the icon
  region empty rather than producing a DSL error; verify spelling.
- Icons are `aria-hidden="true"`, and asset paths are not part of accessible
  names. Put meaning in `text` or `ariaLabel`.

#### Licensing and attribution

Users are responsible for licenses of images and icons committed to `assets/`.

- Commit only assets whose licenses permit redistribution.
- For assets requiring attribution, such as CC BY or some Apache-2.0-derived
  icon sets, provide credit on a slide or in `assets/README.md`, including
  source, author, license, and URL.
- Follow owner brand guidelines for third-party trademarks and logos. MarkdStage
  only fits them into a 24×24 box with
  `preserveAspectRatio="xMidYMid meet"` and does not recolor or modify them.
- The 11 built-in icons were created for this repository, follow its license,
  and require no attribution.

### Standalone image

Use `type: "image"` when an image is an independent diagram element rather
than node decoration. `src` shares the safety rules and formats of `node.icon`.

````markdown
```architecture
{
  "elements": [
    {
      "type": "image", "id": "system-map",
      "src": "assets/system-map.svg",
      "fit": "contain", "ariaLabel": "Complete system diagram",
      "x": 80, "y": 80, "width": 720, "height": 420
    },
    {
      "type": "node", "id": "details",
      "text": "Details", "x": 980, "y": 230, "width": 260, "height": 120
    },
    {
      "type": "connector", "from": "system-map", "to": "details",
      "routing": "orthogonal", "arrow": true
    }
  ]
}
```
````

| `fit` | Behavior |
| --- | --- |
| `contain` | Preserve aspect ratio and show the complete image (default) |
| `cover` | Preserve aspect ratio and crop overflow to fill the region |
| `stretch` | Change aspect ratio to fill the region |

Without `ariaLabel`, the accessible name is the asset filename, then `id`.
Images are clipped and participate in row / column / grid / layered layout,
z-order, connector endpoints, and orthogonal-routing obstacles. Themes do not
recolor images.

### Automatic connector routing

`routing: "orthogonal"` routes without manual polyline points. `labelLayer`
offers only two stacking choices:

| `labelLayer` | Display |
| --- | --- |
| `front` (default) | Draw the label after boxes, in front of nodes and images |
| `behind` | Keep the label in connector z-order, where boxes may cover it |

1. **Candidate enumeration and cost minimization:** evaluate straight, L-shaped,
   and related candidates. In descending penalty order, cost includes node
   intersection, labels covering nodes, intersection/overlap with routes,
   label overlap, turns, and length. Label occupancy uses the same pill size as
   rendering.
2. **Escalation to grid search:** when the selected route hits a node or
   conflicts with another route, try Dijkstra search over a sparse coordinate
   grid. Adopt it only when cost strictly improves.
3. **Global rip-up and reroute:** sequential placement can favor the first edge,
   so reroute each edge over several complete passes. Replace only when total
   cost decreases, and reject replacements that increase crossings unless they
   fix an obscured node or label.

The same input always yields the same route. Connectors are stably sorted by
distance and declaration order; routing uses no randomness.

#### Routing-budget fallback contract

Grid search stops at 120 coordinates per axis, 10,000 grid points, or 20,000
expansions. When a budget is reached, rendering continues with the best
available route rather than changing a previously renderable diagram into an
error.

Degradation is not silent. Only a route crossing a node or a label covering an
unrelated node produces:

| Notification | Content |
| --- | --- |
| Warning banner below the diagram | Amber `role="status"` / `aria-live="polite"` block listing connector and reason |
| `data-architecture-routing="degraded"` | Wrapper attribute available to automated tests |
| `console.warn` | Development notification; never `console.error` |

Crossings alone do not notify because they may be unavoidable. Explicit
`straight` and `polyline` routes do not produce automatic-routing diagnostics.
Resolve degradation by moving nodes or supplying `polyline` points.

#### Preventing a label from hiding its own line

Labels normally sit at the route midpoint. Because pills have a minimum width
of 70 logical pixels, nearby nodes can let a pill cover its entire line and
arrow. For example, a row layout `gap: 60` leaves only 32 visible pixels after
the default 14-pixel gap at both ends.

When midpoint placement would leave less than 50 logical pixels visible, the
pill moves **perpendicular to its own segment**:

- Above a horizontal segment and to the right of a vertical segment.
- Eight logical pixels between the pill edge and line.
- Direction-independent: `a → b` and `b → a` choose the same side.
- Routing costs use the displaced position.
- Applies equally to `straight`, `orthogonal`, and `polyline`.

This is a v1 rendering contract. Exact label coordinates are not guaranteed,
but a label will not completely hide its own line and arrow. Increase node
distance or layout `gap` to return the label to its midpoint.

### Layered layout

`layout: { "type": "layered" }` arranges group children along connector
direction. `direction` is `down` (default) or `right`. `up` and `left` are
rejected; reverse connector `from` / `to` instead. `direction` is rejected for
non-layered layouts.

Cycles terminate safely by ignoring back edges encountered later in declaration
order while assigning layers. Use this mode when dependency relationships
should determine placement without writing every coordinate.

### Placement editing

Architecture diagrams support lightweight placement operations and a detailed designer.
For source-backed decks opened through `sourcePath` or **More controls > Open Markdown**,
**Shape editing** opens the detailed designer directly. Select **Save** to write draft changes
to the source `architecture` fence. Desktop workspace files and the npm UI use the same
explicit-save workflow.

Decks supplied only as in-memory `slides` cannot be reversibly mapped to a file, so their
lightweight placement edits save only to canvas deck state. The Canvas `edit_architecture`
action can also activate lightweight placement operations.

In the npm CLI, `markdstage preview slides.md --watch` enables initial automatic refresh;
`--watch` does not gate editing. Native Windows watching is always enabled.

**Placement editing is a stable part of Architecture DSL v1.**

- Write-back changes only the original `architecture` fence. Prose, front
  matter, and line endings outside it remain unchanged.
- If the fence changed externally after import, saving refuses the conflict
  rather than overwriting the source. Re-import before editing again.
- Save success or failure is always visible.
- `?present=1` and `?print=1` never create edit UI.
- Edit mode is server state and is not persisted with the deck.

These intentional v1 tradeoffs follow the compatibility policy in
[`schema/README.md`](./schema/README.md).

Enter mode with:

| Method | Purpose |
| --- | --- |
| Canvas action `edit_architecture` with `{ "enabled": true }` | Agent-controlled lightweight placement operation |
| **Shape editing** for a deck without a source association | User-controlled lightweight placement operation |
| Renderer URL `?architectureEdit=1` | Local debugging |

`reset` disables editing. The query parameter also updates server state through
`POST /edit-mode`; server state is the sole source of truth, preventing polling
from disabling a client-only mode or `POST /edit` returning an unexpected 409.

| Operation | Mouse | Keyboard |
| --- | --- | --- |
| Select | Click a node | Tab / Shift+Tab |
| Move | Drag | Arrow keys (10 logical px) |
| Fine adjustment | — | Shift+Arrow (1 px) |
| Detach layout | Toolbar **Detach layout** | `L` |
| Undo | Toolbar **Undo** | Ctrl+Z |
| Redo | Toolbar **Redo** | Ctrl+Shift+Z / Ctrl+Y |
| Clear selection | Click outside the diagram | Escape |

Every move redraws the complete diagram and reroutes connectors. A live status
region announces results.

#### Dedicated Architecture Editor

`architecture-editor` is a dedicated surface for comprehensive editing of an
**existing** Markdown `architecture` block. The Canvas Extension opens a
separate canvas; CLI watch mode opens a browser window. It does not insert new
blocks.

- Add, delete, duplicate, reorder, and reparent nodes, groups, images, and
  connectors.
- Add nodes from a bounded shape palette containing rectangles, ellipses,
  diamonds, triangles, hexagons, and parallelograms.
- The primary toolbar keeps Undo, Redo, Shape, Save, and More visible. Secondary
  add, edit, ordering, view, grid, and reload commands are grouped under
  **More**.
- Drag and resize with live feedback, snap to grid, zoom, and pan. Drag blank
  canvas space with the primary button to pan horizontally and vertically;
  middle-drag and Space-drag remain available.
- **Elements** and **Properties** are collapsible. Medium windows use nonmodal
  docks so the canvas remains selectable; narrow windows use lightweight
  overlays without a blocking backdrop. Opening a panel moves keyboard focus
  to its content, and each panel has a local close control.
- Empty Architecture blocks show a focused **Add first shape** action. Toolbar
  additions start near the visible canvas center and move to an unoccupied
  sibling position when necessary.
- Context menus on elements, empty space, and tree items provide appropriate
  add, connect, duplicate, delete, front/back order, Undo/Redo, and Save
  commands. Group **Layout** menus offer `none`, `row`, `column`, `grid`, and
  `layered`, with the current value checked. Children do not offer an action to
  detach the parent layout. Items added from empty canvas space are centered at
  the context-menu point.
- Open the same menu from a focused diagram/tree item with `Shift+F10` or the
  Context Menu key. Navigate with arrows, open submenus with `ArrowRight`,
  return with `ArrowLeft`, execute with Enter/Space, and close with Escape.
- A typed inspector edits geometry, layout, style, icon, ports, routing,
  polyline points, canvas metadata, and other editable v1 fields.
- Add a standalone **Image** from **More** or a context menu. Node inspector
  **Select image from assets/** uses the same picker. It searches
  Markdown-adjacent and workspace-root `assets/` in that order. Import SVG,
  PNG, WebP, JPG, or JPEG up to 10 MB into workspace-root `assets/`; collisions
  are numbered as `name-2.ext`.
- The picker selects/imports only; it does not rename, move, or delete shared
  assets. Removing or undoing an image does not delete its file.
- Changes remain in an in-memory draft until explicit **Save** or `save`.
- External file changes produce a conflict. Call `reload` with
  `{ "discard": true }` to discard the draft explicitly.
- Saving reloads any MarkdStage canvas or watched CLI presentation showing the
  same Markdown while preserving the current page and theme.

For a source-backed deck imported through **More controls > Open Markdown**,
**Shape editing** opens this editor directly. If the slide contains multiple
Architecture blocks, select one from the accessible picker first. CLI
`preview --watch` opens the same editor in a browser window. Agents can open
the editor canvas directly:

```json
{
  "canvasId": "architecture-editor",
  "instanceId": "architecture-editor-main",
  "input": {
    "sourcePath": "slides.md",
    "blockIndex": 0,
    "theme": "dark"
  }
}
```

`sourcePath` is a workspace-relative `.md` / `.markdown` path. `blockIndex` is
zero-based across all Architecture blocks. Paths outside the workspace,
symlinks, oversized files, missing blocks, and invalid DSL fail closed.

#### Save results are always visible

Placement mode writes each operation immediately. Imported decks target source
Markdown; other decks target canvas state. The toolbar always reports success
or failure through `data-architecture-save-state` values `saving`, `saved`, and
`failed`.

Because the visual diagram already moved, a hidden save failure could cause a
user to lose an edit they believed was stored. A failure therefore remains
prominent until a later save succeeds. Messages distinguish 409 after edit mode
was disabled, 404 after deck replacement, and network failure; the result is
never console-only.

#### Layout-managed nodes do not move

For a child of a group with `layout`, the layout engine recalculates position
and silently ignores explicit `x` / `y`. Approximately 68% of nodes in this
repository's real data are layout-managed.

Placement mode therefore refuses to move such a node and announces which group
controls it. Press `L` to detach layout. This removes group `layout` and writes
calculated `x`, `y`, `width`, and `height` to all children without changing
appearance. Children can then move freely. Undo restores the operation, but the
serialized conversion is otherwise irreversible; restoring layout after save
requires authoring it again.

#### Presenter and print never include edit UI

For presenter, preview, print, and capture output, edit UI is not constructed in
the DOM. When mode is disabled, the server also rejects `POST /edit` with
`409 edit_mode_disabled`. `npm run test:editing` locks both behaviors.

#### Known editing tradeoff

Write-back formats fence JSON with `JSON.stringify(..., null, 2)`, normalizing
indentation and wrapping inside the fence without changing values. Prose, front
matter, and CRLF/LF line endings outside the fence remain byte-for-byte
unchanged; saving a CRLF file does not convert the complete file to LF.

Use Mermaid for automatic layout, sequence diagrams, and class diagrams. Use
Architecture DSL for presentation-specific coordinates, dimensions, containers,
and overlap. Built-in icons use only inline SVG path data. Connector crossing
minimization is heuristic and does not guarantee the global optimum. Automatic
node placement is limited to `layered`; no force-directed graph layout exists.

## Content size

Source Markdown can specify a page size with a leading comment:

```markdown
<!-- slide-size: large -->

## Emphasized slide
```

Direct slide fragments use front matter:

```markdown
---
size: xlarge
---
## Emphasized slide
```

Accepted values are `auto`, `compact`, `normal`, `large`, and `xlarge`. Front
matter wins over the comment. `title`, `section`, and `backcover` layouts retain their
special layout and are never auto-enlarged.

## Surface Pen controls

1. Pair Surface Pen with Windows over Bluetooth.
2. Open the MarkdStage canvas.
3. Use the tail button:

| Gesture | Windows shortcut | Action |
| --- | --- | --- |
| Single press | `Win+F20` | Next slide |
| Long press | `Win+F18` | Previous slide |

`Win+F19` double press and pen connection/removal/docking do not launch
MarkdStage. Start the presenter through **More controls > External window** or
explicit `open_presenter`.

The Windows setting that lets apps override shortcut-button behavior may remain
enabled. This implementation listens directly for Windows pen shortcuts rather
than using `PenButtonListener`. The hook suppresses `Win+F20` and `Win+F18`, so
Windows Ink defaults do not run simultaneously. `Win+F19` remains with Windows.
Canvas buttons and keyboard continue to work when pen input is unavailable.

## Actions

Start with `open_canvas` (`canvasId: "MarkdStage"`) and file-backed input:
`{ sourcePath: string, index?: number, theme?: "dark" | "light" | "microsoft" |
"custom", sourceMode?: "live" | "snapshot" }`. The open handler reads the
Markdown, applies the deck before returning its URL, defaults to live automatic
refresh, and associates the source so the detailed Architecture designer can
open. Omit input when only refocusing an existing canvas. Use
`{ slides: string[], index?: number, theme?: ..., sourceName?: string }` only
when the user explicitly asks for an unsaved/in-memory display.

| Action | Input and behavior |
| --- | --- |
| `load_deck` | `{ slides: string[], index?: number, theme?: "dark" | "light" | "microsoft" | "custom", sourceName?: string }`. Replace/reload the deck for explicit unsaved mid-presentation content or theme changes. `index` defaults to `0`; theme defaults to `dark`. `sourceName` is metadata only and never reads or watches Markdown by itself; use `open_canvas` with `sourcePath` for normal file-backed authoring. Appends one back cover without duplication. Returns `{ ok, version, index, total, theme, validationFeedback? }`. Missing front matter or Architecture errors do not prevent display; remediation is returned in `validationFeedback` and logged for open. |
| `goto_slide` | `{ index: number }`. Select a clamped zero-based index. Intended for explicit chat requests, not normal navigation. Returns `{ ok, changed, version, index, total }`. |
| `show_slide` | `{ markdown: string }`. Temporarily replace the current slide. Supports front matter keys `deck`, `kicker`, `page`, `total`, `title`, `layout`, `size`, and `theme`. Omitted theme inherits the deck theme. The override is included in output snapshots until navigation or deck replacement resumes the registered deck. |
| `get_architecture_errors` | `{ index?: number }`. Validate the complete deck or one zero-based slide, including temporary content. Preserves `{ ok, scope, index?, page?, total, errorCount, errors }` and legacy block errors; adds `valid`, `complete`, `truncated`, detailed `diagnostics`, and block-stage results from the same validator as `markdstage_validate`. No deck and out-of-range indexes are errors. |
| `open_presenter` | No input. Start one synchronized movable/resizable 1280×720 Chromium app-mode window. Use `F11` on Windows for full screen. Returns `{ ok, started, alreadyRunning, browser?, pid? }`. |
| `close_presenter` | No input. Stop presenter and remove its temporary profile. Returns `{ ok, stopped }`. |
| `inspect_layout` | `{ index?: number, includeFits?: boolean }`. Render the registered in-memory PDF snapshot with the fixed 1280×720 output layout; this does not inspect the source file on disk. Omit `index` for one preferred whole-deck inspection. Serialize targeted calls because PDF, layout, and PNG jobs are exclusive. By default, return clipped pages and pages with Architecture measurements; `includeFits` includes all successful pages. Returns dimensions, issue counts, overflow measurements, nested scroll containers, bounded element measurements, degraded connector routing, and Architecture scale/font/fitting information. Requires Edge, Chrome, or Chromium. |
| `capture_slides` | `{ indexes?: number[], outputDirectory?: string, theme?: "dark" | "light" | "microsoft" | "custom" }`. Generate PDF-equivalent 1280×720 PNGs for at most 10 zero-based indexes. When `indexes` is omitted, inspect the deck and capture only clipped pages. Paths stay inside the workspace; results contain paths and layout summaries, not image bytes. Requires Edge, Chrome, or Chromium. |
| `export_pdf` | `{ outputPath?: string, theme?: "dark" | "light" | "microsoft" | "custom" }`. Export one 16:9 page per slide. Relative paths use workspace root; default is `markdstage.pdf`. Theme affects PDF only. Reject paths outside workspace and non-`.pdf` files. Temporary slide replacement and the automatic back cover are included. Returns `{ ok, path, total, theme, bytes }`. Requires Edge, Chrome, or Chromium. |
| `export_pptx` | `{ outputPath?: string, theme?: "dark" | "light" | "microsoft" | "custom" }`. Export a hybrid editable 16:9 PowerPoint deck. Supported text, lists, links, tables, fenced code blocks, raster images, Mermaid diagrams, and Architecture DSL objects remain native. Code blocks preserve syntax-colored editable runs, whitespace, monospace typography, and block decoration; unsupported effects such as shadows remain reported background fallbacks. Speaker-note Markdown is exported as readable plain text in the corresponding PowerPoint notes pane. Architecture nodes, groups, and connector-label pills are visible AutoShapes with integrated text; icons are foreground pictures. Mermaid diagrams export as editable shapes, text, and connectors with unsupported SVG details preserved as per-element fallback pictures. Unsupported visuals become reported background fallbacks. Relative paths use workspace root; default is `markdstage.pptx`. Reject paths outside workspace and non-`.pptx` files. Temporary slide replacement and the automatic back cover are included. Returns `{ ok, path, total, theme, bytes, format, fallbackCount, fallbacks }`; each fallback includes an `impact` of `none`, `decoration`, or `content`. Requires Edge, Chrome, or Chromium. |
| `edit_architecture` | `{ enabled: boolean }`. Toggle placement editing. Imported decks also write to the source fence; direct decks write to canvas state. Presenter/print omit UI. Mode is not persisted and `reset` disables it. Returns `{ ok, enabled, version }`. |
| `reset` | No input. Clear deck/slide state, disable editing, and return to the waiting view. |

`architecture-editor` is a separate canvas. Its open input is
`{ sourcePath: string, blockIndex: number, theme?: "dark" | "light" |
"microsoft" }`. Its actions are `save` (no input) and `reload`
(`{ discard?: boolean }`).

### Internal HTTP endpoints for the renderer

| Endpoint | Purpose |
| --- | --- |
| `GET /state` | Return current `markdown`, `index`, `total`, `theme`, `mode`, `architectureEdit`, source/watch state, `version`, and `deckVersion`. |
| `GET /deck` | Return all `slides` and `deckVersion`; the ☰ list fetches only when the version changes. |
| `GET /export-data` | Return the token-bound deck snapshot to print, inspection, capture, or PowerPoint mode. |
| `POST /export-status` | Let headless output modes report rendering status and fixed-layout diagnostics. |
| `POST /navigate` | Accept absolute `{ index }` or relative `{ delta }`, update position, and notify all clients through SSE. |
| `POST /present` | Start the presenter from **More controls > External window**; accepts same-origin POST only. |
| `POST /export` | Start source-named PDF export from **More controls > Export PDF**; accepts same-origin POST only. |
| `POST /export-pptx` | Start source-named hybrid PowerPoint export from **More controls > Export PowerPoint**; accepts same-origin POST only. |
| `POST /edit` | Write an edited fence with `{ index, block, source }`; returns `409 edit_mode_disabled` when editing is off. |
| `POST /edit-mode` | Set `{ enabled }`, including for `?architectureEdit=1`; same-origin POST only. |
| `POST /architecture-editor/open` | Convert source-backed slide/block indexes to a file-wide block index and open Architecture Editor. |
| `GET /events` | SSE nudge for low-latency `version` changes. |
| `GET /markdown-files` | Return bounded workspace-relative `*.md` / `*.markdown` paths for **Open Markdown**, excluding `.git`, `node_modules`, and dot-prefixed entries. |
| `POST /import` | Load and split `{ path, sourceMode?: "snapshot" | "live" }`; reject paths outside workspace, wrong extensions, and oversized files. Same-origin POST only. |
| `POST /source-mode` | Switch a source-backed deck with `{ mode: "snapshot" | "live" }`; entering live mode loads the latest source. |

## File layout

```text
.github/extensions/markdstage/
  extension.mjs             # Canvas declaration, loopback server, and actions
  architecture-canvas.mjs   # Canvas adapter for the shared Architecture Editor
  architecture-reference.mjs # Compact schema-derived authoring reference
  architecture-validation.mjs # Pure unloaded-input and slide validation
  architecture-editor/
    index.html               # Full diagram-editor canvas shell
    editor.css               # Workspace, tree, and inspector styles
    editor.js                # Diagram commands, draft, and explicit-save UI
  copilot-extension.json     # Manifest for Gist sharing
  markdown-deck.mjs         # Raw Markdown splitting for canvas import
  scripts/
    generate-architecture-contract.mjs # Generate/check browser-safe schema metadata
    markdown-blocks.mjs     # Scan and replace architecture fences
    markdown-files.mjs      # Scan workspace Markdown
    markdown-watcher.mjs    # Watch and debounce source-backed Markdown
  windows/
    pen-button-listener.ps1 # Relay Surface Pen Win+F20 / Win+F18 to Node
  renderer/
    index.html              # Iframe shell, toolbar, slide/import overlays
    slides.css              # Built-in dark/light/microsoft themes and navigation UI
    renderer.js             # Front matter, marked, Mermaid, Architecture, SSE, controls
    architecture.mjs        # Validate JSON DSL and create safe SVG DOM
    architecture-contract.mjs # Generated structural vocabulary; no runtime dependencies
    architecture-diagnostics.mjs # Bounded structured diagnostics and reference checks
    architecture-edit.mjs   # DOM-independent move/detach/Undo/Redo/serialization
    architecture-editor.mjs # Placement UI and Advanced editing entry point
    architecture-document.mjs # Full-editor command/session API
  runtime/
    architecture-editor-server.mjs # Shared detailed-editor state and routes
    architecture-source.mjs # Atomic Architecture block persistence and conflicts
  schema/
    architecture-v1.schema.json # Architecture DSL v1 JSON Schema (draft 2020-12)
    architecture-contract.mjs # Derive metadata from Schema references and conditions
    README.md               # Schema use, versioning, and migration policy
    examples/               # Samples with relative $schema references
  vendor/
    marked.min.js           # Markdown renderer
    purify.min.js           # DOMPurify HTML sanitizer
    highlight.min.js        # Code syntax highlighting
    highlight.LICENSE       # highlight.js MIT license
    mermaid.min.js.part-*   # Source chunks; the install distribution gzip-compresses them
```

## Third-party licenses

`vendor/` contains the following open-source software under their respective
licenses. See [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md) for copyright
and license notices.

- **marked** — MIT License © 2011-2024 Christopher Jeffrey and contributors —
  https://github.com/markedjs/marked
- **DOMPurify** — Apache-2.0 / MPL-2.0 © Cure53 and contributors —
  https://github.com/cure53/DOMPurify
- **highlight.js** — MIT License © 2006 Ivan Sagalaev —
  https://github.com/highlightjs/highlight.js
- **Mermaid** — MIT License © 2014-2024 Knut Sveidqvist and contributors —
  https://github.com/mermaid-js/mermaid

The canonical source stores vendor assets in ordered chunks. The generated
`.github/markdstage-dist/` folder used for user-scope installs stores
those assets as gzip chunks to fit the Copilot folder-size limit. The runtime
checks the stored chunk and gzip-stream SHA-256 values, decompresses them locally,
and verifies the original asset bytes before serving HTTP; no network service is
required. Source asset/chunk hashes are tracked in `vendor/vendor-assets.lock.json`.
Regenerate the production distribution with `npm run extension:sync` and verify
it with `npm run extension:check`.
