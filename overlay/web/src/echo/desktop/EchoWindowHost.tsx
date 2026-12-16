import type { DesktopBridge } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";
import {
  AlertDialog,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  Button,
  Checkbox,
} from "../t3";

type Bridge = NonNullable<DesktopBridge["echoWindow"]>;
type WindowEvent = Parameters<Parameters<Bridge["onEvent"]>[0]>[0];
type Prompt = Extract<WindowEvent, { kind: "dialog" }>;

function WindowDialog({ bridge, prompt }: { bridge: Bridge; prompt: Prompt }) {
  const gt = useGT();
  const cancel = useRef<HTMLButtonElement>(null);
  const [remember, setRemember] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const { id, cancelId, closeWindow } = prompt;
  useEffect(() => {
    // Only acknowledge once React has mounted the prompt. The main process
    // can still fall back to a native dialog if the renderer cannot load.
    void bridge.respond({ id, kind: "shown" }).catch(() => setError(true));
  }, [bridge, id]);

  const answer = async (choice: number) => {
    if (pending) return;
    setError(false);
    setPending(true);
    try {
      const accepted = await bridge.respond({
        kind: "answer",
        id,
        choice,
        remember: choice !== cancelId && remember,
      });
      if (!accepted) setError(true);
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  };

  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) void answer(cancelId);
      }}
    >
      <AlertDialogPopup initialFocus={cancel}>
        <AlertDialogHeader>
          <AlertDialogTitle>{prompt.title}</AlertDialogTitle>
          <AlertDialogDescription>{prompt.description}</AlertDialogDescription>
          {closeWindow && (
            <label className="mt-3 flex cursor-pointer items-start gap-2 text-left text-sm">
              <Checkbox
                className="mt-0.5"
                aria-label={gt`Remember my choice`}
                checked={remember}
                onCheckedChange={setRemember}
                disabled={pending}
              />
              <span>
                {gt`Remember my choice`}
                <span className="block text-xs text-muted-foreground">{gt`Change this in Settings → General.`}</span>
              </span>
            </label>
          )}
          {error && (
            <div role="alert" className="text-sm text-destructive-foreground">
              {remember
                ? gt`Couldn’t save your preference. Try again or uncheck Remember my choice.`
                : gt`Couldn’t send your choice. Try again.`}
            </div>
          )}
        </AlertDialogHeader>
        <AlertDialogFooter>
          {prompt.buttons
            .map((label, choice) => (
              <Button
                key={label}
                ref={choice === cancelId ? cancel : undefined}
                variant={choice === 0 ? "default" : choice === cancelId ? "ghost" : "outline"}
                disabled={pending}
                onClick={() => void answer(choice)}
              >
                {label}
              </Button>
            ))
            .reverse()}
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

// Window events belong to the desktop session, even while switching workspaces.
export function EchoWindowHost() {
  const bridge = window.desktopBridge?.echoWindow;
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const navigate = useNavigate();
  useEffect(
    () =>
      bridge?.onEvent((event) => {
        switch (event.kind) {
          case "dialog":
            setPrompt(event);
            break;
          case "dismiss":
            setPrompt((current) => (current?.id === event.id ? null : current));
            break;
          case "workspaces":
            void navigate({ to: "/settings/workspaces" });
            break;
          case "settings":
            void navigate({ to: "/settings/general" });
            break;
        }
      }),
    [bridge, navigate],
  );
  return bridge && prompt ? <WindowDialog key={prompt.id} bridge={bridge} prompt={prompt} /> : null;
}
