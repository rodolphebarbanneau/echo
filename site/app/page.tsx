import type { Metadata } from "next";
import { ArrowDownToLine, ArrowUpRight, ArrowRight } from "lucide-react";
import { Downloads } from "./Downloads";
import { repository } from "../lib/releases";
import "./home.css";

export const metadata: Metadata = { alternates: { canonical: "/" } };

function Mark() {
  return (
    <a className="echo-brand" href="/">
      <img src="/brand/echo-mark.svg" width={28} height={28} alt="" />
      Echo
    </a>
  );
}

type Slide = [file: string, label: string, alt: string, caption: string];

// The controls work before hydration, with arrow keys and with scripts disabled.
function Tour({ title, name, slides }: { title: string; name: string; slides: Slide[] }) {
  return (
    <fieldset className="tour">
      <legend className="visually-hidden">{title}</legend>
      {slides.map(([file, label, alt, caption], index) => {
        const id = name + "-" + file;
        const src = "/screenshots/" + file + ".webp";
        const preload = name === "overview" && index === 0;
        return (
          <div key={id} className="slide">
            <input
              type="radio"
              className="visually-hidden"
              defaultChecked={!index}
              id={id}
              name={name}
            />
            <label htmlFor={id}>{label}</label>
            <figure>
              <a href={src} className="frame" aria-label={"Open full image of " + label}>
                <img
                  src={src}
                  srcSet={"/responsive/" + file + ".webp 800w, " + src + " 2880w"}
                  sizes="(max-width: 1190px) 94vw, 1120px"
                  width={2880}
                  height={1800}
                  alt={alt}
                  loading={preload ? "eager" : "lazy"}
                  fetchPriority={preload ? "high" : "auto"}
                />
              </a>
              <figcaption>{caption}</figcaption>
            </figure>
          </div>
        );
      })}
    </fieldset>
  );
}

function Rings() {
  return (
    <svg className="rings" viewBox="0 0 1440 820" aria-hidden="true" fill="none">
      <g transform="rotate(-16 720 510)">
        {[0, 1, 2, 3].map((i) => (
          <ellipse
            key={i}
            cx="720"
            cy="510"
            rx={566 + i * 112}
            ry={270 + i * 75}
            stroke="#ffffff"
            opacity={0.115 - i * 0.019}
          />
        ))}
        <path d="M154 510a566 270 0 0 1 124-169" stroke="#fdad00" opacity=".8" />
        <circle cx="154" cy="510" r="5" fill="#fdad00" />
        <path d="M1398 510a678 345 0 0 0-98-179" stroke="#377bff" opacity=".9" />
        <rect
          x="1393"
          y="505"
          width="10"
          height="10"
          transform="rotate(16 1398 510)"
          fill="#377bff"
        />
        <circle cx="720" cy="90" r="3" fill="#ff5435" />
      </g>
    </svg>
  );
}

export default function Home() {
  return (
    <div className="home">
      <a className="skip" href="#content">
        Skip to content
      </a>
      <header>
        <Mark />
        <nav aria-label="Main">
          <a className="wide" href="#product">
            Product
          </a>
          <a href="/docs/">Docs</a>
          <a href={repository}>
            GitHub <ArrowUpRight size={14} />
          </a>
          <a href="#download" className="white">
            Download
          </a>
        </nav>
      </header>
      <main id="content">
        <section className="hero">
          <Rings />
          <h1>
            Set the goal.
            <br />
            <span>Answer what matters.</span>
          </h1>
          <p>
            Echo coordinates coding agents across projects and machines. Group work into Spaces and
            get the decisions that need your attention in one queue.
          </p>
          <div className="links">
            <a className="solid" href="#download" id="download-btn">
              <ArrowDownToLine size={17} /> Download Echo
            </a>
            <a className="outline" href="/docs/getting-started/">
              Get started <ArrowRight size={16} />
            </a>
          </div>
        </section>

        <section id="product">
          <Tour
            title="Explore the workspace"
            name="overview"
            slides={[
              [
                "orbit",
                "Orbit",
                "Spaces, pending decisions and goal rings in Orbit",
                "Start at Root. Orbit shows what needs you across Spaces. Cluster related Spaces to see them together.",
              ],
              [
                "space",
                "Spaces",
                "Work in one Space with its projects and goals",
                "Bring the renderer and its release tools into Loftline. A Space keeps related Projects, threads and Goals together.",
              ],
              [
                "board",
                "Boards",
                "A workspace Board with multiple widgets",
                "Switch to a Board to see work in progress, decisions and recent results side by side.",
              ],
            ]}
          />
        </section>

        <section id="goals" className="story">
          <div className="eyebrow">
            <span className="signal" />
            From a goal to a release
          </div>
          <h2>What would prove it’s ready?</h2>
          <div className="sequence">
            <article>
              <h3>Define the outcome</h3>
              <p>
                In Loftline, set a Goal for the next renderer release. Add checks for passing tests
                and a benchmark run with zero new allocations.
              </p>
            </article>
            <article>
              <h3>Follow the work</h3>
              <p>
                The Orchestrator can delegate profiling to one worker and tests to another. Open
                Activity for their reports and follow-ups, or step into a blocked thread.
              </p>
            </article>
            <article>
              <h3>Inspect the evidence</h3>
              <p>
                A worker can finish while a check is still open. Look at the benchmark numbers and
                review the remaining checks before you ship.
              </p>
            </article>
          </div>
          <Tour
            title="Track a release"
            name="release"
            slides={[
              [
                "goal",
                "Goal checks",
                "Goal detail with checks and progress",
                "Define completion with checks you can inspect or verify automatically.",
              ],
              [
                "orchestrator",
                "Orchestrator",
                "Conversation with the Orchestrator",
                "Ask for progress in the Space where the work started.",
              ],
              [
                "activity",
                "Activity",
                "Orchestrator activity and worker updates",
                "Trace a decision back to the work behind it.",
              ],
            ]}
          />
        </section>

        <section id="actions" className="story amber">
          <div className="eyebrow">
            <span className="signal" />
            Waiting on you
          </div>
          <h2>Publish now, or hold the release?</h2>
          <p>
            Approvals, questions, reviews and failed runs arrive as Actions. Check the evidence, ask
            for context and return to the same decision. Your answer tells the worker how to
            continue.
          </p>
          <Tour
            title="Explore an Action"
            name="decision"
            slides={[
              [
                "approval",
                "Review",
                "Release approval with evidence and choices",
                "Inspect the test results and the exact operation awaiting approval.",
              ],
              [
                "ask-first",
                "Ask first",
                "An open Action with a question for the Orchestrator",
                "Ask about the risk without answering the Action or losing your place.",
              ],
              [
                "questions",
                "Answer",
                "Rollout questions with options and a custom answer",
                "For Kestrel’s rollout, choose a traffic percentage or specify your own. Review the answers before sending.",
              ],
            ]}
          />
          <a href="/docs/actions/">
            How Actions work <ArrowRight size={16} />
          </a>
        </section>

        <section className="story">
          <div className="eyebrow">
            <span className="signal" />
            Boards and widgets
          </div>
          <h2>Keep your own view of the work.</h2>
          <p>
            Start with the default Board or a blank canvas. Stack widgets, change their size and
            reuse them across Boards. Build a custom widget in Widget Studio when you need a
            different view.
          </p>
          <Tour
            title="Customize a Board"
            name="boards"
            slides={[
              [
                "space-board",
                "Space Board",
                "Widgets focused on one Space",
                "Keep release checks and decisions together in a Space.",
              ],
              [
                "edit-board",
                "Edit layout",
                "Widget layout controls in edit mode",
                "Move and resize widgets. The layout adapts to a narrower window.",
              ],
              [
                "widget-studio",
                "Widget Studio",
                "Custom widget in Widget Studio",
                "Review the widget’s permissions before adding it to a Board.",
              ],
            ]}
          />
        </section>

        <section id="open" className="story ownership">
          <div className="eyebrow">
            <span className="signal" />
            Open source
          </div>
          <h2>You choose where it runs.</h2>
          <div className="machines">
            <a href="/screenshots/mobile.webp">
              <img
                src="/screenshots/mobile.webp"
                alt="Echo workspace accessed from a phone"
                loading="lazy"
              />
            </a>
            <div>
              <h3>One workspace, several machines</h3>
              <p>
                Host Echo on your computer or a server, or connect to a workspace that already
                exists. Link the machines that run your Projects.
              </p>
              <a href="/docs/workspaces/">
                Set up a workspace <ArrowRight size={15} />
              </a>
              <h3>Separate access from execution</h3>
              <p>
                Answer an Action from a browser or phone. Choose who can access the workspace and
                separately authorize machines to execute work.
              </p>
              <a href="/docs/machines/">
                Connect devices and machines <ArrowRight size={15} />
              </a>
              <h3 id="harnesses">Bring your coding agents</h3>
              <p>
                Built on <a href="https://github.com/pingdotgg/t3code">T3 Code</a>, Echo keeps
                native threads, worktrees and provider settings. Use Claude Code or Codex for
                orchestration. Providers can receive prompts and code under your account’s terms and
                limits.
              </p>
              <a href="/docs/providers/">
                Configure providers <ArrowRight size={15} />
              </a>
            </div>
          </div>
        </section>
        <Downloads />
      </main>
      <footer>
        <Mark />
        <nav aria-label="Footer">
          <a href="/docs/">Documentation</a>
          <a href={repository}>Source</a>
          <a href={repository + "/issues"}>Issues</a>
        </nav>
      </footer>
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
            downloadUrl: "https://echo.brbnn.com/#download",
            codeRepository: repository,
            description:
              "Coordinate coding agents across projects and machines and review the decisions that need your attention.",
          }),
        }}
      />
    </div>
  );
}
