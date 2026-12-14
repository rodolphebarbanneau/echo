"use client";

import { ArrowDownToLine, ArrowRight, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { downloadPage } from "../downloads";
import { repository } from "../lib/releases";
import { useRelease } from "../lib/useRelease";
import { PlatformIcon } from "./PlatformIcon";

function MacDownload({ appleSilicon, intel }: { appleSilicon: string; intel: string }) {
  const macPicker = useRef<HTMLDialogElement>(null);

  function chooseMac() {
    if (macPicker.current?.showModal) macPicker.current.showModal();
    else window.location.assign(downloadPage);
  }

  return (
    <>
      <button
        id="download-btn"
        className="btn btn-primary btn-lg"
        type="button"
        aria-haspopup="dialog"
        onClick={chooseMac}
      >
        <PlatformIcon os="mac" /> Download for macOS
      </button>
      <dialog
        ref={macPicker}
        className="mac-picker"
        aria-labelledby="mac-picker-title"
        aria-describedby="mac-picker-help"
        onClick={(event) => {
          if (event.target === event.currentTarget) event.currentTarget.close();
        }}
      >
        <div>
          <form method="dialog">
            <button aria-label="Close">
              <X size={18} aria-hidden />
            </button>
          </form>
          <h2 id="mac-picker-title">Download for macOS</h2>
          <p id="mac-picker-help">
            Open the Apple menu and choose <strong>About This Mac</strong>. For an Apple M-series
            chip, choose Apple silicon. For an Intel processor, choose Intel.
          </p>
          <div className="mac-options">
            <a className="btn btn-ghost" href={appleSilicon}>
              <ArrowDownToLine size={16} aria-hidden /> Apple silicon
            </a>
            <a className="btn btn-ghost" href={intel}>
              <ArrowDownToLine size={16} aria-hidden /> Intel
            </a>
          </div>
        </div>
      </dialog>
    </>
  );
}

export function HeroDownloads() {
  const { installer, platform, release } = useRelease();
  // Mac browsers can identify their OS without disclosing whether the chip is Apple silicon or Intel.
  const chooseMac = platform?.os === "mac" && !platform.arch;

  // Older READMEs and bookmarks pointed at the former in-page installer list.
  useEffect(() => {
    if (window.location.hash === "#download") window.location.replace(downloadPage);
  }, []);

  return (
    <>
      <div className="hero-actions">
        {chooseMac ? (
          <MacDownload
            appleSilicon={release.urls["mac-arm64-dmg"]}
            intel={release.urls["mac-x64-dmg"]}
          />
        ) : (
          <a id="download-btn" className="btn btn-primary btn-lg" href={installer ?? downloadPage}>
            {installer && platform && platform.os !== "unknown" ? (
              <>
                <PlatformIcon os={platform.os} />
                {platform.label}
              </>
            ) : (
              <>
                <ArrowDownToLine size={18} aria-hidden />
                Download Echo
              </>
            )}
          </a>
        )}
        {(installer || chooseMac) && (
          <a className="btn btn-ghost btn-lg" href={downloadPage}>
            Other platforms <ArrowRight size={16} aria-hidden />
          </a>
        )}
      </div>
      <div className="hero-meta">
        <a href={repository + "/releases/tag/" + release.tag} data-release-version="">
          {release.tag}
        </a>
        <a href="/docs/getting-started/">Get started</a>
        <a href="#product">Explore Echo</a>
      </div>
    </>
  );
}
