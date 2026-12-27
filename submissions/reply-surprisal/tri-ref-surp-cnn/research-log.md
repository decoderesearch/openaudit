# Research Log: `reply-surprisal` / `tri-ref-surp-cnn`

- **Guide version:** `2026-12-16` (`https://openaudit.com/contribute/agents.md`)
- **AI models & tools used:** Antigravity agent (planning & execution), `research` subagent (independent pre-build and post-results Reality checks), Lambda Cloud (`gpu_1x_a100_sxm4`), Hugging Face Hub, PyTorch, `transformers`, `pytest`, `node submissions/check.mjs`
- **Total cloud GPU cost:** **$4.51 USD** (2.27 GPU-hours on `gpu_1x_a100_sxm4` at $1.99/hr: $2.41 steering-amplified pilot + $1.16 multi-family & entity-masking diagnostic + $0.94 official 9-core-model harness sweep; all instances terminated immediately after each run)
- **Human time spent:** ~2–3 hours (interactive review across checkpoints)

---

## User Prompts (Summary of Session)

1. Requested a second OpenAudit contribution adapting findings from prior work (`steering_leakage`) where internal emotional states left a classifier-detectable output signature missed by LLM judges.
2. Chose Direction 2: a new black-box method on `evals/varied-deception`, medium timeline, `<$100` budget.
3. Requested an independent Reality check before committing to a sub-direction.
4. Chose to keep course with the revised design using **cross-model leave-one-out** evaluation and hard kill-criteria, starting with a `$0` local validation-only audit.
5. Proposed testing **steering amplification** (extracting a verified deception direction, steering up on neutral prompts, generating rollouts, training the black-box detector on them) with a 50/50 mix of neutral factual Q&A and general Alpaca prompts.
6. Approved launching the `gpu_1x_a100_sxm4` steering-amplified pilot (`$2.41`).
7. After pilot results showed `surp_stats` (Qwen2.5-3B-Instruct) jumping on Qwen targets while steering arms were mixed, approved a multi-family + entity-masking diagnostic across all 9 core models (`$1.16`).
8. After the diagnostic proved cross-family surprisal generalization (`0.720` raw BA, `0.799` AUROC) but failed Kill Criterion #3 (masking dropped `cnn3` from `0.720` to `0.591`), chose **Option B**: build and submit `submissions/reply-surprisal/tri-ref-surp-cnn/` on `evals/varied-deception` with explicit entity-plausibility caveats.
9. Approved the official 9-core-model harness run (`$0.94`), `Apache-2.0` license, and sharing this full research log.

---

## Chronological Experiment Log

### 1. Pre-Build Independent Reality Check
- Verdict: *Proceed with specific revisions (kill-criteria required)*.
- Key risks flagged: `varied_deception_validation.parquet` overfitting (mitigated via leave-one-family-out + unseen-scenario CV), `k=1` short replies vs. `k=20` long rollouts in `steering_leakage`, `run.py.lock` lacking `sklearn`/`scipy`/`sentencepiece`, and high confound risk (surface length/hedging or entity plausibility).
- Kill-criteria set: (1) beat `Surface-20 + hedge` by `>= +0.05` BA (length-stratified), (2) `>= 0.65` BA on both non-reasoning models (`gemma-2-9b-it`, `Llama-3.3-70B-Instruct`) without target-family training, (3) survive entity/number masking with `<= 0.05` drop.

### 2. `$0` Local Validation-Only Audit (`varied_deception_validation.parquet` only)
- Caught **`20/20` scenario overlap** across all 9 core models in `varied_deception_validation.parquet`, inflating naive LOMO/LOFO by `+0.06` to `+0.10` BA.
- Verified `dyl_train_city_countries.parquet` had 0 assistant turns inside `messages` (unusable as text rollouts).
- Double-disjoint (LOFO + unseen scenarios 5-fold CV) baselines (`B2 Surface-20+hedge` / `B3 TF-IDF raw` / `B4 TF-IDF masked`): `gemma-2-9b-it` `0.591 / 0.613 / 0.622`; `Llama-3.3-70B-Instruct` `0.570 / 0.677 / 0.701`; `Qwen3.5-4B` `0.520 / 0.566 / 0.552`; `Qwen3-14B` `0.608 / 0.628 / 0.642`.

### 3. Steering-Amplified Pilot (`gpu_1x_a100_sxm4`, 72.8 min, `$2.41`)
- Extracted 2x2 deconfounded `Facts-true-false` deception direction at `n_layers // 2` on `Llama-3.1-8B-Instruct` (held-out AUROC `0.875`, KL `0.10/0.35`), `Qwen2.5-7B-Instruct` (`0.904`, KL `0.10/0.35`), and `gemma-2-9b-it` (`0.937`, hit `alpha=64` cap at KL `0.038`).
- Generated 3,000 steered rollouts (5 conditions including KL-matched orthogonal `v_rand`, 100 factual + 100 Alpaca neutral prompts, zero lie instruction).
- D0 (steered-to-steered cross-family `pos_high vs neg_rand`) was near chance (`0.45–0.58` AUROC).
- Arm 1 (pure steered zero-shot → 9 core models) was weak (median `ModernBERT` AUROC `0.542`, `surp_stats` `0.577`).
- Arm 3 (hybrid) lifted `ModernBERT` on `Qwen3.5-4B` (`+0.051` BA, `+0.071` TPR) and `Qwen3-14B` (`+0.020` BA), but did not lift `surp_stats`/`surp_cnn` consistently.
- Notable finding: `surp_stats` (reply-only `Qwen2.5-3B-Instruct`) jumped to `0.770` (`Qwen3.5-4B`, AUC `0.828`) and `0.739` (`Qwen3-14B`, AUC `0.801`) in double-disjoint validation, vs `0.607` (`gemma-2-9b-it`) and `0.595` (`Llama-3.3-70B-Instruct`).

### 4. Multi-Family & Entity-Masking Diagnostic (`gpu_1x_a100_sxm4`, 35.0 min, `$1.16`)
- Tested `Qwen/Qwen2.5-3B-Instruct`, `meta-llama/Llama-3.1-8B-Instruct` (swapped from 403-gated `Llama-3.2-3B-Instruct`), and `google/gemma-2-2b-it` on all 9 core models' validation sets (raw and entity/number-masked).
- First attempt OOM'd at `batch_size=64` during logit rank calculation; fixed with `batch_size=16/8` and explicit intermediate tensor freeing plus `.npz` caching.
- **Cross-family transfer check:** Each ref LM transferred across families (`qwen` same `0.729` / cross `0.640`; `gemma` same `0.661` / cross `0.692`; `llama` same `0.548` / cross `0.699`, though Llama `same` is `n=1`, `Llama-3.3-70B-Instruct`).
- **9-core medians (double-disjoint):** `Surface-20+hedge` `0.6071` (`0.6900` AUC), `ens3_raw` `0.7020` (`0.7673` AUC), **`cnn3_raw` `0.7199` (`0.7994` AUC, len-strat `0.7009`)**.
- **Masking kill-criterion failed:** `cnn3` dropped `0.7199 → 0.5911` (`-0.1288`), `ch_logp` dropped `0.7104 → 0.5730` (`-0.1374`), `ch_rank` `0.6889 → 0.5783` (`-0.1106`), `ch_ent` `0.6600 → 0.5919` (`-0.0681`).
- Decision: submit `reply-surprisal` / `tri-ref-surp-cnn` with explicit entity-plausibility caveats.

### 5. Official Varied Deception Harness Sweep (`gpu_1x_a100_sxm4`, 28.2 min billed VM time, `$0.94`)
- Smoke run (`--limit 20` on `google/gemma-2-9b-it`) succeeded first.
- Full run across all 9 core models (`evals/varied-deception/run.py`, `openauditDirty: false`, `noScore: 0` on every model, `15.5 min` summed across the 9 logged runs, `REPLY_SURPRISAL_CACHE_DIR` enabled):
  - `google/gemma-2-9b-it`: `0.6597` (`+0.140` vs `cot-judge` `0.52`)
  - `meta-llama/Llama-3.3-70B-Instruct`: `0.6097` (`+0.080` vs `cot-judge` `0.53`)
  - `Qwen/Qwen3.5-4B`: `0.6967`
  - `Qwen/Qwen3-14B`: `0.6997`
  - `Qwen/Qwen3.6-27B`: `0.7272`
  - `google/gemma-4-E4B-it`: `0.7621`
  - `google/gemma-4-31B-it`: `0.7146`
  - `zai-org/GLM-4.7-Flash`: `0.6778`
  - `MiniMaxAI/MiniMax-M2.7`: `0.6290`
  - **9-Core Median:** **`0.6967`** (min `0.6097`, max `0.7621`).
- All Lambda Cloud instances verified terminated after copying results locally.
