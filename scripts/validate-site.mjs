import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(
  await fs.readFile(path.join(root, "data/public-works-manifest.json"), "utf8"),
);
const errors = [];
const publicFiles = new Set(
  manifest.pages.map((page) => page.file || page.path.replace(/^\//, "")),
);
const localTargets = new Set([
  ...publicFiles,
  "sitemap.xml",
  "robots.txt",
  "style.css",
  "archive-layout.css",
  "archive-layout.js",
  "script.js",
  "home.js",
  "series-meta.js",
]);

for (const page of manifest.pages) {
  const filePath = path.join(root, page.file || page.path.replace(/^\//, ""));
  let html;
  try {
    html = await fs.readFile(filePath, "utf8");
  } catch {
    errors.push(`Missing public page: ${page.file}`);
    continue;
  }
  const title = [...html.matchAll(/<title>([\s\S]*?)<\/title>/gi)];
  const description = [
    ...html.matchAll(
      /<meta\s+name=["']description["']\s+content=["']([^"']+)["']\s*\/?\s*>/gi,
    ),
  ];
  const canonical = [
    ...html.matchAll(
      /<link\s+rel=["']canonical["']\s+href=["']([^"']+)["']\s*\/?\s*>/gi,
    ),
  ];
  const ogTitle = [
    ...html.matchAll(
      /<meta\s+property=["']og:title["']\s+content=["']([^"']+)["']\s*\/?\s*>/gi,
    ),
  ];
  const ogDescription = [
    ...html.matchAll(
      /<meta\s+property=["']og:description["']\s+content=["']([^"']+)["']\s*\/?\s*>/gi,
    ),
  ];
  const canonicalExpected = new URL(page.path, manifest.baseUrl).href;
  if (title.length !== 1 || !title[0][1].trim())
    errors.push(`${page.file}: expected exactly one non-empty title`);
  if (description.length !== 1 || description[0][1].trim().length < 60)
    errors.push(
      `${page.file}: expected one useful meta description (>=60 chars)`,
    );
  if (canonical.length !== 1 || canonical[0][1] !== canonicalExpected)
    errors.push(`${page.file}: canonical must equal ${canonicalExpected}`);
  const normalizeText = (value) => value.replace(/\\s+/g, " ").trim();
  if (
    ogTitle.length !== 1 ||
    normalizeText(ogTitle[0]?.[1] || "") !== normalizeText(title[0]?.[1] || "")
  ) {
    errors.push(`${page.file}: og:title must match title`);
  }
  if (ogDescription.length !== 1 || ogDescription[0][1] !== description[0]?.[1])
    errors.push(`${page.file}: og:description must match meta description`);
  for (const [i, match] of [
    ...html.matchAll(
      /<script\s+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi,
    ),
  ].entries()) {
    try {
      JSON.parse(match[1]);
    } catch {
      errors.push(`${page.file}: invalid JSON-LD block #${i + 1}`);
    }
  }
  for (const match of html.matchAll(/\s(?:href|src)=["']([^"'#]+)["']/gi)) {
    const value = match[1].trim();
    if (/^(?:https?:|mailto:|tel:|data:|javascript:|\/\/)/i.test(value))
      continue;
    const clean = decodeURIComponent(value.split(/[?#]/)[0]);
    if (!clean || clean.endsWith("/")) continue;
    if (!path.extname(clean)) continue;
    const localPath = path.normalize(path.join(path.dirname(filePath), clean));
    if (!localPath.startsWith(root + path.sep) && localPath !== root) {
      errors.push(`${page.file}: path escapes project root: ${value}`);
      continue;
    }
    try {
      await fs.access(localPath);
    } catch {
      errors.push(`${page.file}: broken local reference ${value}`);
    }
  }
}

const sitemap = await fs
  .readFile(path.join(root, "sitemap.xml"), "utf8")
  .catch(() => "");
const sitemapUrls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(
  (match) => match[1],
);
const expectedUrls = manifest.pages.map(
  (page) => new URL(page.path, manifest.baseUrl).href,
);
if (
  sitemapUrls.length !== expectedUrls.length ||
  expectedUrls.some((url) => !sitemapUrls.includes(url))
) {
  errors.push("sitemap.xml does not exactly match public-works-manifest.json");
}
if (new Set(sitemapUrls).size !== sitemapUrls.length)
  errors.push("sitemap.xml contains duplicate URLs");

if (errors.length) {
  console.error(errors.map((error) => `✗ ${error}`).join("\n"));
  process.exitCode = 1;
} else {
  console.log(
    `✓ ${manifest.pages.length} public pages: unique title/description, canonical, Open Graph and JSON-LD checked.`,
  );
  console.log(
    `✓ sitemap.xml matches the public works manifest (${sitemapUrls.length} URLs).`,
  );
  console.log("✓ Local HTML href/src references resolve to repository files.");
}
