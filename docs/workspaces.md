# Workspaces and machines

A workspace holds Root, Spaces, Goals, Actions, Boards and Orchestrators. Each workspace has one host. A machine runs a T3 Code environment with projects, agents and credentials. A device is an app or browser that accesses a workspace. A computer can serve several roles.

## Start here

- **Create a workspace → This computer** creates an isolated local host. Choose a name, connect providers on that host or continue without one, then open the Root Board. Use the checklist in any order. Dismiss an individual step or the whole checklist when finished. Each new Space still offers a default Board or a blank canvas.
- **Create a workspace → Another machine** checks a known or newly paired environment. Join the workspace it already hosts or follow **Set up a new server** for a separate installation. The guide produces commands for you to run on your server. It never replaces an existing host.
- **Connect to a workspace** checks the identity, address and granted access. A fresh desktop starts with no local host. Execution on this computer requires a separate authorization. A browser or phone skips that step.
- **Set up this computer as a worker** starts a local T3 environment for agents and projects. Authorize the workspace that should be able to use it.

The **avatar menu** shows the current workspace and machine. A switch verifies the target before replacing subscriptions. Your last Echo location is stored per workspace and window, with a saved default for a fresh launch. Drafts remain with their native thread and environment. Switching leaves hosts running and does not transfer data.

## Manage access

Open **Settings → Environments**. Use the native Map for links and connectivity or List for machine details. **Connect this device** and **Allow workspace execution** have independent credentials. You can use either capability or both. The host checks a machine’s stable environment ID and reachability before accepting it. A failed execution check leaves a successful device connection intact. Use **Connection details** to inspect the route. An SSH tunnel available only to your browser cannot carry requests from a different host.

Under **Sharing & access**, issue a workspace invitation for a phone, browser or desktop. Each invitation is short-lived and single-use. The default grant permits reading and operating the workspace and excludes terminal and administrative permissions. Pairing never requires every machine to be online.

Some T3 servers require a machine administrator to revoke execution access. On the device that issued the grant, open **Environments** and select **Revoke execution session**. Echo offers this action only when it can identify a single scoped execution session using a local receipt. For older grants, manual links, or missing receipts, check the machine’s sessions in **Sharing & access**. Echo keeps execution disabled and retries confirmation. Your separate device connection keeps working.

## Lifecycle and recovery

**Settings → Workspaces** shows all known workspaces and local services. Select a workspace to inspect its host and identity. Administrators can update its shared name and icon while connected. Service controls are available on the hosting desktop. Stopping a local host interrupts availability for every connected device. Removing a remote workspace from the list leaves the server running and its data intact. Manage native machine access separately.

On Windows and Linux, close the main window and choose **Keep running** to continue hosting. Reopen Echo from the tray. If the tray is unavailable the window minimizes. On macOS, use the Dock. Quitting the app stops desktop-managed services. Start at sign-in is opt-in. For continuous availability, [deploy a separate host](../deploy/README.md).

Stop a local service before taking or restoring a local snapshot. Snapshots contain Echo workspace data. Native T3 history, project files and credentials need their own backups. Restore checks identity, schema, current work and authorization history. Echo refuses unsafe rollbacks. Local deletion requires confirmation by name and keeps an archived recovery copy.

Existing local and remote hosts keep their identities. Echo backs up the old selection before migrating it. If the selected host is offline, **Retry**, pair again, or switch explicitly. If settings are unreadable, restore the previous list or rebuild the device list and reconnect. Local service repair is separate. Neither path creates a replacement workspace. Keep pairing links, credentials, snapshots and server logs private.
