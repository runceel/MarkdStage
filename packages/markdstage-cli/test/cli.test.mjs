// CLI-level behavior: help, unknown commands, exit codes, and JSON output.

import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter } from "node:events";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { run } from "../src/cli.mjs";
import { withDeckServer } from "../src/deck.mjs";
import { applicationCommand } from "../src/commands/present.mjs";
import { exportCommand, formatExportReport } from "../src/commands/export.mjs";
import { inspectCommand } from "../src/commands/inspect.mjs";
import { EXIT_DECK, EXIT_ISSUES, EXIT_OK, EXIT_USAGE } from "../src/exit.mjs";

function capture() {
  const out = [];
  const err = [];
  return {
    out: (text) => out.push(text),
    err: (text) => err.push(text),
    stdout: () => out.join("\n"),
    stderr: () => err.join("\n"),
  };
}

async function withDeck(markdown, run_) {
  const dir = await mkdtemp(join(tmpdir(), "markdstage-cli-test-"));
  const file = join(dir, "slides.md");
  await writeFile(file, markdown, "utf8");
  try {
    return await run_({ dir, file });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const VALID_DECK = [
  "---",
  "deck: Test deck",
  "layout: title",
  "---",
  "# Test deck",
  "",
  "---",
  "",
  "---",
  "page: 2",
  "total: 2",
  "---",
  "## Second slide",
  "",
  "- point",
  "",
].join("\n");

const ARCHITECTURE_DECK = [
  "# Architecture",
  "",
  "```architecture",
  JSON.stringify({
    version: 1,
    elements: [
      { type: "node", id: "n1", x: 80, y: 80, width: 240, height: 120, text: "Host" },
    ],
  }),
  "```",
  "",
].join("\n");

const DOCUMENT_FILE = [
  "---",
  "format: document",
  "---",
  "# Report",
  "",
  "Intro.",
  "",
  "---",
  "",
  "After the rule.",
  "",
].join("\n");

test("documents validate as one fragment and reject slide-only commands with the deck exit code", async () => {
  await withDeck(DOCUMENT_FILE, async ({ dir, file }) => {
    const validated = capture();
    assert.equal(await run(["validate", file, "--workspace", dir, "--json"], validated), EXIT_OK);
    assert.equal(JSON.parse(validated.stdout()).total, 1);
    for (const args of [
      ["inspect", file],
      ["capture", file],
      ["export", file, "--output", join(dir, "slides.pptx")],
    ]) {
      const io = capture();
      assert.equal(await run([...args, "--workspace", dir, "--json"], io), EXIT_DECK, args[0]);
      const report = JSON.parse(io.stdout());
      assert.equal(report.error, "unsupported_for_document", args[0]);
    }
    const io = capture();
    io.until = Promise.resolve();
    assert.equal(await run(["present", file, "--workspace", dir, "--no-open", "--json"], io), EXIT_DECK);
    assert.match(io.stdout() + io.stderr(), /unsupported_for_document|not available for documents/);
  });
});

test("the preview server refuses to launch an audience window for documents", async () => {
  await withDeck(DOCUMENT_FILE, async ({ dir, file }) => {
    let stop;
    let publishUrl;
    let spawnCount = 0;
    const until = new Promise((resolve) => { stop = resolve; });
    const urlReady = new Promise((resolve) => { publishUrl = resolve; });
    const running = applicationCommand(
      { file, workspace: dir, open: false, until },
      {
        print: (message) => {
          const match = /^  url:\s+(.+)$/.exec(message);
          if (match) publishUrl(match[1]);
        },
        status: () => {},
      },
      {
        findChromiumBrowser: () => "browser",
        mkdtemp: async () => "profile",
        rm: async () => {},
        spawn: () => { spawnCount += 1; throw new Error("must not spawn"); },
        terminateProcessTree: async () => {},
      },
    );
    try {
      const url = await urlReady;
      const state = await (await fetch(new URL("state", url))).json();
      assert.equal(state.format, "document");
      assert.equal(state.total, 1);
      assert.equal(state.pdfExportAvailable, true);
      assert.equal(state.pptxExportAvailable, false);
      const response = await fetch(new URL("present", url), {
        method: "POST",
        headers: { origin: new URL(url).origin },
      });
      assert.equal(response.status, 409);
      assert.equal((await response.json()).error, "unsupported_for_document");
      assert.equal(spawnCount, 0);
    } finally {
      stop();
      await running;
    }
  });
});

test("bare invocation uses the current directory as its workspace", async () => {
  const dir = await mkdtemp(join(tmpdir(), "markdstage-current-cli-"));
  const io = capture();
  io.cwd = dir;
  io.open = false;
  io.until = Promise.resolve();
  try {
    assert.equal(await run([], io), EXIT_OK);
    assert.match(io.stdout(), /MarkdStage is ready in the workspace/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("blank workspace arguments are not silently discarded", async () => {
  const io = capture();
  assert.equal(await run(["validate", "slides.md", "--workspace", "  "], io), EXIT_DECK);
  assert.match(io.stderr(), /--workspace/);
});

test("bare JSON invocation opens an empty application in the current workspace", async () => {
  const dir = await mkdtemp(join(tmpdir(), "markdstage-current-json-"));
  const io = capture();
  io.cwd = dir;
  io.open = false;
  io.until = Promise.resolve();
  try {
    assert.equal(await run(["--json"], io), EXIT_OK);
    const report = JSON.parse(io.stdout());
    assert.equal(report.ok, true);
    assert.equal(report.total, 0);
    assert.equal(report.sourceMode, "snapshot");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("an explicit workspace opens an empty application", async () => {
  const dir = await mkdtemp(join(tmpdir(), "markdstage-empty-cli-"));
  try {
    const io = capture();
    io.open = false;
    io.until = Promise.resolve();
    assert.equal(await run(["--workspace", dir], io), EXIT_OK);
    assert.match(io.stdout(), /MarkdStage is ready in the workspace/);
    assert.match(io.stdout(), /slides:\s+0/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("unknown commands and options fail with the usage exit code", async () => {
  const io = capture();
  assert.equal(await run(["bogus"], io), EXIT_USAGE);
  assert.match(io.stderr(), /Unknown command: bogus/);

  const io2 = capture();
  assert.equal(await run(["--bogus"], io2), EXIT_USAGE);
  assert.match(io2.stderr(), /Unknown option/);

  const io3 = capture();
  assert.equal(await run(["validate", "--bogus"], io3), EXIT_USAGE);
});

test("every command documents itself", async () => {
  for (const command of [
    "present",
    "preview",
    "validate",
    "inspect",
    "capture",
    "export",
    "guide",
    "skill",
    "help",
  ]) {
    const io = capture();
    assert.equal(await run([command, "--help"], io), EXIT_OK);
    assert.match(io.stdout(), new RegExp(`Usage: markdstage ${command}`));
  }
});

test("the help command prints global and per-command help", async () => {
  const io = capture();
  assert.equal(await run(["help"], io), EXIT_OK);
  assert.match(io.stdout(), /markdstage <file\.md> \[options\]/);
  assert.match(io.stdout(), /Exit codes:/);

  const io2 = capture();
  assert.equal(await run(["help", "capture"], io2), EXIT_OK);
  assert.match(io2.stdout(), /Usage: markdstage capture/);

  // `help <command>` and `<command> --help` print the same text.
  const io3 = capture();
  await run(["capture", "--help"], io3);
  assert.equal(io2.stdout(), io3.stdout());
});

test("preview help explains the shared slide-view application", async () => {
  const io = capture();
  assert.equal(await run(["preview", "--help"], io), EXIT_OK);
  assert.match(io.stdout(), /full MarkdStage UI\./);
  assert.match(io.stdout(), /--watch\s+Start with automatic refresh enabled/);
  assert.match(io.stdout(), /Architecture editing and export remain available/);
  assert.match(io.stdout(), /--json-lines\s+Stream wrapper events/);
});

test("present help explains the shared presenter-view application", async () => {
  const io = capture();
  assert.equal(await run(["present", "--help"], io), EXIT_OK);
  assert.match(io.stdout(), /full MarkdStage UI in presenter view/);
  assert.match(io.stdout(), /editing, export, and audience controls remain available/);
  assert.match(io.stdout(), /--json-lines\s+Stream wrapper events/);
});

test("help distinguishes A4 document mode from slide-only commands", async () => {
  const overview = capture();
  await run(["help"], overview);
  assert.match(overview.stdout(), /16:9 slides or an A4 document \(front matter `format: document`\)/);
  assert.match(overview.stdout(), /^ {2}inspect .*\(slides only\)/m);
  for (const command of ["present", "inspect", "capture"]) {
    const io = capture();
    await run(["help", command], io);
    assert.match(io.stdout(), /Slides only: files with front matter `format: document` fail with unsupported_for_document/);
  }
  const preview = capture();
  await run(["help", "preview"], preview);
  assert.match(preview.stdout(), /one continuous A4-width page/);
  assert.match(preview.stdout(), /does not show exact PDF page breaks/);
  const skill = capture();
  await run(["help", "skill"], skill);
  assert.match(skill.stdout(), /including one generated by an older release, is a conflict/);
  assert.match(skill.stdout(), /--force when you have no local edits to keep/);
});

test("presentation is not retained as a compatibility alias", async () => {
  const io = capture();
  assert.equal(await run(["presentation"], io), EXIT_USAGE);
  assert.match(io.stderr(), /Unknown command: presentation/);
});

test("help is listed as a command", async () => {
  const io = capture();
  await run(["help"], io);
  assert.match(io.stdout(), /^ {2}help {6}Show help/m);
  assert.match(io.stdout(), /markdstage help <command>/);
});

test("help rejects an unknown topic", async () => {
  const io = capture();
  assert.equal(await run(["help", "bogus"], io), EXIT_USAGE);
  assert.match(io.stderr(), /Unknown command: bogus/);
});

test("validate reports a valid deck", async () => {
  await withDeck(VALID_DECK, async ({ file }) => {
    const io = capture();
    assert.equal(await run(["validate", file, "--json"], io), EXIT_OK);
    const report = JSON.parse(io.stdout());
    assert.equal(report.ok, true);
    assert.ok(report.total >= 2);
    assert.deepEqual(report.errors, []);
  });
});

test("validate reports a missing file with the deck exit code", async () => {
  const io = capture();
  const code = await run(["validate", join(tmpdir(), "markdstage-missing-deck.md"), "--json"], io);
  assert.equal(code, EXIT_DECK);
  const report = JSON.parse(io.stdout());
  assert.equal(report.ok, false);
  assert.ok(report.errors.length > 0);
});

test("validate reports invalid Architecture DSL", async () => {
  const deck = [
    "---",
    "deck: Broken",
    "---",
    "## Diagram",
    "",
    "```architecture",
    "{ not json",
    "```",
    "",
  ].join("\n");
  await withDeck(deck, async ({ file }) => {
    const io = capture();
    assert.equal(await run(["validate", file, "--json"], io), EXIT_DECK);
    const report = JSON.parse(io.stdout());
    assert.equal(report.ok, false);
    assert.equal(report.errors[0].page, 1);
  });
});

test("validate requires a file argument", async () => {
  const io = capture();
  assert.equal(await run(["validate"], io), EXIT_USAGE);
  assert.match(io.stderr(), /requires a Markdown file/);
});

test("inspect help explains clean Architecture measurements", async () => {
  const io = capture();
  assert.equal(await run(["inspect", "--help"], io), EXIT_OK);
  assert.match(io.stdout(), /Architecture diagrams, even when they fit/);
  assert.match(io.stdout(), /Also include other slides that fit/);
});

test("inspect forwards the requested zero-based slide index", async () => {
  await withDeck(VALID_DECK, async ({ file }) => {
    let received;
    await inspectCommand(
      { file, index: 1, includeFits: true },
      async (_session, index, includeFits) => {
        received = { index, includeFits };
        return { ok: true };
      },
    );
    assert.deepEqual(received, { index: 1, includeFits: true });
  });
});

test("export selects PDF or PowerPoint from the output extension", async () => {
  await withDeck(VALID_DECK, async ({ file }) => {
    const calls = [];
    const exporters = {
      pdf: async (_session, output) => {
        calls.push({ format: "pdf", output });
        return { ok: true, format: "pdf" };
      },
      pptx: async (_session, output, _theme, _dependencies, options) => {
        calls.push({ format: "pptx", output, options });
        return { ok: true, format: "pptx" };
      },
    };

    await exportCommand({ file, output: "deck.pdf" }, exporters);
    await exportCommand(
      { file, output: "deck.pptx", mermaidImageFallback: true },
      exporters,
    );

    assert.deepEqual(calls, [
      { format: "pdf", output: "deck.pdf" },
      {
        format: "pptx",
        output: "deck.pptx",
        options: { mermaidImageFallback: true },
      },
    ]);
  });
});

test("export report warns only about uneditable PowerPoint content", () => {
  const base = {
    format: "pptx",
    total: 17,
    path: "sample.pptx",
    bytes: 995280,
    theme: "dark",
    fallbackCount: 3,
  };
  assert.equal(
    formatExportReport({
      ...base,
      fallbacks: [
        { page: 1, impact: "none" },
        { page: 2, impact: "decoration" },
      ],
    }),
    "Exported 17 slide(s) to sample.pptx (995280 bytes, PowerPoint, theme dark).",
  );
  assert.equal(
    formatExportReport({
      ...base,
      fallbacks: [
        { page: 11, impact: "content" },
        { page: 8, impact: "content" },
        { page: 11, impact: "content" },
      ],
    }),
    "Exported 17 slide(s) to sample.pptx (995280 bytes, PowerPoint, theme dark) — images on slides 8, 11 are not editable.",
  );
});

test("export help documents the opt-in Mermaid image fallback", async () => {
  const io = capture();
  assert.equal(await run(["export", "--help"], io), EXIT_OK);
  assert.match(io.stdout(), /--mermaid-image-fallback/);
  assert.match(io.stdout(), /only with an explicit \.pptx output/);
});

test("preview --json writes only one machine-readable document", async () => {
  await withDeck(VALID_DECK, async ({ file }) => {
    const io = capture();
    io.until = Promise.resolve();
    assert.equal(await run(["preview", file, "--no-open", "--json"], io), EXIT_OK);
    const report = JSON.parse(io.stdout());
    assert.equal(report.ok, true);
    assert.equal(report.total, 3);
  });

  await test("direct Markdown invocation starts live slide view", async () => {
    await withDeck(VALID_DECK, async ({ file }) => {
      const io = capture();
      io.open = false;
      io.until = Promise.resolve();
      assert.equal(await run([file, "--json"], io), EXIT_OK);
      const report = JSON.parse(io.stdout());
      assert.equal(report.ok, true);
      assert.equal(report.sourceMode, "live");
      assert.equal(new URL(report.url).searchParams.has("presenter"), false);
    });
  });

  await test("an explicit workspace can report the empty application as JSON", async () => {
    await withDeck(VALID_DECK, async ({ dir }) => {
      const io = capture();
      io.open = false;
      io.until = Promise.resolve();
      assert.equal(await run(["--workspace", dir, "--json"], io), EXIT_OK);
      const report = JSON.parse(io.stdout());
      assert.equal(report.ok, true);
      assert.equal(report.total, 0);
      assert.equal(report.sourceMode, "snapshot");
    });
  });

  await test("application reports the source mode selected before exit", async () => {
    await withDeck(VALID_DECK, async ({ dir, file }) => {
      let stop;
      let publishUrl;
      const until = new Promise((resolve) => {
        stop = resolve;
      });

      await test("concurrent audience requests launch only one browser process", async () => {
        await withDeck(VALID_DECK, async ({ dir, file }) => {
          let stop;
          let publishUrl;
          let spawnCount = 0;
          let terminateCount = 0;
          const until = new Promise((resolve) => {
            stop = resolve;
          });
          const urlReady = new Promise((resolve) => {
            publishUrl = resolve;
          });
          const running = applicationCommand(
            {
              file,
              workspace: dir,
              open: false,
              until,
            },
            {
              print: (message) => {
                const match = /^  url:\s+(.+)$/.exec(message);
                if (match) publishUrl(match[1]);
              },
              status: () => {},
            },
            {
              findChromiumBrowser: () => "browser",
              mkdtemp: async () => "profile",
              rm: async () => {},
              spawn: () => {
                spawnCount += 1;
                const process = new EventEmitter();
                process.exitCode = null;
                process.signalCode = null;
                process.killed = false;
                queueMicrotask(() => process.emit("spawn"));
                return process;
              },
              terminateProcessTree: async (process) => {
                terminateCount += 1;
                process.exitCode = 0;
              },
            },
          );
          const url = await urlReady;
          const request = () =>
            fetch(new URL("present", url), {
              method: "POST",
              headers: { origin: new URL(url).origin },
            }).then((response) => response.json());
          const results = await Promise.all([request(), request()]);
          assert.equal(spawnCount, 1);
          assert.deepEqual(
            results.map((result) => result.alreadyRunning).sort(),
            [false, true],
          );
          stop();
          await running;
          assert.equal(terminateCount, 1);
        });
      });
      const urlReady = new Promise((resolve) => {
        publishUrl = resolve;
      });
      const running = applicationCommand(
        {
          file,
          workspace: dir,
          live: true,
          open: false,
          until,
        },
        {
          print: (message) => {
            const match = /^  url:\s+(.+)$/.exec(message);
            if (match) publishUrl(match[1]);
          },
          status: () => {},
        },
      );
      const url = await urlReady;
      const changed = await fetch(new URL("source-mode", url), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: new URL(url).origin,
        },
        body: JSON.stringify({ mode: "snapshot" }),
      });
      assert.equal(changed.status, 200);
      stop();
      assert.equal((await running).sourceMode, "snapshot");
    });
  });
});

test("preview and present stream one bounded ready event with a stable schema", async () => {
  await withDeck(VALID_DECK, async ({ dir, file }) => {
    for (const [operation, sourceMode] of [["preview", "snapshot"], ["present", "live"]]) {
      const io = capture();
      io.until = Promise.resolve();
      assert.equal(
        await run([
          operation,
          file,
          "--workspace",
          dir,
          "--no-open",
          "--json-lines",
          ...(operation === "present" ? ["--watch"] : []),
        ], io),
        EXIT_OK,
      );
      const lines = io.stdout().split("\n");
      assert.equal(lines.length, 1);
      const event = JSON.parse(lines[0]);
      assert.deepEqual(Object.keys(event), [
        "type",
        "url",
        "operation",
        "workspace",
        "sourceMode",
        "version",
      ]);
      assert.equal(event.type, "ready");
      assert.equal(event.operation, operation);
      assert.equal(event.workspace, dir);
      assert.equal(event.sourceMode, sourceMode);
      assert.match(event.version, /^\d+\.\d+\.\d+/);
      assert.equal(new URL(event.url).searchParams.has("presenter"), operation === "present");
      assert.equal(io.stderr(), "");
    }
  });
});

test("host-targeted preview streams an Architecture Editor event", async () => {
  await withDeck(ARCHITECTURE_DECK, async ({ dir, file }) => {
    const lines = [];
    const waiters = [];
    const nextLine = () => lines.length
      ? Promise.resolve(lines.shift())
      : new Promise((resolve) => waiters.push(resolve));
    let stop;
    const io = {
      out: (text) => {
        const waiter = waiters.shift();
        if (waiter) waiter(text);
        else lines.push(text);
      },
      err: () => {},
      until: new Promise((resolve) => {
        stop = resolve;
      }),
    };
    const running = run([
      "preview",
      file,
      "--workspace",
      dir,
      "--watch",
      "--no-open",
      "--json-lines",
      "--architecture-editor-target",
      "host",
    ], io);
    try {
      const ready = JSON.parse(await nextLine());
      const response = await fetch(new URL("architecture-editor/open", ready.url), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: new URL(ready.url).origin,
        },
        body: JSON.stringify({ index: 0, block: 0 }),
      });
      assert.deepEqual(await response.json(), { ok: true, openedByHost: true });
      const event = JSON.parse(await nextLine());
      assert.equal(event.type, "architecture-editor");
      assert.equal(event.version, ready.version);
      assert.equal(event.previewUrl, ready.url);
      assert.match(event.url, /^http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9_-]{16,}\/$/);
    } finally {
      stop();
      assert.equal(await running, EXIT_OK);
    }
  });
});

test("--json-lines is preview/present-only and cannot be combined with --json", async () => {
  const invalidCommand = capture();
  assert.equal(
    await run(["validate", "slides.md", "--json-lines"], invalidCommand),
    EXIT_USAGE,
  );
  assert.match(invalidCommand.stdout(), /"ok":false/);
  assert.match(invalidCommand.stdout(), /only valid for preview and present/);
  assert.equal(invalidCommand.stderr(), "");

  await withDeck(VALID_DECK, async ({ file }) => {
    const incompatible = capture();
    assert.equal(
      await run(["preview", file, "--no-open", "--json", "--json-lines"], incompatible),
      EXIT_USAGE,
    );
    assert.match(incompatible.stdout(), /cannot be combined/);
    assert.equal(incompatible.stderr(), "");
  });
});

test("preview and present identify their operation in terminal output", async () => {
  await withDeck(VALID_DECK, async ({ file }) => {
    const previewIo = capture();
    previewIo.until = Promise.resolve();
    assert.equal(await run(["preview", file, "--no-open"], previewIo), EXIT_OK);
    assert.match(previewIo.stdout(), /MarkdStage is previewing/);

    const presentIo = capture();
    presentIo.until = Promise.resolve();
    assert.equal(await run(["present", file, "--no-open"], presentIo), EXIT_OK);
    assert.match(presentIo.stdout(), /MarkdStage is presenting/);
  });
});

test("present starts at the presenter view URL", async () => {
  await withDeck(VALID_DECK, async ({ file }) => {
    const io = capture();
    io.until = Promise.resolve();
    assert.equal(
      await run(["present", file, "--no-open", "--json"], io),
      EXIT_OK,
    );
    assert.equal(new URL(JSON.parse(io.stdout()).url).searchParams.get("presenter"), "1");
  });

  await test("preview starts at slide view with snapshot refresh by default", async () => {
    await withDeck(VALID_DECK, async ({ file }) => {
      const io = capture();
      io.until = Promise.resolve();
      assert.equal(
        await run(["preview", file, "--no-open", "--json"], io),
        EXIT_OK,
      );
      const report = JSON.parse(io.stdout());
      assert.equal(new URL(report.url).searchParams.has("presenter"), false);
      assert.equal(report.sourceMode, "snapshot");
      assert.equal(report.viewMode, "scroll");
      assert.equal(new URL(report.url).searchParams.has("view"), false);
    });
  });

  await test("preview --view slide is reflected in the URL and JSON", async () => {
    await withDeck(VALID_DECK, async ({ file }) => {
      const io = capture();
      io.until = Promise.resolve();
      assert.equal(
        await run(["preview", file, "--no-open", "--json", "--view", "slide"], io),
        EXIT_OK,
      );
      const report = JSON.parse(io.stdout());
      assert.equal(report.viewMode, "slide");
      assert.equal(new URL(report.url).searchParams.get("view"), "slide");
    });
  });

  await test("preview rejects an invalid --view value", async () => {
    await withDeck(VALID_DECK, async ({ file }) => {
      const io = capture();
      io.until = Promise.resolve();
      assert.notEqual(
        await run(["preview", file, "--no-open", "--view", "grid"], io),
        EXIT_OK,
      );
    });
  });

  await test("preview rejects an invalid --export-open-target value", async () => {
    await withDeck(VALID_DECK, async ({ file }) => {
      const io = capture();
      io.until = Promise.resolve();
      assert.notEqual(
        await run(["preview", file, "--no-open", "--export-open-target", "window"], io),
        EXIT_OK,
      );
      assert.match(io.stdout() + io.stderr(), /--export-open-target must be one of: page, host/);
    });
  });
});

test("presentation server exposes audience-view controls", async () => {
  await withDeck(VALID_DECK, async ({ file }) => {
    let running = false;
    const calls = [];
    const presenter = {
      isRunning: () => running,
      open: async () => {
        calls.push("open");
        running = true;
        return { alreadyRunning: false };
      },
      close: async () => {
        calls.push("close");
        running = false;
        return { stopped: true };
      },
    };
    await withDeckServer({ file, presenter }, async (_session, server) => {
      const state = await fetch(new URL("state", server.url)).then((response) => response.json());
      assert.equal(state.presenterViewAvailable, true);
      assert.equal(state.presenterWindowAvailable, true);

      const origin = new URL(server.url).origin;
      const opened = await fetch(new URL("present", server.url), {
        method: "POST",
        headers: { Origin: origin },
      }).then((response) => response.json());
      assert.equal(opened.ok, true);

      const closed = await fetch(new URL("present", server.url), {
        method: "DELETE",
        headers: { Origin: origin },
      }).then((response) => response.json());
      assert.equal(closed.ok, true);
      assert.deepEqual(calls, ["open", "close"]);
    });
  });
});

test("guide prints canonical topics and rejects unknown ones", async () => {
  const io = capture();
  assert.equal(await run(["guide", "architecture-dsl"], io), EXIT_OK);
  assert.match(io.stdout(), /Architecture DSL/);

  const io2 = capture();
  assert.equal(await run(["guide", "nope"], io2), EXIT_USAGE);
  assert.match(io2.stderr(), /Unknown guide topic/);
});

test("guide exposes Archify imports in default, overview, and slide-format output", async () => {
  for (const args of [["guide"], ["guide", "overview"]]) {
    const io = capture();
    assert.equal(await run(args, io), EXIT_OK);
    assert.match(io.stdout(), /`archify` fence/);
    assert.match(io.stdout(), /markdstage guide slide-format/);
  }

  const io = capture();
  assert.equal(await run(["guide", "slide-format", "--json"], io), EXIT_OK);
  const report = JSON.parse(io.stdout());
  assert.equal(report.topic, "slide-format");
  assert.match(report.content, /```archify\nassets\/checkout-architecture\.svg\n```/);
  assert.match(report.content, /do not validate imported Archify\s+SVGs/);
});

test("skill check reports drift in an empty directory", async () => {
  const dir = await mkdtemp(join(tmpdir(), "markdstage-skill-test-"));
  try {
    const io = capture();
    assert.equal(await run(["skill", "check", "--root", dir], io), EXIT_ISSUES);
    assert.match(io.stdout(), /out of date/);

    const io2 = capture();
    assert.equal(await run(["skill", "install", "--root", dir], io2), EXIT_OK);

    const io3 = capture();
    assert.equal(await run(["skill", "check", "--root", dir], io3), EXIT_OK);
    assert.match(io3.stdout(), /up to date/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("--version prints the package version", async () => {
  const io = capture();
  assert.equal(await run(["--version"], io), EXIT_OK);
  assert.match(io.stdout(), /^\d+\.\d+\.\d+/);
});
