import { Link, createFileRoute } from "@tanstack/react-router";
import { ServerIcon } from "lucide-react";
import { EchoMark } from "../echo/components/EchoBrand";
import { Button } from "../echo/t3";

function EchoConnectDisabledRoute() {
  return (
    <div className="flex h-dvh items-center justify-center overflow-y-auto scrollbar-gutter-both bg-background px-4 py-10 text-foreground sm:px-6">
      <section className="w-full max-w-lg rounded-2xl border border-border bg-card p-6 shadow-sm">
        <div className="flex items-center gap-2.5">
          <EchoMark size={22} />
          <span className="text-base font-semibold tracking-tight text-foreground">Echo</span>
        </div>

        <h1 className="mt-5 text-lg leading-snug font-semibold text-foreground">
          Cloud relay sign-in is disabled in Echo
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
          Echo connects directly to your Master and worker servers over Tailscale or your local
          network without a hosted cloud relay. Pair machines and enroll devices in{" "}
          <strong className="font-medium text-foreground">Settings → Environments</strong>.
        </p>

        <div className="mt-6 flex flex-wrap items-center gap-2">
          <Button render={<Link to="/settings/connections" />} size="sm">
            <ServerIcon className="size-3.5" />
            <span>Open Environments</span>
          </Button>
          <Button render={<Link to="/echo" />} size="sm" variant="outline">
            Back to Echo
          </Button>
        </div>
      </section>
    </div>
  );
}

export const Route = createFileRoute("/connect")({
  component: EchoConnectDisabledRoute,
});
