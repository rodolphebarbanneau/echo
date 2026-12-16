import type { DesktopBridge } from "@t3tools/contracts";
import { ipcRenderer } from "electron";

type EchoWindow = NonNullable<DesktopBridge["echoWindow"]>;

/** Never forward Electron's IPC event or arbitrary channel names to the page. */
export const echoWindow: EchoWindow = {
  onEvent(listener) {
    const handle = (_event: Electron.IpcRendererEvent, value: Parameters<typeof listener>[0]) =>
      listener(value);
    ipcRenderer.on("echo:window-event", handle);
    return () => {
      ipcRenderer.removeListener("echo:window-event", handle);
    };
  },
  respond: (response) => ipcRenderer.invoke("echo:window-response", response),
  ...(process.platform === "darwin"
    ? {}
    : {
        getCloseBehavior: () => ipcRenderer.invoke("echo:get-close-behavior"),
        setCloseBehavior: (value) => ipcRenderer.invoke("echo:set-close-behavior", value),
      }),
};
