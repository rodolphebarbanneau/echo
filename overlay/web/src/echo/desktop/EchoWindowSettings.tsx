import type { DesktopBridge } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import {
  readDesktopNotificationPreview,
  setDesktopNotificationPreview,
  subscribeDesktopNotificationPreview,
} from "../notifications/actionNotificationPresentation";
import {
  SettingsRow,
  SettingResetButton,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  Switch,
} from "../t3";

type Bridge = NonNullable<DesktopBridge["echoWindow"]>;
type Behavior = Parameters<NonNullable<Bridge["setCloseBehavior"]>>[0];

export function ActionPreviewSetting() {
  const gt = useGT();
  const [failed, setFailed] = useState(false);
  const preview = useSyncExternalStore(
    subscribeDesktopNotificationPreview,
    readDesktopNotificationPreview,
    () => "minimal",
  );
  function save(enabled: boolean) {
    try {
      setDesktopNotificationPreview(enabled ? "preview" : "minimal");
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }
  const title = gt`Show Action previews`;
  return (
    <SettingsRow
      id="action-notification-preview"
      devicePreference
      title={title}
      description={gt`Include the subject and question in desktop notifications on this device. These can appear on the lock screen. Private requests stay hidden.`}
      status={
        failed ? (
          <span
            role="alert"
            className="text-destructive-foreground"
          >{gt`Couldn’t save this preference on your device.`}</span>
        ) : null
      }
      resetAction={
        preview === "preview" ? (
          <SettingResetButton ariaLabel={gt`Hide Action previews`} onClick={() => save(false)} />
        ) : null
      }
      control={<Switch aria-label={title} checked={preview === "preview"} onCheckedChange={save} />}
    />
  );
}

export function EchoWindowSettings() {
  const gt = useGT();
  const bridge = window.desktopBridge?.echoWindow;
  const [behavior, setBehavior] = useState<Behavior | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!bridge?.getCloseBehavior) return;
    let current = true;
    const unsubscribe = bridge.onEvent((event) => {
      if (event.kind !== "preference") return;
      current = false;
      setBehavior(event.behavior);
      setError(false);
    });
    void bridge.getCloseBehavior().then(
      (value) => {
        if (current) setBehavior(value);
      },
      () => {
        if (current) setError(true);
      },
    );
    return () => {
      current = false;
      unsubscribe();
    };
  }, [bridge]);
  if (!bridge?.getCloseBehavior || !bridge.setCloseBehavior) return null;
  const labels = {
    ask: gt`Ask when hosting`,
    background: gt`Keep running`,
    quit: gt`Quit Echo`,
  };
  const save = async (value: Behavior) => {
    if (saving || !bridge.setCloseBehavior) return;
    setError(false);
    setSaving(true);
    try {
      await bridge.setCloseBehavior(value);
    } catch {
      setError(true);
    } finally {
      setSaving(false);
    }
  };
  return (
    <SettingsRow
      id="window-close-behavior"
      devicePreference
      title={gt`When closing Echo`}
      description={
        behavior === "quit"
          ? gt`Closing the window stops local workspaces and workers. Other devices may lose access.`
          : behavior === "background"
            ? gt`Echo keeps running in the system tray. Choose Quit Echo from the tray to stop it.`
            : gt`Ask before closing if this computer hosts a workspace or runs workers. Otherwise, quit Echo.`
      }
      status={
        error ? (
          <span
            role="alert"
            className="text-destructive-foreground"
          >{gt`Couldn’t access your preference. Try again.`}</span>
        ) : null
      }
      resetAction={
        behavior && behavior !== "ask" ? (
          <SettingResetButton
            ariaLabel={gt`Reset window close behavior to default`}
            onClick={() => void save("ask")}
          />
        ) : null
      }
      control={
        <Select
          value={behavior}
          disabled={saving || (!behavior && !error)}
          onValueChange={(value) => {
            if (value === "ask" || value === "background" || value === "quit") void save(value);
          }}
        >
          <SelectTrigger size="sm" className="w-full sm:w-44" aria-label={gt`When closing Echo`}>
            <SelectValue>{behavior ? labels[behavior] : gt`Choose…`}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {Object.entries(labels).map(([value, label]) => (
              <SelectItem hideIndicator key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}
