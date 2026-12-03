# Markdown authoring

> 日本語版: [日本語](ja/markdown-authoring.md)

MarkdStage keeps Markdown as the source of truth. A deck is a normal Markdown file with optional
front matter and `---` separators.

## Separate slides

Put `---` on its own line after a blank line:

```markdown
## First slide

- First point

---

## Second slide

- Second point
```

A separator inside a fenced code block is treated as code, not as a new slide.

## Write an A4 document instead of slides

Add `format: document` to the leading front matter when a file should be a
readable A4 portrait document rather than a deck:

```markdown
---
format: document
title: Design review
---

# Design review

Introduction.

---

This text follows a horizontal rule, not a new slide.
```

In document mode, normal Markdown rules apply: `---` is a horizontal rule or a
setext heading underline and never starts a slide. Only the leading front matter
selects the mode. Slide-only settings such as `layout`, `size`,
`background-image`, page footers, the automatic back cover, and reveal
directives do not apply. Themes, code, tables, images, Mermaid, Architecture
DSL, Archify, and Adaptive Cards render with the same shared renderer;
Architecture diagrams keep their 16:9 canvas scaled to the page width.
Wide tables scale their cell text and spacing to stay within the page width; very
dense tables may be hard to read, so review them in the exported PDF.

The preview is one continuous A4-width page that you scroll. It does not show
printed page boundaries; see [Export PDF](presenting-and-export.md#export-pdf)
for pagination. Files without `format: document` remain slide decks.

## Configure the deck with front matter

Leading front matter provides shared deck settings:

```markdown
---
title: Quarterly review
deck: Quarterly review
theme: microsoft
layout: title
---

# Quarterly review
```

Each slide can also have its own front matter. Slide values override deck values.

| Key | Purpose |
| --- | --- |
| `title` | Browser or document title |
| `format` | `document` for an A4 document; omit for slides (leading front matter only) |
| `deck` | Deck name shown in the footer |
| `kicker` | Small label above the heading |
| `page` / `total` | Explicit page information |
| `layout` | `title`, `section`, `center`, or `backcover` |
| `size` | `auto`, `compact`, `normal`, `large`, or `xlarge` |
| `theme` | `dark`, `light`, `microsoft`, or `custom` |
| `theme-file` | Workspace-relative custom theme CSS |
| `background-image` | Per-slide image such as `/assets/background.png`, overriding all themes/layouts; never inherited |
| `logo` / `copyright` | Back-cover metadata |

MarkdStage generates page information when it is omitted. Title, section, and back-cover slides do
not show page numbers. The interface counter includes the back cover, while generated slide-footer
totals exclude it.

The `assets/background.png` alias without a leading slash is also accepted.
Background images use Markdown-adjacent `assets/` before workspace-root
`assets/` (workspace root only without a source name). Only `.svg`, `.png`,
`.webp`, `.jpg`, and `.jpeg` files up to 2 MiB are accepted; remote and `data:`
URLs are forbidden. Images are centered cover behind content, with the existing
background beneath. Only an absent setting falls back; invalid or missing
images cause an error. See [background precedence](themes-and-layouts.md#background-images)
for common and layout-specific custom-theme defaults.

## Use layouts intentionally

- Use `layout: title` on the first slide.
- Omit `layout` for normal top-aligned slides.
- Use `layout: section` for chapter dividers with a short heading.
- Use `layout: center` only for short content that should be vertically centered.
- A back cover is added automatically by the Canvas Extension unless one is already present.

See [Themes and layouts](themes-and-layouts.md) for examples.

## Control content size

`size: auto` is the default. It enlarges spacious standard slides but avoids automatic enlargement
for code, tables, images, and diagrams.

Use `compact`, `normal`, `large`, or `xlarge` when you need an explicit size:

```markdown
---
size: large
---

## One important message
```

Imported Markdown can also use `<!-- slide-size: large -->` at the start of a slide.

## Write standard Markdown

MarkdStage supports:

- Headings, paragraphs, lists, block quotes, emphasis, and links
- Tables and inline code
- Fenced code blocks
- Images
- Mermaid diagrams
- Architecture DSL diagrams
- Emoji
- GitHub alerts (`> [!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]`, `[!CAUTION]`)

Alerts color a block quote with the theme's info, success, accent, warning, or
danger tone. Put the marker alone on the first line of a top-level block quote:

```markdown
> [!WARNING]
> Rotate the signing keys before the release.
```

Unsupported markers, text after the marker, and nested quotes stay ordinary
block quotes, as on GitHub.

## Choose a diagram format

Use Mermaid when the diagram should be laid out automatically from its relationships.
Use Architecture DSL when the diagram needs stable positions, dimensions, groups, icons,
connector routes, or deliberate alignment with the slide theme.

Both formats render through the same themed deck pipeline. Architecture DSL adds visual editing,
stable placement, and better native PowerPoint handling for diagrams whose composition matters.
This is part of MarkdStage's broader workflow: Markdown stays authoritative while the same deck
moves from authoring to presentation, layout review, and export.

Add a language name to fenced code for syntax highlighting:

````markdown
```csharp
var deck = new Presentation("slides.md");
```
````

## Add speaker notes

Put one or more top-level HTML comments in a slide:

```markdown
## Deployment

- Deploy after validation.

<!--
Explain the rollback plan before showing the command.
-->
```

Notes support Markdown. They appear in the Canvas presenter view, the Desktop main window, and the
CLI presenter view, and PowerPoint export converts them to plain text in each slide's notes pane.
They do not appear on normal slides, in the audience window, or in PDF output.

Comments inside code fences and `slide-size` directives are not treated as notes.

## Add local images

Place images in an `assets/` folder beside the Markdown file or at the workspace root:

```markdown
![Diagram showing the deployment flow](/assets/deployment.png)
```

The Markdown-adjacent `assets/` folder is checked first, allowing a deck to override a
workspace-wide image with the same path. Always write meaningful alternative text.

[Next: Themes and layouts →](themes-and-layouts.md)
