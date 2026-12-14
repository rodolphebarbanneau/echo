"use client";

import { useEffect, useState } from "react";
import { primaryInstaller, resolvePlatform, type Platform } from "../downloads";
import { bundled, latestRelease, publishedRelease } from "./releases";

export function useRelease() {
  const [release, setRelease] = useState(bundled);
  const [platform, setPlatform] = useState<Platform | null>(null);
  useEffect(() => {
    void resolvePlatform(navigator).then(setPlatform);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4500);
    fetch(latestRelease, {
      signal: controller.signal,
      credentials: "omit",
      referrerPolicy: "no-referrer",
    })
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
  const installer = platform ? primaryInstaller(release.urls, platform) : null;
  return { installer, platform, release };
}
