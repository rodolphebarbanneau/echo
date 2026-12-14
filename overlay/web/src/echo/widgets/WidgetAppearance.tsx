import {
  ECHO_RPC_METHODS,
  WIDGET_LIMITS,
  type WidgetAppearance,
  type WidgetManifest,
  type WidgetRecord,
} from "@echo/contracts";
import { PencilIcon, PlusIcon, PuzzleIcon, RotateCcwIcon, type LucideIcon } from "lucide-react";
import { createElement, useId, useState, type ReactNode } from "react";
import { useEcho } from "../EchoProvider";
import { IdentityGlyph } from "../components/IdentityGlyph";
import {
  Button,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  InlineButton,
  Input,
  Label,
  ProjectIconPickerDialog,
  SharedTooltipTrigger,
  Textarea,
  cn,
  LucideLookup,
  useGT,
} from "../t3";
import { normalizeWidgetAppearance } from "./WidgetAppearance.logic";

export { normalizeWidgetAppearance, widgetDescription } from "./WidgetAppearance.logic";

function WidgetGlyphLookup({
  icon,
  fallback,
  children,
}: {
  readonly icon: WidgetManifest["icon"] | WidgetAppearance["icon"] | null | undefined;
  readonly fallback?: ReactNode;
  readonly children: (glyph: LucideIcon | undefined) => ReactNode;
}) {
  if (!icon || typeof icon !== "string" || icon.length > 64) return children(undefined);
  return (
    <LucideLookup name={icon} fallback={fallback}>
      {children}
    </LucideLookup>
  );
}

export function WidgetIcon({
  widget,
  size = 14,
  className,
}: {
  readonly widget: Pick<WidgetRecord, "appearance" | "manifest">;
  readonly size?: number;
  readonly className?: string;
}) {
  const icon = widget.appearance?.icon ?? widget.manifest?.icon;
  const override = typeof icon === "object" ? icon : undefined;
  const renderIcon = (glyph?: LucideIcon) => (
    <span
      aria-hidden="true"
      data-widget-icon={override?.kind ?? (glyph ? "lucide" : "default")}
      className={cn(
        "inline-flex shrink-0 items-center justify-center leading-none select-none",
        className,
      )}
      style={{ width: size, height: size }}
    >
      {override ? (
        <IdentityGlyph
          icon={override}
          size={size}
          fallback={<PuzzleIcon className="size-full text-muted-foreground" />}
        />
      ) : (
        createElement(glyph ?? PuzzleIcon, { className: "size-full text-muted-foreground" })
      )}
    </span>
  );
  return (
    <WidgetGlyphLookup icon={icon} fallback={renderIcon()}>
      {renderIcon}
    </WidgetGlyphLookup>
  );
}

export function WidgetAppearanceFields({
  value,
  onChange,
  disabled,
  compact = false,
  manifest,
}: {
  readonly value: WidgetAppearance | null;
  readonly onChange: (value: WidgetAppearance | null) => void;
  readonly disabled: boolean;
  readonly compact?: boolean;
  /** A null manifest is a widget being built. An omitted manifest is a new build form. */
  readonly manifest?: WidgetManifest | null;
}) {
  const gt = useGT();
  const id = useId();
  const [picker, setPicker] = useState(false);
  const [showDescription, setShowDescription] = useState(manifest !== undefined);
  const source = value?.icon ?? manifest?.icon;
  const title = value?.title?.trim() || manifest?.title || gt`Widget`;
  const pickerLabel = gt`Choose widget icon`;
  const labelClass = compact ? "text-xs sm:text-xs" : undefined;
  return (
    <div data-widget-appearance="" className="min-w-0 space-y-2.5">
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Label className={cn("me-auto", labelClass)} htmlFor={id}>{gt`Icon and name`}</Label>
          {!showDescription && (
            <InlineButton
              tone="muted"
              type="button"
              className="gap-1 text-xs"
              disabled={disabled}
              onClick={() => setShowDescription(true)}
            >
              <PlusIcon className="size-3" />
              {gt`Add description`}
            </InlineButton>
          )}
          {value?.icon && (
            <InlineButton
              type="button"
              disabled={disabled}
              tone="muted"
              className="text-xs"
              onClick={() => {
                const { icon: _icon, ...rest } = value;
                onChange(rest);
              }}
            >{gt`Reset icon`}</InlineButton>
          )}
        </div>
        <div className="flex min-w-0 items-center gap-2">
          <SharedTooltipTrigger
            label={pickerLabel}
            render={
              <Button
                variant="outline"
                size={compact ? "icon-sm" : "icon"}
                className={compact ? "size-7.5 sm:size-7.5" : undefined}
                type="button"
                aria-label={pickerLabel}
                aria-haspopup="dialog"
                data-widget-icon-picker=""
                onClick={() => setPicker(true)}
                disabled={disabled}
              />
            }
          >
            <WidgetIcon
              widget={{ appearance: value, manifest: manifest ?? null }}
              size={compact ? 16 : 18}
            />
          </SharedTooltipTrigger>
          <Input
            id={id}
            size={compact ? "compact" : "default"}
            data-widget-appearance-title=""
            aria-label={gt`Widget name`}
            className="min-w-0 flex-1"
            disabled={disabled}
            maxLength={WIDGET_LIMITS.maxTitleLength}
            placeholder={manifest?.title ?? gt`Let Echo name this widget`}
            value={value?.title ?? ""}
            onChange={(event) => onChange({ ...value, title: event.target.value })}
          />
        </div>
      </div>
      {showDescription && (
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <Label className={labelClass} htmlFor={id + "-description"}>{gt`Description`}</Label>
            {value?.description !== undefined && (
              <InlineButton
                type="button"
                disabled={disabled}
                tone="muted"
                className="text-xs"
                onClick={() => {
                  const { description: _description, ...rest } = value;
                  onChange(rest);
                }}
              >{gt`Reset description`}</InlineButton>
            )}
          </div>
          <Textarea
            id={id + "-description"}
            data-widget-appearance-description=""
            autoFocus={manifest === undefined}
            disabled={disabled}
            rows={2}
            maxLength={WIDGET_LIMITS.maxDescriptionLength}
            placeholder={
              value?.description === undefined
                ? gt`Let Echo write a description`
                : gt`No description`
            }
            value={value?.description ?? manifest?.description ?? ""}
            onChange={(event) => onChange({ ...value, description: event.target.value })}
          />
        </div>
      )}
      {picker && (
        <WidgetGlyphLookup icon={source}>
          {(glyph) => (
            <ProjectIconPickerDialog
              pickerTitle={pickerLabel}
              projectName={title}
              current={
                typeof source === "object"
                  ? source
                  : {
                      kind: "lucide",
                      color: "gray",
                      name: source && glyph ? source : "puzzle",
                    }
              }
              open
              onOpenChange={setPicker}
              onSelect={(icon) => onChange({ ...value, icon })}
            />
          )}
        </WidgetGlyphLookup>
      )}
    </div>
  );
}

export function EditWidgetAppearance({ widget }: { readonly widget: WidgetRecord }) {
  const gt = useGT();
  const { mutate } = useEcho();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<WidgetAppearance | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const appearance = normalizeWidgetAppearance(draft);
  const label = gt`Edit widget appearance`;
  const save = async () => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await mutate(ECHO_RPC_METHODS.widgetsSetAppearance, { widgetId: widget.id, appearance });
      setOpen(false);
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : gt`Could not save this widget’s appearance.`,
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <SharedTooltipTrigger
        label={label}
        render={
          <Button
            type="button"
            variant="ghost-muted"
            size="icon-sm"
            data-widget-appearance-edit=""
            aria-label={label}
            aria-haspopup="dialog"
            onClick={() => {
              setDraft(widget.appearance ?? null);
              setError(null);
              setOpen(true);
            }}
          />
        }
      >
        <PencilIcon className="size-3.5" />
      </SharedTooltipTrigger>
      <Dialog open={open} onOpenChange={(next) => !saving && setOpen(next)}>
        <DialogPopup className="max-w-md">
          <DialogHeader>
            <DialogTitle>{gt`Widget appearance`}</DialogTitle>
            <DialogDescription>
              {gt`Changes apply to every board that uses this widget and stay in place when Echo rebuilds it.`}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <WidgetAppearanceFields
              value={draft}
              onChange={setDraft}
              disabled={saving}
              manifest={widget.manifest}
            />
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
          </DialogPanel>
          <DialogFooter>
            <Button
              variant="ghost-muted"
              type="button"
              className="sm:me-auto"
              disabled={saving || !appearance}
              data-widget-appearance-reset=""
              onClick={() => setDraft(null)}
            >
              <RotateCcwIcon />
              {gt`Reset to defaults`}
            </Button>
            <Button
              variant="outline"
              type="button"
              disabled={saving}
              onClick={() => setOpen(false)}
            >
              {gt`Cancel`}
            </Button>
            <Button
              type="button"
              data-widget-appearance-save=""
              disabled={saving}
              onClick={() => void save()}
            >
              {saving ? gt`Saving…` : gt`Save`}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}
