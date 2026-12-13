# Upgrading an existing Master to Spaces and Root

Use this procedure on the machine that owns the Echo Master. It covers Alpha 5 and installations that already use Spaces. The global scope is now **Root**. Existing Projects and conversations keep their native IDs. New installations start directly on SQLite schema 17 and API 4.

**Upgrading from Alpha 7** — Back up and update the Master first. The Master applies schemas 14 through 17 on startup. These add worker reports, capture history, decision receipts, review recovery, Root request tracking and analysis budgets. The API remains at version 4.

For an existing schema 11 installation, the Master adds the optional board layout field automatically on startup. Existing placements retain their sizes and order. The first manual layout edit saves explicit positions. Update the Master before using the new editor.

Schema 13 automatically repairs generated Action titles that displayed worker IDs. It uses the worker name recorded on the same machine at the time of the Action, or a generic label if the name is unavailable. The upgrade keeps custom questions, routing identifiers, approvals and undo history intact.

## Before upgrading

1. Stop Echo Desktop and any service using the Echo home. Keep the previous application and a private backup of the whole Echo home and the Master’s native T3 Code data. The command takes the Echo directory containing `echo.sqlite`. Keep the native T3 Code directory for recovery only.
2. Check for local edits in the `widgets` Git repository, including untracked files. Save any work you want to keep. The script refuses to overwrite a dirty repository.
3. From the repository root, prepare the pinned workspace with `npm run overlay:apply`. The migration imports the same database and widget code as the running server. Use the Node toolchain documented in the [README](../README.md).

## Inspect the plan

Replace the example path with the absolute path of the stopped Master’s data directory. On Windows this can be a quoted drive path. Both commands also accept the path from `ECHO_HOME`.

```sh
npm run migrate:spaces -- --echo-home "/absolute/path/to/echo" --dry-run
```

The default is a dry run. It rehearses the schema change against a temporary SQLite backup and inspects widget files without executing them. Review the reported source and target versions and affected widget slugs. If a widget uses ambiguous computed access or aliases, the script stops. Review that widget before proceeding.

## Apply the offline migration

```sh
npm run migrate:spaces -- --echo-home "/absolute/path/to/echo" --apply
```

Save the reported `backupPath`. Before making changes the command backs up the database through the SQLite backup API and copies the full widget repository, including its Git history, to `backups/spaces-*`. Treat this folder as private data. The schema migration runs in a transaction. Widget edits are separate Git commits. SQLite and the filesystem do not share a transaction.

Run the dry run again. The versions should match and the widget plan should be empty. A repeated apply with nothing to change creates no additional backup or commits.

## Finish on the Master

Schema 11 adds a durable Space assignment for each machine and native thread. Existing managed threads keep their recorded Space, including an explicit choice of Outside Spaces. Otherwise a single confirmed work association takes precedence. Conflicting work associations stay unassigned. Proof links never determine ownership. For a thread without a work association, the upgrade records the one active Space linked to its Project, if there is exactly one. The migration saves the membership list at upgrade time so a machine coming back online later gets the same result. Reconnecting and replaying events do not repeat the migration or run work.

After reconnecting, check a thread in a shared Project. From Root, open the thread’s context menu and use **Move to Space…** to correct its assignment if needed. This changes where work appears. Management and approvals remain separate. If work is running, wait for it to finish before moving it.

Schema 9 preserves the Root orchestrator thread and provider profile, pending wakes, default board, widget placements and mutation receipts. The server also backs up an existing database automatically before applying pending schema changes. The offline tool additionally covers local widget source and makes a coordinated recovery copy.

1. Start the upgraded Master. Only the running Master can finish the workspace migration, even after a successful offline apply. It moves `orchestrators/home/` to `orchestrators/root/` inside the Echo home and uses T3 Code to update the hidden Project path and internal Project and thread titles. No manual folder move is needed.
2. If both directories exist, startup stops and the migration stays pending. Keep Echo stopped, preserve both directories privately and compare them with the backup. Resolve which directory belongs to this Master and move the conflicting copy aside before retrying. Do not merge credentials or delete either copy. Restart the Master to resume.
3. Update paired clients to API 4 before reconnecting them. Choose **Root** in the Space switcher and open **New thread → Orchestrator**. Verify the previous conversation, model, board and widgets. Check a known Space, its Project links and a goal.
4. Check Orbit on each device. Sidebar selection and manual cluster layout migrate locally on first use. Old browser and Electron bookmarks are rewritten at startup without adding a history entry.

## Reviewing migrated checks and workers

When upgrading from a schema earlier than 6, the command migration preserves each old command as an explicit shell command and clears its approval. It invalidates automated command proof and reopens any automatically achieved all-checks Goal that relied on it. Manual attestations remain intact. The Root migration does not repeat this reset.

Review each affected check in its Space. Command checks run on the Master. Use a CI check for remote verification. Choose executable mode for a program such as `node`, with `-e` and `console.log(40 + 2)` as separate arguments. Use shell mode when the command depends on redirection, pipelines or built-ins.

Authorize the exact configuration again, run verification and inspect the exit code and output. A nonzero exit must leave the check unmet. Check that the selected worker model is available on each target machine. The initial Space preference inherits the configured native defaults.

## Interface changes

| Earlier interface | API 4 |
| --- | --- |
| `echo.projects.*` | `echo.spaces.*` |
| `echoProjectId` | `spaceId` |
| `t3ProjectId` | `projectId` within an environment |
| `ctx.echo.projects()` | `ctx.echo.spaces()` |
| `/echo/projects/<id>` | `/echo/spaces/<id>` |
| `/settings/projects?echoProject=<id>` | `/settings/spaces?spaceId=<id>` |
| `homeOrchestratorThreadId` | `rootOrchestratorThreadId` |
| `home_orchestrator_thread` | `root_orchestrator_thread` |
| `placeOnHomeBoard` | `placeOnRootBoard` |

External integrations should check `echo.hello` for API version 4 before reading state or sending mutations. The old names have no runtime aliases. Refresh cached board and placement IDs from a fresh snapshot. Never infer a Space from a native Project ID alone. Membership uses the environment and Project ID together, and more than one Space may share the same Project. Widget source migration covers the local repository. Update independent widget source trees and external API clients separately.

## Recovery

If the upgraded Master has dispatched work, pause dispatch and reconcile pending and uncertain deliveries before rolling back. Keep the upgraded database. The older backup may lack decisions or receipts for commands that already ran.

If the offline apply fails, keep the application stopped. Preserve the failed state for diagnosis. Restore the backed-up database and widget directory together in a fresh copy of the pre-upgrade home, without carrying forward newer SQLite WAL or shared-memory files. If the upgraded Master already started, a full rollback also requires the matching workspace and native T3 Code data from the pre-upgrade backup. Keep a separate copy of any newer work before using the previous application with restored data.
