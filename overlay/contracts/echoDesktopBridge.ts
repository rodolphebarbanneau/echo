type CloseBehavior = "ask" | "background" | "quit";
type WindowEvent =
  | { kind: "settings" | "workspaces" }
  | { kind: "preference"; behavior: CloseBehavior }
  | { kind: "dismiss"; id: number }
  | {
      kind: "dialog";
      id: number;
      title: string;
      description: string;
      buttons: readonly string[];
      cancelId: number;
      closeWindow: boolean;
    };

/** Optional IPC surface available inside the Echo desktop shell. */
export interface EchoDesktopBridge {
  echoWindow?: {
    onEvent(listener: (event: WindowEvent) => void): () => void;
    respond(
      response:
        | { id: number; kind: "shown" }
        | { id: number; kind: "answer"; choice: number; remember: boolean },
    ): Promise<boolean>;
    getCloseBehavior?(): Promise<CloseBehavior>;
    setCloseBehavior?(behavior: CloseBehavior): Promise<void>;
  };
  getEchoLocalRole?: () => "master" | "worker" | "off";
  setEchoLocalRole?: (role: "master" | "worker" | "off") => Promise<void>;
  getEchoHosts?: () => {
    status: "unconfigured" | "ready" | "recovery";
    workerAutoStart: boolean;
    hosts: readonly {
      id: string;
      name: string;
      environmentId: string;
      primary: boolean;
      agentProfile?: "system" | "workspace";
      running: boolean;
      autoStart: boolean;
      archived: boolean;
      unavailable?: boolean;
      backupAt: string | null;
    }[];
  };
  manageEchoHost?: (action: {
    kind:
      | "create"
      | "start"
      | "stop"
      | "rename"
      | "autostart"
      | "workerAutostart"
      | "agentProfile"
      | "backup"
      | "restore"
      | "delete"
      | "unarchive"
      | "repair";
    id?: string;
    name?: string;
    agentProfile?: "system" | "workspace";
    enabled?: boolean;
    confirmed?: boolean;
  }) => Promise<void>;
}
