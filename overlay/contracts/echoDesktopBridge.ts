/** Optional IPC surface available inside the Echo desktop shell. */
export interface EchoDesktopBridge {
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
