"use client";

import { ArrowDownToLine, ArrowRight, ArrowUpRight, Check } from "lucide-react";
import { repository } from "../../lib/releases";
import { CopyCommand } from "../CopyCommand";
import { useRelease } from "../../lib/useRelease";
import { PlatformIcon } from "../PlatformIcon";
import { systems } from "./systems";

const releases = repository + "/releases";

export function Installers() {
  const { release, installer } = useRelease();
  return (
    <>
      <nav className="download-meta" aria-label="Release information">
        <a href={releases + "/tag/" + release.tag} data-release-version="">
          {release.tag} <ArrowUpRight size={14} aria-hidden />
        </a>
        <a href={releases}>All releases</a>
        <a href="/docs/installation/">
          Installation guide <ArrowRight size={14} aria-hidden />
        </a>
      </nav>
      <div className="installers">
        {systems.map(({ os, name, options }) => (
          <section className="installer-group" key={os} aria-label={name}>
            <div>
              <h2>
                <PlatformIcon os={os} />
                {name}
              </h2>
              {options.some(([, , key]) => installer === release.urls[key]) && (
                <span className="installer-match">
                  <Check size={14} aria-hidden />
                  Your platform
                </span>
              )}
            </div>
            <div className="installer-options">
              {options.map(([processor, format, key]) => {
                const href = release.urls[key];
                return (
                  <a
                    key={key}
                    href={href}
                    data-asset={key}
                    className={installer === href ? "solid" : undefined}
                    aria-label={`Download Echo for ${name} ${processor} · ${format}`}
                    aria-description={installer === href ? "Matches this device" : undefined}
                  >
                    <span>{processor}</span>
                    <span className="installer-format">{format}</span>
                    <ArrowDownToLine size={16} aria-hidden />
                  </a>
                );
              })}
            </div>
          </section>
        ))}
      </div>
      <div className="download-verification">
        <details>
          <summary>Verify your download</summary>
          <p>
            Save SHA256SUMS.txt beside your installer. On Linux, run this command in the download
            folder and check that your file is marked OK.
          </p>
          <CopyCommand
            command="sha256sum -c SHA256SUMS.txt --ignore-missing"
            label="Copy checksum command"
          />
          <a href="/docs/installation/">
            macOS and Windows instructions <ArrowRight size={14} aria-hidden />
          </a>
        </details>
        <a href={release.urls.checksums}>
          SHA-256 checksums <ArrowDownToLine size={14} aria-hidden />
        </a>
        <p>
          {release.tag === "v0.1.0-alpha.14"
            ? "The macOS app is signed and notarized. The Windows installer is unsigned."
            : "See the release notes for signing details."}
        </p>
      </div>
    </>
  );
}
