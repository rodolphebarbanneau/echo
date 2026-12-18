# Integrating T3 Code

Echo builds a disposable tree at `.build/t3code`. Edit the package, adapter or patch here. Keep `upstream/t3code` at the commit in [the manifest](manifest.json). Applying the overlay resets the generated tree. Sync copies sources and package metadata only. Reapply after editing patches, changing dependencies or deleting files.

## Choosing an integration point

Use a native component, store selector, command or lifecycle callback first. Web code reaches native internals through `web/src/echo/t3.ts`. Put composition in the adjacent `integration` directory. Put shared semantics in contracts, view-independent behavior in the client and authoritative decisions in the server. Keep native patches to the calls or slots that native T3 must own.

| Manifest entries | Responsibility | Main regression coverage |
| --- | --- | --- |
| 01, 03, 10 | Initialize the selected workspace, default route, Orbit and background navigation | Workspace and Orbit scenarios |
| 02, 09, 12, 15 | Scope native threads and projects, new-thread destinations, appearance and worker navigation | Sidebar, command palette, thread layout and shortcut tests |
| 04, 11 | Link an existing conversation to its Space and expose Echo actions in the native composer | Thread strip, composer and action scenarios |
| 05, 16, 17, 20 | Mount authenticated RPC and events, restrict execution roles and supervised browsers, renew device access | Server route, viewer visibility, enrollment and revocation tests |
| 21 | Preserve the Git index during passive inspection and classify Git status failures | Disposable Git repository snapshots |
| 06, 08 | Select app identity in the shell and native product marks | Branding check, packaged app smoke |
| 07 | Host lifecycle, update channel, login, preload and IPC | Desktop registry, packaging and workspace tests |
| 13, 18 | Embed Echo in the existing settings navigation and machine controls | Settings and workspace scenarios |
| 14 | Pass the selected project, checkout and permissions through scheduled launches | Native form and MCP launch tests |

### Whole-file ownership

[The reviewed Git blobs](native-files.json) identify every replacement, every manifest or packaging input and the ordered patches that share a target. New files colliding with an upstream addition also require review.

- **DesktopUserData and its test, DesktopEnvironment, DesktopStartupRecovery.** Echo owns its storage roots, environment and startup recovery. Review changes for path migrations, profile isolation, login and crash recovery. Run the desktop tests with two disposable homes.
- **DesktopApplicationMenu.** Echo owns the application menu, update actions and product links. Review accelerators, platform roles and window commands against upstream.
- **`_chat`, `welcome`, `connect` and `connect-agent` routes.** These route entry points select and initialize an Echo workspace and its provider flow. Recheck native loader, pairing and route guard changes with fresh and existing profiles.
- **`_chat.settings.about`.** Echo exposes its own versions, release channel and updater controls. Verify the About scenario and updater tests.
- **threadNotifications and branding.** Echo shares one badge and sound adapter across native threads and Actions. Check upstream notification modes, media, tag semantics and browser badge tests. The branding module owns the Echo version, stage, downloads and attribution.
- **T3AppIcon, T3Wordmark, manifests, icons, fonts and installer art.** Echo supplies product identity where native packaging selects channel-specific resources. Keep asset generation, licenses, accessibility and installed application checks together.
- **Package manifests, lockfile and desktop packager.** Generate dependency changes from the manifest. The installer uses a frozen lock. Review each desktop transformation against the pinned source, including signing, entitlements and application IDs. A transformation must match its expected number of sites.

## Reviewing an upstream update

1. Run `npm run --silent overlay:inventory` and save the JSON outside the source tree. It lists counts, per-file changes, replacement sizes, selector dependencies, imports and ordered overlaps. Treat copied sources and installer transforms as part of the cost. The limits are 20 patches and 1,925 changed lines. The latest 13 lines keep passive local Git snapshots from refreshing the index and classify status errors before Git discards its diagnostic text. The previous 22 lines hook up private native questions, notification routing, device preview settings and supervised viewer status. The previous 30 lines cover supervised tab routing, first-frame recovery, error messages, confirmation that a visible canvas drew the image and pausing when a modal covers an idle viewer. Keep the native transport ACK independent of that confirmation when upgrading.
2. Run `npm run sync:upstream -- pin` for the control. Use `stable`, `nightly`, a tag or a full commit to test a candidate in isolation. Read `.build/upstream-<candidate>.txt` and the command log. Nightly drift is advisory. Changed reviewed inputs stop installation and report patch conflicts in manifest order.
3. For an intentional upgrade, compare the affected upstream files at both commits. Port any fixes to owned files, retire superseded patches and adapt only the remaining seams. Update the submodule and manifest together on the upgrade branch. Regenerate the workspace lock with the pinned package manager if dependencies changed.
4. Inspect `npm run --silent overlay:inventory -- --contract` against the checked-in JSON. Update the reviewed input hashes only after accounting for each change. Compare imports, changed lines, native files, packaging work and elapsed verification time with step 1.
5. Apply from clean state with `npm run overlay:apply`, run `npm run overlay:check` and repeat the control and [offline checks](../tests/README.md). Verify desktop and server packages, then compare screenshots on the same machine before proposing adoption.
