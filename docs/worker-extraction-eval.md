# Worker extraction evaluation v2

The offline suite exercises the parser, local analysis and production inbox on 68 synthetic replies in four languages. Run `vp test run src/engine/WorkerExtraction.eval.test.ts --reporter verbose --silent=false` from the prepared server package. The output includes source-level misses, extractions, targeted reviews, coverage flags and timing. It uses SQLite in memory and stops before dispatch.

| Path | Decisions | Blockers | Tasks | All items | Extra items | Exact replies |
|---|---:|---:|---:|---:|---:|---:|
| Parser | 11/26 | 1/12 | 10/23 | 22/61 | 0 | 36/68 |
| Local analysis | 25/26 | 12/12 | 23/23 | 60/61 | 0 | 53/68 |
| Combined | 26/26 | 12/12 | 23/23 | 61/61 | 0 | 53/68 |

| Combined | Decisions | Blockers | Tasks | Exact replies |
|---|---:|---:|---:|---:|
| English | 10/10 | 4/4 | 11/11 | 19/27 |
| French | 11/11 | 4/4 | 8/8 | 19/25 |
| Spanish | 2/2 | 2/2 | 2/2 | 7/8 |
| German | 3/3 | 2/2 | 2/2 | 8/8 |

An extraction earns credit once for the expected type and labeled span. A review earns no extraction credit. An exact reply also requires complete coverage and no targeted review. The combined path retained 13 targeted reviews and flagged two coverage limits. It created 30 Actions with no repeated question per thread and executed no effects. The local analyzer processed 6,464 UTF-16 code units.

The first 34 cases now cover the indirect maintenance-window choice that v1 missed. Another 18 targeted replies test variations and counterexamples. A separate author supplied 16 examples without seeing the classifier. Its first run found 3/13 labels with zero extras and 4/16 exact replies. Four of the ten misses received targeted reviews. After changes to recognize indirect choices, current obstacles and sequenced tasks, that set scored 13/13 with 11/16 exact replies. All these cases are now regression tests. Measure generalization on freshly labeled replies before tuning on them.

## Optional model analysis

Echo runs locally by default. Only enable external classification when sending excerpts from the listed Spaces to the chosen provider is authorized. Use a separate, restricted, budgeted account. Store a UTF-8 JSON profile under `echo.worker-analysis.v1` in the Master's server secret store. The T3 file store uses `echo.worker-analysis.v1.bin` under `serverConfig.secretsDir`. Restrict access to the server owner. Never commit the profile, send it through a worker or put it in a client setting.

```json
{
  "provider": "openai",
  "model": "<structured-output-model>",
  "apiKey": "<dedicated-key>",
  "dailyRequests": 8,
  "spaces": { "<space-id>": 3 }
}
```

Choose a compatible model for [OpenAI structured outputs](https://developers.openai.com/api/docs/guides/structured-outputs) or [Anthropic structured outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs) (`anthropic`). Removing a Space or deleting the profile disables future sends for that scope. There is no fallback to chat credentials. Counters apply across model changes. Limits are positive whole numbers up to 1,000 per UTC day. Each attempt reserves one request globally and for the Space before sending, including failed attempts. Exhaustion defers analysis until the next UTC day. The usage table tracks request counts, excerpt bytes and output ceilings, with cleanup after 90 days on reservation. Enforce monetary limits separately at the provider.

Classification only proposes labels for uncertain or informational text. It has no tools and cannot approve work or prove a check. Sensitive replies detected by Echo stay out of this path. Redaction cannot recognize every possible credential format. Each request accepts at most 32 excerpts of 520 UTF-16 units each within 8,192 UTF-8 bytes of JSON, with a 512-token output ceiling. Each job has a 30-second deadline and a single retry after 15 seconds for transient failure. The scheduler allows two analyses globally and one per Space. Late results must still match the active owner and job generation.

## Synthetic provider check

`node scripts/eval-worker-classifier.ts` performs a dry run. The current 16 examples use 2,078 input bytes and send zero requests. The opt-in mode adds `--authorize-one-request` and reads a dedicated profile from a secure, noninteractive stdin pipe. Supply only `purpose` set to `synthetic-evaluation`, `provider`, `model` and `apiKey`. CI, Vitest, Node permission sandboxes and interactive terminals are refused. This mode can incur a charge. It performs one structured request with no retry and scores one label per example. Its scores are separate from item-level extraction.

To compare a blind response locally, pipe a JSON array containing one label per example, in corpus order, into `node scripts/eval-worker-classifier.ts --score-labels`. This path issues no requests and accepts only known labels. Both modes fail on any strict mismatch. The obligation count treats `verification` and `information` as equivalent for deciding whether work remains. An `uncertain` response requires review.

In a blind check, a fresh agent saw the instructions and the 16 synthetic replies without reference labels. It agreed on 13 strict labels and all 16 obligation classifications. The original scorer assumed every reply without an obligation was `information`. An independent review of the production instructions and excerpts identified three explicit proof claims about an accessibility audit, a passing test suite and a tracking test. The benchmark now labels those reports `verification` and the settled date-format decision `information`. The same saved predictions scored 16/16 after that correction. This is a rescore of the same examples. The production prompt and extraction targets are unchanged. A live provider API request still requires a dedicated, authorized profile.

For Alpha 9, independent live Codex and Claude CLI runs each agreed on all 16 labels using only the production instructions, answer schema and synthetic excerpts. Both used the signed-in CLI accounts with fresh sessions. These checks cover model responses. The separate API-key transport uses fixtures and still requires a dedicated profile for live HTTP evaluation.

## Historical v1 baseline

The offline corpus in `packages/server/src/engine/WorkerExtraction.eval.test.ts` has 34 synthetic replies, evenly split between English and French. The 22 critical runs cover explicit and implicit decisions, mixed work, failure, private setup, checklists, duplicated questions, coverage limits, quotes, status, answered questions and injection. Four challenge runs cover ambiguous and conditional prose. Eight additional examples are reserved for evaluation and should stay out of tuning. These authored examples measure this corpus only. No provider or model was evaluated.

Run `vp test run src/engine/WorkerExtraction.eval.test.ts --reporter verbose --silent=false` from the prepared server package for machine-readable scores, item misses and timing. The test uses production parsing and local analysis independently, then measures their reconciliation through the production inbox and an in-memory SQLite store. It stops before wake delivery. This test used no model adapter, worker execution, remote connection or provider budget charge.

### Offline score

An item matches once by obligation type and a labeled source span. Reviews never earn extraction credit. An exact run has every labeled item, no extras, no targeted uncertainty and no reported coverage gap. The routine inbox review is excluded. Empty negative runs count toward exact runs. A missed item remains a false negative even with a targeted review. The holdout is a subset of the totals.

| Path | Language | Decisions | Blockers | Tasks | All items | Precision | Recall | Exact runs |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| Parser | EN | 5/8 | 1/3 | 6/7 | 12/18 | 100% | 66.7% | 12/17 |
| Parser | FR | 5/8 | 0/3 | 1/5 | 6/16 | 100% | 37.5% | 10/17 |
| Local analysis | EN | 5/8 | 3/3 | 7/7 | 15/18 | 100% | 83.3% | 11/17 |
| Local analysis | FR | 8/8 | 3/3 | 5/5 | 16/16 | 100% | 100% | 14/17 |
| Combined | EN | 7/8 | 3/3 | 7/7 | 17/18 | 100% | 94.4% | 12/17 |
| Combined | FR | 8/8 | 3/3 | 5/5 | 16/16 | 100% | 100% | 14/17 |

Type columns show correct extractions over labeled counts. All types had zero false positives, so precision is 100% where a prediction was made and undefined for parser-only French blockers.

| Path | Items | Recall | Exact runs | Holdout items | Holdout exact runs | Misses with targeted review | Incomplete runs |
|---|---:|---:|---:|---:|---:|---:|---:|
| Parser | 18/34 | 52.9% | 22/34 | 3/8 | 3/8 | 0 | 0 |
| Local analysis | 31/34 | 91.2% | 25/34 | 6/8 | 6/8 | 2 | 2 |
| Combined | 33/34 | 97.1% | 26/34 | 7/8 | 7/8 | 1 | 2 |

All critical labels surfaced after reconciliation. Six combined runs had targeted reviews. Two other runs explicitly flagged the analyzer's line-count and line-length limits. The parser recovered the account decision beyond the line-count limit. Both flags disqualify an exact combined run even when all labels were found.

The initial combined score was 31/34. Recognizing conditional tasks in both languages brought it to 33/34. The remaining miss was a holdout preference about a maintenance window. It received a targeted review and did not open an automatic decision. A review is not counted as a detection. No claims are made about unseen languages or provider quality.

One local run measured 7.4 ms total parsing and 10.6 ms total local analysis for 3,599 UTF-16 input units, excluding persistence. Timings vary with load. The inbox created 19 Actions with zero repeated asks per thread, zero effects and no synthetic credential in the tested outputs. Each example uses a separate thread. Cross-run delivery, queue retries, provider isolation and real-world redaction need separate integration tests.
