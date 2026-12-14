import type { Space } from "@echo/contracts";
import { ECHO_RPC_METHODS } from "@echo/contracts";
import { memo, useEffect, useState } from "react";
import { useEcho, type EchoContextValue } from "../EchoProvider";
import { cn } from "../t3";
import { IdentityGlyph } from "./IdentityGlyph";
import { spaceInitials } from "./EchoBrand";

type Identity = Pick<Space, "name" | "color" | "icon"> & Partial<Pick<Space, "id">>;
type Read = EchoContextValue["rpc"];
const images = new WeakMap<Read, Map<string, Promise<string | null>>>();

// Scope cache entries to the authenticated client and Master. Only digests travel on the feed.
function imageFor(rpc: Read, key: string, spaceId: string, digest: string) {
  let cache = images.get(rpc);
  if (!cache) images.set(rpc, (cache = new Map()));
  const existing = cache.get(key);
  if (existing) return existing;
  if (cache.size >= 64) cache.delete(cache.keys().next().value!);
  const request = rpc<{ pngBase64: string } | null>(ECHO_RPC_METHODS.spacesGetImage, {
    spaceId,
    digest,
  })
    .then(async (result) => {
      if (!result?.pngBase64) return null;
      // Only cache usable images. A truncated payload should follow the same
      // retry path as an interrupted read, once for all visible copies.
      const image = new Image();
      image.src = `data:image/png;base64,${result.pngBase64}`;
      await image.decode();
      return image.src;
    })
    .catch(() => null);
  cache.set(key, request);
  void request.then((url) => {
    if (!url && cache.get(key) === request) cache.delete(key);
  });
  return request;
}

function StoredImage({
  id,
  digest,
  fallback,
}: {
  id: string;
  digest: string;
  fallback: React.ReactNode;
}) {
  const { rpc, activeHostEnvironmentId, status } = useEcho();
  const key = JSON.stringify([activeHostEnvironmentId, id, digest]);
  const [image, setImage] = useState<{ key: string; url: string } | null>(null);
  useEffect(() => {
    if (status !== "connected") return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    // A cold connection can be interrupted while switching layouts or reloading
    // the Master. Keep retries local to this mounted identity and share the fetch.
    const load = async (attempt: number) => {
      const url = await imageFor(rpc, key, id, digest);
      if (!active) return;
      if (url) setImage({ key, url });
      else if (attempt < 4) timer = setTimeout(() => void load(attempt + 1), 250 * 2 ** attempt);
    };
    void load(0);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [rpc, key, id, digest, status]);
  return image?.key === key ? (
    <img
      src={image.url}
      alt=""
      draggable={false}
      onError={() => {
        images.get(rpc)?.delete(key);
        setImage(null);
      }}
      className="size-full object-contain"
    />
  ) : (
    fallback
  );
}

export const SpaceIcon = memo(function SpaceIcon({
  space,
  size = 16,
  className,
  fallback: customFallback,
}: {
  space: Identity;
  size?: number;
  className?: string;
  fallback?: React.ReactNode;
}) {
  const { icon } = space;
  const fallback = customFallback ?? (
    <span
      className="flex size-full items-center justify-center font-mono font-bold"
      style={{
        fontSize: size * 0.49,
        backgroundColor: `color-mix(in srgb, ${space.color} 16%, transparent)`,
        color: `color-mix(in oklab, ${space.color} 68%, var(--color-foreground))`,
      }}
    >
      {spaceInitials(space.name)}
    </span>
  );
  return (
    <span
      aria-hidden="true"
      data-space-icon={icon?.kind ?? "automatic"}
      className={cn(
        "inline-flex shrink-0 items-center justify-center overflow-hidden rounded-[24%] leading-none select-none",
        className,
      )}
      style={{ width: size, height: size }}
    >
      {icon?.kind === "image" && space.id ? (
        <StoredImage id={space.id} digest={icon.digest} fallback={fallback} />
      ) : icon && icon.kind !== "image" ? (
        <IdentityGlyph icon={icon} size={size} fallback={fallback} />
      ) : (
        fallback
      )}
    </span>
  );
});
