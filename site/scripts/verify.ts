import assert from "node:assert/strict";
import { readFileSync, existsSync, statSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { load } from "cheerio";
import navigation from "../../docs/meta.json" with { type: "json" };
import { description, socialImage } from "../lib/brand.ts";
import { bundled, repository } from "../lib/releases.ts";

const domain = "https://echo.brbnn.com";
const out = (file: string) => readFileSync("out/" + file, "utf8");
assert.equal(out("CNAME").trim(), new URL(domain).hostname);
for (const file of [".nojekyll", "404.html", "robots.txt", "social.png"])
  assert.ok(existsSync("out/" + file), file);
const card = readFileSync("out" + socialImage.url);
assert.deepEqual(card, readFileSync("out/social.png"), "legacy preview URL");
const preview = await sharp(card).metadata();
assert.deepEqual(
  [preview.format, preview.width, preview.height, preview.hasAlpha],
  ["png", 1280, 640, false],
);
assert.ok(card.length < 1_000_000, "GitHub social preview must fit in 1 MB");
// The mark should remain prominent and intact when a messenger crops to a square.
const { info: mark } = await sharp(card).trim().toBuffer({ resolveWithObject: true });
assert.ok(mark.height >= preview.height * 0.6 && mark.height < preview.height);
assert.ok(Math.abs((mark.trimOffsetLeft ?? 0) * 2 + preview.width - mark.width) <= 4);
assert.ok(Math.abs((mark.trimOffsetTop ?? 0) * 2 + preview.height - mark.height) <= 4);
assert.ok(mark.width < preview.height, "logo must fit inside the center square");
const sitemap = out("sitemap.xml");
const search = JSON.stringify(JSON.parse(out("search.json")));
const names = readdirSync("../docs")
  .filter((file) => file.endsWith(".mdx"))
  .map((file) => file.slice(0, -4));
assert.ok(names.length >= 23);
assert.deepEqual(navigation.pages.filter((p) => !p.startsWith("---")).sort(), names.sort());
const routes = [
  "/",
  "/download/",
  ...names.map((name) => (name === "index" ? "/docs/" : "/docs/" + name + "/")),
];
const pages = new Map(routes.map((path) => [path, load(out(path.slice(1) + "index.html"))]));
const failures = new Set<string>();
const images = new Set<string>();
const productFiles = new Set<string>();
interface Capture {
  readonly file: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly width: number;
  readonly height: number;
}
for (const name of ["manifest", "workspace-guides"]) {
  const { captures }: { captures: Capture[] } = JSON.parse(out("screenshots/" + name + ".json"));
  for (const { file, bytes, sha256, width, height } of captures) {
    assert.match(file, /^[a-z0-9-]+\.webp$/u);
    assert(!productFiles.has(file), "Repeated capture " + file);
    productFiles.add(file);
    const data = readFileSync("out/screenshots/" + file);
    const metadata = await sharp(data).metadata();
    assert.equal(data.byteLength, bytes, file);
    assert.equal(createHash("sha256").update(data).digest("hex"), sha256, file);
    assert.deepEqual(
      [metadata.format, metadata.width, metadata.height],
      ["webp", width, height],
      file,
    );
  }
}
assert.deepEqual(
  new Set(readdirSync("out/screenshots").filter((file) => file.endsWith(".webp"))),
  productFiles,
);

for (const [path, $] of [...pages, ["/404.html", load(out("404.html"))] as const]) {
  assert.equal(
    $(".site-header a[href*='download'], .site-header .nav-download").length,
    0,
    path + " header has no download button",
  );
  const link = $(".site-header .nav-stars");
  assert.equal(link.length, 1, path + " repository link");
  assert.equal(link.attr("href"), repository);
  assert.match(
    link.find(".nav-stars-count").text(),
    /^\d{1,3}(,\d{3})*$/,
    path + " static star count",
  );
}

for (const [path, $] of pages) {
  const check = (condition: boolean, msg: string) => {
    if (!condition) failures.add(path + " " + msg);
  };
  check($("h1").first().text().trim().length > 0, "missing heading");
  check($("link[rel=canonical]").attr("href") === domain + path, "canonical URL");
  check(sitemap.includes("<loc>" + domain + path + "</loc>"), "missing sitemap entry");
  const meta = (key: string) => $(`meta[property="${key}"], meta[name="${key}"]`).attr("content");
  for (const prefix of ["og:", "twitter:"]) {
    check(meta(prefix + "title") === $("title").text(), prefix + "title");
    check(meta(prefix + "description") === meta("description"), prefix + "description");
    check(meta(prefix + "image") === domain + socialImage.url, prefix + "image");
    check(meta(prefix + "image:alt") === socialImage.alt, prefix + "image:alt");
  }
  check(meta("og:image:width") === String(preview.width), "preview width");
  check(meta("og:image:height") === String(preview.height), "preview height");
  if (path.startsWith("/docs/")) check(search.includes(path.slice(0, -1)), "missing search entry");
  $("img").each((_, img) => {
    const src = $(img).attr("src");
    check($(img).attr("alt") !== undefined, "missing alt on " + src);
    if (src?.startsWith("/screenshots/")) {
      check(($(img).attr("alt")?.trim().length ?? 0) > 8, "describe " + src);
      check(productFiles.has(src.slice("/screenshots/".length)), "unverified capture " + src);
      images.add(src);
    }
    for (const part of ($(img).attr("srcset") ?? "").split(",")) {
      const [asset] = part.trim().split(" ");
      if (asset) check(existsSync("out" + asset), "broken srcset " + part);
    }
  });
  $("a[href],img[src],script[src],link[rel=stylesheet]").each((_, node) => {
    const href = $(node).attr("href") ?? $(node).attr("src");
    if (href === undefined) return check(false, "missing asset reference");
    const link = new URL(href, domain + path);
    if (link.origin !== domain) {
      check(["https:", "mailto:", "data:"].includes(link.protocol), "unexpected link " + href);
      return;
    }
    const url = decodeURIComponent(link.pathname);
    const page = pages.get(url.endsWith("/") ? url : url + "/");
    if (page) {
      if (link.hash)
        check(
          page("[id]")
            .toArray()
            .some((el) => el.attribs.id === decodeURIComponent(link.hash.slice(1))),
          "missing target " + href,
        );
    } else check(existsSync("out" + url) && statSync("out" + url).isFile(), "missing " + url);
  });
}
const home = pages.get("/");
assert.ok(home);
assert.equal(home('meta[name="description"]').attr("content"), description);
assert.equal(
  JSON.parse(home('script[type="application/ld+json"]').text()).description,
  description,
);
assert.equal(home("#download-btn").attr("href"), "/download/", "static hero download fallback");
assert.equal(home("#download, .installers").length, 0, "installers belong on the download page");
assert.equal(home("#harnesses").length, 1, "provider overview");
assert.ok(home('#harnesses a[href="/docs/providers/"]').length, "provider setup guide");
const downloads = pages.get("/download/");
assert.ok(downloads);
for (const href of Object.values(bundled.urls))
  if (!downloads('a[href="' + href + '"]').length) failures.add("unlinked installer " + href);
assert.ok(downloads('a[href="' + repository + "/releases/tag/" + bundled.tag + '"]').length);
assert.ok(downloads('a[href="/docs/installation/"]').length, "installation guide");
if (images.size < 15) failures.add("missing required product captures");
if (failures.size) throw new Error([...failures].join("\n"));
console.log(
  "Verified " +
    routes.length +
    " static pages, search, downloads and " +
    images.size +
    " product captures.",
);
