import type { Metadata } from "next";
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  Blocks,
  Bot,
  Box,
  Braces,
  CheckCheck,
  CircleHelp,
  Columns2,
  Gauge,
  Inbox,
  LayoutDashboard,
  MessagesSquare,
  MonitorSmartphone,
  Orbit,
  PanelsTopLeft,
  ShieldCheck,
  SlidersHorizontal,
  Target,
  Workflow,
} from "lucide-react";
import { CopyCommand } from "./CopyCommand";
import { SiteFooter } from "./SiteFooter";
import { Providers } from "./Providers";
import { downloadPage } from "../downloads";
import { RolloutDecision } from "./RolloutDecision";
import { HeroDownloads } from "./Downloads";
import { ImageLink } from "./ImageLink";
import { OrbitPaths } from "./OrbitPaths";
import { ProductTour } from "./ProductTour";
import { repository } from "../lib/releases";
import "./home.css";

export const metadata: Metadata = { alternates: { canonical: "/" } };

function Introduction() {
  return (
    <section className="hero">
      <div className="hero-copy container">
        <OrbitPaths />
        <h1>
          Set the goal.
          <br />
          Answer what matters.
        </h1>
        <p>
          Coordinate Claude Code, Codex and other coding agents across projects and machines. Bring
          your own subscription and review decisions in one inbox.
        </p>
        <HeroDownloads />
      </div>
      <div className="container" id="product">
        <ProductTour
          title="Explore the workspace"
          name="overview"
          slides={[
            [
              "orbit",
              "Orbit",
              Orbit,
              "Orbit with Loftline’s three pending decisions expanded and five other Spaces in view",
              "Rings show goal progress. Select a Space’s name to see which decisions need you without leaving the overview.",
            ],
            [
              "space",
              "Spaces",
              Box,
              "Loftline projects, individual checks and release goals",
              "Open Loftline to bring the renderer and its release tools into one Space. Each project keeps its own threads.",
            ],
            [
              "approval",
              "Actions",
              Inbox,
              "Request to start the Loftline rollout with evidence and three possible responses",
              "Open a pending decision to see the request, the evidence and what each answer will do.",
            ],
            [
              "goal",
              "Goals",
              Target,
              "Release goal with its checks and supporting evidence",
              "See which checks have proof and what’s still missing before the release.",
            ],
            [
              "board",
              "Boards",
              LayoutDashboard,
              "Root Board holding widgets for current work and waiting decisions",
              "Switch from Orbit to a Board for a closer look at work in progress, decisions and recent results.",
            ],
          ]}
        />
      </div>
    </section>
  );
}

function Actions() {
  return (
    <section id="actions" className="feature">
      <div className="container">
        <div className="feature-heading">
          <div>
            <span className="kicker">
              <Inbox aria-hidden />
              Actions
            </span>
            <h2>
              Ready to roll out
              <br />
              Loftline 2.4?
            </h2>
          </div>
          <div>
            <p>
              Approvals, questions, reviews and failed runs share one inbox. The renderer passed its
              benchmark, but the rate limiter failed under load. How much traffic would you send?
            </p>
            <a className="text-link" href="/docs/actions/">
              How Actions work <ArrowRight aria-hidden />
            </a>
          </div>
        </div>
        <ProductTour
          title="Explore an Action"
          name="decision"
          slides={[
            [
              "approval",
              "Review",
              ShieldCheck,
              "Loftline release decision with frame times and rollout options",
              "Inspect the results from 500 frames. The mean is below the 12 ms target, but the slowest frames still need a closer look.",
            ],
            [
              "ask-first",
              "Ask first",
              CircleHelp,
              "Question and reply about unsaved edits during rollback",
              "What happens to unsaved work? The staging rollback preserved edits across 200 sessions. The decision stays open while you ask.",
            ],
            [
              "questions",
              "Answer",
              SlidersHorizontal,
              "Kestrel rollout questions about traffic and the observation window",
              "Choose a 10% rollout in Kestrel. Set a 30-minute observation window and require another review before sending more traffic.",
            ],
            [
              "activity",
              "Follow up",
              Activity,
              "Orchestrator activity with worker reports and follow-ups",
              "Your answer goes back to the worker. Follow its next update in Activity, or revisit the decision in your Action history.",
            ],
          ]}
        />
        <RolloutDecision />
      </div>
    </section>
  );
}

function Work() {
  return (
    <section id="goals" className="feature">
      <div className="container">
        <div className="feature-heading">
          <div>
            <span className="kicker">
              <Target aria-hidden />
              Goals and evidence
            </span>
            <h2>
              What would prove
              <br />
              it’s ready?
            </h2>
          </div>
          <div>
            <p>
              An agent can finish its turn while your goal is still open. Define checks for the
              outcome you want and inspect the evidence behind each one.
            </p>
            <a className="text-link" href="/docs/goals/">
              Define your first goal <ArrowRight aria-hidden />
            </a>
          </div>
        </div>
        <div className="workflow">
          <ol>
            <li>
              <Gauge />
              <h3>Set a measurable target</h3>
              <p>
                Keep the renderer under 12 ms per frame on average. Add that check to the release
                goal in Loftline.
              </p>
            </li>
            <li>
              <Workflow />
              <h3>Delegate the work</h3>
              <p>
                The Orchestrator can assign profiling and tests to separate workers. Follow each
                thread or ask for a summary.
              </p>
            </li>
            <li>
              <CheckCheck />
              <h3>Verify the result</h3>
              <p>
                Frame time fell from 19.4 to 11.2 ms. Review the report, confirm the check and
                follow up on any blockers.
              </p>
            </li>
          </ol>
          <ProductTour
            title="Track a release"
            name="release"
            slides={[
              [
                "goal",
                "Goal checks",
                Target,
                "Goal detail with checks and progress",
                "The release stays open until all required checks are met.",
              ],
              [
                "orchestrator",
                "Orchestrator",
                Bot,
                "Conversation with the Orchestrator about release progress",
                "Ask for progress in the Space where the work started.",
              ],
              [
                "worker",
                "Worker",
                MessagesSquare,
                "A worker thread reporting work in the release Space",
                "Open the thread to inspect a report or help a blocked worker.",
              ],
            ]}
          />
        </div>
      </div>
    </section>
  );
}

function Boards() {
  return (
    <section className="feature" id="boards">
      <div className="container">
        <div className="feature-heading">
          <div>
            <span className="kicker">
              <PanelsTopLeft aria-hidden />
              Boards and widgets
            </span>
            <h2>
              Your view of
              <br />
              the release.
            </h2>
          </div>
          <div>
            <p>
              Keep decisions beside progress, build a second Board for operations, or switch back to
              Orbit. Reuse a widget anywhere you need the same view.
            </p>
            <a className="text-link" href="/docs/boards/">
              Build a Board <ArrowRight aria-hidden />
            </a>
          </div>
        </div>
        <ProductTour
          title="Customize a Board"
          name="boards"
          slides={[
            [
              "space-board",
              "Space Board",
              LayoutDashboard,
              "A Board with widgets for Loftline",
              "See release checks and decisions together in one Space.",
            ],
            [
              "edit-board",
              "Edit layout",
              Columns2,
              "Widget layout controls for the Board",
              "Move, stack and resize widgets. The layout adapts to a narrower window.",
            ],
            [
              "widget-studio",
              "Widget Studio",
              Blocks,
              "Custom widget in Widget Studio",
              "Build a widget and review its permissions before adding it to a Board.",
            ],
          ]}
        />
      </div>
    </section>
  );
}

function Ownership() {
  return (
    <section id="open" className="feature">
      <div className="container">
        <div className="machines">
          <div>
            <span className="kicker">
              <MonitorSmartphone aria-hidden />
              Workspaces
            </span>
            <h2>
              Run it at your desk.
              <br />
              Answer on the go.
            </h2>
            <p>
              Host Echo on your computer or a server, or connect to an existing workspace. Link the
              machines that run your projects.
            </p>
            <p>
              Review an Action from your phone or browser. You control access to the workspace
              separately from permission to run work on a machine.
            </p>
            <a className="text-link" href="/docs/machines/">
              Connect your machines <ArrowRight aria-hidden />
            </a>
          </div>
          <div className="devices">
            <ImageLink src="/screenshots/environments.webp" label="Environments">
              <img
                src="/screenshots/environments.webp"
                srcSet="/responsive/environments.webp 800w, /screenshots/environments.webp 2880w"
                sizes="(max-width: 860px) 80vw, 510px"
                alt="Machines in Echo’s environment settings"
                width="2880"
                height="1800"
                loading="lazy"
              />
            </ImageLink>
            <ImageLink src="/screenshots/mobile.webp" label="Mobile approval">
              <img
                src="/screenshots/mobile.webp"
                alt="Rollout approval on a phone"
                width="1170"
                height="2532"
                loading="lazy"
              />
            </ImageLink>
          </div>
        </div>
        <div className="ownership">
          <div>
            <h3>
              <Bot />
              Built on T3 Code
            </h3>
            <p>
              Keep your projects, threads, worktrees and provider settings together. Echo adds
              shared goals and an inbox for decisions across projects.
            </p>
            <a className="text-link" href="/docs/#if-you-already-use-t3-code">
              Coming from T3 Code <ArrowRight />
            </a>
          </div>
          <div>
            <h3>
              <Braces />
              Open source under MIT
            </h3>
            <p>
              Inspect how Echo handles decisions, run the demo with simulated replies or build it
              yourself.
            </p>
            <CopyCommand
              command={"git clone --recurse-submodules " + repository + ".git"}
              label="Copy clone command"
            />
            <a className="text-link" href={repository}>
              View source on GitHub <ArrowUpRight />
            </a>
          </div>
        </div>
      </div>
    </section>
  );
}

export default function Home() {
  return (
    <div className="home">
      <main>
        <Introduction />
        <Providers />
        <Actions />
        <Work />
        <Boards />
        <Ownership />
      </main>
      <SiteFooter />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify({
            "@context": "https://schema.org",
            "@type": "SoftwareApplication",
            name: "Echo",
            url: "https://echo.brbnn.com/",
            applicationCategory: "DeveloperApplication",
            operatingSystem: "macOS, Windows, Linux",
            downloadUrl: "https://echo.brbnn.com" + downloadPage,
            codeRepository: repository,
            description:
              "Coordinate coding agents across projects and machines and review the decisions that need your attention.",
          }),
        }}
      />
    </div>
  );
}
