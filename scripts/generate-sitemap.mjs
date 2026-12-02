import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifestPath = path.join(root, "data/public-works-manifest.json");
const outputPath = path.join(root, "sitemap.xml");
const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));

if (
  !manifest.baseUrl ||
  !Array.isArray(manifest.pages) ||
  !manifest.pages.length
) {
  throw new Error(
    "Public works manifest must include baseUrl and at least one page.",
  );
}

const seen = new Set();
const urls = [];
for (const page of manifest.pages) {
  if (!page.path?.startsWith("/") || page.path.startsWith("//")) {
    throw new Error(`Invalid public path: ${page.path}`);
  }
  const url = new URL(page.path, manifest.baseUrl).href;
  if (seen.has(url)) throw new Error(`Duplicate sitemap URL: ${url}`);
  seen.add(url);
  const file = path.join(root, page.file || page.path.replace(/^\//, ""));
  await fs.access(file);
  const priority = Number(page.priority ?? 0.5);
  if (!Number.isFinite(priority) || priority < 0 || priority > 1) {
    throw new Error(`Invalid priority for ${page.path}`);
  }
  const changefreq = page.changefreq ?? "monthly";
  if (
    ![
      "always",
      "hourly",
      "daily",
      "weekly",
      "monthly",
      "yearly",
      "never",
    ].includes(changefreq)
  ) {
    throw new Error(`Invalid changefreq for ${page.path}`);
  }
  urls.push(
    `  <url>\n    <loc>${escapeXml(url)}</loc>\n    <changefreq>${changefreq}</changefreq>\n    <priority>${priority.toFixed(1)}</priority>\n  </url>`,
  );
}
const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join("\n")}\n</urlset>\n`;
await fs.writeFile(outputPath, xml);
console.log(`Generated sitemap.xml with ${urls.length} manifest URLs.`);

function escapeXml(value) {
  return String(value).replace(
    /[<>&"']/g,
    (char) =>
      ({
        "<": "&lt;",
        ">": "&gt;",
        "&": "&amp;",
        '"': "&quot;",
        "'": "&apos;",
      })[char],
  );
}
