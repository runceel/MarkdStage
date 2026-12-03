// Minimal PDF inspection utilities.
//
// Do not snapshot raw binary data because environment differences always break those comparisons.
// Inspect page geometry without binary snapshots. Browser-backed inspection also
// rasterizes the actual PDF and extracts its text when DOM checks are insufficient.
//
// Structural inspection uses Node's built-in zlib: Chromium may store objects in
// FlateDecode streams. Pixel inspection uses test-only PDF.js in the browser.

import { inflateSync } from "node:zlib";
import { fileURLToPath } from "node:url";

// PDF user space is 1/72 inch. The `@page{size:13.333333in 7.5in}` rule in slides.css corresponds
// to 960pt x 540pt (= 16:9).
export const EXPECTED_PAGE_WIDTH_PT = 13.333333 * 72;
export const EXPECTED_PAGE_HEIGHT_PT = 7.5 * 72;

function inflateStreams(raw) {
  const parts = [];
  const pattern = /stream\r?\n/g;
  let match;
  while ((match = pattern.exec(raw)) !== null) {
    const start = match.index + match[0].length;
    const end = raw.indexOf("endstream", start);
    if (end < 0) break;
    const slice = Buffer.from(raw.slice(start, end), "latin1");
    try {
      parts.push(inflateSync(slice).toString("latin1"));
    } catch (_) {
      // Skip uncompressed streams and streams that use another filter.
    }
    pattern.lastIndex = end;
  }
  return parts;
}

/**
 * Extract page count and page sizes from a PDF.
 *
 * @param {Buffer} buffer Bytes returned by page.pdf()
 * @returns {{ pageCount: number, mediaBoxes: Array<{width:number,height:number}> }}
 */
export function inspectPdf(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error("inspectPdf requires a non-empty Buffer");
  }
  if (buffer.subarray(0, 5).toString("latin1") !== "%PDF-") {
    throw new Error("Not a PDF: missing %PDF- header");
  }

  const raw = buffer.toString("latin1");
  const corpus = [raw, ...inflateStreams(raw)].join("\n");

  // Prefer /Count under /Type /Pages; otherwise count occurrences of /Type /Page.
  let pageCount = 0;
  const countMatch = corpus.match(/\/Type\s*\/Pages\b[^>]*?\/Count\s+(\d+)/);
  if (countMatch) {
    pageCount = Number(countMatch[1]);
  } else {
    pageCount = (corpus.match(/\/Type\s*\/Page(?![sA-Za-z])/g) || []).length;
  }

  const mediaBoxes = [];
  const boxPattern =
    /\/MediaBox\s*\[\s*(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s*\]/g;
  let box;
  while ((box = boxPattern.exec(corpus)) !== null) {
    const [, x0, y0, x1, y1] = box.map(Number);
    mediaBoxes.push({ width: x1 - x0, height: y1 - y0 });
  }

  return { pageCount, mediaBoxes };
}

/** Return whether a page is effectively 16:9 (960pt x 540pt), allowing rounding error. */
export function isSixteenByNinePage({ width, height }, tolerancePt = 2) {
  return (
    Math.abs(width - EXPECTED_PAGE_WIDTH_PT) <= tolerancePt &&
    Math.abs(height - EXPECTED_PAGE_HEIGHT_PT) <= tolerancePt
  );
}

/** Rasterize each real PDF page in the test browser, without native PDF tools. */
export async function inspectPdfPages(page, buffer) {
  const modules = new Map(["pdf.mjs", "pdf.worker.mjs"].map((name) =>
    [name, fileURLToPath(import.meta.resolve(`pdfjs-dist/build/${name}`))]));
  const pattern = "**/__markdstage_pdf_test__/*.mjs";
  const serveModule = async (route) => {
    const name = new URL(route.request().url()).pathname.split("/").at(-1);
    if (!modules.has(name)) throw new Error(`Unexpected PDF test module: ${name}`);
    await route.fulfill({ path: modules.get(name), contentType: "text/javascript" });
  };
  await page.route(pattern, serveModule);
  try {
    return await page.evaluate(async (base64) => {
      const pdfjs = await import("/__markdstage_pdf_test__/pdf.mjs");
      pdfjs.GlobalWorkerOptions.workerSrc = "/__markdstage_pdf_test__/pdf.worker.mjs";
      const task = pdfjs.getDocument({
        data: Uint8Array.from(atob(base64), (character) => character.charCodeAt(0)),
      });
      try {
        const pdf = await task.promise;
        const pages = [];
        for (let index = 1; index <= pdf.numPages; index++) {
          const sheet = await pdf.getPage(index);
          const viewport = sheet.getViewport({ scale: 1 });
          const canvas = document.createElement("canvas");
          canvas.width = Math.ceil(viewport.width);
          canvas.height = Math.ceil(viewport.height);
          const context = canvas.getContext("2d");
          await sheet.render({ canvasContext: context, viewport }).promise;
          const content = await sheet.getTextContent();
          const text = content.items.filter((item) => typeof item.str === "string" && item.str.trim());
          pages.push({
            width: viewport.width, height: viewport.height,
            corners: [[2, 2], [canvas.width - 3, 2], [2, canvas.height - 3],
              [canvas.width - 3, canvas.height - 3]].map(([x, y]) =>
              [...context.getImageData(x, y, 1, 1).data]),
            text: text.map((item) => item.str).join("\n"),
            textLeft: Math.min(...text.map((item) => item.transform[4])),
            textRight: Math.max(...text.map((item) => item.transform[4] + item.width)),
            textTop: Math.min(...text.map((item) => viewport.height - item.transform[5] - item.height)),
            textBottom: Math.max(...text.map((item) => viewport.height - item.transform[5])),
          });
          sheet.cleanup();
        }
        return pages;
      } finally {
        await task.destroy();
      }
    }, buffer.toString("base64"));
  } finally {
    await page.unroute(pattern, serveModule);
  }
}
