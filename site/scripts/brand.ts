import sharp from "sharp";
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

// Keep full-size captures in source control. Derive compact copies and the
// social image afresh, so a new capture never leaves an old thumbnail behind.
mkdirSync("public/responsive", { recursive: true });
for (const name of readdirSync("public/screenshots").filter((name) => name.endsWith(".webp"))) {
  const full = sharp("public/screenshots/" + name);
  await full
    .clone()
    .resize({ width: 800, withoutEnlargement: true })
    .webp({ quality: 88 })
    .toFile("public/responsive/" + name);
}
const mark = await sharp("public/brand/echo-mark.svg").resize(70, 70).png().toBuffer();
const orbit = await sharp("public/screenshots/orbit.webp")
  .resize(1040, 500, { fit: "contain", background: "#000" })
  .png()
  .toBuffer();
await sharp({ create: { width: 1200, height: 630, channels: 3, background: "#000" } })
  .composite([
    { input: mark, top: 25, left: 565 },
    { input: orbit, top: 110, left: 80 },
  ])
  .png()
  .toFile("public/social.png");
