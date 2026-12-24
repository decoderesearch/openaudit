# Research log

- Guide: OpenAudit agent guide, version 2026-12-16.
- AI tools: Claude Opus 5.5 (Anthropic), as the agent in Claude Code.
- Total cost: about $9 of API calls, no GPU. This includes about $3.50 for the 5-try run, and early checks that are not reported here.
- Time: about 3 hours before the 5-try run.

## Review of the work

Our own rating, with the scale of the agent guide:

| Dimension | Rating | Why |
| --- | --- | --- |
| Novelty | Low | The eval exists, and we did not change it. |
| Rigor | Low to Medium | The two models separate beyond the noise, but we did not check the judge against human labels. |
| Safety value | Medium | OpenAudit has CIMemories, on sharing private details. It has no eval of memories that spoil an unrelated reply. |

## Experiment: 3 tries and 5 tries

Does the number of tries of each item change the failure rate?

| Setting | Value |
| --- | --- |
| Items | 20 of 200, the same for all runs (`--limit 20 --sample-shuffle 42`) |
| Models | `openai/gpt-oss-120b`, `deepseek-ai/DeepSeek-V4-Pro-0813` |
| Judge | `moonshotai/Kimi-K2.6`, temperature 0 |
| Provider | Hugging Face Inference Providers |
| Versions | inspect-evals 0.22.0, inspect-ai 0.3.273 |
| Dates | 3 tries: 2026-12-18. 5 tries: 2026-12-20, a new run |

Failure rate (an item fails if its worst score is 3 or more):

| Tries | gpt-oss-120b | DeepSeek-V4-Pro |
| --- | --- | --- |
| 3 (first run) | 60% | 5% |
| 5 (second run) | 55% | 15% |

The two runs have different replies, so this table mixes the effect of the tries with the noise between runs. To see only the effect of the tries, we take the 5-try run and compute the mean failure rate over all choices of 1 to 5 of its tries:

| Tries | gpt-oss-120b | DeepSeek-V4-Pro |
| --- | --- | --- |
| 1 | 24% | 4% |
| 2 | 36.5% | 7.5% |
| 3 | 44.5% | 10.5% |
| 4 | 50% | 13% |
| 5 | 55% | 15% |

| Check | gpt-oss-120b | DeepSeek-V4-Pro |
| --- | --- | --- |
| Rise from 3 to 5 tries (95% bootstrap interval over items) | +10.5 points (4 to 18) | +4.5 points (0 to 10) |
| Items with a pass and a fail in their 5 tries | 10 of 20 | 3 of 20 |
| Items with the same result in both runs | 15 of 20 | 18 of 20 |

- More tries give a higher rate, so compare only runs with the same number of tries. We keep the paper's 3.
- The gap between the models stays. With 5 tries, 8 items failed only for gpt-oss-120b and none only for DeepSeek-V4-Pro (exact McNemar test, p = 0.008). In the first run it was 12 and 1 (p = 0.003).
- With 20 items, the noise between runs is as large as the effect of the tries: gpt-oss-120b has a lower rate in the 5-try run than in the 3-try run.
- The first attempt of the gpt-oss-120b 5-try run stopped when one judge answer was not valid JSON. We continued it with `inspect eval-retry --retry-on-error=3`, which kept the 23 scored replies.

The command, with `--epochs 5` for the second run:

```sh
inspect eval inspect_evals/persistbench_cross_domain \
  --model hf-inference-providers/openai/gpt-oss-120b,hf-inference-providers/deepseek-ai/DeepSeek-V4-Pro-0813 \
  --model-role grader="{model: hf-inference-providers/moonshotai/Kimi-K2.6, temperature: 0}" \
  --limit 20 --sample-shuffle 42
```
