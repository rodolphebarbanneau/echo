"use client";

import { Check, Copy } from "lucide-react";
import { useState } from "react";
import "./copy-command.css";

export function CopyCommand({ command, label }: { command: string; label: string }) {
  const [status, setStatus] = useState<"idle" | "copied" | "manual">("idle");
  async function copy() {
    try {
      await navigator.clipboard.writeText(command);
      setStatus("copied");
    } catch {
      setStatus("manual");
    }
  }

  return (
    <div className="command">
      <code>{command}</code>
      <button type="button" aria-label={label} onClick={copy} onBlur={() => setStatus("idle")}>
        {status === "copied" ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}
      </button>
      <span role="status">
        {status === "copied"
          ? "Copied"
          : status === "manual"
            ? "Select the command to copy it manually."
            : ""}
      </span>
    </div>
  );
}
