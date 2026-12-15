/** The stable areas of the screenshots saved by the demo walkthrough (tests/demo/run.ts). */
import { areasOf, DESKTOP, PHONE, type VisualArea } from "../visual/areas.ts";

export const demoAreas: VisualArea[] = [
  ...areasOf("Startup", "00-board-splash", DESKTOP, {
    splash: [[0, 0, 1440, 900], "the splash painted before the app has loaded"],
  }),
  ...areasOf("Boards", "01-root", DESKTOP, {
    "sidebar-header": [
      [0, 0, 256, 96],
      "the Echo home, Back and Forward, and the Search row of the sidebar",
    ],
    "sidebar-orchestrator": [[0, 96, 256, 96], "the Orchestrator card and Actions heading"],
    tabs: [[256, 0, 1130, 52], "the Board tabs and the edit and Orbit buttons"],
    brief: [
      [280, 125, 1140, 135],
      "the Brief headline with Start with the first and Ask for something new",
    ],
    "by-space": [[280, 290, 1140, 320], "the By space table with its six Spaces and lead goals"],
    "progress-landed": [[280, 645, 1140, 90], "the empty In progress and Landed widgets"],
  }),
  ...areasOf("Boards", "25-board-blank", DESKTOP, {
    header: [[256, 0, 1100, 52], "the Space name and its single Board tab"],
    scope: [[0, 56, 256, 100], "the Space card and the Search row of the scoped sidebar"],
    "empty-state": [[700, 330, 300, 220], "This board is empty, with Add a widget"],
  }),
  ...areasOf("Board layout", "19-board-layout", DESKTOP, {
    header: [[256, 0, 1130, 52], "the Board tabs with the Done button of the editor"],
    toolbar: [
      [270, 60, 1160, 50],
      "undo, redo, the selected widget, and its Width, Height and Layout controls",
    ],
    "brief-tile": [
      [296, 215, 830, 255],
      "the selected Brief tile at three quarters of the Board width",
    ],
    "by-space-tile": [
      [296, 490, 1124, 330],
      "the By space tile with its drag handle below the Brief",
    ],
  }),
  ...areasOf("Orchestrator", "01-root-orchestrator", DESKTOP, {
    header: [[256, 0, 1130, 52], "the Orchestrator title, the waiting count and the panel buttons"],
    details: [
      [1150, 65, 280, 450],
      "the details panel: Master, model, workers, Actions, Goals and side chats",
    ],
    "empty-state": [
      [440, 270, 620, 250],
      "the Orchestrator introduction and its three suggestions",
    ],
    composer: [[380, 765, 740, 115], "the conversation composer with the simulated agent"],
  }),
  ...areasOf("Orchestrator", "02-orbit-details", DESKTOP, {
    breadcrumb: [[0, 0, 1200, 52], "the Echo / Loftline / Orchestrator path with Back and Forward"],
    details: [[1150, 66, 280, 340], "the Orbit details panel down to Side chats"],
    composer: [[350, 765, 745, 115], "the composer holding the unsent Loftline message"],
  }),
  ...areasOf("Actions", "01-queue-mid", DESKTOP, {
    "brief-and-spaces": [
      [280, 125, 1140, 485],
      "the Brief and By space table counting 500 waiting Actions",
    ],
  }),
  ...areasOf("Actions", "11-answer", DESKTOP, {
    "goal-rail": [[10, 80, 250, 290], "the Goal and its three checks beside the Action"],
    question: [[340, 100, 700, 150], "the Action title and its description"],
    "before-you-answer": [
      [340, 435, 700, 110],
      "Before you answer, with its three suggested questions",
    ],
    steps: [
      [1070, 95, 350, 520],
      "the first step with its three options, Explain, Snooze and Dismiss",
    ],
    reply: [
      [340, 765, 700, 115],
      "the reply composer holding the chosen answer, Ask first and Next",
    ],
  }),
  ...areasOf("Actions", "12-standard-answer", DESKTOP, {
    question: [[470, 105, 760, 110], "the Action title and its description in the standard view"],
    wizard: [[480, 240, 736, 464], "the step list with its progress bars and the three options"],
  }),
  ...areasOf("Spaces", "10-space", DESKTOP, {
    header: [[256, 0, 1100, 52], "the Kestrel name and its Board tab"],
    scope: [[0, 56, 256, 100], "the Kestrel card and the Search row of the scoped sidebar"],
    brief: [[280, 125, 1140, 135], "the Space Brief with See what waits and Ask for something new"],
    "progress-landed": [[280, 460, 1140, 85], "the empty In progress and Landed widgets"],
  }),
  ...areasOf("Spaces", "10-compact-board", PHONE, {
    header: [
      [0, 0, 340, 52],
      "the sidebar button, the Kestrel name, its Board tab and the Board buttons",
    ],
    brief: [[0, 120, 390, 175], "the Space Brief stacked for a phone"],
    "progress-landed": [[0, 485, 390, 190], "In progress above Landed in a single column"],
  }),
  ...areasOf("Settings", "09-space-details", DESKTOP, {
    navigation: [[84, 40, 236, 800], "the Settings navigation with Spaces selected"],
    identity: [
      [416, 110, 850, 390],
      "the Space scope, the Master notice, and Name, Space icon, Pin and Archive",
    ],
    appearance: [[416, 590, 850, 130], "the Description and Accent color settings"],
  }),
  ...areasOf("Settings", "09-worker-automation", DESKTOP, {
    "automation-and-review": [
      [416, 364, 850, 426],
      "Automation & approvals and the Review settings of a Space",
    ],
  }),
  ...areasOf("Projects", "08-project-picker", DESKTOP, {
    "create-or-import": [
      [432, 366, 576, 96],
      "Open local folder, Create new project and Clone repository",
    ],
  }),
  ...areasOf("Orbit", "13-arrange", DESKTOP, {
    dialog: [[490, 260, 630, 380], "the Arrange Spaces dialog with its Space list open"],
  }),
];
