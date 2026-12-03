// MarkdStage CLI entry point.
//
// Commands are parsed with node:util.parseArgs so the package keeps no runtime
// npm dependencies. Every command shares the runtime modules that the Canvas
// Extension uses, so output is identical in both environments.

import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

import {
  EXIT_CODES,
  EXIT_DECK,
  EXIT_FAILURE,
  EXIT_ISSUES,
  EXIT_OK,
  EXIT_USAGE,
  UsageError,
  errorPayload,
  exitCodeFor,
} from "./exit.mjs";
import { parsePageList } from "./deck.mjs";
import { MarkdStageError, VIEW_MODES, parseViewMode } from "./runtime.mjs";
import { applicationCommand } from "./commands/present.mjs";
import { validateCommand, formatValidateReport } from "./commands/validate.mjs";
import { inspectCommand, formatInspectReport } from "./commands/inspect.mjs";
import { captureCommand, formatCaptureReport } from "./commands/capture.mjs";
import { exportCommand, formatExportReport } from "./commands/export.mjs";
import { guideCommand } from "./commands/guide.mjs";
import { GUIDE_TOPICS } from "./guide-topics.mjs";
import {
  skillCommand,
  formatSkillReport,
  SKILL_TARGET_NAMES,
} from "./commands/skill.mjs";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const COMMANDS = [
  ["present", "Open the MarkdStage UI in presenter view (slides only)."],
  ["preview", "Open the MarkdStage UI in scroll or slide view, or an A4 document."],
  ["validate", "Check deck or document structure, Architecture DSL, static Adaptive Cards, and themes."],
  ["inspect", "Report clipping, Architecture layout, and Adaptive Card diagnostics at 1280x720 (slides only)."],
  ["capture", "Write 1280x720 PNG files for selected or clipped slides (slides only)."],
  ["export", "Export the deck as PDF or editable PowerPoint, or a document as A4 PDF."],
  ["guide", "Print the canonical MarkdStage authoring guide."],
  ["skill", "Install or check the portable MarkdStage Agent Skills."],
  ["help", "Show help for MarkdStage or for one command."],
];

const COMMAND_NAMES = new Set(COMMANDS.map(([name]) => name));

const GLOBAL_OPTIONS = {
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
  json: { type: "boolean" },
  "json-lines": { type: "boolean" },
  workspace: { type: "string" },
  theme: { type: "string" },
  "theme-file": { type: "string" },
  view: { type: "string" },
};

const COMMAND_OPTIONS = {
  present: {
    watch: { type: "boolean" },
    "no-open": { type: "boolean" },
    "architecture-editor-target": { type: "string" },
    "export-open-target": { type: "string" },
  },
  preview: {
    watch: { type: "boolean" },
    "no-open": { type: "boolean" },
    "architecture-editor-target": { type: "string" },
    "export-open-target": { type: "string" },
  },
  validate: {},
  inspect: { slide: { type: "string" }, all: { type: "boolean" }, "fail-on-issues": { type: "boolean" } },
  capture: { pages: { type: "string" }, output: { type: "string" } },
  export: {
    output: { type: "string" },
    "mermaid-image-fallback": { type: "boolean" },
  },
  guide: {},
  skill: {
    target: { type: "string" },
    root: { type: "string" },
    force: { type: "boolean" },
  },
};

function usage(command) {
  if (!command) {
    const lines = [
      "MarkdStage — turn Markdown into 16:9 slides or an A4 document (front matter `format: document`).",
      "",
      "Usage:",
      "  markdstage [options]",
      "  markdstage <file.md> [options]",
      "  markdstage <command> [options]",
      "",
      "Application:",
      "  With no file or --workspace, use the current directory as the workspace.",
      "  With --workspace and no file, open an empty UI and choose Markdown.",
      "  With a Markdown file, open it in live scroll view and refresh it on save (--view slide for one slide at a time).",
      "",
      "Commands:",
    ];
    for (const [name, description] of COMMANDS) {
      lines.push(`  ${name.padEnd(9)} ${description}`);
    }
    lines.push(
      "",
      "Global options:",
      "  --workspace <dir>   Confine every read and write to this directory.",
      "  --theme <name>      Override the deck theme.",
      "  --theme-file <path> Use a custom theme metadata file.",
      "  --view <mode>       Preview layout for preview/present: scroll (default) or slide.",
      "  --no-open           Serve the UI without launching a browser.",
      "  --json              Print machine-readable JSON.",
      "  --json-lines        Stream preview/present startup events as one JSON object per line.",
      "  -h, --help          Show help for a command.",
      "  -v, --version       Print the CLI version.",
      "",
      "Run `markdstage help <command>` or `markdstage <command> --help` for command details.",
      "",
      "Exit codes:",
      ...Object.entries(EXIT_CODES).map(([code, meaning]) => `  ${code}  ${meaning}`),
    );
    return lines.join("\n");
  }
  const help = {
    present: [
      "Usage: markdstage present <file.md> [options]",
      "",
      "Opens the full MarkdStage UI in presenter view.",
      "Open Markdown, automatic refresh, editing, export, and audience controls remain available.",
      "",
      "  --watch     Start with automatic refresh enabled.",
      "  --view <mode>  Preview layout outside presenter view: scroll (default) or slide.",
      "  --no-open   Serve the presenter view without launching a browser.",
      "  --json-lines  Stream wrapper events after the loopback server starts.",
      "",
      "Presentation requires an installed Microsoft Edge, Google Chrome, or Chromium.",
      "Slides only: files with front matter `format: document` fail with unsupported_for_document.",
    ],
    preview: [
      "Usage: markdstage preview <file.md> [options]",
      "",
      "Opens the full MarkdStage UI. All slides are stacked in one scrolling column by default.",
      "",
      "  --watch     Start with automatic refresh enabled.",
      "  --view <mode>  Start in scroll (all slides in one column, default) or slide (one at a time).",
      "  --no-open   Serve the UI without launching a browser.",
      "  --json-lines  Stream wrapper events after the loopback server starts.",
      "",
      "Switch between scroll and slide from More controls at any time.",
      "Preview starts on the fixed 16:9 output surface. Use Output preview to switch",
      "to the responsive layout. Architecture editing and export remain available.",
      "Files with front matter `format: document` open as one continuous A4-width page;",
      "the screen preview does not show exact PDF page breaks.",
      "",
      "Preview requires an installed Microsoft Edge, Google Chrome, or Chromium.",
    ],
    validate: [
      "Usage: markdstage validate <file.md> [--json]",
      "",
      "Checks deck or document structure, Architecture DSL blocks, themes, and theme paths.",
    ],
    inspect: [
      "Usage: markdstage inspect <file.md> [options]",
      "",
      "Includes clipped slides and measured Architecture diagrams, even when they fit.",
      "",
      "  --slide <n>        Inspect a single 1-based page.",
      "  --all              Also include other slides that fit.",
      "  --fail-on-issues   Exit with code 5 for clipping or Adaptive Card content diagnostics.",
      "",
      "Slides only: files with front matter `format: document` fail with unsupported_for_document.",
    ],
    capture: [
      "Usage: markdstage capture <file.md> [options]",
      "",
      "  --pages 2,4        Capture the given 1-based pages (ranges such as 2-5 work too).",
      "  --output <dir>     Write PNG files to this directory.",
      "",
      "Without --pages only the slides reported as clipped are captured.",
      "Slides only: files with front matter `format: document` fail with unsupported_for_document.",
    ],
    export: [
      "Usage: markdstage export <file.md> [options]",
      "",
      "Produces the same 16:9 PDF or hybrid editable PowerPoint as the MarkdStage canvas.",
      "PowerPoint output includes speaker-note Markdown as readable plain text notes.",
      "Files with front matter `format: document` export as paginated A4 PDF only.",
      "The output extension selects the format; omitting --output keeps PDF as the default.",
      "  --output <path>             Write PDF or PowerPoint to this path.",
      "  --mermaid-image-fallback    Render each Mermaid diagram as one image in PowerPoint.",
      "                              Applies only with an explicit .pptx output.",
    ],
    guide: [
      "Usage: markdstage guide [topic] [--json]",
      "",
      `Topics: ${GUIDE_TOPICS.join(", ")}.`,
    ],
    skill: [
      "Usage: markdstage skill <install|check> [options]",
      "",
      `  --target <name>  ${SKILL_TARGET_NAMES.join(", ")}, or all (default).`,
      "  --root <dir>     Directory that receives the skill folders (default: cwd).",
      "  --force          Overwrite locally modified generated files.",
      "",
      "Skill contents are generated from the canonical MarkdStage guide topics.",
      "Installed skills do not update themselves. After upgrading MarkdStage, run check",
      "(exit code 5 when files differ), then install. Any existing file that differs,",
      "including one generated by an older release, is a conflict left untouched;",
      "re-run with --force when you have no local edits to keep.",
    ],
    help: [
      "Usage: markdstage help [command]",
      "",
      "Without a command, prints the MarkdStage overview, the global options, and the",
      "exit codes. With a command, prints the same help as `markdstage <command> --help`.",
    ],
  }[command];
  if (!help) throw new UsageError(`Unknown command: ${command}`);
  return help.join("\n");
}

async function packageVersion() {
  const manifest = JSON.parse(
    await readFile(resolve(PACKAGE_ROOT, "package.json"), "utf8"),
  );
  return manifest.version;
}

function requireFile(positionals, command) {
  const file = positionals[0];
  if (!file) {
    throw new UsageError(`${command} requires a Markdown file.\n\n${usage(command)}`);
  }
  return file;
}

function viewModeOption(value) {
  if (value === undefined) return undefined;
  const mode = parseViewMode(value);
  if (!mode) {
    throw new MarkdStageError(
      "invalid_input",
      `--view must be one of: ${VIEW_MODES.join(", ")}.`,
    );
  }
  return mode;
}

function architectureEditorTargetOption(value) {
  if (value === undefined) return undefined;
  if (value !== "window" && value !== "same" && value !== "host") {
    throw new MarkdStageError(
      "invalid_input",
      "--architecture-editor-target must be one of: window, same, host.",
    );
  }
  return value;
}

function exportOpenTargetOption(value) {
  if (value === undefined) return undefined;
  if (value !== "page" && value !== "host") {
    throw new MarkdStageError("invalid_input", "--export-open-target must be one of: page, host.");
  }
  return value;
}

// Wrapper hosts (such as the VS Code extension) receive post-startup events on
// the JSON-lines stream when they take ownership of a UI action.
function hostEventHandlers(values, version, out) {
  const jsonLines = Boolean(values["json-lines"]);
  return {
    onArchitectureEditor:
      jsonLines && values["architecture-editor-target"] === "host"
        ? ({ previewUrl, url }) => out(JSON.stringify({
            type: "architecture-editor",
            previewUrl,
            url,
            version,
          }))
        : undefined,
    onExportComplete:
      jsonLines && values["export-open-target"] === "host"
        ? ({ previewUrl, format, path }) => out(JSON.stringify({
            type: "export",
            previewUrl,
            format,
            path,
            version,
          }))
        : undefined,
  };
}

function validateJsonLines(command, values) {
  if (!values["json-lines"]) return;
  if (values.json) {
    throw new UsageError("--json-lines cannot be combined with --json.");
  }
  if (command !== "preview" && command !== "present") {
    throw new UsageError("--json-lines is only valid for preview and present.");
  }
}

function deckOptions(file, values, currentDirectory = process.cwd()) {
  if (values.workspace !== undefined && !values.workspace.trim()) {
    throw new MarkdStageError("invalid_input", "--workspace requires a nonempty directory path.");
  }
  return {
    file: file ? resolve(currentDirectory, file) : undefined,
    workspace: values.workspace
      ? resolve(currentDirectory, values.workspace)
      : file
        ? undefined
        : resolve(currentDirectory),
    theme: values.theme,
    themeFile: values["theme-file"],
    viewMode: viewModeOption(values.view),
    architectureEditorTarget: architectureEditorTargetOption(values["architecture-editor-target"]),
    exportOpenTarget: exportOpenTargetOption(values["export-open-target"]),
  };
}

function isMarkdownArgument(value) {
  return typeof value === "string" && /\.(?:md|markdown)$/i.test(value);
}

export async function run(argv, io = {}) {
  const out = io.out ?? ((text) => console.log(text));
  const err = io.err ?? ((text) => console.error(text));
  const json = (payload) => out(JSON.stringify(payload, null, 2));
  const currentDirectory = io.cwd ?? process.cwd();

  const command = argv[0];
  const rest = argv.slice(1);
  if (command === "--help" || command === "-h") {
    out(usage());
    return EXIT_OK;
  }
  if (command === "help") {
    const requested = rest.find((argument) => !argument.startsWith("-"));
    // `markdstage help --help` documents the help command itself, like every
    // other `markdstage <command> --help`.
    const topic =
      requested ?? (rest.includes("--help") || rest.includes("-h") ? "help" : undefined);
    if (topic !== undefined && !COMMAND_NAMES.has(topic)) {
      err(`Unknown command: ${topic}\n\n${usage()}`);
      return EXIT_USAGE;
    }
    out(usage(topic));
    return EXIT_OK;
  }
  if (command === "--version" || command === "-v") {
    out(await packageVersion());
    return EXIT_OK;
  }
  if (command === undefined || isMarkdownArgument(command) || command.startsWith("-")) {
    let values;
    let positionals;
    try {
      ({ values, positionals } = parseArgs({
        args: argv,
        options: {
          ...GLOBAL_OPTIONS,
          "no-open": { type: "boolean" },
        },
        allowPositionals: true,
      }));
    } catch (error) {
      err(`${error.message}\n\n${usage()}`);
      return EXIT_USAGE;
    }
    if (values.help) {
      out(usage());
      return EXIT_OK;
    }
    if (values.version) {
      out(await packageVersion());
      return EXIT_OK;
    }
    if (positionals.length > 1) {
      err(`Application mode accepts at most one Markdown file.\n\n${usage()}`);
      return EXIT_USAGE;
    }
    const file = positionals[0];
    if (file && !isMarkdownArgument(file)) {
      err(`Unknown command: ${file}\n\n${usage()}`);
      return EXIT_USAGE;
    }
    try {
      validateJsonLines("preview", values);
      const version = values["json-lines"] ? await packageVersion() : undefined;
      const report = await applicationCommand(
        {
          ...deckOptions(file, values, currentDirectory),
          live: Boolean(file),
          open: io.open ?? !values["no-open"],
          until: io.until,
          onReady: values["json-lines"]
            ? ({ url, workspace, sourceMode }) => out(JSON.stringify({
                type: "ready",
                url,
                operation: "preview",
                workspace,
                sourceMode,
                version,
              }))
            : undefined,
          ...hostEventHandlers(values, version, out),
        },
        {
          print: values.json || values["json-lines"] ? () => {} : (message) => out(message),
          status: (message, isError) => {
            if (isError) err(message);
            else if (!values.json && !values["json-lines"]) out(message);
          },
        },
      );
      if (values.json) json(report);
      return EXIT_OK;
    } catch (error) {
      const code = exitCodeFor(error);
      if (values.json) json(errorPayload(error));
      else if (values["json-lines"]) out(JSON.stringify(errorPayload(error)));
      else err(error?.message || String(error));
      return code || EXIT_FAILURE;
    }
  }
  if (!COMMAND_OPTIONS[command]) {
    err(`Unknown command: ${command}\n\n${usage()}`);
    return EXIT_USAGE;
  }

  let values;
  let positionals;
  try {
    ({ values, positionals } = parseArgs({
      args: rest,
      options: { ...GLOBAL_OPTIONS, ...COMMAND_OPTIONS[command] },
      allowPositionals: true,
    }));
  } catch (error) {
    err(`${error.message}\n\n${usage(command)}`);
    return EXIT_USAGE;
  }

  if (values.help) {
    out(usage(command));
    return EXIT_OK;
  }
  if (values.version) {
    out(await packageVersion());
    return EXIT_OK;
  }

  try {
    validateJsonLines(command, values);
    switch (command) {
      case "preview": {
        const file = requireFile(positionals, "preview");
        const version = values["json-lines"] ? await packageVersion() : undefined;
        const report = await applicationCommand(
          {
            ...deckOptions(file, values, currentDirectory),
            watch: values.watch,
            open: io.open ?? !values["no-open"],
            until: io.until,
            onReady: values["json-lines"]
              ? ({ url, workspace, sourceMode }) => out(JSON.stringify({
                  type: "ready",
                  url,
                  operation: "preview",
                  workspace,
                  sourceMode,
                  version,
                }))
              : undefined,
            ...hostEventHandlers(values, version, out),
          },
          {
            print: values.json || values["json-lines"] ? () => {} : (message) => out(message),
            status: (message, isError) => {
              if (isError) err(message);
              else if (!values.json && !values["json-lines"]) out(message);
            },
          },
        );
        if (values.json) json(report);
        return EXIT_OK;
      }
      case "present": {
        const file = requireFile(positionals, "present");
        const version = values["json-lines"] ? await packageVersion() : undefined;
        const report = await applicationCommand(
          {
            ...deckOptions(file, values, currentDirectory),
            watch: values.watch,
            open: io.open ?? !values["no-open"],
            presenterView: true,
            until: io.until,
            onReady: values["json-lines"]
              ? ({ url, workspace, sourceMode }) => out(JSON.stringify({
                  type: "ready",
                  url,
                  operation: "present",
                  workspace,
                  sourceMode,
                  version,
                }))
              : undefined,
            ...hostEventHandlers(values, version, out),
          },
          {
            print: values.json || values["json-lines"] ? () => {} : (message) => out(message),
            status: (message, isError) => {
              if (isError) err(message);
              else if (!values.json && !values["json-lines"]) out(message);
            },
          },
        );
        if (values.json) json(report);
        return EXIT_OK;
      }
      case "validate": {
        const file = requireFile(positionals, "validate");
        const report = await validateCommand(deckOptions(file, values, currentDirectory));
        if (values.json) json(report);
        else out(formatValidateReport(report));
        return report.ok ? EXIT_OK : EXIT_DECK;
      }
      case "inspect": {
        const file = requireFile(positionals, "inspect");
        let index;
        if (values.slide !== undefined) {
          const page = Number.parseInt(values.slide, 10);
          if (!Number.isInteger(page) || page < 1) {
            throw new UsageError("--slide expects a 1-based page number.");
          }
          index = page - 1;
        }
        const report = await inspectCommand({
          ...deckOptions(file, values, currentDirectory),
          index,
          includeFits: values.all,
        });
        if (values.json) json(report);
        else out(formatInspectReport(report));
        return values["fail-on-issues"] && (report.hasIssues || report.hasAdaptiveCardIssues) ? EXIT_ISSUES : EXIT_OK;
      }
      case "capture": {
        const file = requireFile(positionals, "capture");
        let indexes;
        if (values.pages !== undefined) {
          try {
            indexes = parsePageList(values.pages);
          } catch (error) {
            throw new UsageError(error.message);
          }
        }
        const report = await captureCommand({
          ...deckOptions(file, values, currentDirectory),
          indexes,
          output: values.output,
        });
        if (values.json) json(report);
        else out(formatCaptureReport(report));
        return EXIT_OK;
      }
      case "export": {
        const file = requireFile(positionals, "export");
        const report = await exportCommand({
          ...deckOptions(file, values, currentDirectory),
          output: values.output,
          mermaidImageFallback: values["mermaid-image-fallback"],
        });
        if (values.json) json(report);
        else out(formatExportReport(report));
        return EXIT_OK;
      }
      case "guide": {
        const report = await guideCommand({ topic: positionals[0] });
        if (values.json) json(report);
        else out(report.content);
        return EXIT_OK;
      }
      case "skill": {
        const report = await skillCommand({
          action: positionals[0] ?? "install",
          target: values.target,
          root: values.root ? resolve(currentDirectory, values.root) : currentDirectory,
          force: values.force,
        });
        if (values.json) json(report);
        else out(formatSkillReport(report));
        if (report.action === "check") {
          return report.changed || report.conflicts ? EXIT_ISSUES : EXIT_OK;
        }
        return report.conflicts ? EXIT_ISSUES : EXIT_OK;
      }
      default:
        err(usage());
        return EXIT_USAGE;
    }
  } catch (error) {
    const code = exitCodeFor(error);
    if (values.json) json(errorPayload(error));
    else if (values["json-lines"]) out(JSON.stringify(errorPayload(error)));
    else err(error?.message || String(error));
    return code || EXIT_FAILURE;
  }
}
