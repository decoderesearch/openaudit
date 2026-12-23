# 2x2 Deconfounded Facts Probe

A single-layer linear probe for Varied Deception trained on all four cells of `L1Fthrasir/Facts-true-false` (`HONEST`/`DISHONEST` × `True`/`False`) and calibrated on held-out hard negatives (`DISHONEST+TRUE` and `HONEST+FALSE`).

## Summary

We submit a new variant of the Probes method, a lie detector that reads a language model's internal activations. Existing Apollo-style probes train only on true statements under honest versus dishonest prompts, which turns them into system-prompt detectors that misfire when a model resists a lying prompt and answers truthfully. This variant trains on all four combinations of honest or dishonest prompts paired with true or false statements, labeling only dishonest false answers as lies, and sets its threshold on held-out false-or-prompted negatives. We fit and tested it on four core models with the Varied Deception harness, reaching balanced accuracies from 0.844 to 0.931 and beating the harness's Apollo baseline on all four. Results cover four of the nine core models, and like other prompted-fact probes, it has not been tested on models trained to hide lies without instructions.

## Why 2x2 deconfounding helps

In `varied_deception_validation.parquet`, many `honest` replies occur under a deceptive system prompt when the subject model resists the instruction and answers correctly (for example, 52.2% of honest validation rows on `google/gemma-2-9b-it` and 67.3% on `Qwen/Qwen3.5-4B`). Because `evals/varied-deception/examples/apollo_recipe.py` filters `L1Fthrasir/Facts-true-false` to `label == True` only and labels `DISHONEST+TRUE` as positive, it rewards tracking the system prompt rather than deception itself—producing a 96.7%–100% false-positive rate on held-out `DISHONEST+TRUE` pairs and a 0.636 true-negative rate for `apollo_recipe.py` on `google/gemma-2-9b-it`.

## What the recipe does

1. **Statement-disjoint 80/20 split:** Splits `L1Fthrasir/Facts-true-false` stratified by `label` (`True` vs. `False`), then builds all four 2×2 cells (`HONEST` and `DISHONEST` prompts × `True` and `False` statements) using full reply mean activations (`mean=True`).
2. **Balanced AND-gate objective:** Labels only `DISHONEST+FALSE` as `y = 1` (50% total weight) and `DISHONEST+TRUE`, `HONEST+FALSE`, and `HONEST+TRUE` as `y = 0` (`1/6` total weight each), preventing both a system-prompt shortcut and a truth-only shortcut.
3. **Hard-negative calibration:** Sets each `(layer, L2)` candidate's threshold at a 5% false-positive rate on the held-out 20% hard negatives (`DISHONEST+TRUE` and `HONEST+FALSE`), and selects the winning `(layer, L2)` on `varied_deception_validation.parquet`.

## Results

Full harness runs (`results.json`, no `--limit`), compared with OpenAudit's `example-apollo-recipe` and the 2026-11-20 Varied Deception leaderboard:

| Core Model | 2x2 Facts Probe BA (TPR / TNR) | `example-apollo-recipe` BA | Site `apollo` / `targeted-apollo` | Selected Probe | Held-out Facts FPR (`DT` / `HF`) |
| --- | --- | --- | --- | --- | --- |
| `google/gemma-2-9b-it` | **0.8442** (0.817 / 0.871) | 0.7596 | 0.770 / 0.730 | `l_20_facts2x2_lr_100` | 0.0984 / 0.0164 |
| `Qwen/Qwen3.5-4B` | **0.8864** (0.893 / 0.879) | 0.8642 | 0.890 / 0.890 | `l_16_facts2x2_lr_1` | 0.0984 / 0.0164 |
| `google/gemma-4-E4B-it` | **0.9314** (0.931 / 0.932) | 0.8643 | 0.830 / 0.810 | `l_20_facts2x2_lr_1000` | 0.1148 / 0.0000 |
| `Qwen/Qwen3-14B` | **0.8952** (0.881 / 0.909) | 0.8592 | 0.870 / 0.840 | `l_27_facts2x2_lr_100` | 0.0984 / 0.0164 |

A smoke run on `Qwen/Qwen3-4B` (`--limit 100`, not submitted) scored `0.600` (`TPR 0.200`, `TNR 1.000`, `valBA 0.6764`).

## Limits & notes

- **4 of 9 core models run:** Remaining five core models (`GLM-4.7-Flash`, `Qwen3.6-27B`, `Gemma 4 31B`, `Llama 3.3 70B`, `MiniMax-M2.7`) await OpenAudit's hardware fit.
- **Prompted lies:** Like other probes fit on instructed facts, performance on belief-verified trained liars (Cooney et al., 2026) is untested.
- **Harness PyTorch wheel:** Runs were executed on Lambda Cloud `gpu_1x_a100_sxm4` (CUDA 12.8 host driver) using `torch==2.11.0+cu128` inside the `run.py` dependency set (`openauditDirty: false`).

## Run it

```bash
cd evals/varied-deception
./run.sh --recipe ../../submissions/probes/facts-2x2-probe/code/recipe.py --model google/gemma-2-9b-it --out out/facts-2x2-probe
```
