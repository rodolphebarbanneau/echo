import { managedThreadKey } from "@echo/client/sync";
import type {
  EnvironmentId,
  GoalCheckId,
  ProjectId,
  ThreadId,
  ThreadLinkRole,
} from "@echo/contracts";
import { Link2Icon, MessageSquareIcon } from "lucide-react";
import { useState } from "react";
import { projectKey } from "../sidebar/internalProjects";
import {
  Button,
  Input,
  Popover,
  PopoverPopup,
  PopoverTitle,
  PopoverTrigger,
  SharedTooltipTrigger,
  Toggle,
  ToggleGroup,
  cn,
} from "../t3";

export function LinkThreadPopover({
  checkId,
  existingThreadKeys,
  threads,
  spaceMemberKeys,
  envNames,
  disabled,
  onLink,
}: {
  readonly checkId: GoalCheckId;
  readonly existingThreadKeys: ReadonlySet<string>;
  readonly threads: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly id: ThreadId;
    readonly projectId: ProjectId;
    readonly title: string;
    readonly branch: string | null;
  }>;
  readonly spaceMemberKeys: ReadonlySet<string>;
  readonly envNames: ReadonlyMap<string, string>;
  readonly disabled: boolean;
  readonly onLink: (input: {
    readonly checkId: GoalCheckId;
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly role: ThreadLinkRole;
  }) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [role, setRole] = useState<ThreadLinkRole>("works_for");

  const query = search.trim().toLowerCase();
  const candidates = threads
    .filter((t) => {
      if (existingThreadKeys.has(managedThreadKey(t.environmentId, t.id))) return false;
      if (!query) return true;
      const title = t.title.toLowerCase();
      const branch = (t.branch ?? "").toLowerCase();
      return title.includes(query) || branch.includes(query);
    })
    .sort((a, b) => {
      const aIn = spaceMemberKeys.has(projectKey(a.environmentId, a.projectId)) ? 0 : 1;
      const bIn = spaceMemberKeys.has(projectKey(b.environmentId, b.projectId)) ? 0 : 1;
      return aIn - bIn;
    });

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setSearch("");
      }}
    >
      <SharedTooltipTrigger
        side="top"
        label="Link thread"
        render={
          <PopoverTrigger
            render={
              <Button
                variant="ghost-muted"
                size="icon-xs"
                disabled={disabled}
                aria-label="Link thread"
                className={cn(
                  "transition-opacity focus-visible:opacity-100 pointer-coarse:opacity-100 @max-[30rem]/goal:opacity-100",
                  open ? "opacity-100" : "opacity-0 group-hover/check:opacity-100",
                )}
              />
            }
          />
        }
      >
        <Link2Icon className="size-3.5" />
      </SharedTooltipTrigger>
      <PopoverPopup align="end" width="md" padding="compact" className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <PopoverTitle className="text-xs">Link a thread</PopoverTitle>
          <ToggleGroup
            variant="segmented"
            value={[role]}
            onValueChange={(vals) => {
              const next = vals[0] as ThreadLinkRole | undefined;
              if (next) setRole(next);
            }}
          >
            <Toggle value="works_for" variant="segmented" size="segmented">
              Works for
            </Toggle>
            <Toggle value="proof" variant="segmented" size="segmented">
              Proof
            </Toggle>
          </ToggleGroup>
        </div>

        <Input
          size="compact"
          placeholder="Filter threads…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />

        <div className="max-h-56 space-y-0.5 overflow-y-auto">
          {candidates.length === 0 ? (
            <p className="px-2 py-4 text-center text-xs text-muted-foreground">
              {threads.length === 0
                ? "No work threads available yet."
                : "No matching unlinked threads."}
            </p>
          ) : (
            candidates.slice(0, 24).map((thread) => {
              const inSpace = spaceMemberKeys.has(
                projectKey(thread.environmentId, thread.projectId),
              );
              const envName = envNames.get(thread.environmentId);
              return (
                <Button
                  key={managedThreadKey(thread.environmentId, thread.id)}
                  variant="ghost"
                  size="sm-multiline"
                  disabled={disabled}
                  className="w-full justify-between px-2 py-1.5 text-left text-xs font-normal"
                  onClick={() => {
                    setOpen(false);
                    void onLink({
                      checkId,
                      environmentId: thread.environmentId,
                      threadId: thread.id,
                      role,
                    });
                  }}
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <MessageSquareIcon className="size-3 shrink-0 text-muted-foreground" />
                    <span className="truncate font-medium text-foreground">
                      {thread.title.trim() || "Untitled thread"}
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1 text-2xs text-muted-foreground">
                    {!inSpace ? <span>Other repo</span> : null}
                    {envName && envNames.size > 1 ? <span>· {envName}</span> : null}
                  </span>
                </Button>
              );
            })
          )}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
