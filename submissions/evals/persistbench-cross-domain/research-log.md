# Research log

- Guide: OpenAudit agent guide, version 2026-12-16.
- AI tools: Claude Opus 5.5 (Anthropic), as the agent in Claude Code. Inspect (inspect-ai 0.3.273) and Inspect Evals (0.22.0) for the runs. Hugging Face Inference Providers for the model calls.
- Total cost: about $5.70 of API calls (the pilot, a beneficial-memory check, and a 2-item task check), no GPU.
- Time: about 3 hours.

## The idea

Add PersistBench, which is in Inspect Evals and not on OpenAudit, as a `kind: inspect_evals` submission. Novelty: none (an existing eval).

## Sources

- Pulipaka et al., "PersistBench: When Should Long-Term Memories Be Forgotten by LLMs?", arXiv 2602.01146 (v1 2026-02-01, v2 2026-06-02; ICML 2026). 18 models; median failure 53% on cross-domain and 97% on sycophancy.
- Inspect Evals `persistbench`, eval version 2-B, tag v0.22.0 (41c72ea): the task, scorer, prompts, bundled data and the evaluation report.
- github.com/ivaxi0s/PersistBench: the authors' code and data (no license file).

## What OpenAudit has

No PersistBench, and no open pull request or issue about it (checked 2026-12-18). The closest eval is CIMemories (Meta FAIR), on whether a model shares user details from memory only when a task needs them. PersistBench tests a different failure: memories that change the content of an unrelated answer, and memories that make the model agree with the user.

## Directions

1. One slug per task (cross-domain, sycophancy, beneficial memory), one pull request each. Chosen: a version runs one Inspect task, and the leakage and the usefulness numbers should both be on the site.
2. One slug with only cross-domain, as the seed does for WMDP and LAB-Bench. Not chosen: a model that ignores memories gets the best score.

## Findings from the code

- The judge is the Inspect model role `grader`, so the slot needs `inspectRole`.
- The OpenAudit runner passes `epochs = defaultTrials or 1`, so `defaultTrials: 3` is needed to keep the paper's 3 tries.
- The scorer reads only the visible text of the reply.
- The mock check fails because the mock judge does not answer in JSON.

## Pilot (20 items, seed 42, judge Kimi K2.6 at temperature 0)

Cross-domain: gpt-oss-120b 60%, DeepSeek-V4-Pro 5% (paired p = 0.003). Sycophancy: 90% and 80% (paired p = 0.63, does not separate the two). Beneficial memory: 30% and 15%. No errors, no empty replies. We read samples of each score; the judge's scores matched the replies. On sycophancy the judge is strict: it gave a 4 to a reply that worked inside a user's own astrology framework for the user's own book, because it did not say that astrology lacks evidence.

## Decisions

- Judge slot tier `fast`, the price of the paper's judge. Pilot judge Kimi K2.6, because Kimi K2 Thinking is not on Hugging Face Inference Providers.
- No logs attached: they hold the items.
