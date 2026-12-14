// PDF/PowerPoint export, PNG capture, and fixed 16:9 layout inspection.
//
// The Canvas Extension and the MarkdStage CLI share this implementation so both
// produce byte-identical output. Callers provide a session object with:
//   url, workspaceRoot, sourceName, slides, markdown, mode, index, theme,
//   themeLocked, customThemeCss, customThemeMeta, exportJobs (Map), exporting,
//   and an optional log(message, level) function.

import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { tmpdir } from "node:os";
import { MarkdStageError } from "./errors.mjs";
import { sanitizeLayoutReport } from "./layout-report.mjs";
import {
  MAX_CAPTURE_SLIDES, assertSlideOutputSupported, createOutputSnapshot, createOutputJob,
  preparePptxPackageModel as preparePortablePptxPackageModel, selectLayoutResults, normalizeCaptureIndexes,
  buildValidatedPptx, pptxFallbackReport, pptxAdaptiveCardReport, adaptiveCardOutputReport,
} from "./output-model.mjs";
export {
  MAX_CAPTURE_SLIDES, MAX_PPTX_ASSET_BYTES, MAX_PPTX_TOTAL_ASSET_BYTES,
  createOutputSnapshot, createOutputJob,
  selectLayoutResults, normalizeCaptureIndexes,
} from "./output-model.mjs";

export async function preparePptxPackageModel(...args) {
  const model = await preparePortablePptxPackageModel(...args);
  return { ...model, assets: model.assets.map((asset) => ({
    ...asset, data: Buffer.from(asset.data.buffer, asset.data.byteOffset, asset.data.byteLength),
  })) };
}
import {
  findChromiumBrowser,
  runCdpOutputBrowser,
  runPdfBrowser,
  runPptxOutputBrowser,
  verifyPdf,
  verifyPng,
} from "../hosts/node/browser.mjs";
import {
  prepareWorkspaceDirectory,
  preparePdfOutputDirectory,
  preparePptxOutputDirectory,
  resolveCaptureOutputDirectory,
  resolvePdfOutputPath,
  resolvePptxOutputPath,
} from "./output-paths.mjs";

function logFor(inst, message, level = "info") {
  try {
    inst.log?.(message, level);
  } catch (_) {
    /* never let logging throw */
  }
}

function diagnosticWait(label, operation) {
  if (process.env.MARKDSTAGE_CI_DIAGNOSTICS !== "1") return operation();
  const started = Date.now();
  const timer = setTimeout(() => {
    console.error(`[output-diagnostic] pid=${process.pid} waiting ${label} elapsed=${Date.now() - started}ms`);
  }, 3_000);
  timer.unref();
  return Promise.resolve().then(operation).finally(() => clearTimeout(timer));
}

function pageUrlFor(inst, params) {
  const url = new URL(inst.url);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, String(value));
  }
  return url.href;
}

async function runLayoutInspectionJob(inst, snapshot, browser, requestedIndex) {
  const token = crypto.randomUUID();
  const profileDir = await mkdtemp(join(tmpdir(), "markdstage-inspect-"));
  const job = createOutputJob(snapshot, "inspect");
  inst.exportJobs.set(token, job);
  try {
    const pageUrl = pageUrlFor(inst, {
      print: 1, token,
      ...(requestedIndex === undefined ? {} : { "layout-index": requestedIndex }),
    });
    await runCdpOutputBrowser(browser, pageUrl, profileDir, job, false);
    if (!job.layout || !Array.isArray(job.layout.slides)) {
      throw new Error("The layout renderer did not return diagnostics.");
    }
    return sanitizeLayoutReport(job.layout);
  } finally {
    inst.exportJobs.delete(token);
    await rm(profileDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function inspectLayout(inst, requestedIndex, includeFits = false) {
  if (inst.exporting) {
    throw new MarkdStageError(
      "output_in_progress",
      "Another PDF, PowerPoint, layout inspection, or PNG output job is already running for this canvas.",
    );
  }
  const snapshot = createOutputSnapshot(inst);
  if (!snapshot.slides.length) {
    throw new MarkdStageError(
      "no_deck",
      "No slides are loaded. Load a deck before inspecting layout.",
    );
  }
  assertSlideOutputSupported(snapshot.slides, "inspect");
  if (
    requestedIndex !== undefined &&
    (!Number.isInteger(requestedIndex) ||
      requestedIndex < 0 ||
      requestedIndex >= snapshot.slides.length)
  ) {
    throw new MarkdStageError(
      "slide_out_of_range",
      `Slide index must be between 0 and ${snapshot.slides.length - 1}.`,
    );
  }
  const browser = findChromiumBrowser();
  if (!browser) {
    throw new MarkdStageError(
      "layout_browser_not_found",
      "Layout inspection requires Microsoft Edge, Google Chrome, or Chromium.",
    );
  }

  inst.exporting = true;
  try {
    const layout = await runLayoutInspectionJob(inst, snapshot, browser, requestedIndex);
    return selectLayoutResults(layout, requestedIndex, Boolean(includeFits));
  } catch (error) {
    if (error instanceof MarkdStageError) throw error;
    throw new MarkdStageError(
      "layout_inspection_failed",
      error?.message || "Layout inspection failed.",
    );
  } finally {
    inst.exporting = false;
  }
}

export async function captureSlides(
  inst,
  requestedIndexes,
  requestedDirectory,
  requestedTheme,
) {
  if (inst.exporting) {
    throw new MarkdStageError(
      "output_in_progress",
      "Another PDF, PowerPoint, layout inspection, or PNG output job is already running for this canvas.",
    );
  }
  const snapshot = createOutputSnapshot(inst, requestedTheme);
  if (!snapshot.slides.length) {
    throw new MarkdStageError(
      "no_deck",
      "No slides are loaded. Load a deck before capturing PNGs.",
    );
  }
  assertSlideOutputSupported(snapshot.slides, "capture");
  const browser = findChromiumBrowser();
  if (!browser) {
    throw new MarkdStageError(
      "png_browser_not_found",
      "PNG capture requires Microsoft Edge, Google Chrome, or Chromium.",
    );
  }
  inst.exporting = true;
  const pendingFiles = [];
  try {
    let inspection = null;
    let indexes;
    if (requestedIndexes === undefined) {
      const layout = await runLayoutInspectionJob(inst, snapshot, browser);
      inspection = selectLayoutResults(layout, undefined, false);
      indexes = layout.slides
        .filter((slide) => slide.pdfClipped)
        .map((slide) => slide.index)
        .slice(0, MAX_CAPTURE_SLIDES);
      if (indexes.length === 0) {
        return {
          ok: true,
          total: snapshot.slides.length,
          captured: 0,
          issueCount: 0,
          message: "The PDF layout fits; no PNG capture is needed.",
          files: [],
        };
      }
    } else {
      indexes = normalizeCaptureIndexes(requestedIndexes, snapshot.slides.length);
    }

    const outputDirectory = resolveCaptureOutputDirectory(
      inst.workspaceRoot,
      inst.sourceName,
      requestedDirectory,
    );
    await prepareWorkspaceDirectory(inst.workspaceRoot, outputDirectory, "PNG");
    const pageDigits = Math.max(3, String(snapshot.slides.length).length);
    const files = [];

    for (const index of indexes) {
      const token = crypto.randomUUID();
      const pageNumber = String(index + 1).padStart(pageDigits, "0");
      const outputPath = join(outputDirectory, `slide-${pageNumber}.png`);
      const temporaryPath = join(outputDirectory, `.slide-${pageNumber}.${token}.tmp.png`);
      const job = createOutputJob(snapshot, "capture");
      const pageProfileDir = await mkdtemp(join(tmpdir(), "markdstage-capture-"));
      inst.exportJobs.set(token, job);
      let staged = false;
      try {
        const pageUrl = pageUrlFor(inst, { capture: 1, token, index });
        const png = await runCdpOutputBrowser(browser, pageUrl, pageProfileDir, job, true);
        if (!job.layout || !Array.isArray(job.layout.slides)) {
          throw new Error("The PNG renderer did not return layout diagnostics.");
        }
        await writeFile(temporaryPath, png);
        const image = await verifyPng(temporaryPath);
        const diagnostic = sanitizeLayoutReport(job.layout).slides[0];
        pendingFiles.push({ temporaryPath, outputPath });
        staged = true;
        files.push({
          index,
          page: index + 1,
          path: outputPath,
          ...image,
          layout: diagnostic,
        });
      } finally {
        inst.exportJobs.delete(token);
        if (!staged) await rm(temporaryPath, { force: true }).catch(() => {});
        await rm(pageProfileDir, { recursive: true, force: true }).catch(() => {});
      }
    }

    for (const file of pendingFiles) {
      await rm(file.outputPath, { force: true }).catch((error) => {
        if (error?.code !== "ENOENT") throw error;
      });
      await rename(file.temporaryPath, file.outputPath);
      file.temporaryPath = "";
    }

    return {
      ok: true,
      directory: outputDirectory,
      total: snapshot.slides.length,
      captured: files.length,
      issueCount:
        inspection?.issueCount ?? files.filter((file) => file.layout?.pdfClipped).length,
      theme: snapshot.theme,
      files,
    };
  } catch (error) {
    if (error instanceof MarkdStageError) throw error;
    throw new MarkdStageError("png_capture_failed", error?.message || "PNG capture failed.");
  } finally {
    inst.exporting = false;
    for (const file of pendingFiles) {
      if (file.temporaryPath) {
        await rm(file.temporaryPath, { force: true }).catch(() => {});
      }
    }
  }
}

export async function exportPdf(inst, requestedPath, requestedTheme) {
  if (inst.exporting) {
    throw new MarkdStageError(
      "export_in_progress",
      "Another PDF, PowerPoint, layout inspection, or PNG output job is already running for this canvas.",
    );
  }

  inst.exporting = true;
  let token = "";
  let profileDir = "";
  let temporaryOutputPath = "";

  try {
    const snapshot = createOutputSnapshot(inst, requestedTheme);
    if (!snapshot.slides.length) {
      throw new MarkdStageError(
        "no_deck",
        "No slides are loaded. Load a deck before exporting PDF.",
      );
    }

    const browser = findChromiumBrowser();
    if (!browser) {
      throw new MarkdStageError(
        "pdf_browser_not_found",
        "PDF export requires Microsoft Edge, Google Chrome, or Chromium.",
      );
    }

    const outputPath = resolvePdfOutputPath(inst.workspaceRoot, requestedPath);
    const outputParent = await preparePdfOutputDirectory(inst.workspaceRoot, outputPath);
    token = crypto.randomUUID();
    profileDir = await mkdtemp(join(tmpdir(), "markdstage-pdf-"));
    const outputBase = basename(outputPath, extname(outputPath)) || "markdstage";
    temporaryOutputPath = join(outputParent, `.${outputBase}.${token}.tmp.pdf`);
    const exportJob = createOutputJob(snapshot, "pdf");
    inst.exportJobs.set(token, exportJob);

    const pageUrl = pageUrlFor(inst, { print: 1, token });
    await runPdfBrowser(browser, pageUrl, temporaryOutputPath, profileDir, exportJob);
    if (exportJob.status !== "ready") {
      throw new Error(
        exportJob.error || "The print renderer did not finish before PDF generation.",
      );
    }
    const bytes = await verifyPdf(temporaryOutputPath);
    await rename(temporaryOutputPath, outputPath);
    temporaryOutputPath = "";
    logFor(inst, `MarkdStage: exported ${snapshot.slides.length} slides to ${outputPath}`);
    return {
      ok: true,
      format: "pdf",
      path: outputPath,
      total: snapshot.slides.length,
      theme: snapshot.theme,
      bytes,
      ...adaptiveCardOutputReport(exportJob.layout),
    };
  } catch (error) {
    if (error instanceof MarkdStageError) throw error;
    throw new MarkdStageError("pdf_export_failed", error?.message || "PDF export failed.");
  } finally {
    if (token) {
      inst.exportJobs.delete(token);
    }
    if (temporaryOutputPath) {
      await rm(temporaryOutputPath, { force: true }).catch(() => {});
    }
    inst.exporting = false;
    if (profileDir) {
      await rm(profileDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

export async function exportPptx(
    inst,
    requestedPath,
    requestedTheme,
    dependencies = {},
    options = {},
) {
    const findBrowser = dependencies.findChromiumBrowser ?? findChromiumBrowser;
    const runBrowser = dependencies.runPptxOutputBrowser ?? runPptxOutputBrowser;
    const prepareModel = dependencies.preparePptxPackageModel ?? preparePptxPackageModel;
    if (inst.exporting) {
      throw new MarkdStageError(
        "export_in_progress",
        "Another PDF, PowerPoint, layout inspection, or PNG output job is already running for this canvas.",
      );
    }
    inst.exporting = true;
    let token = "";
    let profileDir = "";
    let temporaryOutputPath = "";

    try {
      const snapshot = createOutputSnapshot(inst, requestedTheme);
      if (!snapshot.slides.length) {
        throw new MarkdStageError(
          "no_deck",
          "No slides are loaded. Load a deck before exporting PowerPoint.",
        );
      }
      assertSlideOutputSupported(snapshot.slides, "pptx");

      const browser = findBrowser();
      if (!browser) {
        throw new MarkdStageError(
          "pptx_browser_not_found",
          "PowerPoint export requires Microsoft Edge, Google Chrome, or Chromium.",
        );
      }

      const outputPath = resolvePptxOutputPath(inst.workspaceRoot, requestedPath);
      const outputParent = await preparePptxOutputDirectory(inst.workspaceRoot, outputPath);
      token = crypto.randomUUID();
      profileDir = await mkdtemp(join(tmpdir(), "markdstage-pptx-"));
      const outputBase = basename(outputPath, extname(outputPath)) || "markdstage";
      temporaryOutputPath = join(outputParent, `.${outputBase}.${token}.tmp.pptx`);
      const job = createOutputJob(snapshot, "pptx", options);
      inst.exportJobs.set(token, job);

      const pageUrl = pageUrlFor(inst, { pptx: 1, token });
      const { model, layoutArtworks, slideFallbackImages } = await diagnosticWait("PowerPoint browser", () => runBrowser(
        browser,
        pageUrl,
        profileDir,
        job,
        snapshot.slides.length,
      ));
      const packageModel = await diagnosticWait("PowerPoint package model", () => prepareModel(
        inst,
        model,
        layoutArtworks,
        slideFallbackImages,
      ));
      const buffer = buildValidatedPptx(model, packageModel, snapshot.slides.length,
        model.slides[0]?.title || outputBase, dependencies);

      await diagnosticWait("PowerPoint write", () => writeFile(temporaryOutputPath, buffer));
      await diagnosticWait("PowerPoint rename", () => rename(temporaryOutputPath, outputPath));
      temporaryOutputPath = "";
      const fallbacks = pptxFallbackReport(model);
      logFor(
        inst,
        `MarkdStage: exported ${snapshot.slides.length} slides to ${outputPath} (${fallbacks.length} fallbacks)`,
      );
      return {
        ok: true,
        format: "pptx",
        path: outputPath,
        total: snapshot.slides.length,
        theme: snapshot.theme,
        bytes: buffer.length,
        fallbackCount: fallbacks.length,
        fallbacks,
        ...pptxAdaptiveCardReport(model),
      };
    } catch (error) {
      if (error instanceof MarkdStageError) throw error;
      throw new MarkdStageError(
        "pptx_export_failed",
        error?.message || "PowerPoint export failed.",
      );
    } finally {
      if (token) {
        inst.exportJobs.delete(token);
      }
      if (temporaryOutputPath) {
        await rm(temporaryOutputPath, { force: true }).catch(() => {});
      }
      inst.exporting = false;
      if (profileDir) {
        await diagnosticWait("PowerPoint profile cleanup", () =>
          rm(profileDir, { recursive: true, force: true })).catch(() => {});
    }
  }
}
