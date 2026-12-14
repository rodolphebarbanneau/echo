import type { ActionKind } from "@echo/contracts";
import { AlertTriangleIcon, CheckCircle2Icon, HelpCircleIcon, ShieldAlertIcon } from "lucide-react";
import { cn } from "../t3";

export function ActionKindGlyph({
  kind,
  className,
  centerTriangle,
}: {
  readonly kind: ActionKind;
  /** Center the triangular failure glyph in a circular mark. */
  readonly centerTriangle?: boolean;
  readonly className?: string | undefined;
}) {
  switch (kind) {
    case "approval":
      return <ShieldAlertIcon className={className} />;
    case "input":
      return <HelpCircleIcon className={className} />;
    case "review":
      return <CheckCircle2Icon className={className} />;
    case "failed":
      return (
        <AlertTriangleIcon
          className={centerTriangle ? cn("-translate-y-[8%]", className) : className}
        />
      );
  }
}
