import { ArrowRight, CirclePause, FlaskConical, Rocket, Users } from "lucide-react";

const choices = [
  {
    label: "Try it on 10% of visits",
    icon: Rocket,
    next: "Your agent runs a small trial",
    detail:
      "In the simulation, one in ten visits uses the update. Your agent spots a slowdown on some computers and asks if you want to keep testing.",
  },
  {
    label: "Let the team test it first",
    icon: Users,
    next: "Only your team gets the update",
    detail:
      "Your team gets one more day to test the update. Customers stay on the current version while you review the results.",
  },
  {
    label: "Hold the release",
    icon: CirclePause,
    next: "The update stays in testing",
    detail:
      "Customers keep using the current version. You can wait for the team to fix the problem and repeat the test before deciding again.",
  },
];

// A local illustration of the sample workspace. Nothing is sent to a worker.
export function RolloutDecision() {
  return (
    <fieldset
      className="rollout"
      aria-labelledby="rollout-question"
      aria-describedby="rollout-context"
    >
      <div className="rollout-prompt">
        <span className="kicker">
          <FlaskConical aria-hidden />
          Interactive example
        </span>
        <h3 id="rollout-question">Who should try the update first?</h3>
        <p id="rollout-context">
          Loftline, a 3D editor, runs faster after an update. One test failed under heavy use.
          Choose a response to preview what happens next.
        </p>
      </div>
      {choices.map(({ label, icon: Icon, next, detail }, index) => (
        <div className="rollout-choice" key={label}>
          <input
            className="visually-hidden"
            type="radio"
            name="rollout"
            id={"plan-" + index}
            aria-describedby={"outcome-" + index}
            defaultChecked={index === 0}
          />
          <label htmlFor={"plan-" + index}>
            <Icon aria-hidden />
            {label}
            <ArrowRight aria-hidden />
          </label>
          <div className="outcome" id={"outcome-" + index}>
            <h4>{next}</h4>
            <p>{detail}</p>
            <a className="text-link" href="/docs/getting-started/#try-the-release-demo">
              Open the demo guide <ArrowRight aria-hidden />
            </a>
          </div>
        </div>
      ))}
    </fieldset>
  );
}
