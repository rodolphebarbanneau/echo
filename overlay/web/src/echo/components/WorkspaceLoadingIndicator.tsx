import { Spinner, useDelayedStatus } from "../t3";

/** The boot shell owns the splash. Avoid flashing another loader on fast workspace reads. */
export function WorkspaceLoadingIndicator({ message }: { readonly message?: string }) {
  const visible = useDelayedStatus("workspace", true);
  if (!visible) return null;
  if (!message) return <Spinner size="md" tone="muted" />;

  return (
    <div role="status" className="inline-flex items-center gap-2 text-xs text-muted-foreground">
      <Spinner size="xs" aria-hidden="true" />
      <span>{message}</span>
    </div>
  );
}
