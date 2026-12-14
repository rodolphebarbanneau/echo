import sharp from "sharp";
import { socialImage } from "../lib/brand.ts";
import { copyFileSync, mkdirSync, readdirSync } from "node:fs";

mkdirSync("public/brand", { recursive: true });
for (const name of [
  "echo-tab-icon.svg",
  "echo-mark.svg",
  "echo-app-icon.svg",
  "InterVariable.woff2",
  "OFL.txt",
]) {
  const dir = name.endsWith(".svg") ? "brand" : "fonts";
  copyFileSync("../assets/" + dir + "/" + name, "public/brand/" + name);
}

// Keep full-size captures in source control and derive compact copies on build.
mkdirSync("public/responsive", { recursive: true });
for (const name of readdirSync("public/screenshots").filter((name) => name.endsWith(".webp"))) {
  const full = sharp("public/screenshots/" + name);
  await full
    .clone()
    .resize({ width: 800, withoutEnlargement: true })
    .webp({ quality: 88 })
    .toFile("public/responsive/" + name);
}

// Messaging apps often show only the center square of a landscape preview.
const { url, width, height } = socialImage;
const mark = await sharp("public/brand/echo-mark.svg")
  .resize({ height: Math.round(height * 0.75) })
  .png()
  .toBuffer();
await sharp({ create: { width, height, channels: 3, background: "#000" } })
  .composite([{ input: mark, gravity: "centre" }])
  .removeAlpha()
  .png()
  .toFile("public" + url);
// Older shares and cached HTML can still refer to the original path.
copyFileSync("public" + url, "public/social.png");
