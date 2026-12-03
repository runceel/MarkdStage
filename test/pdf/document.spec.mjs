// Document mode (ADR 0012): `format: document` prints as automatically paginated A4 portrait
// pages and previews as one continuous A4-width page. Slides remain 16:9 (see print.spec.mjs).

import { chromium, expect, test } from "@playwright/test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";

import { startHarness } from "../harness/server.mjs";
import { createDeckSession } from "../../.github/extensions/markdstage/runtime/deck-session.mjs";
import { startPresentationServer } from "../../.github/extensions/markdstage/hosts/node/presentation-server.mjs";
import { waitForPrintReady } from "../utils/ready.mjs";
import { inspectPdf, inspectPdfPages, isSixteenByNinePage } from "../utils/pdf.mjs";

const PATH_KEY = Object.keys(process.env).find((key) => key.toLowerCase() === "path") || "PATH";
const ORIGINAL_PATH = process.env[PATH_KEY];
test.beforeAll(() => {
  // Production browser discovery also needs the installed test browser in CI.
  process.env[PATH_KEY] = [dirname(chromium.executablePath()), ORIGINAL_PATH].filter(Boolean).join(delimiter);
});
test.afterAll(() => {
  if (ORIGINAL_PATH === undefined) delete process.env[PATH_KEY];
  else process.env[PATH_KEY] = ORIGINAL_PATH;
});

const A4_WIDTH_PT = (210 / 25.4) * 72;
const A4_HEIGHT_PT = (297 / 25.4) * 72;
const PARAGRAPH = "Document mode keeps normal Markdown flow on A4 portrait pages. ".repeat(12);
const SECTIONS = Array.from({ length: 10 }, (_, index) =>
  [`## Section ${index + 1}`, "", PARAGRAPH, "", "- first", "- second", ""].join("\n"));
const WIDE_TABLE_HEADERS = Array.from({ length: 40 }, (_, index) => `Column${index + 1}`);
const WIDE_TABLE = [
  `| ${WIDE_TABLE_HEADERS.join(" | ")} |`,
  `| ${WIDE_TABLE_HEADERS.map(() => "---").join(" | ")} |`,
  `| ${WIDE_TABLE_HEADERS.map((_, index) => `value${index + 1}`).join(" | ")} |`,
].join("\n");
const VERY_WIDE_TABLE_HEADERS = Array.from({ length: 80 }, (_, index) => `Field${index + 1}`);
const VERY_WIDE_TABLE = [
  `| ${VERY_WIDE_TABLE_HEADERS.join(" | ")} |`,
  `| ${VERY_WIDE_TABLE_HEADERS.map(() => "---").join(" | ")} |`,
  `| ${VERY_WIDE_TABLE_HEADERS.map((_, index) => `entry${index + 1}`).join(" | ")} |`,
].join("\n");
const DOCUMENT = [
  "---",
  "format: document",
  "---",
  `# ${"unbroken-heading-token-".repeat(12)}`,
  "",
  "Intro.",
  "",
  "---",
  "",
  "After the rule.",
  "",
  ...SECTIONS,
  `An unbroken URL and inline-code token must wrap: https://example.test/${"long-path-segment-".repeat(12)} \`${"inline-code-token-".repeat(12)}\`.`,
  "",
  WIDE_TABLE,
  "",
  VERY_WIDE_TABLE,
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

for (const { name, theme, tokens, background, rgb } of [
  { name: "built-in light", theme: "light", background: "rgb(255, 255, 255)", rgb: [255, 255, 255] },
  { name: "built-in dark", theme: "dark", background: "rgb(14, 17, 23)", rgb: [14, 17, 23] },
  {
    name: "custom light", theme: "custom", tokens: "--bg:#fff8ed;--fg:#26344a;",
    background: "rgb(255, 248, 237)", rgb: [255, 248, 237],
  },
  {
    name: "custom dark", theme: "custom", tokens: "--bg:#101827;--fg:#f8fbff;",
    background: "rgb(16, 24, 39)", rgb: [16, 24, 39],
  },
  {
    name: "explicit print", theme: "custom",
    tokens: "--bg:#fff8ed;--fg:#26344a;--print-slide-bg:#e8ddff;",
    background: "rgb(232, 221, 255)", rgb: [232, 221, 255],
  },
]) {
  test(`document ${name} theme fills every PDF page including margins`, async ({ page }) => {
    const workspace = await mkdtemp(join(tmpdir(), "markdstage-document-theme-"));
    let server;
    try {
      const file = join(workspace, "report.md");
      await writeFile(file, [
        `---\nformat: document\ntheme: ${theme}`,
        ...(tokens ? ["theme-file: theme.css"] : []),
        "---", "# Themed document", ...SECTIONS,
        "```mermaid\nflowchart LR\n  A[Document draft] --> B[Document published]\n```",
        '```architecture\n{"version":1,"canvas":{"width":800,"height":180},"elements":[{"type":"node","id":"api","x":20,"y":20,"width":200,"height":100,"text":"Document API"}]}\n```',
        '```adaptive-card\n{"type":"AdaptiveCard","version":"1.5","body":[{"type":"TextBlock","text":"Document card"}]}\n```',
        "END OF DOCUMENT",
      ].join("\n\n"));
      if (tokens) await writeFile(join(workspace, "theme.css"), `:root{${tokens}}`);
      const session = await createDeckSession({ file, workspaceRoot: workspace });
      server = await startPresentationServer(session, { application: true });
      await page.goto(server.url, { waitUntil: "domcontentloaded" });
      await expect(page.locator(".document-page")).toHaveCSS("background-color", background);
      await expect(page.locator(".mermaid svg")).toHaveCount(1);
      await expect(page.locator(".architecture-svg")).toHaveCount(1);
      await expect(page.locator(".adaptive-card-host")).toHaveAttribute("data-adaptive-card-state", "ready");
      await page.emulateMedia({ media: "print" });
      await expect(page.locator("html")).toHaveCSS("background-color", background);
      const response = await page.request.post(new URL("export", server.url).href, {
        headers: { origin: new URL(server.url).origin }, data: {},
      });
      expect(response.ok(), await response.text()).toBe(true);
      const pdf = await readFile(join(workspace, "report.pdf"));
      const pages = await inspectPdfPages(page, pdf);
      expect(pages.length).toBeGreaterThanOrEqual(3);
      for (const [index, sheet] of pages.entries()) {
        expect(isA4Portrait(sheet)).toBe(true);
        for (const corner of sheet.corners) {
          expect(corner[3], `page ${index + 1} opaque corner`).toBe(255);
          corner.slice(0, 3).forEach((value, channel) =>
            expect(Math.abs(value - rgb[channel]), `page ${index + 1} corner ${corner}`).toBeLessThanOrEqual(2));
        }
        expect(sheet.textLeft, `page ${index + 1} left content margin`).toBeGreaterThanOrEqual(44);
        expect(sheet.textRight, `page ${index + 1} right content margin`).toBeLessThanOrEqual(sheet.width - 44);
        expect(sheet.textTop, `page ${index + 1} top content margin`).toBeGreaterThanOrEqual(47);
        expect(sheet.textBottom, `page ${index + 1} bottom content margin`).toBeLessThanOrEqual(sheet.height - 47);
      }
      const text = pages.map((sheet) => sheet.text).join("\n");
      for (const label of ["Section 10", "Document draft", "Document published", "Document API", "Document card"]) {
        expect(text).toContain(label);
      }
      expect(pages.at(-1).text).toContain("END OF DOCUMENT");
    } finally {
      await server?.close();
      await rm(workspace, { recursive: true, force: true });
    }
  });
}

test("the Node application host previews documents and exports paginated A4 PDF", async ({ page }) => {
  const workspace = await mkdtemp(join(tmpdir(), "markdstage-document-host-"));
  let server;
  try {
    const file = join(workspace, "report.md");
    await writeFile(file, DOCUMENT);
    const session = await createDeckSession({ file, workspaceRoot: workspace });
    server = await startPresentationServer(session, { application: true });
    await page.goto(server.url, { waitUntil: "domcontentloaded" });
    const deck = page.locator("#stage > .deck.document-page");
    await expect(deck).toHaveCount(1);
    await expect(deck.locator("hr")).toHaveCount(1);
    await expect(page.locator("#navExportPptx")).toBeHidden();
    await expect(page.locator("#navPresent")).toBeHidden();
    const size = await deck.evaluate((element) => ({
      width: element.offsetWidth, height: element.scrollHeight,
    }));
    expect(size.width).toBe(794);
    expect(size.height).toBeGreaterThan(1123);
    const response = await page.request.post(new URL("export", server.url).href, {
      headers: { origin: new URL(server.url).origin }, data: {},
    });
    expect(response.ok(), await response.text()).toBe(true);
    const pdf = inspectPdf(await readFile(join(workspace, "report.pdf")));
    expect(pdf.pageCount).toBeGreaterThan(1);
    expect(pdf.mediaBoxes.length).toBeGreaterThan(0);
    expect(pdf.mediaBoxes.every((box) => isA4Portrait(box))).toBe(true);
  } finally {
    await server?.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

async function measureTableLayout(deck, index = 0) {
  return deck.locator("table").nth(index).evaluate((table) => {
    const body = table.closest(".body");
    const tableRect = table.getBoundingClientRect();
    const bodyRect = body.getBoundingClientRect();
    const issues = [];
    const cells = [...table.querySelectorAll("th,td")].map((cell, index) => {
      const rect = cell.getBoundingClientRect();
      const style = getComputedStyle(cell);
      const scaleX = rect.width / cell.offsetWidth;
      const scaleY = rect.height / cell.offsetHeight;
      const padding = {
        left: Number.parseFloat(style.paddingLeft) * scaleX,
        right: Number.parseFloat(style.paddingRight) * scaleX,
        top: Number.parseFloat(style.paddingTop) * scaleY,
        bottom: Number.parseFloat(style.paddingBottom) * scaleY,
      };
      const range = document.createRange();
      range.selectNodeContents(cell);
      const textRects = [...range.getClientRects()].filter((item) => item.width > 0 && item.height > 0)
        .map((item) => ({
          left: item.left, right: item.right, top: item.top, bottom: item.bottom,
        }));
      if (cell.textContent.trim() && textRects.length === 0) {
        issues.push(`text in cell ${index} has no measurable bounds`);
      }
      return {
        index,
        text: cell.textContent.trim(),
        left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
        contentLeft: rect.left + padding.left,
        contentRight: rect.right - padding.right,
        contentTop: rect.top + padding.top,
        contentBottom: rect.bottom - padding.bottom,
        textRects,
      };
    });
    if (tableRect.left < bodyRect.left - 1 || tableRect.right > bodyRect.right + 1) {
      issues.push("table escapes document body");
    }
    for (const cell of cells) {
      if (cell.left < tableRect.left - 1 || cell.right > tableRect.right + 1) {
        issues.push(`cell ${cell.index} escapes table`);
      }
      for (const textRect of cell.textRects) {
        if (textRect.left < cell.contentLeft - 1 || textRect.right > cell.contentRight + 1
          || textRect.top < cell.contentTop - 1 || textRect.bottom > cell.contentBottom + 1) {
          issues.push(`text in cell ${cell.index} escapes its padded content box`);
        }
      }
    }
    const overlaps = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5
      && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;
    for (let first = 0; first < cells.length; first += 1) {
      for (let second = first + 1; second < cells.length; second += 1) {
        if (overlaps(cells[first], cells[second])) {
          issues.push(`cells ${cells[first].index} and ${cells[second].index} overlap`);
        }
        for (const firstText of cells[first].textRects) {
          for (const secondText of cells[second].textRects) {
            if (overlaps(firstText, secondText)) {
              issues.push(`text in cells ${cells[first].index} and ${cells[second].index} overlaps`);
            }
          }
        }
      }
    }
    return {
      columns: table.querySelectorAll("tr:first-child th").length,
      cellCount: cells.length,
      lastCell: cells.at(-1),
      issues,
    };
  });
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
    // Prose and a 40-column table must fit the A4 content width in print as well as preview.
    const overflow = await page.locator("#stage > .deck").evaluate((deck) => deck.scrollWidth - deck.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
    const printTableLayout = await measureTableLayout(page.locator("#stage > .deck"));
    expect(printTableLayout.columns).toBe(40);
    expect(printTableLayout.cellCount).toBe(80);
    expect(printTableLayout.lastCell.index).toBe(79);
    expect(printTableLayout.lastCell.text).toBe("value40");
    expect(printTableLayout.lastCell.textRects.length).toBeGreaterThan(0);
    expect(printTableLayout.issues, JSON.stringify(printTableLayout.issues, null, 2)).toEqual([]);
    const printVeryWideTableLayout = await measureTableLayout(page.locator("#stage > .deck"), 1);
    expect(printVeryWideTableLayout.columns).toBe(80);
    expect(printVeryWideTableLayout.cellCount).toBe(160);
    expect(printVeryWideTableLayout.lastCell.text).toBe("entry80");
    expect(printVeryWideTableLayout.issues, JSON.stringify(printVeryWideTableLayout.issues, null, 2)).toEqual([]);
    const printHeading = page.locator("#stage > .deck h1").first();
    await expect(printHeading).toHaveCount(1);
    const printHeadingFit = await printHeading.evaluate((heading) => {
      const range = document.createRange();
      range.selectNodeContents(heading);
      const documentPage = heading.closest(".deck");
      return {
        overflow: heading.scrollWidth - heading.clientWidth,
        left: heading.getBoundingClientRect().left,
        right: heading.getBoundingClientRect().right,
        placement: heading.closest(".body") ? "body" : heading.closest("header") ? "header" : "other",
        headerWrap: getComputedStyle(documentPage.querySelector(":scope > header")).overflowWrap,
        textRects: [...range.getClientRects()].map((rect) => ({ left: rect.left, right: rect.right })),
      };
    });
    expect(printHeadingFit.overflow).toBeLessThanOrEqual(1);
    expect(printHeadingFit.placement).toBe("body");
    expect(printHeadingFit.headerWrap).toBe("anywhere");
    expect(printHeadingFit.textRects.length).toBeGreaterThan(0);
    expect(printHeadingFit.textRects.every((rect) => rect.left >= printHeadingFit.left - 1
      && rect.right <= printHeadingFit.right + 1)).toBe(true);
    await expect(page.locator("#stage > .deck p").filter({ hasText: "An unbroken URL" }))
      .toHaveJSProperty("scrollWidth", await page.locator("#stage > .deck p").filter({ hasText: "An unbroken URL" }).evaluate((p) => p.clientWidth));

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

test("narrow document preview preserves Mermaid label bounds while fitting the page", async ({ page }) => {
  await page.setViewportSize({ width: 600, height: 900 });
  const markdown = [
    "---\nformat: document\n---\n# Diagram",
    "```mermaid\nflowchart TD\n  A[Prepare drink] --> B[Notify customer]\n```",
    '```adaptive-card\n{"type":"AdaptiveCard","version":"1.5","body":[{"type":"TextBlock","text":"Card"}]}\n```',
  ].join("\n\n");
  const harness = await startHarness({ slides: [markdown], theme: "light" });
  let releaseModule;
  const moduleReady = new Promise((resolve) => { releaseModule = resolve; });
  await page.route("**/renderer/adaptive-card.mjs", async (route) => {
    await moduleReady;
    await route.continue();
  });
  try {
    await page.goto(harness.url, { waitUntil: "domcontentloaded" });
    await page.locator(".document-page").waitFor();
    await page.evaluate(() => new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve))));
    releaseModule();
    await expect(page.locator(".mermaid svg")).toHaveCount(1);
    await expect(page.locator("body")).not.toHaveClass(/mermaid-loading/);
    for (const width of [600, 1100, 400]) {
      await page.setViewportSize({ width, height: 900 });
      await expect.poll(() => page.locator(".document-page").evaluate((deck) =>
        deck.getBoundingClientRect().width <= document.querySelector("#stage").clientWidth)).toBe(true);
      const labels = await page.locator(".mermaid foreignObject .nodeLabel").evaluateAll((nodes) =>
        nodes.map((node) => {
          const box = node.closest("foreignObject").getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(node);
          const text = range.getBoundingClientRect();
          return { text: node.textContent, overflow: text.right - box.right };
        }));
      expect(labels.length).toBe(2);
      expect(labels.filter((label) => label.overflow > 1)).toEqual([]);
    }
  } finally {
    releaseModule();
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
    const flowFit = await deck.locator(".body").evaluate((body) => {
      const paragraph = [...body.querySelectorAll("p")].find((item) => item.textContent.includes("An unbroken URL"));
      return {
        paragraphOverflow: paragraph.scrollWidth - paragraph.clientWidth,
      };
    });
    expect(flowFit.paragraphOverflow).toBeLessThanOrEqual(1);
    const previewTableLayout = await measureTableLayout(deck);
    expect(previewTableLayout.columns).toBe(40);
    expect(previewTableLayout.cellCount).toBe(80);
    expect(previewTableLayout.lastCell.index).toBe(79);
    expect(previewTableLayout.lastCell.text).toBe("value40");
    expect(previewTableLayout.lastCell.textRects.length).toBeGreaterThan(0);
    expect(previewTableLayout.issues, JSON.stringify({
      count: previewTableLayout.issues.length,
      first: previewTableLayout.issues.slice(0, 10),
    }, null, 2)).toEqual([]);
    const previewVeryWideTableLayout = await measureTableLayout(deck, 1);
    expect(previewVeryWideTableLayout.columns).toBe(80);
    expect(previewVeryWideTableLayout.cellCount).toBe(160);
    expect(previewVeryWideTableLayout.lastCell.text).toBe("entry80");
    expect(previewVeryWideTableLayout.issues, JSON.stringify({
      count: previewVeryWideTableLayout.issues.length,
      first: previewVeryWideTableLayout.issues.slice(0, 10),
    }, null, 2)).toEqual([]);
    const previewHeading = deck.locator("h1").first();
    await expect(previewHeading).toHaveCount(1);
    const previewHeadingFit = await previewHeading.evaluate((heading) => {
      const range = document.createRange();
      range.selectNodeContents(heading);
      const documentPage = heading.closest(".deck");
      return {
        overflow: heading.scrollWidth - heading.clientWidth,
        left: heading.getBoundingClientRect().left,
        right: heading.getBoundingClientRect().right,
        placement: heading.closest(".body") ? "body" : heading.closest("header") ? "header" : "other",
        headerWrap: getComputedStyle(documentPage.querySelector(":scope > header")).overflowWrap,
        textRects: [...range.getClientRects()].map((rect) => ({ left: rect.left, right: rect.right })),
      };
    });
    expect(previewHeadingFit.overflow).toBeLessThanOrEqual(1);
    expect(previewHeadingFit.placement).toBe("body");
    expect(previewHeadingFit.headerWrap).toBe("anywhere");
    expect(previewHeadingFit.textRects.length).toBeGreaterThan(0);
    expect(previewHeadingFit.textRects.every((rect) => rect.left >= previewHeadingFit.left - 1
      && rect.right <= previewHeadingFit.right + 1)).toBe(true);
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
