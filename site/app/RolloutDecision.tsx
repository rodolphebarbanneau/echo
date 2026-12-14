import { ArrowRight, CirclePause, FlaskConical, Rocket, Users } from "lucide-react";

const choices = [
  {
    label: "Start at 10%",
    icon: Rocket,
    next: "Kestrel starts the canary",
    detail:
      "Send 10% of traffic to 2.4 and watch errors and frame times for 30 minutes. The failed load test still blocks a full rollout.",
  },
  {
    label: "Internal accounts first",
    icon: Users,
    next: "Studio accounts get one more day",
    detail:
      "Keep customers on 2.3 while the studio team exercises the new renderer. Review the results before opening the canary.",
  },
  {
    label: "Hold the release",
    icon: CirclePause,
    next: "Loftline 2.4 stays on staging",
    detail:
      "Keep production on 2.3. The next step is to fix the rate limiter and rerun the load test before revisiting this decision.",
  },
];

// A local illustration of the sample workspace. Nothing is sent to a worker.
export function RolloutDecision() {
  return (
    <fieldset className="rollout">
      <legend className="visually-hidden">Try a rollout decision</legend>
      <span className="kicker">
        <FlaskConical aria-hidden />
        Try a decision in the demo
      </span>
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
            <h3>{next}</h3>
            <p>{detail}</p>
            <a className="text-link" href="/docs/getting-started/#try-the-release-demo">
              Walk through the release <ArrowRight aria-hidden />
            </a>
          </div>
        </div>
      ))}
    </fieldset>
  );
}
