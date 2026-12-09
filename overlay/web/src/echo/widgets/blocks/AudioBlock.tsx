import type { WidgetAudioNode } from "@echo/contracts";
import { PauseIcon, PlayIcon, Volume2Icon, VolumeXIcon } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import {
  Button,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  Spinner,
  cn,
} from "../../t3";
import {
  isSafeAudioUrl,
  parseSafeAudioUrl,
  resolveAudioStations,
} from "../WidgetBlockRenderer.logic";

type PlaybackState = "paused" | "buffering" | "playing" | "error";

const EQ_BARS = [
  { id: "eq-0", delayMs: 0, restingScale: 0.25, reducedPlayingScale: 0.45 },
  { id: "eq-1", delayMs: -300, restingScale: 0.25, reducedPlayingScale: 0.9 },
  { id: "eq-2", delayMs: -600, restingScale: 0.25, reducedPlayingScale: 0.6 },
  { id: "eq-3", delayMs: -150, restingScale: 0.25, reducedPlayingScale: 0.75 },
] as const;

function stopAudioStream(audio: HTMLAudioElement | null): void {
  if (!audio) return;
  audio.pause();
  audio.removeAttribute("src");
  audio.load();
}

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Sandboxed native `<audio>` stream player block for custom widgets (e.g. live radio).
 * Enforces `http:`/`https:` stream URLs, cleanly disconnects on pause/unmount,
 * and supports station switching and volume control without any raw HTML injection.
 */
export function AudioBlock({ node }: { readonly node: WidgetAudioNode }) {
  const { defaultStreamUrl, stations } = resolveAudioStations(node);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const intentPlayingRef = useRef(false);
  const eqBarRefs = useRef<Array<HTMLSpanElement | null>>([null, null, null, null]);

  const [selectedStationUrl, setSelectedStationUrl] = useState<string | null>(null);
  const [playbackState, setPlaybackState] = useState<PlaybackState>("paused");
  const [volume, setVolume] = useState(0.8);
  const [muted, setMuted] = useState(false);

  const effectiveStreamUrl =
    selectedStationUrl &&
    isSafeAudioUrl(selectedStationUrl) &&
    stations.some((s) => s.streamUrl === selectedStationUrl)
      ? selectedStationUrl
      : defaultStreamUrl;

  const activeStation =
    stations.find((s) => s.streamUrl === effectiveStreamUrl) ?? null;

  // Cleanly stop and disconnect stream on unmount so nothing keeps buffering in the background
  useEffect(() => {
    const audio = audioRef.current;
    return () => {
      intentPlayingRef.current = false;
      stopAudioStream(audio);
    };
  }, []);

  // Sync volume & mute state to the native audio element
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.volume = volume;
    audio.muted = muted;
  }, [volume, muted]);

  // Animate the subtle 4-bar equalizer while playing (respecting prefers-reduced-motion)
  useEffect(() => {
    const bars = eqBarRefs.current;
    const animations: Array<Animation> = [];
    const reduced = prefersReducedMotion();

    if (playbackState === "playing" && !reduced) {
      bars.forEach((bar, idx) => {
        if (!bar || typeof bar.animate !== "function") return;
        const anim = bar.animate(
          [
            { transform: "scaleY(0.25)" },
            { transform: "scaleY(1)" },
            { transform: "scaleY(0.25)" },
          ],
          {
            duration: 900,
            delay: EQ_BARS[idx]?.delayMs ?? 0,
            iterations: Number.POSITIVE_INFINITY,
            easing: "ease-in-out",
          },
        );
        animations.push(anim);
      });
    }

    return () => {
      for (const anim of animations) {
        anim.cancel();
      }
    };
  }, [playbackState]);

  const playStream = (rawUrl: string | null) => {
    const safeUrl = rawUrl ? parseSafeAudioUrl(rawUrl) : null;
    const audio = audioRef.current;
    if (!safeUrl || !audio) {
      intentPlayingRef.current = false;
      setPlaybackState("error");
      return;
    }

    intentPlayingRef.current = true;
    setPlaybackState("buffering");
    audio.pause();
    audio.src = safeUrl;
    audio.volume = volume;
    audio.muted = muted;

    const promise = audio.play();
    if (promise && typeof promise.catch === "function") {
      promise.catch((err: unknown) => {
        if (!intentPlayingRef.current) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        intentPlayingRef.current = false;
        setPlaybackState("error");
      });
    }
  };

  const pauseStream = () => {
    intentPlayingRef.current = false;
    stopAudioStream(audioRef.current);
    setPlaybackState("paused");
  };

  const handleTogglePlay = () => {
    if (!effectiveStreamUrl) return;
    if (playbackState === "playing" || playbackState === "buffering") {
      pauseStream();
    } else {
      playStream(effectiveStreamUrl);
    }
  };

  const handleSelectStation = (nextUrl: string) => {
    const safeUrl = parseSafeAudioUrl(nextUrl);
    if (!safeUrl) return;
    setSelectedStationUrl(safeUrl);
    if (intentPlayingRef.current || playbackState === "playing" || playbackState === "buffering") {
      playStream(safeUrl);
    } else if (playbackState === "error") {
      setPlaybackState("paused");
    }
  };

  const handleVolumeChange = (nextVolume: number) => {
    const clamped = Math.max(0, Math.min(1, nextVolume));
    setVolume(clamped);
    if (clamped > 0 && muted) {
      setMuted(false);
    }
  };

  const handleToggleMute = () => {
    if (muted) {
      setMuted(false);
      if (volume === 0) setVolume(0.6);
    } else {
      setMuted(true);
    }
  };

  const statusText =
    !effectiveStreamUrl
      ? "Invalid stream URL"
      : playbackState === "playing"
        ? "Playing live"
        : playbackState === "buffering"
          ? "Buffering…"
          : playbackState === "error"
            ? "Stream error: try another station"
            : (node.subtitle ?? "Paused");

  const isPlaying = playbackState === "playing";
  const isBuffering = playbackState === "buffering";
  const isMutedEffective = muted || volume === 0;
  const effectiveVolume = isMutedEffective ? 0 : volume;
  const volumeSliderStyle = {
    "--settings-slider-progress": `${effectiveVolume * 100}%`,
    "--settings-slider-fill-offset": `${0.5 - effectiveVolume}rem`,
  } as CSSProperties;
  const reducedMotion = prefersReducedMotion();

  return (
    <div className="space-y-2.5 rounded-xl border border-border bg-card/70 px-3.5 py-3">
      <audio
        ref={audioRef}
        preload="none"
        onPlaying={() => {
          if (intentPlayingRef.current) {
            setPlaybackState("playing");
          }
        }}
        onWaiting={() => {
          if (intentPlayingRef.current) {
            setPlaybackState("buffering");
          }
        }}
        onPause={() => {
          if (!intentPlayingRef.current) {
            setPlaybackState("paused");
          }
        }}
        onError={() => {
          if (intentPlayingRef.current) {
            intentPlayingRef.current = false;
            setPlaybackState("error");
          }
        }}
      />

      {/* Primary transport row: Play/Pause circle, Title + Status, 4-bar equalizer */}
      <div className="flex items-center gap-3">
        <Button
          type="button"
          size="icon-sm"
          disabled={!effectiveStreamUrl}
          aria-label={isPlaying || isBuffering ? `Pause ${node.title}` : `Play ${node.title}`}
          aria-pressed={isPlaying || isBuffering}
          onClick={handleTogglePlay}
          className="rounded-full before:rounded-full"
        >
          {isBuffering ? (
            <Spinner size="xs" />
          ) : isPlaying ? (
            <PauseIcon className="size-3.5 fill-current" />
          ) : (
            <PlayIcon className="size-3.5 translate-x-[0.5px] fill-current" />
          )}
        </Button>

        <div className="min-w-0 flex-1">
          <p className="truncate text-sm leading-tight font-semibold text-foreground">
            {node.title}
          </p>
          <p
            className={cn(
              "mt-0.5 truncate text-xs leading-snug",
              playbackState === "error" || !effectiveStreamUrl
                ? "text-destructive-foreground"
                : isPlaying
                  ? "text-foreground/80"
                  : "text-muted-foreground",
            )}
          >
            {statusText}
          </p>
        </div>

        {/* 4-bar equalizer indicator */}
        <span
          aria-hidden="true"
          className="inline-flex h-4 shrink-0 items-end gap-[2px] px-0.5"
        >
          {EQ_BARS.map((bar, idx) => {
            const scale = isPlaying
              ? reducedMotion
                ? bar.reducedPlayingScale
                : 0.25
              : bar.restingScale;
            return (
              <span
                key={bar.id}
                ref={(el) => {
                  eqBarRefs.current[idx] = el;
                }}
                style={{ transform: `scaleY(${scale})` }}
                className={cn(
                  "h-4 w-[3px] origin-bottom rounded-[1px] transition-colors duration-200",
                  isPlaying ? "bg-foreground" : "bg-muted-foreground/45",
                )}
              />
            );
          })}
        </span>
      </div>

      {/* Secondary controls: optional station switcher + compact volume slider */}
      {effectiveStreamUrl ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-2">
          {stations.length >= 2 ? (
            <Select
              value={effectiveStreamUrl}
              onValueChange={(val) => {
                if (typeof val === "string") {
                  handleSelectStation(val);
                }
              }}
            >
              <SelectTrigger
                size="compact"
                className="min-w-[120px] flex-1"
                aria-label="Station"
              >
                <SelectValue>{activeStation?.label ?? node.title}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {stations.map((station) => (
                  <SelectItem key={station.streamUrl} value={station.streamUrl}>
                    {station.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : (
            <span className="text-2xs text-muted-foreground">Live stream</span>
          )}

          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            <Button
              type="button"
              size="icon-xs"
              variant="ghost-muted"
              aria-label={isMutedEffective ? "Unmute" : "Mute"}
              onClick={handleToggleMute}
            >
              {isMutedEffective ? (
                <VolumeXIcon className="size-3.5" />
              ) : (
                <Volume2Icon className="size-3.5" />
              )}
            </Button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={effectiveVolume}
              aria-label="Volume"
              style={volumeSliderStyle}
              onChange={(e) => handleVolumeChange(Number(e.target.value))}
              className="settings-slider w-16 sm:w-20"
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}
