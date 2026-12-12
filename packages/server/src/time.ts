import type { IsoDateTime } from "@echo/contracts";
import * as DateTime from "effect/DateTime";

/** The orchestration engine also runs outside an Effect runtime in the local CLI. */
export function epochMillis(): number {
  return DateTime.toEpochMillis(DateTime.nowUnsafe());
}

export function nowIso(): IsoDateTime {
  return DateTime.formatIso(DateTime.nowUnsafe()) as IsoDateTime;
}

export function isoAt(milliseconds: number): IsoDateTime {
  return DateTime.formatIso(DateTime.makeUnsafe(milliseconds)) as IsoDateTime;
}
