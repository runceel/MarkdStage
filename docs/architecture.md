# MarkdStage architecture

This document describes the current cross-surface architecture of MarkdStage.
It is for implementers who already understand the product requirements and need
the component boundaries, trust model, ownership rules, and invariants that must
be preserved.

Architecture decision records under [`docs/adr/`](adr/README.md) explain why
these boundaries were chosen. Component READMEs and the code remain authoritative
for local implementation details and user-interface behavior.

## Surfaces and responsibilities

| Surface | Responsibility | Runtime environment |
| --- | --- | --- |
| Canvas Extension | Copilot-hosted authoring, presentation, editing, inspection, and export | Node.js host with an embedded browser surface |
| npm CLI | Terminal and automation workflows, including browser-based interactive use | Node.js and an installed Chromium-based browser |
| VS Code Extension | Workspace discovery, compatible CLI guidance, CLI process lifecycle, and projection of diagnostics and product UI | VS Code extension host with the CLI installed in the same environment |
| Windows Desktop | Native workspace, presenter, audience-window, and file-activation experience | WinUI 3 and WebView2 |
| Packaged Windows CLI | Console commands and activation of the installed Desktop app | Native host, WebView2, and external Chromium where layout is required |

All surfaces consume the same Markdown deck model. The canonical implementation
of parsing, validation, themes, Architecture DSL, rendering, layout reporting,
and output construction lives under `.github/extensions/markdstage/`.

```mermaid
flowchart LR
    canvas["Canvas Extension"] --> node["Node adapter"]
    cli["npm CLI"] --> node
    vscode["VS Code Extension"] --> cli
    vscode --> packaged
    desktop["Windows Desktop"] --> native["Native host adapter"]
    packaged["Packaged Windows CLI"] --> native
    node --> runtime["Shared JavaScript runtime"]
    native --> runtime
```

Host-specific code may provide transport, file access, watching, transient
storage, browser launch, native windows, and platform activation. Product logic
above those boundaries must not be forked by surface.
In interactive CLI browser views, slide links to external HTTP(S) origins are
handed to the host machine's default browser through a token-scoped, same-origin
request; the shared renderer enables this only when the host advertises support.
Desktop handles the same links at its WebView2 boundary instead.

## VS Code extension boundary

The VS Code extension is a thin host integration over an independently installed,
compatible MarkdStage CLI. The CLI owns deck parsing, rendering, validation,
Agent Skill generation, workspace confinement, and the other security decisions
for product operations. The extension owns workspace discovery, installation and
compatibility guidance, CLI process lifecycle, and projection of diagnostics and
product UI into VS Code.

The extension and CLI use one MarkdStage product version. The extension manifest
also declares the minimum CLI version whose arguments and JSON Lines protocol it
supports (`markdstage.minimumCliVersion`). A CLI from that minimum up to the
extension version is accepted, with an update recommendation when it is older;
a CLI below the minimum or with a newer major version is rejected. Versioned CLI
events must match the detected CLI version. The extension does not
bundle a second CLI implementation or a copy of the generated Agent Skill.
Initial preview uses VS Code's built-in browser surface while preserving the
CLI's ownership of product behavior and security. Architecture DSL editing is
also exposed through the canonical controls of that same preview server; source
mutation remains owned by the CLI/server. When the canonical editor is requested,
the CLI creates the editor session and emits a versioned loopback event; the
extension validates the event and projects the editor into a separate VS Code
browser tab. Browser popup behavior is not part of this integration boundary.
When a PDF or PowerPoint export completes, a compatible CLI reports the saved
workspace path as a versioned event; the preview shows the location only, and
the extension validates the event and offers to open or reveal the file through
a VS Code notification.

For remote workspaces, the compatible CLI must be installed in the environment
that runs the VS Code extension host. A CLI installed only on the local UI
machine does not satisfy that boundary. A Web extension is not a supported
surface.

[ADR 0007](adr/0007-vscode-extension-thin-wrapper-over-cli.md) records the
decision and trade-offs behind this boundary.

## Shared runtime and host boundary

The shared runtime depends on an explicitly injected I/O adapter. It does not
select a host by inspecting globals, browser identity, or process state.

The Node adapter serves the Canvas Extension and npm CLI. The native host adapter
serves Desktop and the packaged CLI through a bounded port. The port exposes only
the workspace and transient operations required by the product; it is not a
general filesystem API.

Each host adapter owns security-sensitive path decisions. The Node adapter
enforces them for Canvas and npm CLI; the native host enforces them for Desktop
and the packaged CLI. The runtime sends workspace-relative paths and receives
bounded results. On native surfaces, read-only assets consumed directly by the
browser use host-controlled mappings, while enumeration, mutation, watching,
and data read by JavaScript cross the I/O port.

## Workspace and trust model

Markdown, themes, media, Architecture DSL, and Adaptive Card JSON inside a workspace are untrusted
input. A workspace root is absolute and canonical for the lifetime of the
session that owns it.

Every surface preserves these rules:

- Reads and writes stay within the selected workspace, except for explicitly
  host-owned transient storage.
- Symbolic links, junctions, mount points, and other link traversal cannot be
  used to escape the workspace.
- Content-type and size limits are enforced at the host boundary and retained by
  the shared runtime.
- Writes are atomic. Source-backed Architecture saves reject stale source rather
  than overwriting an external edit.
- Browser content never receives an unrestricted host object or filesystem path.
- Loopback presentation services use an unguessable URL scope and validate host
  and origin on state-changing requests.

The GUI never derives its workspace from the process working directory. A CLI
invocation with no explicit root uses the caller's current directory, as recorded
by [ADR 0002](adr/0002-cli-current-directory-workspace.md).

## State, identity, and lifecycle

The shared runtime owns deck parsing, slide identity, navigation state, theme
state, validation, and the source-backed reload model. Native hosts retain only
the state needed to integrate that snapshot with platform windows and services.

Presentation position includes both the logical slide index and its reveal-step
position. Advance/rewind actions are shared host commands; direct slide jumps
remain distinct and begin at the destination's initial state. Static views and
exports use the completed slide, while presentation rendering applies the same
slide-local schedule used by editable PowerPoint output. [ADR 0011](adr/0011-shared-incremental-reveal-state.md)
records this ownership and the required semantic-target provenance. Whole-block
paragraph, list, image, table, code, Architecture and Mermaid targets bind through
Markdown token identities, not visual lines or layout-dependent DOM positions.
Every native object and fallback decoration emitted for a block shares its step.
Static output-preview surfaces explicitly disable reveals; presenter and audience
surfaces receive the current build position.
The PPTX main sequence follows PowerPoint-authored timing: slide-targeted
`onPrev`/`onNext` navigation conditions, indefinite click gates, and one entrance
effect per object/paragraph. Parallel targets use `withEffect` under the same
click gate. Omitting the sequence navigation conditions causes PowerPoint desktop
to discard the entire effect sequence; a zero-delay gate produces an automatic
build instead of an authored click. Application playback is checked separately
from the package/PowerPoint-authored XML regression tests.

Desktop owns recent workspaces, native windows, audience-window lifecycle, and
its private user preferences. A canonical workspace root identifies a Desktop
workspace window; repeated activation reuses that window rather than creating a
second owner for the same workspace.

Canvas deck state belongs to the active Canvas instance. The npm CLI's local
server state and Desktop's application state are independent. No presentation
state is synchronized through shared application-data files.

Browser profiles and intermediate output live in host-selected transient storage
and are removed after use. User-authored Markdown, themes, and assets remain in
the workspace and are not owned by the application package.

## Windows execution model

MarkdStage Desktop is distributed as one MSIX application through the
[Microsoft Store](https://apps.microsoft.com/detail/9N9DG772RM03). The package
contains one graphical application entry and a console execution alias.

Interactive packaged CLI requests activate the installed app and report success
only after the app accepts the requested workspace, file, and mode. Repeated
presentation requests reuse the existing workspace and audience windows.

Console-only commands do not activate the presentation app:

- Help, version, guide, and Agent Skill operations are native package data
  operations.
- Validation runs the shared script runtime through WebView2 without an external
  browser.
- Inspection, capture, PDF export, and PowerPoint export use an installed
  Chromium-based browser because they require full browser layout.

The Store-distributed package has completed the package-activation, WebView2, and
external-browser acceptance checks. Those checks remain release requirements for
future Store submissions.

## Generated and distributed artifacts

Generated artifacts are not independent sources of truth:

- `packages/markdstage-cli/shared/` mirrors portable files from the canonical
  Extension before testing and packaging.
- `.github/plugin/markdstage/` is generated from the production distribution for
  Awesome Copilot.
- `.github/markdstage-dist/` is generated from the canonical Extension
  as the size-budgeted folder used for user-scope installation and the release ZIP.
- Agent Skills are generated from the canonical guide topics by
  `packages/markdstage-cli/src/skills.mjs`.

Agent Skills are installation artifacts, not development-repository content.
The npm CLI, packaged CLI, and Desktop generate them into the target user's
workspace for Codex, Claude Code, or GitHub Copilot. The MarkdStage development
repository does not check them into agent discovery directories, so development
sessions do not automatically load the product's user-facing Skill.

CI verifies deterministic generation, target-specific content, package
inclusion, installation behavior, and protection of locally modified Skill
files. Generated mirrors must not be edited by hand.

## Cross-surface invariants

- Markdown is the source of truth; exported PowerPoint changes do not round-trip
  into Markdown.
- Parsing, validation, rendering, Architecture DSL, and export behavior have one
  shared implementation.
- A surface difference is intentional only when an accepted ADR records it.
- Error meanings and security decisions remain equivalent across adapters.
- VS Code integration delegates product behavior and security enforcement to a
  compatible CLI in the extension-host environment.
- VS Code Architecture editing uses the canonical Architecture Editor and
  source-backed save path; the extension does not implement a second shape
  parser, renderer, or persistence protocol. Editor-session creation remains in
  the CLI, while VS Code owns only validated tab projection.
- VS Code export completion is a CLI event; opening or revealing the saved file
  is owned by the extension, not by the preview page or the CLI host.
- MarkdStage surfaces share one product version; integrations do not create an
  independently versioned parser, renderer, validator, or Agent Skill.
- Final output is verified on every runtime path that uses a different browser
  engine; equivalent implementation does not imply identical engine versions.
- Only leading front matter `format: document` selects A4 document mode
  ([ADR 0012](adr/0012-a4-document-mode.md)). Documents are one fragment with
  normal Markdown `---` semantics, a continuous A4-width preview, and A4 PDF
  output; every surface rejects slide-only outputs (PowerPoint, PNG capture,
  layout inspection, presenter/audience) with `unsupported_for_document`.
  Files without the opt-in keep slide-deck behavior unchanged.
- The product never downloads or installs Node.js, WebView2, or Chromium at run
  time.

## Adaptive Cards boundary

The static card integration belongs to the canonical shared renderer.
The pinned official SDK owns semantic identity, properties, and hierarchy;
public rendered-element references provide geometry and text-layout evidence,
not semantics. MarkdStage owns a limited, versioned HostConfig, and card content
is isolated from slide stylesheet selectors. The library is loaded only for a
card fence.
Card discovery and rendering share the Markdown token model and speaker-note
exclusion rules; source association follows token identity rather than separate
scanner ordinals.

Card content is resolved JSON with non-interactive presentation semantics. A shared, closed schema envelope
validates structure and resolves explicit static capability fallbacks without a
browser; fatal structural validation precedes capability resolution, and SDK
parsing adds a second check. All substitutions, omissions and
unsupported properties are content diagnostics. The original SDK model retains semantic identity. An owned static projection
represents input values, action labels, collapsed disclosure and media posters
without enabling SDK interactivity. Original and projected objects retain
authored provenance through substitutions and omissions. Card Markdown and the SDK subtree
use the existing sanitization stack before attachment, without replacing typed
object identity. Rendering waits for approved images and newly introduced fonts.

Resource approval precedes SDK rendering, and rendering and export use the same
approved bytes under a deck-wide resource budget. Failed or blocked images become
deterministic placeholders without discarding the remaining card. Structural
errors become visible diagnostic cards. Workspace reads remain host-confined;
remote resources, redirects, animation and excluded capabilities cannot be
enabled by a fallback. Validation, browser inspection and output reports share
diagnostic meanings and source locations; browser-only checks are not claimed by
non-browser validation.

Supported card content exports as editable objects. The shared Scene Graph's
`adaptive-card` source reuses common shapes, text, images and separators; existing
direct PowerPoint tables and links remain outside that scene contract. FactSet
aggregate text measurements must correlate with typed fields. Text placement is
measured, not delegated to Office wrapping.

Unrepresentable content uses bounded subtree artwork with dedicated ownership
that prevents duplicate native descendants or generic HTML artwork. Whole-card
fallback requires an explicit safety reason. Native collection leaves browser
appearance unchanged. Export reports retain native/approximated/rasterized
classification, authored location and content impact on every surface. Links
use rendered-link approval, distinct from image-fetch policy, and do not become
browser interactions. [ADR 0006](adr/0006-adaptive-card-editable-static-projection.md)
records the native boundary; the semantic and resource rules of
[ADR 0005](adr/0005-adaptive-card-semantic-and-raster-boundary.md) remain in force.

Compatibility governance stays at this same shared boundary. The support matrix
is derived from the closed validator envelope and explicit browser/output
contracts, rather than separate host whitelists. Pinned SDK, HostConfig,
capability and deterministic local-corpus expectations are checked together.
Changed geometry, styling, fallback ownership, visible content or output modes
require comparison evidence and independent actual-PowerPoint approval before
updating expectations. A candidate fingerprint is not approval. Network,
interaction, template, custom-host and additional-version capabilities remain
deferred until separately accepted; diagnostics never imply full upstream-host
compatibility or turn incomplete validation into success.
