import { ArrowRight, Check } from "lucide-react";
import "./providers.css";

const providers = [
  ["Claude Code", "claude", "claude auth login"],
  ["Codex CLI", "codex", "codex login"],
  ["OpenCode", "opencode", "opencode auth login"],
  ["Grok Build", "grok", "Browser sign-in"],
  ["Muse Code", "muse", "muse login"],
  ["Antigravity", "antigravity", "Google sign-in"],
] as const;

export function Providers() {
  return (
    <section className="feature providers" id="harnesses" aria-labelledby="providers-heading">
      <div className="container">
        <h2 id="providers-heading">Bring your own subscription</h2>
        <p>
          Sign in with the accounts you already use. Claude Code or Codex can coordinate your
          workspace, and each worker can use a different provider. Your provider’s pricing and usage
          limits still apply.
        </p>
        <ul className="provider-list" aria-label="Agent providers and sign-in options">
          {providers.map(([name, icon, login]) => (
            <li key={icon}>
              <img
                src={"/providers/" + icon + ".svg"}
                alt=""
                width={24}
                height={24}
                loading="lazy"
              />
              <div>
                <strong>{name}</strong>
                <span>{login}</span>
              </div>
            </li>
          ))}
        </ul>
        <div className="provider-options">
          <ul>
            <li>
              <Check aria-hidden />
              Choose a model per Space
            </li>
            <li>
              <Check aria-hidden />
              Use separate accounts per machine
            </li>
            <li>
              <Check aria-hidden />
              Track usage by provider
            </li>
          </ul>
          <a className="text-link" href="/docs/providers/">
            All providers and setup <ArrowRight aria-hidden />
          </a>
        </div>
      </div>
    </section>
  );
}
