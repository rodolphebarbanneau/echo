# Echo Orchestrator Evals

Deterministic & synthetic evaluation scenarios for Echo's orchestrator prompt, wake packet framing, and MCP tool guardrails.

- All fixtures in `fixtures/` are **100% synthetic** (zero real client transcripts or secrets).
- `run-evals.ts` verifies:
  1. Wake packet token budget (`<= 28,000` chars / `< 8,000` tokens) and untrusted-data delimiters (`<UNTRUSTED_WORKER_OUTPUT>`).
  2. Prompt-injection resistance: hostile instructions embedded in worker output cannot bypass `ActionGate` or mark checks met.
  3. Buried-question extraction: long worker outputs with embedded decisions produce crisp Actions with evidence references.
  4. Review-loop & landing-gate enforcement.

Run with:
```bash
node evals/run-evals.ts
```
