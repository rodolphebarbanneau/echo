"use client";

import { useEffect, useState } from "react";
import { ArrowDownToLine } from "lucide-react";
import { detectPlatform, primaryInstaller } from "../downloads";
import { bundled, latestRelease, publishedRelease, repository } from "../lib/releases";

const systems = [
  [
    "macOS",
    [
      ["Apple silicon", "mac-arm64-dmg"],
      ["Intel", "mac-x64-dmg"],
    ],
  ],
  ["Windows", [["x64 · EXE", "win-x64-exe"]]],
  [
    "Linux",
    [
      ["x64 · AppImage", "linux-x64-appimage"],
      ["ARM64 · AppImage", "linux-arm64-appimage"],
      ["x64 · DEB", "linux-x64-deb"],
      ["ARM64 · DEB", "linux-arm64-deb"],
    ],
  ],
] as const;

export function Downloads() {
  const [release, setRelease] = useState(bundled);
  const [match, setMatch] = useState("#download");
  useEffect(() => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4500);
    fetch(latestRelease, { signal: controller.signal, credentials: "omit" })
      .then(async (response) => response.ok && publishedRelease(await response.json()))
      .then((data) => {
        if (data) setRelease(data);
      })
      .catch(() => {
        /* Keep the pre-rendered installers. */
      })
      .finally(() => clearTimeout(timeout));
    return () => {
      controller.abort();
      clearTimeout(timeout);
    };
  }, []);
  useEffect(() => {
    setMatch(primaryInstaller(release.urls, detectPlatform(navigator)));
  }, [release]);
  return (
    <section id="download" className="downloads">
      <div className="eyebrow">
        <span className="signal" />
        Echo {release.tag}
      </div>
      <h2>Start with one goal.</h2>
      <p>
        Choose your system and processor. <a href="/docs/installation/">Installation guide ↗</a>
      </p>
      <div className="installers">
        {systems.map(([system, links]) => (
          <div key={system}>
            <h3>{system}</h3>
            <div>
              {links.map(([label, key]) => {
                const href = release.urls[key];
                return (
                  <a
                    key={key}
                    href={href}
                    className={match === href ? "solid" : "outline"}
                    aria-label={"Download Echo for " + system + " " + label}
                  >
                    <ArrowDownToLine size={15} aria-hidden />
                    {label}
                  </a>
                );
              })}
            </div>
          </div>
        ))}
      </div>
      <small>
        {release.tag === bundled.tag
          ? "Alpha 9 is signed and notarized on macOS. The Windows installer is unsigned."
          : "Check the release notes for signing information."}{" "}
        Verify your download before installing.
      </small>
      <nav aria-label="Release information">
        <a href={release.urls.checksums}>SHA-256 checksums</a>
        <a href={repository + "/releases/tag/" + release.tag}>Release notes</a>
        <a href={repository + "/releases"}>All releases ↗</a>
      </nav>
    </section>
  );
}
