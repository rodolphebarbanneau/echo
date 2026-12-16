import type { EnvironmentId, GoalCheckId, ThreadId, ThreadLinkRole } from "@echo/contracts";
import { AuthOrchestrationReadScope } from "@t3tools/contracts";
import { Link2Icon, MessageSquareIcon } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { shortAge } from "../components/EchoBrand";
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
  useEnvironments,
  useEnvironmentsWithScope,
} from "../t3";
import type { CheckContext } from "./checkContext";
import { linkCandidates } from "./goalThreads";

const PAGE_SIZE = 24;
interface LinkProps {
  readonly checkId: GoalCheckId;
  readonly existingThreadKeys: ReadonlySet<string>;
  readonly context: CheckContext;
  readonly disabled: boolean;
  readonly onLink: (input: {
    readonly checkId: GoalCheckId;
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly role: ThreadLinkRole;
  }) => Promise<boolean>;
}

export function LinkThreadPopover(props: LinkProps) {
  return (
    <LinkThreadPicker disabled={props.disabled}>
      {(close) => <ThreadChoices {...props} close={close} />}
    </LinkThreadPicker>
  );
}

export function LinkThreadPicker({
  disabled,
  children,
}: {
  readonly disabled: boolean;
  readonly children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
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
        {open && children(() => setOpen(false))}
      </PopoverPopup>
    </Popover>
  );
}

// Only an open picker subscribes to native session state and scans the thread catalog.
function ThreadChoices(props: LinkProps & { readonly close: () => void }) {
  const { context } = props;
  const { environments } = useEnvironments();
  const readable = useEnvironmentsWithScope(
    environments.filter((env) => {
      const machine = context.state.environments.get(env.environmentId);
      return env.connection.phase === "connected" && (!machine || machine.status === "connected");
    }),
    AuthOrchestrationReadScope,
  );
  return <ThreadChoiceList {...props} readable={readable} />;
}

export function ThreadChoiceList({
  readable,
  checkId,
  existingThreadKeys,
  context,
  disabled,
  onLink,
  close,
}: LinkProps & { readonly close: () => void; readonly readable: ReadonlySet<EnvironmentId> }) {
  const [search, setSearch] = useState("");
  const [role, setRole] = useState<ThreadLinkRole>("works_for");
  const [limit, setLimit] = useState(PAGE_SIZE);
  const selecting = useRef(false);
  const focusNext = useRef<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const candidates = linkCandidates(
    context.linkableThreads,
    existingThreadKeys,
    context.spaceMemberKeys,
    readable,
    context,
    search,
  );
  const visible = candidates.slice(0, limit);
  const remaining = candidates.length - visible.length;
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <PopoverTitle className="text-xs">Link a thread</PopoverTitle>
        <ToggleGroup
          variant="segmented"
          value={[role]}
          onValueChange={(vals) => {
            const next = vals[0];
            if (next === "proof" || next === "works_for") setRole(next);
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
        aria-label="Find a thread"
        placeholder="Search threads, projects, branches…"
        value={search}
        onChange={(e) => {
          setSearch(e.target.value);
          setLimit(PAGE_SIZE);
          focusNext.current = null;
          if (list.current) list.current.scrollTop = 0;
        }}
      />
      <p className="text-2xs text-muted-foreground" role="status">
        Showing {visible.length} of {candidates.length}{" "}
        {candidates.length === 1 ? "match" : "matches"}
      </p>
      <div ref={list} className="max-h-56 space-y-0.5 overflow-y-auto">
        {candidates.length === 0 && (
          <p className="px-2 py-4 text-center text-xs text-muted-foreground">
            {search.trim()
              ? "No matching unlinked threads."
              : "No unlinked threads available on connected machines."}
          </p>
        )}
        {visible.map(({ thread, key, display, member }) => (
          <Button
            key={key}
            ref={(button) => {
              if (button && focusNext.current === key) {
                focusNext.current = null;
                button.focus();
              }
            }}
            variant="ghost"
            size="sm-multiline"
            disabled={disabled}
            className="h-auto w-full justify-start gap-2 px-2 py-1.5 text-left text-xs font-normal"
            onClick={async () => {
              if (selecting.current) return;
              selecting.current = true;
              try {
                if (
                  await onLink({
                    checkId,
                    environmentId: thread.environmentId,
                    threadId: thread.id,
                    role,
                  })
                )
                  close();
              } finally {
                selecting.current = false;
              }
            }}
          >
            <MessageSquareIcon className="size-3 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium text-foreground" title={display.title}>
                {display.title}
              </span>
              <span className="block text-2xs whitespace-normal text-muted-foreground wrap-anywhere">
                {display.context}
                {!member && " · Outside this Space"} · {shortAge(display.updatedAt)}
              </span>
            </span>
          </Button>
        ))}
        {remaining > 0 && (
          <Button
            size="xs"
            variant="ghost"
            className="w-full"
            onClick={() => {
              focusNext.current = candidates[limit]?.key ?? null;
              setLimit(limit + PAGE_SIZE);
            }}
          >
            Show {Math.min(remaining, PAGE_SIZE)} more
          </Button>
        )}
      </div>
    </>
  );
}
