/** The stable areas of the screenshots saved by the end-to-end scenarios (tests/e2e/run.ts). */
import { areasOf, DESKTOP, PHONE, type VisualArea } from "../visual/areas.ts";

export const e2eAreas: VisualArea[] = [
  ...areasOf("Pairing", "e2e-01-pairing", DESKTOP, {
    card: [[420, 255, 600, 390], "the pairing card with its token field, Continue and Reload app"],
  }),
  ...areasOf("Boards", "e2e-02-root-empty", DESKTOP, {
    "sidebar-header": [
      [0, 0, 256, 96],
      "the Echo home, Back and Forward, and the Search row of the sidebar",
    ],
    brief: [
      [280, 125, 1140, 135],
      "Nothing waits on you, with Ask for something new and New space",
    ],
    widgets: [[280, 290, 1140, 450], "the six default widgets of the Root Board, all empty"],
    "sidebar-footer": [
      [0, 810, 256, 90],
      "the Active section and the footer buttons of the sidebar",
    ],
  }),
  ...areasOf("Boards", "e2e-03-root-populated", DESKTOP, {
    "sidebar-orchestrator": [[0, 96, 256, 58], "the Orchestrator card with one active goal"],
    "sidebar-spaces": [[0, 154, 256, 94], "the Spaces section listing Loftline and its lead goal"],
    "by-space": [[280, 290, 1140, 120], "the By space table with the Loftline row"],
  }),
  ...areasOf("Boards", "e2e-11-root-mobile-390", PHONE, {
    header: [[0, 0, 330, 52], "the sidebar button, the Board tab and the Board buttons"],
    brief: [[0, 120, 390, 175], "the Brief stacked for a phone"],
    "by-space": [[0, 315, 390, 110], "the By space widget as a list with one Space"],
    "landed-progress": [[0, 450, 390, 195], "Landed above In progress in a single column"],
  }),
  ...areasOf("Boards", "e2e-12-root-light", DESKTOP, {
    "sidebar-header": [[0, 0, 256, 96], "the sidebar header in the light theme"],
    brief: [[280, 125, 1140, 135], "the Brief in the light theme"],
    "by-space": [[280, 290, 1140, 120], "the By space table in the light theme"],
    widgets: [[280, 440, 1140, 320], "the remaining Root Board widgets in the light theme"],
  }),
  ...areasOf("Spaces", "e2e-04-space-board", DESKTOP, {
    header: [[256, 0, 1100, 52], "the Loftline name and its Board tab"],
    scope: [
      [0, 56, 256, 244],
      "the Space switcher, Search, Orchestrator card and Goals section inside Loftline",
    ],
    goals: [[280, 290, 1140, 145], "the Goals widget with one Goal, its progress and New goal"],
    rules: [[1140, 710, 290, 140], "the Space rules widget"],
  }),
  ...areasOf("Settings", "e2e-05-rules", DESKTOP, {
    scope: [[416, 105, 850, 110], "the Space scope and the notice about where settings are stored"],
    identity: [[416, 235, 850, 260], "Name, Space icon, Pin and Archive"],
  }),
  ...areasOf("Settings", "e2e-10-settings-about", DESKTOP, {
    legal: [
      [416, 320, 940, 270],
      "Legal & attribution: the project, local-first networking and licenses",
    ],
  }),
  ...areasOf("Goals", "e2e-06-goal", DESKTOP, {
    title: [[460, 80, 780, 125], "the due date and loop controls, the Goal title and its progress"],
    "done-when": [
      [460, 220, 780, 210],
      "Done when: the check, the field to add one and the completion mode",
    ],
    loop: [[460, 450, 780, 220], "Continuous loop: its state, Run now, and the schedule choices"],
  }),
  ...areasOf("Widgets", "e2e-07a-widgets-library", DESKTOP, {
    navigation: [[84, 40, 236, 800], "the Settings navigation with Widgets selected"],
    filters: [[416, 100, 940, 130], "the library title, Import, Build widget, search and filters"],
    rows: [[416, 300, 940, 520], "the Root Board widgets with their width and Hide controls"],
  }),
  ...areasOf("Actions", "e2e-13-action-detail", DESKTOP, {
    header: [[256, 0, 1100, 52], "the Space and the Action title in the header"],
    options: [[480, 455, 740, 280], "Before you answer and the three review options"],
    reply: [[480, 738, 740, 150], "the reply composer with Ask first, Snooze and Dismiss"],
  }),
  ...areasOf("Native threads", "e2e-14-thread-strip", DESKTOP, {
    panel: [
      [1150, 60, 285, 345],
      "the Echo panel: environment, repositories, Goal link and orchestrator drive",
    ],
    "empty-state": [[600, 350, 480, 115], "No messages yet"],
  }),
  ...areasOf("Orbit", "e2e-15a-orbit-root-desktop", DESKTOP, {
    tabs: [[600, 0, 240, 52], "the Overview and Board tabs"],
    headline: [[380, 50, 680, 80], "Three things wait on you, with links to each Action"],
    composer: [[470, 830, 500, 60], "the minimized Orchestrator composer"],
  }),
  ...areasOf("Orbit", "e2e-15e-orbit-space", DESKTOP, {
    breadcrumb: [[0, 0, 300, 52], "the Echo / Core / Loftline path"],
    headline: [[540, 50, 360, 60], "Two things wait on you"],
    tabs: [[630, 215, 620, 45], "the Actions and Goals tabs with their counts"],
    ring: [[240, 400, 160, 155], "the Loftline disc with its attention ring"],
    label: [[240, 670, 160, 60], "the Space name with its goal and waiting counts"],
  }),
  ...areasOf("Orbit", "e2e-15l-orbit-phone", PHONE, {
    header: [[0, 0, 330, 52], "the Echo home and the Orbit buttons"],
    headline: [[0, 45, 390, 75], "the headline wrapped over three lines"],
    composer: [[0, 785, 390, 45], "the minimized Orchestrator composer"],
  }),
];
