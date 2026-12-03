import { chromium } from "playwright";
import axe from "axe-core";
import fs from "node:fs/promises";

const BASE = "http://127.0.0.1:4173";
const PAGES = [
  "index.html",
  "about.html",
  "works.html",
  "projects.html",
  "exhibitions.html",
  "cv.html",
  "contacts.html",
];
const VIEWPORTS = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "tablet", width: 768, height: 1024 },
  { name: "mobile", width: 390, height: 844 },
  { name: "narrow-mobile", width: 360, height: 800 },
];

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({
  reducedMotion: "reduce",
  deviceScaleFactor: 1,
});
const results = {
  runAt: new Date().toISOString(),
  viewports: VIEWPORTS,
  pages: [],
  interactions: {},
  consoleErrors: [],
  failedRequests: [],
};

context.on("page", (page) => {
  page.on("console", (message) => {
    if (message.type() === "error") {
      results.consoleErrors.push({ url: page.url(), message: message.text() });
    }
  });
  page.on("requestfailed", (request) => {
    results.failedRequests.push({
      url: page.url(),
      request: request.url(),
      error: request.failure()?.errorText || "unknown",
    });
  });
});

async function runAxe(page) {
  const report = await page.evaluate(async () => {
    const result = await window.axe.run(document, {
      runOnly: {
        type: "tag",
        values: [
          "wcag2a",
          "wcag2aa",
          "wcag21a",
          "wcag21aa",
          "wcag22aa",
          "best-practice",
        ],
      },
    });
    return {
      violations: result.violations.map((item) => ({
        id: item.id,
        impact: item.impact,
        help: item.help,
        nodes: item.nodes.map((node) => ({
          target: node.target,
          summary: node.failureSummary,
        })),
      })),
      passes: result.passes.length,
      incomplete: result.incomplete.map((item) => item.id),
    };
  });
  return report;
}

try {
  for (const viewport of VIEWPORTS) {
    for (const route of PAGES) {
      const page = await context.newPage();
      await page.setViewportSize({
        width: viewport.width,
        height: viewport.height,
      });
      const response = await page.goto(`${BASE}/${route}`, {
        waitUntil: "domcontentloaded",
      });
      await page.evaluate(() => document.fonts?.ready);

      // Wait for asynchronous page content before recording visual evidence.
      // Without this, the homepage screenshot can capture its empty placeholder
      // while the GitHub-tree request and latest-work image are still loading.
      if (route === "index.html") {
        await page.waitForFunction(
          () => {
            const image = document.querySelector("#latest-work img");
            return Boolean(image?.complete && image.naturalWidth > 0);
          },
          null,
          { timeout: 30000 },
        );
      }

      if (route === "works.html") {
        await page.waitForFunction(
          () =>
            document.querySelector("#archive-status")?.textContent.includes("images ·") || false,
          null,
          { timeout: 30000 },
        );
        await page.waitForFunction(
          () => {
            const image = document.querySelector("#works-archive img");
            return Boolean(image?.complete && image.naturalWidth > 0);
          },
          null,
          { timeout: 30000 },
        );
      }

      await page.waitForTimeout(150);
      await page.addScriptTag({ content: axe.source });

      const snapshot = await page.evaluate(() => ({
        title: document.title,
        h1Count: document.querySelectorAll("h1").length,
        mainCount: document.querySelectorAll("main").length,
        mainFocusable:
          document
            .querySelector("main#main-content")
            ?.getAttribute("tabindex") === "-1",
        skipLink: Boolean(
          document.querySelector('a.skip-link[href="#main-content"]'),
        ),
        primaryNav: Boolean(
          document.querySelector('nav[aria-label="Primary navigation"]'),
        ),
        currentPage: Boolean(document.querySelector('[aria-current="page"]')),
        viewportWidth: window.innerWidth,
        documentWidth: document.documentElement.scrollWidth,
        bodyWidth: document.body.scrollWidth,
        horizontalOverflow:
          document.documentElement.scrollWidth > window.innerWidth + 1 ||
          document.body.scrollWidth > window.innerWidth + 1,
      }));

      const axeResult = await runAxe(page);

      const screenshotPath = `qa-artifacts/${route.replace(".html", "")}-${viewport.name}.png`;
      await page.screenshot({
        path: screenshotPath,
        fullPage: route !== "works.html",
        animations: "disabled",
      });

      if (viewport.name === "desktop") {
        await page.locator(".skip-link").focus();
        await page.keyboard.press("Enter");
        await page.waitForFunction(
          () => document.activeElement?.id === "main-content",
          null,
          { timeout: 5000 },
        );
      }

      results.pages.push({
        route,
        viewport: viewport.name,
        status: response?.status() ?? null,
        ...snapshot,
        axe: axeResult,
        screenshot: screenshotPath,
      });
      await page.close();
    }
  }

  // Browser-level keyboard and interaction checks for the dynamically loaded works archive.
  const page = await context.newPage();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${BASE}/works.html`, { waitUntil: "domcontentloaded" });
  await page.addScriptTag({ content: axe.source });
  await page.waitForFunction(
    () => {
      const status =
        document.querySelector("#archive-status")?.textContent || "";
      return (
        status.includes("images ·") || status.includes("could not be loaded")
      );
    },
    null,
    { timeout: 30000 },
  );

  const archiveState = await page.evaluate(() => ({
    status: document.querySelector("#archive-status")?.textContent || "",
    cards: document.querySelectorAll(
      ".series-card[role='button'][tabindex='0']",
    ).length,
    collections: document.querySelectorAll(
      ".series-card.collection-card[role='button'][tabindex='0']",
    ).length,
    yearFilters: document.querySelectorAll("#year-row button[aria-pressed]")
      .length,
    mediaFilters: document.querySelectorAll("#filter-row button[aria-pressed]")
      .length,
    accidentalOgCard: [...document.querySelectorAll(".series-card")].some(
      (card) => /oleg-ustinov-social/i.test(card.textContent || ""),
    ),
  }));
  results.interactions.archive = archiveState;

  if (archiveState.collections > 0) {
    const seriesCard = page
      .locator(".series-card.collection-card[role='button'][tabindex='0']")
      .first();
    await seriesCard.focus();
    await page.keyboard.press("Enter");
    await page.locator("#series-modal.open").waitFor({ state: "visible", timeout: 8000 });
    await page.waitForFunction(
      () => document.activeElement?.id === "series-close",
      null,
      { timeout: 5000 },
    );

    const dialogState = await page.evaluate(() => ({
      role: document.querySelector("#series-modal")?.getAttribute("role"),
      modal: document
        .querySelector("#series-modal")
        ?.getAttribute("aria-modal"),
      hidden: document
        .querySelector("#series-modal")
        ?.getAttribute("aria-hidden"),
      focused:
        document.activeElement?.id ||
        document.activeElement?.className ||
        document.activeElement?.tagName,
      labelledBy: document
        .querySelector("#series-modal")
        ?.getAttribute("aria-labelledby"),
      labelExists: Boolean(document.getElementById("series-modal-title")),
    }));
    const modalAxe = await runAxe(page);
    await page.screenshot({
      path: "qa-artifacts/works-series-dialog.png",
      animations: "disabled",
    });

    await page.keyboard.press("Tab");
    const tabMovesWithinDialog = await page.evaluate(() =>
      Boolean(document.activeElement?.closest("#series-modal")),
    );

    const artwork = page
      .locator("#series-modal .series-work[role='button']")
      .first();
    let nestedLightbox = false;
    let lightboxAxe = { violations: [] };
    if (await artwork.count()) {
      await artwork.focus();
      await page.keyboard.press("Enter");
      await page.locator("#lightbox.open").waitFor({ state: "visible" });
      nestedLightbox = await page.evaluate(
        () =>
          document.querySelector("#lightbox")?.getAttribute("aria-modal") ===
          "true",
      );
      lightboxAxe = await runAxe(page);
      await page.screenshot({
        path: "qa-artifacts/works-artwork-lightbox.png",
        animations: "disabled",
      });
      await page.keyboard.press("Escape");
      await page.locator("#lightbox.open").waitFor({ state: "hidden" });
    }

    await page.keyboard.press("Escape");
    await page.locator("#series-modal.open").waitFor({ state: "hidden" });
    await page.waitForFunction(
      () =>
        document.activeElement?.matches(
          ".series-card.collection-card[role='button']",
        ),
      null,
      { timeout: 5000 },
    );
    const returnedFocus = await page.evaluate(
      () =>
        document.activeElement?.matches(
          ".series-card.collection-card[role='button']",
        ) || false,
    );

    results.interactions.dialog = {
      ...dialogState,
      tabMovesWithinDialog,
      nestedLightbox,
      returnedFocus,
      axe: modalAxe,
      lightboxAxe,
    };
  }

  // Sorting must expose the selected state to assistive technology.
  const sortButton = page.locator('[data-sort="medium"]');
  if (await sortButton.count()) {
    await sortButton.click();
    results.interactions.sortPressed =
      await sortButton.getAttribute("aria-pressed");
  }
  await page.close();
} finally {
  await fs.mkdir("qa-artifacts", { recursive: true });
  await fs.writeFile(
    "qa-artifacts/report.json",
    JSON.stringify(results, null, 2),
  );
  await browser.close();
}

const violations = results.pages.flatMap((page) =>
  page.axe.violations.map((violation) => ({
    route: page.route,
    viewport: page.viewport,
    id: violation.id,
    impact: violation.impact,
    help: violation.help,
    nodes: violation.nodes.map((node) => node.target),
  })),
);
for (const [scope, data] of [
  ["series-dialog", results.interactions.dialog?.axe],
  ["artwork-lightbox", results.interactions.dialog?.lightboxAxe],
]) {
  for (const violation of data?.violations || []) {
    violations.push({
      route: "works.html",
      viewport: scope,
      id: violation.id,
      impact: violation.impact,
      help: violation.help,
      nodes: violation.nodes.map((node) => node.target),
    });
  }
}

const overflow = results.pages.filter((page) => page.horizontalOverflow);
const brokenPages = results.pages.filter((page) => page.status !== 200);
const missingStructure = results.pages.filter(
  (page) =>
    !page.title ||
    page.h1Count !== 1 ||
    page.mainCount !== 1 ||
    !page.mainFocusable ||
    !page.skipLink ||
    !page.primaryNav ||
    !page.currentPage,
);
const interactionFailures = [];
if (results.interactions.archive?.cards > 0) {
  if (results.interactions.archive.accidentalOgCard)
    interactionFailures.push(
      "social preview artwork leaked into the works archive",
    );
  if (results.interactions.dialog?.hidden !== "false")
    interactionFailures.push("series dialog did not expose aria-hidden=false");
  if (!results.interactions.dialog?.labelExists)
    interactionFailures.push("series dialog title label missing");
  if (!results.interactions.dialog?.tabMovesWithinDialog)
    interactionFailures.push("Tab escaped the active series dialog");
  if (!results.interactions.dialog?.nestedLightbox)
    interactionFailures.push(
      "artwork preview did not open as a modal lightbox",
    );
  if (!results.interactions.dialog?.returnedFocus)
    interactionFailures.push("focus was not restored to the series card");
  if (results.interactions.sortPressed !== "true")
    interactionFailures.push(
      "sort selection is not announced with aria-pressed=true",
    );
} else {
  interactionFailures.push(
    "dynamic archive did not provide keyboard-operable cards",
  );
}

console.log(
  JSON.stringify(
    {
      pagesChecked: results.pages.length,
      axeViolations: violations,
      horizontalOverflow: overflow.map((page) => ({
        route: page.route,
        viewport: page.viewport,
        width: page.documentWidth,
      })),
      failedResponses: brokenPages.map((page) => ({
        route: page.route,
        status: page.status,
      })),
      missingStructure: missingStructure.map((page) => page.route),
      interactions: results.interactions,
      interactionFailures,
      consoleErrors: results.consoleErrors.slice(0, 20),
      failedRequests: results.failedRequests.slice(0, 20),
    },
    null,
    2,
  ),
);

if (
  violations.length ||
  overflow.length ||
  brokenPages.length ||
  missingStructure.length ||
  interactionFailures.length
) {
  process.exitCode = 1;
}
