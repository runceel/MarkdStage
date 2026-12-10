import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, toNamespacedPath } from "node:path";
import test from "node:test";

import { openExportFile } from "../hosts/node/open-export.mjs";

test("opens an export under a Windows namespaced workspace using its canonical path", {
  skip: process.platform !== "win32",
}, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "markdstage-open-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "export with spaces.pdf");
  await writeFile(file, "%PDF-");
  const calls = [];
  const result = await openExportFile(toNamespacedPath(root), toNamespacedPath(file), (command, args) => {
    calls.push({ command, args });
    const child = new EventEmitter();
    child.unref = () => {};
    queueMicrotask(() => child.emit("spawn"));
    return child;
  });
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(calls, [{ command: "explorer.exe", args: [await realpath(file)] }]);
  await assert.rejects(openExportFile(toNamespacedPath(root), toNamespacedPath(join(root, "..", "outside.pdf"))),
    { code: "invalid_export_path" });
});

test("an export symlink cannot escape the workspace", async (t) => {
  const parent = await mkdtemp(join(tmpdir(), "markdstage-open-link-"));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const outside = join(parent, "outside.pdf");
  const root = join(parent, "workspace");
  await mkdir(root);
  await writeFile(outside, "%PDF-");
  try {
    await symlink(outside, join(root, "escape.pdf"), "file");
  } catch (error) {
    if (error.code === "EPERM") return t.skip("Creating symlinks requires permission.");
    throw error;
  }
  await assert.rejects(openExportFile(root, "escape.pdf"), { code: "export_not_found" });
});
