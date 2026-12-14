import { createFileRoute, redirect, useLocation, useNavigate } from "@tanstack/react-router";
import { ProviderInstanceId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import { AgentsSection, useWelcomeAgents, WelcomePage } from "../components/onboarding/WelcomePage";
import { getDefaultProviderInstanceModel } from "../providerInstances";
import { welcomeAgentState } from "../onboarding/welcomePage.logic";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { completeOnboarding } from "../onboarding/firstRun";
import { Button, usePrimaryEnvironmentId, useEnvironments } from "../echo/t3";
import { saveSetup, useEchoMasterStore } from "../echo/stores/echoMasterStore";
import { WorkspaceWelcome, WelcomeFrame } from "../echo/workspaces/WorkspaceWelcome";
import type { EnvironmentId } from "@echo/contracts";

const decodeProviderInstanceId = Schema.decodeUnknownOption(ProviderInstanceId);

export const Route = createFileRoute("/welcome")({
  beforeLoad: ({ context }) => {
    const { authGateState } = context;
    if (authGateState.status !== "authenticated" && authGateState.status !== "hosted-static") {
      throw redirect({ to: "/pair", replace: true });
    }
  },
  validateSearch: (raw: Record<string, unknown>): { setup?: ProviderInstanceId | undefined } => ({
    setup: Option.getOrUndefined(decodeProviderInstanceId(raw.setup)),
  }),
  component: Welcome,
});

function Welcome() {
  const hash = useLocation({ select: (location) => location.hash });
  const primary = usePrimaryEnvironmentId();
  const { setup } = Route.useSearch();
  const { environments, isReady } = useEnvironments();
  const { profile, damaged } = useEchoMasterStore();
  const pending = profile.setup;
  const openNewThread = useNewThreadHandler();
  const navigate = useNavigate();
  const native = /^(projects|agents):/u.test(hash);
  const target = native ? hash.slice(hash.indexOf(":") + 1) : setup ? primary : null;
  if (!damaged && (native || setup)) {
    if (!isReady) return null;
    const known = environments.find((env) => env.environmentId === target);
    if (known)
      return (
        <WelcomePage
          key={known.environmentId}
          environmentId={known.environmentId}
          reviewProjects={hash.startsWith("projects:")}
          setupInstanceId={setup}
          onDone={async (project) => {
            if (pending?.kind === "agents" && pending.id === known.environmentId) saveSetup(null);
            if (project) await openNewThread(project, { replace: true });
            else await navigate({ to: "/echo", replace: true });
          }}
        />
      );
  }
  if (!damaged && pending?.kind === "agents") {
    const label = environments.find((env) => env.environmentId === pending.id)?.label;
    return <AgentSetup id={pending.id} label={label ?? "workspace host"} />;
  }
  return <WorkspaceWelcome hash={hash} />;
}

function AgentSetup({ id, label }: { id: EnvironmentId; label: string }) {
  const navigate = useNavigate();
  const primary = usePrimaryEnvironmentId();
  const { readyCount, providers, serverConfig, firstClass, found } = useWelcomeAgents(id);
  const ready = [...firstClass, ...found].find(
    (provider) => welcomeAgentState(provider, serverConfig?.settings) === "ready",
  );
  const model = ready && providers && getDefaultProviderInstanceModel(providers, ready.instanceId);
  const finish = async (settings: boolean) => {
    await completeOnboarding().catch(() => undefined);
    saveSetup(null);
    if (settings)
      await navigate({ to: "/settings/providers", search: { environmentId: id }, replace: true });
    else await navigate({ to: "/echo", replace: true });
  };
  return (
    <WelcomeFrame wide>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Connect your agents</h1>
          <p className="text-sm text-muted-foreground">
            Credentials and model settings stay on {label}.
          </p>
          {model && <p className="text-sm text-muted-foreground">Recommended model · {model}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => void finish(true)}>
            Provider settings
          </Button>
          <Button onClick={() => void finish(false)}>
            {readyCount ? "Open workspace" : "Continue without an agent"}
          </Button>
        </div>
      </div>
      <AgentsSection
        environmentId={id}
        label={label}
        isPrimary={id === primary}
        setupInstanceId={undefined}
        onImportSourceEnabled={() => undefined}
      />
    </WelcomeFrame>
  );
}
