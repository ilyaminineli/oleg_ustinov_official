import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(
  await fs.readFile(path.join(root, "data/public-works-manifest.json"), "utf8"),
);
const errors = [];
const pages = Array.isArray(manifest.pages) ? manifest.pages : [];
const baseUrl = (() => {
  try {
    return new URL(manifest.baseUrl);
  } catch {
    errors.push("Manifest baseUrl must be an absolute URL.");
    return null;
  }
})();

const insideRoot = (target) =>
  target === root || target.startsWith(root + path.sep);

function parseAttributes(tag) {
  const attributes = {};
  for (const match of tag.matchAll(/([^\s=]+)\s*=\s*(["'])(.*?)\2/gs)) {
    attributes[match[1].toLowerCase()] = match[3];
  }
  return attributes;
}

function oneMeta(metaTags, attribute, key) {
  const matches = metaTags.filter(
    (item) => (item[attribute] || "").toLowerCase() === key.toLowerCase(),
  );
  return {
    count: matches.length,
    value: matches[0]?.content?.trim() || "",
  };
}

function recordRequiredMeta(errorsList, pageFile, label, item) {
  if (item.count !== 1 || !item.value) {
    errorsList.push(pageFile + ": expected exactly one non-empty " + label);
  }
}

if (!pages.length) {
  errors.push("Public route manifest must contain at least one page.");
}
if (!baseUrl || baseUrl.protocol !== "https:" || baseUrl.pathname !== "/" ||
    baseUrl.search || baseUrl.hash || baseUrl.username || baseUrl.password) {
  errors.push("Manifest baseUrl must be the HTTPS production origin without a path, query or fragment.");
}

const cname = await fs.readFile(path.join(root, "CNAME"), "utf8").catch(() => "");
if (baseUrl && cname.trim().toLowerCase() !== baseUrl.hostname.toLowerCase()) {
  errors.push("CNAME must match the production hostname in data/public-works-manifest.json.");
}

const expectedUrls = [];
const seenPaths = new Set();
const seenTitles = new Set();
const seenCanonicals = new Set();

for (const page of pages) {
  const pagePath = page?.path;
  const pageFile = page?.file || (typeof pagePath === "string" ? pagePath.replace(/^\/+/, "") : "");
  if (
    typeof pagePath !== "string" ||
    !pagePath.startsWith("/") ||
    pagePath.startsWith("//") ||
    pagePath.includes("?") ||
    pagePath.includes("#")
  ) {
    errors.push("Invalid public route path: " + String(pagePath));
    continue;
  }
  if (seenPaths.has(pagePath)) {
    errors.push("Duplicate public route path: " + pagePath);
    continue;
  }
  seenPaths.add(pagePath);

  let expectedUrl;
  try {
    expectedUrl = new URL(pagePath, baseUrl || "https://invalid.example/");
  } catch {
    errors.push("Invalid URL for public route: " + pagePath);
    continue;
  }
  if (baseUrl && (expectedUrl.origin !== baseUrl.origin || expectedUrl.pathname !== pagePath)) {
    errors.push("Public route is not normalized to the production origin: " + pagePath);
  }
  expectedUrls.push(expectedUrl.href);

  const filePath = path.resolve(root, pageFile);
  if (!insideRoot(filePath) || filePath === root) {
    errors.push(pagePath + ": page file escapes the project root: " + pageFile);
    continue;
  }

  let html;
  try {
    html = await fs.readFile(filePath, "utf8");
  } catch {
    errors.push("Missing public page: " + pageFile);
    continue;
  }

  const htmlTag = html.match(/<html\b[^>]*>/i);
  const language = htmlTag ? parseAttributes(htmlTag[0]).lang || "" : "";
  if (!language) errors.push(pageFile + ": document lang attribute is missing.");
  if (language && language.toLowerCase() !== "en") {
    errors.push(pageFile + ": expected document language en, found " + language + ".");
  }

  const titleMatches = [...html.matchAll(/<title\b[^>]*>([\s\S]*?)<\/title>/gi)];
  const title = titleMatches[0]?.[1]?.replace(/\s+/g, " ").trim() || "";
  if (titleMatches.length !== 1 || !title) {
    errors.push(pageFile + ": expected exactly one non-empty title.");
  } else if (seenTitles.has(title)) {
    errors.push(pageFile + ": title is duplicated across public pages: " + title);
  }
  if (title) seenTitles.add(title);

  const metaTags = [...html.matchAll(/<meta\b[^>]*>/gi)].map((match) =>
    parseAttributes(match[0]),
  );
  const description = oneMeta(metaTags, "name", "description");
  const author = oneMeta(metaTags, "name", "author");
  const robots = oneMeta(metaTags, "name", "robots");

  recordRequiredMeta(errors, pageFile, "meta description", description);
  if (description.value.length < 60) {
    errors.push(pageFile + ": meta description should contain at least 60 characters.");
  }
  recordRequiredMeta(errors, pageFile, "author metadata", author);
  recordRequiredMeta(errors, pageFile, "robots directive", robots);
  if (/\b(?:noindex|none)\b/i.test(robots.value)) {
    errors.push(pageFile + ": an indexable manifest page must not declare noindex.");
  }

  const canonicalTags = [...html.matchAll(/<link\b[^>]*>/gi)]
    .map((match) => parseAttributes(match[0]))
    .filter((item) => (item.rel || "").toLowerCase().split(/\s+/).includes("canonical"));
  const canonical = {
    count: canonicalTags.length,
    value: canonicalTags[0]?.href?.trim() || "",
  };
  const canonicalExpected = expectedUrl.href;
  if (canonical.count !== 1 || canonical.value !== canonicalExpected) {
    errors.push(pageFile + ": canonical must equal " + canonicalExpected);
  }
  if (canonical.value && seenCanonicals.has(canonical.value)) {
    errors.push(pageFile + ": canonical is duplicated across public pages: " + canonical.value);
  }
  if (canonical.value) seenCanonicals.add(canonical.value);

  const social = {
    ogType: oneMeta(metaTags, "property", "og:type"),
    ogSiteName: oneMeta(metaTags, "property", "og:site_name"),
    ogTitle: oneMeta(metaTags, "property", "og:title"),
    ogDescription: oneMeta(metaTags, "property", "og:description"),
    ogUrl: oneMeta(metaTags, "property", "og:url"),
    ogImage: oneMeta(metaTags, "property", "og:image"),
    ogImageAlt: oneMeta(metaTags, "property", "og:image:alt"),
    ogLocale: oneMeta(metaTags, "property", "og:locale"),
    twitterCard: oneMeta(metaTags, "name", "twitter:card"),
    twitterTitle: oneMeta(metaTags, "name", "twitter:title"),
    twitterDescription: oneMeta(metaTags, "name", "twitter:description"),
    twitterImage: oneMeta(metaTags, "name", "twitter:image"),
    twitterImageAlt: oneMeta(metaTags, "name", "twitter:image:alt"),
  };

  for (const [label, item] of Object.entries(social)) {
    recordRequiredMeta(errors, pageFile, label.replace(/[A-Z]/g, (letter) => "-" + letter.toLowerCase()), item);
  }
  if (social.ogTitle.value !== title) errors.push(pageFile + ": og:title must match the page title.");
  if (social.ogDescription.value !== description.value) {
    errors.push(pageFile + ": og:description must match the meta description.");
  }
  if (social.ogUrl.value !== canonicalExpected) errors.push(pageFile + ": og:url must match the canonical URL.");
  if (social.twitterTitle.value !== title) errors.push(pageFile + ": twitter:title must match the page title.");
  if (social.twitterDescription.value !== description.value) {
    errors.push(pageFile + ": twitter:description must match the meta description.");
  }
  if (social.twitterImage.value !== social.ogImage.value) {
    errors.push(pageFile + ": twitter:image must match og:image.");
  }
  if (social.twitterImageAlt.value !== social.ogImageAlt.value) {
    errors.push(pageFile + ": twitter:image:alt must match og:image:alt.");
  }

  if (social.ogImage.value && baseUrl) {
    try {
      const imageUrl = new URL(social.ogImage.value);
      if (imageUrl.protocol !== "https:" || imageUrl.origin !== baseUrl.origin) {
        errors.push(pageFile + ": social image must use the HTTPS production origin.");
      } else {
        const imageRelativePath = decodeURIComponent(imageUrl.pathname).replace(/^\/+/, "");
        const imagePath = path.resolve(root, imageRelativePath);
        if (!insideRoot(imagePath) || imagePath === root) {
          errors.push(pageFile + ": social image path escapes the project root.");
        } else {
          await fs.access(imagePath).catch(() =>
            errors.push(pageFile + ": social image does not exist: " + imageUrl.pathname),
          );
        }
      }
    } catch {
      errors.push(pageFile + ": og:image must be a valid absolute URL.");
    }
  }

  const jsonLdBlocks = [
    ...html.matchAll(
      /<script\s+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi,
    ),
  ];
  if (!jsonLdBlocks.length) errors.push(pageFile + ": JSON-LD is missing.");
  for (const [index, match] of jsonLdBlocks.entries()) {
    try {
      JSON.parse(match[1]);
    } catch {
      errors.push(pageFile + ": invalid JSON-LD block #" + (index + 1));
    }
  }

  for (const match of html.matchAll(/\s(?:href|src)=["']([^"'#]+)["']/gi)) {
    const value = match[1].trim();
    if (/^(?:https?:|mailto:|tel:|data:|javascript:|\/\/)/i.test(value)) continue;
    let clean;
    try {
      clean = decodeURIComponent(value.split(/[?#]/)[0]);
    } catch {
      errors.push(pageFile + ": malformed URL encoding in local reference " + value);
      continue;
    }
    if (!clean || clean.endsWith("/") || !path.extname(clean)) continue;
    const localPath = path.resolve(path.dirname(filePath), clean);
    if (!insideRoot(localPath)) {
      errors.push(pageFile + ": path escapes project root: " + value);
      continue;
    }
    try {
      await fs.access(localPath);
    } catch {
      errors.push(pageFile + ": broken local reference " + value);
    }
  }
}

const sitemap = await fs.readFile(path.join(root, "sitemap.xml"), "utf8").catch(() => "");
const sitemapUrls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]);
const sitemapUrlBlocks = [...sitemap.matchAll(/<url\b[^>]*>[\s\S]*?<\/url>/g)];
if (!/<urlset\b[^>]*xmlns=["']http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9["']/i.test(sitemap) ||
    !/<\/urlset>\s*$/i.test(sitemap)) {
  errors.push("sitemap.xml must be a well-formed sitemap urlset.");
}
if (sitemapUrls.length !== expectedUrls.length || sitemapUrlBlocks.length !== expectedUrls.length) {
  errors.push("sitemap.xml must contain exactly one URL entry for every public route.");
}
if (new Set(sitemapUrls).size !== sitemapUrls.length) {
  errors.push("sitemap.xml contains duplicate URLs.");
}
for (const expectedUrl of expectedUrls) {
  if (!sitemapUrls.includes(expectedUrl)) errors.push("sitemap.xml is missing " + expectedUrl);
}
for (const url of sitemapUrls) {
  try {
    const parsed = new URL(url);
    if (!baseUrl || parsed.origin !== baseUrl.origin || parsed.protocol !== "https:" ||
        parsed.search || parsed.hash) {
      errors.push("sitemap.xml contains a non-production or non-normalized URL: " + url);
    }
  } catch {
    errors.push("sitemap.xml contains an invalid URL: " + url);
  }
}

const robots = await fs.readFile(path.join(root, "robots.txt"), "utf8").catch(() => "");
const sitemapDirectives = [...robots.matchAll(/^Sitemap:\s*(\S+)\s*$/gim)].map((match) => match[1]);
const expectedSitemap = baseUrl ? new URL("/sitemap.xml", baseUrl).href : "";
if (sitemapDirectives.length !== 1 || sitemapDirectives[0] !== expectedSitemap) {
  errors.push("robots.txt must contain exactly one Sitemap directive for " + expectedSitemap);
}

if (errors.length) {
  console.error(errors.map((error) => "✗ " + error).join("\n"));
  process.exitCode = 1;
} else {
  console.log(
    "✓ " + pages.length + " public routes: language, unique titles, descriptions, robots, canonicals, Open Graph, Twitter/X and JSON-LD checked.",
  );
  console.log("✓ All social preview assets exist under the production origin.");
  console.log("✓ sitemap.xml covers all " + sitemapUrls.length + " manifest routes without duplicates.");
  console.log("✓ robots.txt points to the matching production sitemap.");
  console.log("✓ Local HTML href/src references resolve to repository files.");
}
