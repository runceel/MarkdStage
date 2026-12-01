// Document mode (ADR 0012): `format: document` prints as automatically paginated A4 portrait
// pages and previews as one continuous A4-width page. Slides remain 16:9 (see print.spec.mjs).

import { expect, test } from "@playwright/test";

import { startHarness } from "../harness/server.mjs";
import { waitForPrintReady } from "../utils/ready.mjs";
import { inspectPdf, isSixteenByNinePage } from "../utils/pdf.mjs";

const A4_WIDTH_PT = (210 / 25.4) * 72;
const A4_HEIGHT_PT = (297 / 25.4) * 72;
const PARAGRAPH = "Document mode keeps normal Markdown flow on A4 portrait pages. ".repeat(12);
const SECTIONS = Array.from({ length: 10 }, (_, index) =>
  [`## Section ${index + 1}`, "", PARAGRAPH, "", "- first", "- second", ""].join("\n"));

const DOCUMENT = [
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
  ...SECTIONS,
  "| Column | Value |",
  "|---|---|",
  `| wide | ${"cell ".repeat(60)} |`,
  "",
  "```mermaid",
  "flowchart LR",
  "  A-->B",
  "```",
  "",
].join("\n");

function isA4Portrait({ width, height }, tolerancePt = 2) {
  return Math.abs(width - A4_WIDTH_PT) <= tolerancePt && Math.abs(height - A4_HEIGHT_PT) <= tolerancePt;
}

test("document print mode paginates one continuous flow onto multiple A4 portrait pages", async ({ page }) => {
  const harness = await startHarness({ slides: [DOCUMENT], theme: "light" });
  try {
    await page.goto(`${harness.url}/?print=1&token=${encodeURIComponent(harness.printToken)}`, { waitUntil: "load" });
    await waitForPrintReady(page);
    expect(harness.printReports[0].status).toBe("ready");
    expect(harness.printReports[0].layout.format).toBe("document");

    await expect(page.locator("#stage > .deck")).toHaveCount(1);
    await expect(page.locator("#stage > .deck.document-page hr")).toHaveCount(1);
    await expect(page.locator("#stage > .deck.document-page pre.mermaid svg, #stage > .deck.document-page .mermaid svg"))
      .not.toHaveCount(0);
    await expect(page.locator("#stage .backcover, #stage footer")).toHaveCount(0);

    await page.emulateMedia({ media: "print" });
    // Content must fit the A4 content width (210mm - 2 x 16mm margins) without horizontal overflow.
    const overflow = await page.locator("#stage > .deck").evaluate((deck) => deck.scrollWidth - deck.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);

    const pdf = await page.pdf({ printBackground: true, preferCSSPageSize: true });
    const summary = inspectPdf(pdf);
    expect(summary.pageCount).toBeGreaterThan(1);
    expect(summary.mediaBoxes.length).toBeGreaterThan(0);
    for (const box of summary.mediaBoxes) {
      expect(isA4Portrait(box), `A4 portrait page, got ${box.width}x${box.height}`).toBe(true);
      expect(isSixteenByNinePage(box)).toBe(false);
    }
  } finally {
    await harness.close();
  }
});

test("document preview is a continuous A4-width page without slide controls", async ({ page }) => {
  const harness = await startHarness({ slides: [DOCUMENT], theme: "light" });
  try {
    await page.goto(harness.url, { waitUntil: "load" });
    const frame = page;
    const deck = frame.locator("#stage > .deck.document-page");
    await expect(deck).toHaveCount(1);
    await expect(frame.locator("body")).toHaveClass(/document-mode/);
    await expect(deck.locator("hr")).toHaveCount(1);
    await expect(frame.locator("#navExportPptx")).toBeHidden();
    await expect(frame.locator("#navPresent")).toBeHidden();
    const size = await deck.evaluate((element) => ({
      width: element.offsetWidth, height: element.scrollHeight,
    }));
    expect(Math.abs(size.width - 794)).toBeLessThanOrEqual(2);
    expect(size.height).toBeGreaterThan(1123);
  } finally {
    await harness.close();
  }
});
