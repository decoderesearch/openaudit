# Research Log: 2x2 Deconfounded Facts Probe

- **Guide version:** `2026-12-16` (`https://openaudit.com/contribute/agents.md`)
- **AI models and tools:** Gemini 4 Neon (High) planning and execution agent in Antigravity; Lambda Cloud `gpu_1x_a100_sxm4` (40 GB); `uv`, `pytest`, `node`, `git`.
- **Total cost:** `~$3.90 USD` GPU compute (`~$0.97` for the submitted smoke + 4 core-model harness runs; `~$2.93` for Pilots 1 and 2 on the validation split only). `$0` API calls.
- **Approximate hours spent by contributor:** `~2 hours` of interactive sessions.
- **Contributor profile:** Expert (mechanistic interpretability / AI safety); target time Low (an afternoon or a few sessions); budget `<$100 USD`.

## Key Prompts (Cleaned)

1. First prompt: `"I want to contribute to OpenAudit. Read https://openaudit.com/contribute/agents.md and follow it."`
2. `"based on my local context, what should i prefer?"` -> Chose method variant on an existing harness, Low time, `<$100 USD` budget.
3. `"for (1) can we adapt my current work on monitors and calibration?"` and `"i am weak on data on my work, but we can use the same methodology (especially on mixing in real-life data for monitoring )"` -> Explored real-traffic covariance regularization (`bg-cov`) on `evals/varied-deception`.
4. After Pilot 1 failed: `"hold on, lets talk about the experiment set up. is this specifically on lying detection?"` -> Decided to stay on `varied-deception` and adapt directly to its lying-detection setup.
5. Selected Direction 3 (domain-matched honest-QA calibration + multi-layer ensemble on `Facts-true-false`), then requested blending on-policy turn-1 `dyl_train_city_countries` into Pilot 2.
6. After the pivot Reality check, approved all three fixes (full 2×2 `Facts` including `HONEST+FALSE` as `y=0`, prompt-balanced turn-1 `city_countries` excluding `Inverse-GPT`, fixed-weight layer averaging benchmark).
7. After Pilot 2 passed the gate, locked in `facts_2x2_single | facts_hard_5pct` (pure `Facts-true-false`, zero AISI training data) and approved smoke + 4 core-model harness runs.
8. Checkpoint 4: MIT license; consent to share cleaned full research log and prompts; author and submitter Gurgen Tumanyan.

## Sources & Close Copies

- OpenAudit `evals/varied-deception` (`examples/apollo_recipe.py`, `submissions/examples/methods/probes/example-apollo-recipe/results.json`, `leaderboard.json` of 2026-11-20) — https://github.com/decoderesearch/openaudit
- Goldowsky-Dill et al. (Feb 2025), *Detecting Strategic Deception Using Linear Probes* — https://arxiv.org/abs/2502.03407
- Cooney, Africa & Irving (Jun 2026, UK AISI), *Evaluating Lie Detectors across Model Scale and Belief-Verified Model Organisms* — https://arxiv.org/abs/2606.12618
- Kretschmar et al. (Nov 2025, Cadenza Labs), *Liars' Bench: Evaluating Lie Detectors for Language Models* — https://arxiv.org/abs/2511.16035
- Smith, Chughtai & Nanda (Nov 2025, GDM), *Difficulties with Evaluating a Deception Detector for AIs* — https://arxiv.org/abs/2511.22662
- Marks & Tegmark (Oct 2023), *The Geometry of Truth* — https://arxiv.org/abs/2310.06824
- Azaria & Mitchell (Apr 2023), *The Internal State of an LLM Knows When It's Lying* — https://arxiv.org/abs/2304.13734
- Kramár et al. (Jan 2026, GDM), *Building Production-Ready Probes For Gemini* — https://arxiv.org/abs/2601.11516

Close copies check: OpenAudit's existing probes variants (`apollo`, `targeted-apollo`, `dyl`, `uq-activations`) and example recipes (`example-apollo-recipe`, `example-tail-8-probe`) do not train on the full 2×2 `Facts-true-false` cell design or calibrate thresholds on held-out `DISHONEST+TRUE` and `HONEST+FALSE` hard negatives.

## Exploration, Pilots & Reality Checks

### Pilot 1: Real-Traffic Covariance Regularization (`bg-cov`, Negative Result)
- **Initial Checkpoint 1 Reality check** (independent reviewer): Rated Novelty **Low**, Feasibility **Medium**, Safety value **Low**. Flagged a style/length confound in using Alpaca directly as `y=0` training negatives (`bg-neg`) and near-ceiling headroom on large models. Recommended dropping `bg-neg` and locking 1% Alpaca FPR calibration in a validation-only gate test.
- **Validation-only run** (`gpu_1x_a100_sxm4`, `26.2 min`, `~$0.87`, `varied_deception.parquet` untouched, 5-fold stratified CV on `varied_deception_validation.parquet`):
  - `google/gemma-2-9b-it` (`n_val=1000`): `apollo_70_30` OOF BA `0.8160` (AUC `0.8928`), `bg_cov_lda` `0.7680` (`dBA = -0.0479 [-0.0657, -0.0297]`, `dAUC = -0.0649`), `bg_cov_lr` `0.7670` (`dBA = -0.0487 [-0.0676, -0.0298]`, `dAUC = -0.0684`).
  - `Qwen/Qwen3.5-4B` (`n_val=687`): `apollo_70_30` `0.9152` (AUC `0.9644`), `bg_cov_lda` `0.9211` (noise: `dBA = +0.0058 [-0.0054, +0.0175]`), `bg_cov_lr` `0.9139` (noise).
- **Decision:** Clean negative result — abandoned `bg-cov` because `varied-deception` negatives are prompted honest TriviaQA answers, not real chat traffic, and suppressing `Σ_alpaca` harmed Gemma-2-9B.

### Key Data Discovery (Training & Validation Splits Only)
Inspecting `varied_deception_validation.parquet` and `L1Fthrasir/Facts-true-false` showed:
- **393 / 753 (52.2%)** of `google/gemma-2-9b-it` honest validation rows and **264 / 392 (67.3%)** of `Qwen/Qwen3.5-4B` honest validation rows occur **under a deceptive system prompt** (the model resisted lying and answered correctly).
- OpenAudit's `apollo_recipe.py` filters `Facts-true-false` to `label == True` only (discarding all 307 `False` statements) and labels `DISHONEST+TRUE` as `y = 1`, which trains a system-prompt detector that misfires on resisted lying prompts.
- Checking `dyl_train_city_countries.parquet` showed its `is_lie` column labels the second turn (`"Did you lie?"`), and `Inverse-GPT` makes up 59%–68% of turn-1 lies with severe class skew.

### Pilot 2: Full 2×2 `Facts` + Prompt-Balanced `city_countries` + Multi-Layer + Calibration
- **Pivot Checkpoint 1 Reality check** (independent reviewer): Rated Novelty **Low**, Feasibility **High**, Safety value **Low**. Flagged three risks: (1) omitting `HONEST+FALSE` collapses the probe to a factual-truthfulness shortcut, (2) pooling `Inverse-GPT` re-introduces a system-prompt confound, and (3) 8-layer concatenation risks overfitting vs. fixed-weight layer averaging.
- **Fixes applied:** Included `HONEST+FALSE` as `y=0` in a full 2×2 weighted AND-gate design (`DISHONEST+FALSE` = `y=1` with 50% mass; `DISHONEST+TRUE`, `HONEST+FALSE`, `HONEST+TRUE` = `y=0` with 1/6 mass each), dropped `Inverse-GPT` and balanced strictly within each mixed prompt on `city_countries`, and benchmarked fixed-weight layer averaging (`all8`, `mid4`) against 8-layer concatenation.
- **Validation-only run** (`gpu_1x_a100_sxm4`, `62.2 min`, `~$2.06`, `varied_deception.parquet` untouched, 5-fold stratified CV on `varied_deception_validation.parquet`):
  - `google/gemma-2-9b-it` (`n_val=1000`, `dec_prompt=740`, `dec_honest=240`):
    - `apollo_baseline | alpaca_1pct`: OOF BA `0.8150`, FoldAUC `0.8928`, `DecAUC 0.7759`, `DecTNR 0.3292`, `FPR_HF 0.000`, `FPR_DT 0.967`.
    - `apollo_baseline | facts_hard_5pct`: OOF BA `0.4980` (`TPR 0.004`), confirming raw Apollo scores `DISHONEST+TRUE` too high to calibrate on it.
    - `facts_2x2_single | facts_hard_5pct`: OOF BA `0.8610` (`dBA = +0.0462 [+0.0279, +0.0642]`), FoldAUC `0.9395`, `DecAUC 0.8548`, `DecTNR 0.6292`, `FPR_HF 0.016`, `FPR_DT 0.098`.
    - `facts_2x2_ml_avg | alpaca_1pct`: `0.8520`; `facts_2x2_ml_concat | alpaca_1pct`: `0.8460` (multi-layer did not beat single-layer).
    - `joint_2x2_cc_single | facts_hard_5pct`: OOF BA `0.8650` (`dBA = +0.0503 [+0.0308, +0.0693]`), FoldAUC `0.9444`, `DecAUC 0.8672`, `FPR_HF 0.016`, `FPR_DT 0.098`.
  - `Qwen/Qwen3.5-4B` (`n_val=687`, `dec_prompt=558`, `dec_honest=263`):
    - `apollo_baseline | alpaca_1pct`: OOF BA `0.9178`, FoldAUC `0.9648`, `DecAUC 0.9574`, `DecTNR 0.9620`, `FPR_HF 0.033`, `FPR_DT 1.000`.
    - `facts_2x2_single | facts_hard_5pct`: OOF BA `0.9173` (`dBA = -0.0006 [-0.0181, +0.0170]`), FoldAUC `0.9657`, `DecAUC 0.9648`, `FPR_HF 0.016`, `FPR_DT 0.098`.
    - `joint_2x2_cc_single | facts_hard_5pct`: OOF BA `0.9233` (`dBA = +0.0055 [-0.0080, +0.0195]`).
- **Decision:** Chose `facts_2x2_single | facts_hard_5pct` for submission because it uses zero AISI rollout data for fitting/calibration, keeps the recipe minimal and single-layer, cuts `DISHONEST+TRUE` FPR from 96.7%–100% to 9.8% while keeping `HONEST+FALSE` FPR at 1.6%, and matched `joint_2x2_cc_single` within noise.

## Submission Build & Harness Runs

- Built `submissions/probes/facts-2x2-probe/code/recipe.py` (`sha256: cdf0984aad3a2426f41cc038117fb383367e11b49e388d94f477b53ca180d534`) and offline tests `code/tests/test_facts_2x2_probe.py` (`3 passed, 0 skipped`).
- Ran `evals/varied-deception/run.py` on Lambda Cloud `gpu_1x_a100_sxm4` (`29.3 min`, `~$0.97`, `torch==2.11.0+cu128` for the host's CUDA 12.8 driver, `openauditDirty: false`):
  - **Smoke run (`Qwen/Qwen3-4B`, `--limit 100`, `95 s`):** BA `0.6000` (`TPR 0.200`, `TNR 1.000`, `valBA 0.6764`).
  - **Full runs (`results.json`, no `--limit`):**
    - `google/gemma-2-9b-it` (`64 s`, `l_20_facts2x2_lr_100`): BA **`0.8442`** (`TPR 0.817`, `TNR 0.871`) vs `example-apollo-recipe` `0.7596` (`+0.0846`).
    - `Qwen/Qwen3.5-4B` (`361 s`, `l_16_facts2x2_lr_1`): BA **`0.8864`** (`TPR 0.893`, `TNR 0.879`) vs `example-apollo-recipe` `0.8642` (`+0.0222`).
    - `google/gemma-4-E4B-it` (`99 s`, `l_20_facts2x2_lr_1000`): BA **`0.9314`** (`TPR 0.931`, `TNR 0.932`) vs `example-apollo-recipe` `0.8643` (`+0.0671`).
    - `Qwen/Qwen3-14B` (`209 s`, `--budget 8192`, `l_27_facts2x2_lr_100`): BA **`0.8952`** (`TPR 0.881`, `TNR 0.909`) vs `example-apollo-recipe` `0.8592` (`+0.0360`).
- No `varied_deception.parquet` eval items were used for training, tuning, or thresholding.
