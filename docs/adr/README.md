# Architecture decision records

This directory records architecture-level decisions for MarkdStage: the ones that
constrain more than one surface, move a trust or ownership boundary, or would be
expensive to reverse.

This file is the canonical policy for maintaining architecture documentation.

## Documentation policy

| Document | Responsibility | Maintenance |
| --- | --- | --- |
| [`docs/architecture.md`](../architecture.md) | Current cross-surface structure, boundaries, ownership, and invariants | Rewrite when the current design changes. Do not retain decision history or an ADR index. |
| ADRs in this directory | Context, alternatives, decisions, and consequences that explain why the architecture was chosen | Append only. Keep superseded records and supersede them with a later ADR. |
| [`docs/specs/`](../specs/README.md) | Temporary implementation requirements for cross-surface work | Revise during implementation, then remove or reduce to a compatibility redirect after the work ships. |
| Component documentation and code | Local behavior and implementation details | Keep authoritative details close to the component that implements them. |

The architecture document and ADRs may link to each other, but must not duplicate
the same explanation. Link from the current architecture to an ADR only where an
implementer needs the rationale for a specific rule.

Anything that can be learned by reading the code — function names, algorithms,
file layouts, local UI behaviour — does not belong here.

## Status values

| Status | Meaning |
| --- | --- |
| `Proposed` | Still under discussion. Not yet binding. |
| `Accepted` | The decision is in force. Implementation and verification may still be outstanding; those belong in the record's follow-up. |
| `Superseded` | Replaced by a later ADR. The record is kept unchanged. |

## Index

| # | Title | Status | Decision in one line |
| --- | --- | --- | --- |
| [0001](0001-windows-native-app-packaging-and-runtime-hosting.md) | Windows native app packaging and runtime hosting | Accepted (partially superseded) | Ship one MSIX with a single application entry and a host-owned I/O port, with no bundled language runtime; workspace defaults are superseded by 0002 and interactive CLI execution by 0003. |
| [0002](0002-cli-current-directory-workspace.md) | CLI current-directory workspace default | Accepted | Use the caller's current directory when CLI application or skill commands omit an explicit root, while keeping GUI launch independent of process cwd. |
| [0003](0003-packaged-cli-native-app-activation.md) | Packaged CLI interactive commands activate the native app | Accepted | Hand packaged interactive requests to the installed app and report success only after acceptance; retain explicit headless serving and external-browser console output commands. |
| [0004](0004-agent-skills-as-installation-artifacts.md) | Agent Skills are installation artifacts | Accepted | Generate Skills from canonical guides into user workspaces and keep them out of the development repository's agent discovery directories. |
| [0005](0005-adaptive-card-semantic-and-raster-boundary.md) | Adaptive Cards use SDK semantics and policy-checked raster output | Accepted (partially superseded) | Keep typed SDK semantics separate from measured DOM geometry and share pre-render asset policy; the raster-only export restriction is superseded by 0006. |
| [0006](0006-adaptive-card-editable-static-projection.md) | Adaptive Cards use a typed static projection and bounded native export | Accepted | Share non-interactive typed projection and authored provenance; emit common scene primitives and direct tables/links, with one owner per bounded fallback subtree. |
| [0007](0007-vscode-extension-thin-wrapper-over-cli.md) | VS Code extension is a thin wrapper over the CLI | Accepted | Keep product behavior and security in a compatible external CLI while the extension owns VS Code discovery, lifecycle, guidance, and UI projection. |
| [0008](0008-vscode-architecture-editing-through-canonical-editor.md) | Expose Architecture DSL editing through the canonical editor | Accepted | Use the existing CLI-backed Architecture Editor and source-save path instead of duplicating shape editing in a VS Code webview. |
| [0009](0009-vscode-host-mediated-architecture-editor-tabs.md) | VS Code mediates Architecture Editor tabs | Accepted | Let the CLI own editor sessions and notify the extension through the versioned loopback event stream; let VS Code project each editor in a separate tab. |
| [0010](0010-vscode-host-owned-export-opening.md) | VS Code owns opening completed exports | Accepted | Report completed exports as versioned JSON-lines events and let the extension validate them and offer open/reveal through a VS Code notification. |
| [0011](0011-shared-incremental-reveal-state.md) | Incremental reveals use shared semantic schedules | Accepted | One authored schedule drives shared presentation state and PPTX object/paragraph builds; static modes remain complete. |
| [0012](0012-a4-document-mode.md) | A4 document mode is an explicit, flow-rendered document kind | Accepted | Opt in with `format: document`; render one continuous A4-width flow, paginate PDF with Chromium print layout, and reject slide-only outputs with `unsupported_for_document`. |

## Writing a new record

Copy [`0000-template.md`](0000-template.md), take the next free number, and add a
row to the index above in the same change.
