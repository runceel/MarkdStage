import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join, toNamespacedPath } from "node:path";
import {
  readArchitectureSourceTarget,
  resolveArchitectureSourceTarget,
  saveArchitectureSource,
} from "../runtime/architecture-source.mjs";

const INVALID = JSON.stringify({
  elements: [
    {
      type: "node", id: "a", x: 40, y: 40, width: 200, height: 120,
      label: "unsupported", subtitle: "unsupported",
    },
    { type: "node", id: "b", x: 400, y: 40, width: 200, height: 120 },
    { type: "connector", from: "a", to: "b", direction: "unsupported", text: "unsupported" },
  ],
});
const markdown = (source) => `# Diagram\r\n\r\n\`\`\`architecture\r\n${source}\r\n\`\`\`\r\n`;

async function withSource(source, run) {
  const dir = await mkdtemp(join(process.cwd(), ".test-architecture-source-"));
  const file = join(dir, "slides.md");
  const content = markdown(source);
  await writeFile(file, content, "utf8");
  try {
    await run({ dir, file, content });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

for (const variant of ["namespaced", "lowercase-drive", "namespaced-lowercase-drive"]) {
  test(`Windows ${variant} workspace paths support reading and saving`, {
    skip: process.platform !== "win32",
  }, async () => {
    await withSource('{"elements":[]}', async ({ dir, file, content }) => {
      const workspaceRoot = variant.includes("lowercase-drive")
        ? dir.replace(/^[A-Z]:/i, (drive) => drive.toLowerCase())
        : dir;
      const root = variant.startsWith("namespaced") ? toNamespacedPath(workspaceRoot) : workspaceRoot;
      const loaded = await readArchitectureSourceTarget(root, "slides.md", 0);
      assert.equal(loaded.path, await realpath(file));
      assert.equal(loaded.relativePath, "slides.md");
      assert.equal(loaded.markdown, content);
      const source = '{"elements":[{"type":"node","id":"a","x":20,"y":30,"width":200,"height":120}]}';
      const saved = await saveArchitectureSource({
        workspaceRoot: root, sourcePath: "slides.md", sourceFile: join(root, "slides.md"),
        blockIndex: 0, source, expectedMarkdown: content,
      });
      assert.equal(saved.ok, true, saved.message);
      assert.equal(saved.sourcePath, "slides.md");
      assert.equal(await readFile(file, "utf8"), markdown(source));
    });
  });
}

test("Windows UNC aliases preserve path case and reject ambiguous names", {
  skip: process.platform !== "win32",
}, async (t) => {
  let canonicalSource = "\\\\server\\share\\workspace\\slides.md";
  t.mock.method(fs, "realpath", async (path) =>
    path.endsWith("slides.md") ? canonicalSource : "\\\\server\\share\\workspace");
  t.mock.method(fs, "stat", async () => ({ isFile: () => true, size: 0, mode: 0 }));
  syncBuiltinESMExports();
  try {
    const root = "\\\\?\\UNC\\server\\share\\workspace";
    const target = await resolveArchitectureSourceTarget(root, "slides.md");
    assert.equal(target.path, canonicalSource);
    canonicalSource = "\\\\server\\share\\workspace\\Slides.md";
    await assert.rejects(resolveArchitectureSourceTarget(root, "slides.md"), { code: "invalid_source_path" });

    canonicalSource = "\\\\server\\share\\workspace\\unsafe.\\slides.md";
    await assert.rejects(resolveArchitectureSourceTarget(root, "unsafe.\\slides.md"), {
      code: "invalid_source_path",
    });
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});

test("source paths reject traversal outside the workspace", async () => {
  await withSource('{"elements":[]}', async ({ dir }) => {
    await assert.rejects(resolveArchitectureSourceTarget(dir, "../slides.md"), {
      code: "invalid_source_path",
    });
  });
});

for (const outside of [false, true]) {
  test(`source paths reject directory links ${outside ? "outside" : "inside"} the workspace`, async () => {
    await withSource('{"elements":[]}', async ({ dir, file, content }) => {
      const workspace = join(dir, "workspace");
      const target = outside ? dir : join(workspace, "target");
      await mkdir(target, { recursive: true });
      await mkdir(workspace, { recursive: true });
      const targetFile = outside ? file : join(target, "slides.md");
      if (!outside) await writeFile(targetFile, content);
      await symlink(target, join(workspace, "linked"), process.platform === "win32" ? "junction" : "dir");
      const root = process.platform === "win32" ? toNamespacedPath(workspace) : workspace;
      await assert.rejects(
        resolveArchitectureSourceTarget(root, join("linked", "slides.md")),
        { code: "invalid_source_path" },
      );
      const saved = await saveArchitectureSource({
        workspaceRoot: root, sourcePath: join("linked", "slides.md"), blockIndex: 0,
        source: '{"elements":[]}', expectedMarkdown: content,
      });
      assert.equal(saved.ok, false);
      assert.equal(saved.error, "source_changed");
      assert.equal(await readFile(targetFile, "utf8"), content);
    });
  });
}

test("saving rejects a different source file even when its contents match", async () => {
  await withSource('{"elements":[]}', async ({ dir, file, content }) => {
    const otherFile = join(dir, "other.md");
    await writeFile(otherFile, content);
    const saved = await saveArchitectureSource({
      workspaceRoot: dir, sourcePath: "slides.md", sourceFile: otherFile, blockIndex: 0,
      source: '{"elements":[{"type":"node","id":"a","x":20,"y":30,"width":200,"height":120}]}',
      expectedMarkdown: content,
    });
    assert.equal(saved.ok, false);
    assert.equal(saved.error, "source_changed");
    assert.equal(await readFile(file, "utf8"), content);
    assert.equal(await readFile(otherFile, "utf8"), content);
  });
});

test("invalid source save propagates all diagnostics and leaves the file untouched", async () => {
  await withSource('{"elements":[]}', async ({ dir, file, content }) => {
    const before = await stat(file);
    const result = await saveArchitectureSource({
      workspaceRoot: dir,
      sourcePath: "slides.md",
      sourceFile: file,
      blockIndex: 0,
      source: INVALID,
      expectedMarkdown: content,
    });
    assert.equal(result.ok, false);
    assert.equal(result.error, "invalid_architecture");
    assert.equal(result.diagnostic.code, "unknown_field");
    assert.equal(result.diagnostic.pointer, "/elements/0/label");
    assert.equal(result.message, result.diagnostic.message);
    assert.equal(result.validation.valid, false);
    assert.equal(result.validation.diagnostics.length, 4);
    assert.equal(result.validation.model, undefined);
    assert.equal(await readFile(file, "utf8"), content);
    const after = await stat(file);
    assert.equal(after.mtimeMs, before.mtimeMs);
    assert.equal(after.ino, before.ino);
    assert.deepEqual(await readdir(dir), ["slides.md"]);
  });
});

test("invalid source reads preserve primary diagnostics and the canonical validation report", async () => {
  await withSource(INVALID, async ({ dir, file, content }) => {
    await assert.rejects(readArchitectureSourceTarget(dir, "slides.md", 0), (error) => {
      assert.equal(error.code, "invalid_architecture");
      assert.equal(error.diagnostic.code, "unknown_field");
      assert.equal(error.validation.diagnostics.length, 4);
      assert.equal(error.validation.valid, false);
      assert.equal(error.message, error.diagnostic.message);
      return true;
    });
    assert.equal(await readFile(file, "utf8"), content);
  });
});

test("reading and saving auto sizes and coordinate endpoints preserves the original DSL", async () => {
  const source = JSON.stringify({ elements: [
    { type: "node", id: "auto", x: 20, y: 30, width: "auto", height: "auto", text: "Auto",
      style: { textAlign: "left", autoFit: "none" } },
    { type: "connector", from: { x: 0, y: 0 }, to: "auto" },
  ] });
  await withSource(source, async ({ dir, file, content }) => {
    const loaded = await readArchitectureSourceTarget(dir, "slides.md", 0);
    assert.equal(loaded.source.trimEnd(), source);
    const saved = await saveArchitectureSource({
      workspaceRoot: dir, sourcePath: "slides.md", sourceFile: file, blockIndex: 0,
      source: loaded.source, expectedMarkdown: content,
    });
    assert.equal(saved.ok, true);
    assert.equal(await readFile(file, "utf8"), content);
  });
});
