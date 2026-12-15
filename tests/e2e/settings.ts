/** Native Settings opened over an Echo workspace, and the Echo pages inside it. */
import type { CdpPage } from "./browser.ts";
import { assert, sleep, type E2eSession } from "./support.ts";
import type { SeededWorkspace } from "./workspace-data.ts";

export async function verifySidebarAppearance(page: CdpPage, baseUrl: string): Promise<void> {
  const appearance = baseUrl + "/settings/appearance";
  const spaces = "document.querySelector('[data-app-sidebar] [data-sidebar-section=\"spaces\"]')";
  const card = "document.querySelector('[data-app-sidebar] [data-sidebar-row=orchestrator]')";
  const sectionOrder = (order: string) =>
    `Array.from(document.querySelectorAll('[data-section-lane=visible] [data-section-handle]'),
      el => el.dataset.sectionHandle).slice(0, 3).join(',') === '${order}'`;
  const insideSpace = () =>
    page.eval(
      `Array.from(document.querySelectorAll('[role=dialog] button')).find(el => el.innerText === 'Inside a Space').click()`,
    );
  const customize = (name: string) => `document.querySelector('[aria-label="Customize ${name}"]')`;
  const reset = (name: string) =>
    `document.querySelector('[aria-label="Reset ${name} to default"]')`;
  const open = async (name: string) => {
    assert(await page.waitFor(customize(name)), "Cannot customize " + name);
    await page.eval(`${customize(name)}.click()`);
    const ready = name === "Sections" ? "[data-section-handle]" : "[data-layout-line=hidden]";
    assert(await page.waitFor(`document.querySelector('${ready}')`), "Missing editor for " + name);
  };
  const done = async () => {
    await page.eval(
      `Array.from(document.querySelectorAll('[role=dialog] button')).find(el => el.innerText === 'Done').click()`,
    );
    assert(
      await page.waitFor(`!document.querySelector('[data-section-handle], [data-layout-line]')`),
      "Sidebar editor stayed open",
    );
  };
  const key = async (selector: string, key: string) => {
    await page.eval(
      `document.querySelector('${selector}').dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: '${key}' }))`,
    );
  };
  await page.goto(appearance);
  const items = [
    "Sections",
    "Orchestrator rows",
    "Space rows",
    "Action rows",
    "Goal rows",
    "Thread rows",
  ];
  assert(
    await page.waitFor(`${spaces} && ${card} && !document.querySelector('[aria-label="Sidebar layout preset"]') &&
    [${items.map(customize).join(",")}].every((item,i,all) => item && (!i || all[i-1].compareDocumentPosition(item) & Node.DOCUMENT_POSITION_FOLLOWING))`),
    "Expected six ordered native sidebar settings",
  );
  await page.eval(
    `${customize("Sections")}.scrollIntoView({ block: 'center', behavior: 'instant' })`,
  );
  await page.shot("e2e-05d-sidebar-appearance");

  await open("Sections");
  const visible = "[data-section-lane=visible] [data-section-handle=spaces]";
  const hidden = "[data-section-lane=hidden] [data-section-handle=spaces]";
  const orchestrator = "[data-section-handle=orchestrator]";
  await sleep(220);
  await page.shot("e2e-05d-sidebar-sections");
  assert(
    await page.waitFor(sectionOrder("orchestrator,actions,spaces")),
    "Wrong Root section order",
  );
  await key(orchestrator, "ArrowDown");
  assert(
    await page.waitFor(sectionOrder("actions,orchestrator,spaces")),
    "Orchestrator did not move",
  );
  await key(orchestrator, "ArrowRight");
  assert(
    await page.waitFor(`document.querySelector('[aria-label="Show Orchestrator"]') && !${card}`),
    "Hiding the Root Orchestrator left the card visible",
  );
  // Escape cancels a real drag without closing the dialog or persisting a drop.
  // Removing a section resizes the dialog. After Escape, the handle may be
  // somewhere else. Use its live hit target for each independent gesture.
  const beginDrag = async () => {
    const point = await page.eval<{ x: number; y: number; dest: number }>(`(async () => {
      const deadline = performance.now() + 5000;
      let previous;
      while (performance.now() < deadline) {
        await new Promise(requestAnimationFrame);
        const handle = document.querySelector('${visible}');
        const source = handle?.getBoundingClientRect();
        const target = document.querySelector('[data-section-lane=hidden]')?.getBoundingClientRect();
        if (!source || !target) continue;
        const x = Math.round(source.x + 12);
        const y = Math.round(source.y + source.height / 2);
        if (previous?.x === x && previous.y === y && handle.contains(document.elementFromPoint(x,y))) {
          return {x, y, dest: target.x + 20};
        }
        previous = {x, y};
      }
      throw new Error("Spaces drag handle did not settle");
    })()`);
    await page.mouse("mouseMoved", point.x, point.y, { buttons: 0 });
    await page.mouse("mousePressed", point.x, point.y);
    await page.mouse("mouseMoved", point.x + 12, point.y);
    return point;
  };
  const cancel = await beginDrag();
  await page.mouse("mouseMoved", cancel.dest, cancel.y);
  assert(
    await page.waitFor(`document.querySelector('${visible}[aria-pressed=true]')`),
    "Section drag did not start",
  );
  await page.pressEscape();
  await page.mouse("mouseReleased", cancel.dest, cancel.y);
  assert(
    await page.waitFor(
      `document.querySelector('${visible}:not([aria-pressed=true])') && ${spaces}`,
    ),
    "Escape did not cancel the section drag",
  );
  const drag = await beginDrag();
  assert(
    await page.waitFor(`document.querySelector('${visible}[aria-pressed=true]')`),
    "Second section drag did not start",
  );
  await page.mouse("mouseMoved", drag.dest, drag.y);
  assert(
    await page.waitFor(
      `document.querySelector('[data-section-lane=hidden]').classList.contains('ring-1')`,
    ),
    "Section drag did not reach Hidden",
  );
  await page.mouse("mouseReleased", drag.dest, drag.y);
  assert(
    await page.waitFor(`document.querySelector('${hidden}') && !${spaces}`),
    "Dropping Spaces into Hidden did not update the sidebar",
  );
  await key(hidden, "ArrowLeft");
  assert(
    await page.waitFor(`document.querySelector('${visible}') && ${spaces}`),
    "Keyboard restore did not show Spaces",
  );
  await key(visible, "ArrowUp");
  assert(
    await page.waitFor(
      `document.querySelector('[data-section-handle]').dataset.sectionHandle === 'spaces'`,
    ),
    "Section reorder failed",
  );
  // After a drag T3 suppresses synthetic clicks until the next pointer press.
  const eye = await page.eval<{ x: number; y: number }>(`(() => {
    const box = document.querySelector('[aria-label="Hide Spaces"]').getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  })()`);
  await page.mouse("mousePressed", eye.x, eye.y);
  await page.mouse("mouseReleased", eye.x, eye.y);
  assert(
    await page.waitFor(`document.querySelector('${hidden}') && !${spaces}`),
    "Hiding Spaces did not update the sidebar",
  );
  await insideSpace();
  assert(
    await page.waitFor(`${sectionOrder("orchestrator,actions,goals")} &&
    !document.querySelector('[data-section-handle=spaces], [aria-label="Threads at Root"]')`),
    "Wrong sections inside a Space",
  );
  await key(orchestrator, "ArrowRight");
  assert(
    await page.waitFor(`document.querySelector('[data-section-lane=hidden] ${orchestrator}')`),
    "Cannot hide the Space Orchestrator",
  );
  await key(orchestrator, "ArrowLeft");
  assert(
    await page.waitFor(`${sectionOrder("actions,goals,orchestrator")} && !${card}`),
    "Showing the Space Orchestrator should leave the Root card hidden",
  );
  await done();
  await open("Orchestrator rows");
  const preview = "document.querySelector('[data-preview-kind=orchestratorRow]')";
  assert(
    await page.waitFor(`${preview}?.querySelector('[data-echo-card-line=top] [data-orchestrator-status=working]') &&
    ${preview}.querySelector('[data-echo-card-line=middle]')?.innerText.includes('1 active goal') &&
    ${preview}.querySelector('[data-echo-card-line=middle] [aria-label="Working threads: 1"]') &&
    document.querySelector('[data-layout-key=space][data-layout-item-line=hidden]')`),
    "The Orchestrator preview should include native status, active goals and running threads",
  );
  await insideSpace();
  await key("[data-layout-key=space]", "ArrowUp");
  assert(
    await page.waitFor(
      `${preview}.querySelector('[data-echo-card-line=bottom]')?.innerText.includes('Studio')`,
    ),
    "The scoped preview did not follow the Orchestrator layout",
  );
  await done();
  await open("Space rows");
  assert(
    await page.waitFor(`document.querySelector('[data-layout-key=status][data-layout-item-line=top]') &&
    document.querySelector('[data-preview-kind=spaceRow] [data-orchestrator-status=working] svg') &&
    document.querySelector('[data-preview-kind=spaceRow] [data-orchestrator-status=input]') &&
    document.querySelector('[data-preview-kind=spaceRow] [data-orchestrator-status=done]')`),
    "The default Space row should show native Orchestrator thread status",
  );
  await key("[data-layout-key=projects]", "ArrowUp");
  const counts = `document.querySelector('[data-layout-key=projects][data-layout-item-line=bottom]') &&
    document.querySelector('[data-preview-kind=spaceRow]')?.innerText.includes('2 projects')`;
  assert(await page.waitFor(counts), "Row preview did not follow keyboard editing");
  await done();
  await page.goto(appearance);
  assert(
    await page.waitFor(`${reset("Sections")} && ${reset("Space rows")} &&
      ${reset("Orchestrator rows")} && !${card} && !${spaces}`),
    "Sidebar edits did not persist across reload",
  );
  await page.eval(`${reset("Sections")}.click()`);
  assert(
    await page.waitFor(`${spaces} && !${reset("Sections")} && ${reset("Space rows")} &&
      ${card}?.querySelector('[data-echo-card-line=bottom]')?.innerText.includes('Root')`),
    "Resetting sections changed row preferences",
  );

  for (const [name, kind] of [
    ["Orchestrator rows", "orchestratorRow"],
    ["Space rows", "spaceRow"],
    ["Action rows", "actionRow"],
    ["Goal rows", "goalRow"],
    ["Thread rows", null],
  ] as const) {
    await open(name);
    assert(
      await page.waitFor(`document.querySelectorAll('[data-layout-line]').length === 4 &&
      document.querySelector('[aria-label="Preview width"]') && document.querySelector('[data-layout-key=title]')`),
      "Missing native controls for " + name,
    );
    if (kind) {
      assert(
        await page.waitFor(`document.querySelectorAll('[data-preview-kind=${kind}]').length === 5`),
        "Missing real preview rows for " + name,
      );
    } else {
      assert(
        await page.eval(`document.querySelector('[data-layout-key=projectName]') &&
        !document.querySelector('[data-layout-key=projects], [data-preview-kind]')`),
        "Echo row settings leaked into thread rows",
      );
    }
    if (kind === "spaceRow") {
      assert(await page.eval(`Boolean(${counts})`), "Custom Space row was lost on reload");
      const grip = '[aria-label="Preview width"]';
      const width = `Number(document.querySelector('${grip}').getAttribute('aria-valuenow'))`;
      const before = await page.eval<number>(width);
      await key(grip, "ArrowLeft");
      assert(await page.waitFor(`${width} < ${before}`), "Keyboard resize failed");
      await page.shot("e2e-05e-space-rows");
      await page.resize(390, 844, true);
      assert(
        await page.waitFor(`document.querySelectorAll('[data-preview-kind=spaceRow]').length === 5 &&
        Array.from(document.querySelectorAll('[data-preview-kind=spaceRow]')).every(el => {
          const box = el.getBoundingClientRect();
          return box.width > 0 && box.left >= 0 && box.right <= innerWidth + 1;
        })`),
        "Space preview did not fit the mobile dialog",
      );
      await page.shot("e2e-05f-space-rows-mobile");
      await page.resize(1440, 900, false);
    }
    if (kind === "actionRow") {
      const row = `document.querySelector('[data-preview-kind=actionRow]')`;
      assert(
        await page.eval(
          `${row}.innerText.includes('Goal due') && ${row}.innerText.includes('Studio')`,
        ),
        "Missing Action deadline or Space",
      );
      await insideSpace();
      assert(
        await page.waitFor(
          `${row}.innerText.includes('Ship the redesigned') && !${row}.innerText.includes('Studio')`,
        ),
        "Scoped Action preview did not switch to its Goal",
      );
    }
    await done();
  }
  await page.eval(`${reset("Orchestrator rows")}.click()`);
  assert(
    await page.waitFor(`!${reset("Orchestrator rows")} && ${reset("Space rows")} &&
      ${card}.querySelector('[data-echo-card-line=middle]')?.innerText.includes('active goal') &&
      !${card}.innerText.includes('Root')`),
    "The Orchestrator reset should restore its activity line independently of Space rows",
  );
  await page.eval(`${reset("Space rows")}.click()`);
  assert(await page.waitFor(`!${reset("Space rows")} && ${spaces}`), "Reset Space rows failed");
}

export async function verifySettingsBackdrop(
  { page, baseUrl }: E2eSession,
  seeded: SeededWorkspace,
): Promise<void> {
  // 8. Settings Overlay backdrop preservation over Echo routes + Environments, Labs, Access & About
  // The address changes before the Settings chunk has loaded. Check the actual dialog
  // and the live shell together, both on Root and on a scoped workspace.
  const openSettingsOverWorkspace = async (page: CdpPage) => {
    const trigger = 'button[aria-label="Settings and environments"]';
    assert(
      await page.waitFor(`document.querySelector('[data-echo-route-shell]') &&
      document.querySelector('${trigger}')`),
      "Missing workspace or settings menu",
    );
    // Keep the DOM identity in the browser. Returning an element by value
    // asks CDP to serialize the entire React owner chain.
    await page.eval(
      `void (window.__echoBgShell = document.querySelector('[data-echo-route-shell]'))`,
    );
    const clickVisible = async (target: string) => {
      const center = `(() => {
        const el = ${target};
        if (!el || el.closest('[inert], [data-ending-style]')) return null;
        const popup = el.closest('[data-slot="menu-popup"]');
        if ((popup ?? el).getAnimations().some(a => a.playState === 'running')) return null;
        const {x, y, width, height} = el.getBoundingClientRect();
        const point = [Math.round(x + width / 2), Math.round(y + height / 2)];
        return width && height && el.contains(document.elementFromPoint(...point)) ? point : null;
      })()`;
      assert(
        await page.waitFor(`Boolean(window.__echoClickPoint = ${center})`),
        "Settings control was obscured: " + target,
      );
      const [x, y] = await page.eval<[number, number]>("window.__echoClickPoint");
      await page.mouse("mouseMoved", x, y, { buttons: 0 });
      await page.mouse("mousePressed", x, y);
      await page.mouse("mouseReleased", x, y);
    };
    await clickVisible(`document.querySelector('${trigger}')`);
    const settings = `Array.from(document.querySelectorAll('[role="menuitem"]')).find(
      (el) => el.textContent?.trim() === 'Settings')`;
    assert(await page.waitFor(settings), "Missing Settings menu item");
    await clickVisible(settings);
    const opened = await page.waitFor(`location.pathname === '/settings/general' &&
      document.querySelector('[data-app-modal] button[aria-label="Close"]') &&
      document.querySelector('[data-echo-route-shell][inert]')`);
    if (!opened) await page.shot("e2e-08-settings-open-failed");
    assert(opened, "Settings did not open over an inert Echo workspace");
    assert(
      await page.eval(`window.__echoBgShell === document.querySelector('[data-echo-route-shell]')`),
      "Opening Settings replaced the workspace shell",
    );
  };

  await openSettingsOverWorkspace(page);
  const rootSettingsBackdrop = await page.eval<{
    shellWidth: number;
    shellHeight: number;
    hasRootContentBehind: boolean;
  }>(`(() => {
    const { width, height } = window.__echoBgShell.getBoundingClientRect();
    const text = window.__echoBgShell.textContent;
    return {
      shellWidth: Math.round(width),
      shellHeight: Math.round(height),
      hasRootContentBehind: text.includes('FIP Radio') && text.includes('By space'),
    };
  })()`);
  await page.shot("e2e-08a-settings-over-root");
  assert(
    await page.waitFor(`(() => {
      const panel = document.querySelector('[data-app-modal] #notifications');
      return panel?.querySelector('[aria-label="Thread notifications"]') &&
        panel.querySelector('[aria-label="In-app notifications"]') &&
        panel.textContent.includes('new Actions') && !panel.textContent.includes('T3 Code');
    })()`),
    "General settings must explain device and in-app notifications for Echo Actions",
  );
  assert(
    rootSettingsBackdrop.shellWidth > 400 &&
      rootSettingsBackdrop.shellHeight > 400 &&
      rootSettingsBackdrop.hasRootContentBehind,
    `Settings modal hid Root Board backdrop: ${JSON.stringify(rootSettingsBackdrop)}`,
  );

  await page.eval(`document.querySelector('[data-app-modal] button[aria-label="Close"]').click()`);
  assert(
    await page.waitFor(`location.pathname === '/echo' && !document.querySelector('[data-app-modal]') &&
      window.__echoBgShell === document.querySelector('[data-echo-route-shell]') &&
      !window.__echoBgShell.inert`),
    "Closing Settings did not restore the live Root Board without remounting",
  );

  await page.goto(`${baseUrl}/echo/spaces/${seeded.spaceId}/orchestrator`, 0);
  const spaceOrchestrator = `document.querySelector('[data-echo-route-shell] [data-echo-orchestrator-view]')
    ?.getAttribute('data-echo-orch-scope') === ${JSON.stringify(seeded.spaceId)}`;
  // The route mounts before the workspace handshake. During that interval the
  // "Syncing workspace" item offsets Settings by a full menu row.
  assert(
    await page.waitFor(`(${spaceOrchestrator}) &&
    document.querySelector('[data-echo-orchestrator-chat] [contenteditable=true]')`),
    "Space Orchestrator did not load",
  );
  await openSettingsOverWorkspace(page);
  await page.shot("e2e-08c-settings-over-space");
  assert(await page.eval(spaceOrchestrator), "Settings lost the Space Orchestrator scope");
}

export async function verifySettingsPages({ page, baseUrl }: E2eSession): Promise<void> {
  await page.goto(`${baseUrl}/settings/connections`, 1000);
  assert(
    await page.waitFor(
      `document.querySelector('[data-fleet-scene]') && document.body.innerText.includes('Add machine')`,
      8_000,
    ),
    "Environments did not show the native map and Add machine",
  );
  await page.shot("e2e-08-settings-connections");
  await page.eval(
    `[...document.querySelectorAll('[aria-label="Show environments as"] button')].find((item) => item.textContent.trim() === 'List').click()`,
  );
  // The host row can render from the native connection before the workspace
  // handshake grants execution access. The dialog takes its defaults at open.
  assert(
    await page.waitFor(`(() => {
      if (document.querySelector('[data-fleet-scene]')) return false;
      const hosts = [...document.querySelectorAll('[data-workspace-machine]')]
        .filter(row => row.textContent.includes('Workspace host'));
      return hosts.length === 1 && !hosts[0].textContent.includes('Workspace offline');
    })()`),
    "The native List must include exactly one online workspace host",
  );
  await page.eval(
    `[...document.querySelectorAll('button')].find((item) => item.textContent.trim() === 'Add machine').click()`,
  );
  const direct = `document.querySelector('[role="checkbox"][aria-label="Connect this device"]')`;
  const execution = `document.querySelector('[role="checkbox"][aria-label="Allow workspace execution"]')`;
  assert(
    await page.waitFor(
      `[${direct}, ${execution}].every(choice => choice?.getAttribute("aria-checked") === "true")`,
    ),
    "Add machine must confirm direct and delegated access independently",
  );
  await page.eval(`${execution}.click()`);
  assert(
    await page.waitFor(`${direct}?.getAttribute("aria-checked") === "true" &&
      ${execution}?.getAttribute("aria-checked") === "false"`),
    "Declining workspace execution must leave the device connection selected",
  );

  await page.goto(`${baseUrl}/settings/labs`, 1200);
  await page.shot("e2e-08b-settings-labs");
  const labsText = await page.eval<string>("document.body.innerText");
  assert(
    !labsText.includes("T3 Connect") &&
      !labsText.includes("Guest links") &&
      !labsText.includes("Linked environments") &&
      !labsText.includes("T3 team"),
    "Settings -> Labs leaked T3 Connect / Guest links / Linked environments / T3 team!",
  );

  await page.goto(`${baseUrl}/settings/access`, 1400);
  assert(
    await page.waitFor(
      `document.querySelector('#workspace-devices button:not([disabled])')?.textContent.includes('Invite device')`,
    ),
    "Workspace device invitations are missing from Sharing & access",
  );
  await page.shot("e2e-09-settings-access");
  const enrollAndRevokeOk = await page.eval<boolean>(`(async () => {
    const rpc = async (method, payload) => {
      const res = await fetch('/api/echo/rpc', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ method, payload }),
      });
      return res.json();
    };
    const enrolled = await rpc('echo.fleet.enrolDevice', {
      mutationId: 'e2e_enrol_' + Date.now(),
      label: 'Test Phone',
    });
    if (!enrolled.ok) throw new Error('enrolDevice failed: ' + JSON.stringify(enrolled.error));
    if (enrolled.result.credentials.length !== 1 || enrolled.result.failedWorkerIds.length > 0) {
      throw new Error('A device invitation must grant workspace access only by default.');
    }
    const revoked = await rpc('echo.fleet.revokeDevice', {
      mutationId: 'e2e_revoke_' + Date.now(),
      deviceId: enrolled.result.device.id,
    });
    if (!revoked.ok) throw new Error('revokeDevice failed: ' + JSON.stringify(revoked.error));
    // Critical security check: admin's OWN browser session must STILL be valid!
    const helloAfter = await rpc('echo.hello', {});
    return helloAfter.ok === true;
  })()`);
  assert(enrollAndRevokeOk, "Revoking an enrolled device logged out the admin's own session!");

  await page.goto(`${baseUrl}/settings/about`, 0);
  assert(
    await page.waitFor(`document.body.innerText.includes("unofficial open-source project") &&
      document.body.innerText.includes("T3 Tools, Inc.")`),
    "Settings -> About is missing the mandatory Echo trademark notice",
  );
  await page.shot("e2e-10-settings-about");
}
