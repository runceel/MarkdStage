# Custom theme authoring guide

This guide is a reference for people who create `custom` themes for the
MarkdStage canvas and for AI systems that generate themes.

## Minimum setup

Themes can be managed by folder. Put only custom properties in the CSS, and
define optional slide backgrounds, cover and back-cover assets in `theme.json`
in the same folder.

```markdown
---
theme: custom
theme-file: themes/brand/theme.css
---
```

A minimal theme folder has the following structure. `theme.json` is optional;
without it, the theme works as a traditional CSS-only theme.

```text
themes/brand/
  theme.css
  theme.json
  assets/
    cover.svg
    logo.svg
```

`theme-file` resolves the same relative path in this order:

1. The same folder as the source Markdown
2. The workspace root

For example, place `themes/brand/theme.css` at the workspace root as a shared
theme for every deck. To override only `decks/quarterly/slides.md`, add
`decks/quarterly/themes/brand/theme.css`. Both Markdown files can specify
`theme-file: themes/brand/theme.css`; the file beside the Markdown takes
precedence. When AI registers a deck with `open` / `load_deck`, it passes the
source Markdown's workspace-relative path as `sourceName` for relative resolution.

```css
--bg: #101820;
--fg: #ffffff;
--body: #d7e3ef;
--accent: #00a4ef;
--surface: #182b3a;
--border: #31536b;
```

You may also wrap declarations in `:root { ... }`.

```css
:root {
  --bg: #101820;
  --accent: #00a4ef;
}
```

Custom properties style slide content only. MarkdStage navigation, dialogs,
presenter controls, and the slide list retain a complete built-in UI palette so
that a partial custom theme cannot make controls unreadable.

## Available properties

### Base slide colors

| Property | Purpose |
| --- | --- |
| `--bg` | Standard slide background |
| `--fg` | Headings and primary text |
| `--muted` | Secondary text |
| `--body` | Body text |
| `--accent` | Primary accent |
| `--accent-strong` | Strong accent |
| `--accent-soft` | Subtle accent background |
| `--accent-line` | Accent line |
| `--surface` | Cards and surfaces |
| `--code` | Code block background |
| `--code-fg` | Code block text |
| `--border` | Borders |

### Semantic colors

These roles give diagrams, cards, and callouts a consistent state palette
without hardcoding hex values in Markdown, Architecture DSL, or Adaptive
Cards. Every semantic property is **optional**: a theme that omits one falls
back to an existing base token (`--accent`, `--surface`, `--border`, `--fg`,
`--muted`), so existing custom themes keep rendering exactly as before.

| Property | Purpose | Falls back to |
| --- | --- | --- |
| `--primary` | Primary emphasis | `--accent` |
| `--secondary` | Secondary emphasis | `--muted` |
| `--success` | Success/positive state | `--accent` |
| `--info` | Informational state | `--accent` |
| `--warning` | Warning/caution state | `--accent` |
| `--danger` | Error/negative state | `--accent` |
| `--light` | Light neutral surface | `--surface` |
| `--dark` | Dark neutral surface | `--fg` |
| `--surface-success` | Success surface tint | `--surface` |
| `--surface-info` | Info surface tint | `--surface` |
| `--surface-warning` | Warning surface tint | `--surface` |
| `--surface-danger` | Danger surface tint | `--surface` |
| `--border-success` | Success border tint | `--border` |
| `--border-info` | Info border tint | `--border` |
| `--border-warning` | Warning border tint | `--border` |
| `--border-danger` | Danger border tint | `--border` |

These roles are used consistently everywhere a theme token is accepted:

- **Architecture DSL** diagrams accept them as `fill`/`stroke`/`textColor`
  theme tokens (for example `"fill": "success"`), on nodes, groups, connectors,
  and images, rendered identically in the live SVG and in PowerPoint export.
- **Adaptive Cards** gain `success`, `info`, `warning`, and `danger` container
  `style` values alongside the existing `default`/`emphasis`, and the built-in
  `good`/`warning`/`attention` text color roles resolve to `--success`,
  `--warning`, and `--danger` (with `accent` resolving to `--primary`). Browser
  rendering and native PowerPoint export both read the same HostConfig, so
  they stay in sync automatically.
- **Mermaid** diagrams map these roles onto the theme variables Mermaid
  already exposes: Gantt `doneTask*`/`activeTask*`/`crit*` colors follow
  `--success`/`--info`/`--danger` when set. Mermaid does not expose a
  per-node semantic-role concept in its own syntax, so node/edge colors set
  with Mermaid's own `style`/`classDef` directives are unaffected, and the
  categorical/series palette used for pie charts, git graphs, and similar
  diagrams is unchanged.
- **Markdown alerts** (`> [!NOTE]`, `[!TIP]`, `[!WARNING]`, `[!CAUTION]`)
  use `--info`, `--success`, `--warning`, and `--danger` for the left rule and
  the matching `--surface-*` token for the background. `[!IMPORTANT]` uses
  `--accent` and `--accent-soft`.

### Code syntax

`--syntax-comment`, `--syntax-keyword`, `--syntax-string`,
`--syntax-number`, `--syntax-title`, `--syntax-type`,
`--syntax-meta`, and `--syntax-variable` color corresponding code elements.

For diff rendering, use `--syntax-addition`, `--syntax-addition-bg`,
`--syntax-deletion`, and `--syntax-deletion-bg`.

### Decoration and covers

| Property | Purpose |
| --- | --- |
| `--glow-1` / `--glow-2` | Background glows |
| `--topbar` | Top bar background |
| `--kicker-mark` | Kicker mark |
| `--cover-bg` | Cover background |
| `--cover-topbar` | Top bar background used only on the cover |
| `--cover-text-align` | Cover body text alignment |
| `--cover-content-align` | Horizontal alignment within the cover body |
| `--cover-content-self` | Cover body area alignment |
| `--cover-content-width` | Cover body area width |
| `--cover-logo-width` | Cover logo width |
| `--section-bg` | Section-divider background |
| `--backcover-bg` | Back-cover background |
| `--backcover-logo-width` | Back-cover logo width |
| `--print-slide-bg` | Standard PDF page background; A4 documents default to `--bg` when this token is not supplied |
| `--print-cover-bg` | PDF cover background |
| `--print-section-bg` | PDF section-divider background |
| `--ms-font` | Slide body font (every theme, not only Microsoft styles) |
| `--heading-font` | Slide heading font; defaults to the body font |
| `--code-font` | Inline and block code font |

A4 document PDFs paint the entire page, including its margins, with
`--print-slide-bg` (or `--bg` when omitted). Text keeps its existing inset and
automatic page breaks. This controls the PDF artwork, not a physical printer's
borderless-printing support.

`--ms-red`, `--ms-green`, `--ms-blue`, and `--ms-yellow` are also available as
supporting brand colors.

`--section-bg` and `--print-section-bg` are used as CSS `background` values.
They support solid colors and multiple comma-separated gradients. Theme-file
security restrictions prohibit `url()`. Section dividers have no image, logo,
or icon settings in `theme.json`; use per-slide `background-image` for a section
background image.

## theme.json

A `theme.json` file in the CSS folder is loaded automatically. Specify image
paths relative to `theme.json` using the `assets/...` form.

```json
{
  "$schema": "../../.github/extensions/markdstage/schema/theme-metadata-v1.schema.json",
  "version": 1,
  "background": { "image": "assets/common.png" },
  "layouts": {
    "default": { "background": { "image": "assets/default.webp" } },
    "center": { "background": { "image": "assets/center.jpg" } }
  },
  "cover": {
    "background": { "image": "assets/cover.svg" },
    "logo": { "image": "assets/logo.svg", "alt": "Example" }
  },
  "backcover": {
    "logo": { "image": "assets/logo-light.svg", "alt": "Example" },
    "copyright": "Copyright Example"
  }
}
```

- `background`, `layouts.default.background`, `layouts.center.background`, and
  `cover.background` are decorative `{ "image": "assets/...", "alt": "..." }`
  entries; `alt` is optional.
- The common root `background` applies only to standard (`default`) and `center`
  layouts. Each layout's own `background` takes precedence over the common one.
- `title` continues to use `cover.background`; `section` and `backcover` do not
  inherit the common background. Existing cover and back-cover logos are unchanged.
- Logo `alt` text is required.
- Supported extensions are `.svg`, `.png`, `.webp`, `.jpg`, and `.jpeg`, with a
  2 MiB limit per file.
- Absolute paths, external URLs, `..`, and symbolic links outside the theme
  folder are rejected.
- If an existing `theme.json` is invalid, loading returns an error rather than
  silently falling back to CSS only.
- Slide-front-matter `logo` / `copyright` values override back-cover metadata.

### Per-slide background images

Every theme (`dark`, `light`, `microsoft`, and `custom`) and every layout,
including `title`, `section`, and `backcover`, accepts this front matter:

```markdown
---
layout: center
background-image: /assets/background.png
---

## One decision
```

The `assets/background.png` form without the leading slash is also accepted.
This override applies only to that slide, even in the file's initial front
matter. Paths use the normal image lookup: first `assets/` beside the source
Markdown, then workspace-root `assets/`. Without a source name, only the
workspace root is searched. These are deck assets, not theme-folder assets.
Only `.svg`, `.png`, `.webp`, `.jpg`, and `.jpeg` files of at most 2 MiB are
accepted. Remote URLs and `data:` URLs are not allowed.
Write literal filenames, including spaces and percent signs, with `/`
separators. Source paths are not URL-decoded: `%20` names those three literal
characters, not a space. Query strings, fragments, `.` / `..` segments, and
backslashes are rejected. Resolved files must remain inside their assets
folder and workspace, including when symbolic links are involved.

Background selection, from highest to lowest priority:

| Layout | Image selection |
| --- | --- |
| Standard (`default`) | Slide `background-image` → `layouts.default.background` → root `background` → existing background |
| `center` | Slide `background-image` → `layouts.center.background` → root `background` → existing background |
| `title` | Slide `background-image` → `cover.background` → existing cover background |
| `section` / `backcover` | Slide `background-image` → existing layout background |

Images are centered and cropped to fill the slide (`object-fit: cover`) behind
content, diagrams, and logos, with the existing background color or gradient
underneath. No extra overlay or per-layout color properties are introduced.
Only an absent setting triggers fallback: an invalid value, missing file, or
oversized image is an error, not a reason to silently substitute another image.
Omitting all image settings preserves CSS-only themes and existing output.

### Sizing and spacing

You may change `--deck-pad-y`, `--deck-pad-x`, `--slide-h1-size`,
`--slide-h2-size`, `--slide-h3-size`, `--slide-body-size`, and
`--slide-code-size`.

Values may use CSS units and functions such as `px`, `rem`, and `clamp(...)`.

These tokens apply to both the responsive canvas view and the fixed 1280x720
output surface shared by PNG capture, PDF, PowerPoint, and the fixed preview:
the stylesheet declares its defaults in the `markdstage.base` cascade layer and
themes are injected into the later `markdstage.theme` layer. Front-matter `size`
presets live in the last layer, `markdstage.size`, so an explicit
`size: compact` / `large` / `xlarge` still overrides theme sizing. A theme that
sets any `--slide-*-size` token also turns off the automatic enlargement of
`size: auto`, keeping the theme's type scale.

The following tokens control the remaining slide dimensions. Each keeps its
built-in value when the theme does not set it; the value in parentheses is the
one used by the fixed output surface.

| Property | Purpose |
| --- | --- |
| `--kicker-size` | Kicker text size (12px) |
| `--slide-image-max-height` | Maximum height of body images (346px) |
| `--mermaid-max-height` | Maximum height of Mermaid diagrams (317px) |
| `--architecture-max-height` | Maximum height of Architecture diagrams (504px) |

An Architecture diagram taller than `--architecture-max-height` is scaled down
to fit, which changes its effective line and text scale. Raise the token instead
of letting several diagrams shrink by different factors.

### Rules and tables

| Property | Purpose |
| --- | --- |
| `--rule-width` | `hr` thickness (`1px`) |
| `--rule-color` | `hr` color (`var(--border)`) |
| `--table-font-size` | Table text size (`.9em`) |
| `--table-cell-padding` | Table cell padding (`.55em .8em`) |
| `--table-border-width` | Table border width (`1px`) |

## Authoring considerations

- Runtime accepts arbitrary custom properties beginning with `--`, but only the
  names documented here are used by standard layouts. A name outside
  `schema/theme-v1.json` still loads, and `markdstage validate` reports it as an
  `unknown_theme_property` warning, which catches typos such as
  `--slide-bodysize`.
- Values cannot be empty.
- Selectors, `@import`, `url(...)`, `javascript:`, and `expression(...)` are prohibited.
- Do not put arbitrary CSS rules or JavaScript in a theme file.
- Keep theme files in the workspace and use relative paths that resolve safely
  from the Markdown or workspace root.
- The maximum theme file size is 64 KiB.
- The maximum `theme.json` size is 64 KiB.
- When a property appears more than once, the final value wins.
- Gradients are supported in addition to solid colors. Verify contrast for body
  and secondary text.
- The same theme applies to PDF output.

## Example

```css
:root {
  --bg: #0b1320;
  --fg: #f7fbff;
  --muted: #9bb0c6;
  --body: #d9e7f2;
  --accent: #42d3ff;
  --accent-strong: #a6f36b;
  --accent-soft: rgb(66 211 255 / 14%);
  --accent-line: rgb(66 211 255 / 45%);
  --surface: #14263a;
  --code: #101e2e;
  --code-fg: #c6e6ff;
  --border: #2d4d68;
  --topbar: linear-gradient(90deg, #42d3ff, #a6f36b);
  --kicker-mark: linear-gradient(135deg, #42d3ff, #a6f36b);
  --cover-bg: linear-gradient(145deg, #102b48, #101729);
  --cover-text-align: left;
  --cover-content-align: flex-start;
  --cover-content-width: 62%;
  --section-bg:
    linear-gradient(55deg, transparent 76%, #42d3ff 77%, transparent 78%),
    radial-gradient(110% 55% at 60% 115%, #42d3ff, #315b32 42%, transparent 72%),
    #0b1320;
  --print-section-bg: var(--section-bg);
  --backcover-bg: linear-gradient(145deg, #0d6b91, #315b32);
}
```

## Guidance for AI theme selection

- When explicit brand colors are requested, use `custom` with `theme-file`.
- When built-in themes satisfy a request such as "bright" or "dark," use
  `light` or `dark` rather than creating a custom theme.
- Before creating a custom theme, retrieve `theme-schema` from
  `markdstage_guide` and verify property names.
