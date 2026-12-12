import { ECHO_RPC_METHODS as methods } from "@echo/contracts";
import type { ProjectIconOverride } from "@t3tools/contracts";
import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { Suspense, useRef, useState } from "react";
import { SPACE_COLORS } from "../components/EchoBrand";
import { SpaceIcon } from "../components/SpaceIcon";
import {
  Button,
  Popover,
  PopoverPopup,
  PopoverTitle,
  PopoverTrigger,
  ProjectIconPickerDialog,
  SettingResetButton,
  SettingsRow,
  cn,
  useGT,
} from "../t3";
import { normalizeSpaceImage } from "./image";
import type { SpaceControls } from "./SpaceControls";

export function SpaceIconRow({ space, busy, save }: SpaceControls) {
  const gt = useGT();
  const [picker, setPicker] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const generation = useRef(0);
  const preview = async (file?: File) => {
    if (!file || busy) return;
    const id = ++generation.current;
    setError(null);
    setPending(null);
    try {
      const png = await normalizeSpaceImage(file);
      if (id === generation.current) setPending(png);
    } catch (reason) {
      if (id === generation.current)
        setError(reason instanceof Error ? reason.message : gt`Could not open this image.`);
    }
  };
  const cancel = () => {
    ++generation.current;
    setPending(null);
    setError(null);
  };
  const updateIcon = (icon: ProjectIconOverride | null) => {
    cancel();
    void save(methods.spacesUpdate, { spaceId: space.id, icon });
  };
  const describeIcon = () => {
    if (pending) return gt`Image preview`;
    const { icon } = space;
    if (!icon) return gt`Automatic`;
    switch (icon.kind) {
      case "lucide":
        return `${icon.name} · ${icon.color}`;
      case "monogram":
        return `${icon.text} · ${icon.color}`;
      case "emoji":
        return icon.emoji;
      case "image":
        return gt`Uploaded image`;
    }
  };

  return (
    <>
      <SettingsRow
        id="space-appearance"
        title={gt`Space icon`}
        description={describeIcon()}
        resetAction={
          space.icon && !pending ? (
            <SettingResetButton
              ariaLabel={gt`Reset space icon to default`}
              disabled={busy}
              onClick={() => updateIcon(null)}
            />
          ) : null
        }
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes("Files")) event.preventDefault();
        }}
        onDrop={(event) => {
          event.preventDefault();
          void preview(event.dataTransfer.files[0]);
        }}
        status={
          error && (
            <span className="text-destructive" role="alert">
              {error}
            </span>
          )
        }
        control={
          <div className="flex flex-wrap items-center gap-2 @min-[16rem]/settings-row:flex-nowrap">
            <input
              type="file"
              data-space-image=""
              hidden
              ref={input}
              accept="image/png,image/jpeg,image/webp"
              onChange={(event) => {
                void preview(event.target.files?.[0]);
                event.target.value = "";
              }}
            />
            {pending ? (
              <>
                <img
                  alt={gt`New Space image preview`}
                  src={`data:image/png;base64,${pending}`}
                  className="size-6 shrink-0 rounded-[24%] object-contain"
                />
                <Button
                  type="button"
                  size="sm"
                  disabled={busy}
                  onClick={async () => {
                    const saved = await save(methods.spacesSetImage, {
                      spaceId: space.id,
                      pngBase64: pending,
                    });
                    if (saved) cancel();
                  }}
                >{gt`Save image`}</Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={cancel}
                >{gt`Cancel`}</Button>
              </>
            ) : (
              <>
                <SpaceIcon space={space} size={24} />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  aria-label={gt`Choose a space icon`}
                  disabled={busy}
                  onClick={() => setPicker(true)}
                >{gt`Choose icon`}</Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  aria-label={gt`Choose a space icon file`}
                  title={gt`Choose or drop a PNG, JPEG or WebP up to 5 MB.`}
                  disabled={busy}
                  onClick={() => input.current?.click()}
                >{gt`Choose file`}</Button>
              </>
            )}
          </div>
        }
      />
      {picker && (
        <Suspense fallback={null}>
          <ProjectIconPickerDialog
            pickerTitle={gt`Choose Space icon`}
            projectName={space.name}
            open
            onOpenChange={setPicker}
            current={space.icon?.kind === "image" ? null : space.icon}
            onSelect={updateIcon}
          />
        </Suspense>
      )}
    </>
  );
}

export function SpaceAccentRow({ space, busy, save }: SpaceControls) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  // Imported Spaces and demo data may use a valid color outside the preset palette.
  const currentColor = space.color.toLowerCase();
  const colors = SPACE_COLORS.some((color) => color === currentColor)
    ? SPACE_COLORS
    : [...SPACE_COLORS, currentColor];
  const updateColor = (color: string) => {
    setOpen(false);
    if (color !== currentColor) void save(methods.spacesUpdate, { spaceId: space.id, color });
  };

  return (
    <SettingsRow
      id="space-accent"
      title={gt`Accent color`}
      description={gt`Used in Orbit, boards and the automatic monogram.`}
      resetAction={
        currentColor !== SPACE_COLORS[0] ? (
          <SettingResetButton
            ariaLabel={gt`Reset accent color to default`}
            disabled={busy}
            onClick={() => updateColor(SPACE_COLORS[0])}
          />
        ) : null
      }
      control={
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger
            render={
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy}
                aria-label={gt`Choose an accent color`}
                aria-description={currentColor}
              />
            }
          >
            <span
              className="size-3.5 rounded-full ring-1 ring-border"
              style={{ backgroundColor: currentColor }}
            />
            {currentColor.toUpperCase()}
            <ChevronDownIcon className="size-3.5 text-muted-foreground" />
          </PopoverTrigger>
          <PopoverPopup align="end" padding="compact" touchBackdrop>
            <PopoverTitle className="sr-only">{gt`Accent color`}</PopoverTitle>
            <div className="grid grid-cols-4 gap-1">
              {colors.map((color) => (
                <button
                  type="button"
                  key={color}
                  aria-label={gt`Use color ${color}`}
                  aria-pressed={color === currentColor}
                  className={cn(
                    "flex size-8 items-center justify-center rounded-full focus-visible:ring-2 focus-visible:ring-ring",
                    color === currentColor && "ring-1 ring-border",
                  )}
                  disabled={busy}
                  onClick={() => updateColor(color)}
                >
                  <span
                    className="flex size-6 items-center justify-center rounded-full"
                    style={{ backgroundColor: color }}
                  >
                    {currentColor === color && (
                      <CheckIcon className="size-4 rounded-full bg-black/55 text-white" />
                    )}
                  </span>
                </button>
              ))}
            </div>
          </PopoverPopup>
        </Popover>
      }
    />
  );
}
