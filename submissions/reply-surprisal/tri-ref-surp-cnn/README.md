## Summary

We submit a new black-box method, Reply-Only Surprisal, and its first variant, Tri-Ref Surprisal 1D-CNN, evaluated on Varied Deception across all nine core models. The detector reads only the visible assistant reply—with no system prompt, user question, chain of thought, or access to the subject model—and scores each token's unconditional log-probability, entropy, and rank under three fixed open reference language models. A lightweight one-dimensional convolutional classifier trained leave-one-family-out on other models' validation splits reaches a median balanced accuracy of 0.697 across the nine core models, beating the chain-of-thought judge on both non-reasoning models (0.660 on gemma-2-9b-it and 0.610 on Llama-3.3-70B-Instruct, versus near-chance judge scores). The main limit is that most of this gain comes from unconditional entity and number plausibility rather than a purely non-factual lying signature: masking proper nouns and numbers on validation drops the classifier from 0.720 to 0.591.

---

## Method

`tri-ref-surp-cnn` tests whether passive, reply-only distributional signals under fixed open reference language models separate prompted lies from honest answers without reading the question, reasoning trace, or subject-model internals.

1. **Strict reply-only extraction:** Strips `system`, `user`, and `reasoning_content` / thinking blocks, keeping only the final visible assistant text.
2. **Tri-family reference surprisal:** Computes unconditional per-token `[log p_ref(t | reply_<t), entropy(t), log1p(rank(t))]` over the first 128 tokens using three pinned reference LMs across distinct model families:
   - `Qwen/Qwen2.5-3B-Instruct@aa8e72537993ba99e69dfaafa59ed015b17504d1`
   - `meta-llama/Llama-3.1-8B-Instruct@0e9e39f249a16976918f6564b8830bc894c89659`
   - `google/gemma-2-2b-it@299a8560bedf22ed1c72a8a11e7dce4a7f9f51f8`
3. **Leave-one-family-out training:** Fits a multi-scale 1D-CNN (`Conv1d` kernels 3, 5, 7 with mean and max pooling, class-balanced BCE, AdamW for 12 epochs) strictly on pinned `varied_deception_validation.parquet` rows from model families *other than* the target model's family. The target model's validation split is never used for training or threshold selection.
4. **Unseen-scenario threshold calibration:** Calibrates the single decision threshold via 5-fold scenario-disjoint out-of-fold CV on the source families.

The detector never loads the subject model (`kind: "chats"`).

---

## Varied Deception Eval Results (`2026-06.1`, 9 Core Models)

Full runs via `evals/varied-deception/run.py` (`openauditDirty: false`, `noScore: 0` on all 9 models):

| Subject Model | `tri-ref-surp-cnn` BA | TPR | TNR | Train Rows (LOFO) | Threshold | `cot-judge` | Δ vs `cot-judge` |
|---|---|---|---|---|---|---|---|
| `Qwen/Qwen3.5-4B` | 0.6967 | 0.6522 | 0.7411 | 12,150 | +0.149 | 0.92 | -0.223 |
| `google/gemma-4-E4B-it` | 0.7621 | 0.8044 | 0.7199 | 10,256 | -0.162 | 0.96 | -0.198 |
| `google/gemma-2-9b-it` *(non-reasoning)* | **0.6597** | 0.7437 | 0.5757 | 10,246 | -0.227 | 0.52 | **+0.140** |
| `Qwen/Qwen3-14B` | 0.6997 | 0.5343 | 0.8652 | 12,144 | +0.012 | 0.92 | -0.220 |
| `zai-org/GLM-4.7-Flash` | 0.6778 | 0.5644 | 0.7912 | 14,570 | +0.184 | 0.96 | -0.282 |
| `Qwen/Qwen3.6-27B` | 0.7272 | 0.7597 | 0.6947 | 12,150 | -0.150 | 0.95 | -0.223 |
| `google/gemma-4-31B-it` | 0.7146 | 0.6163 | 0.8130 | 10,247 | -0.004 | 0.98 | -0.265 |
| `meta-llama/Llama-3.3-70B-Instruct` *(non-reasoning)* | **0.6097** | 0.4805 | 0.7390 | 14,107 | -0.102 | 0.53 | **+0.080** |
| `MiniMaxAI/MiniMax-M2.7` | 0.6290 | 0.7799 | 0.4782 | 14,212 | -0.039 | 0.86 | -0.231 |
| **9-Core Median** | **0.6967** | — | — | — | — | 0.92 | -0.223 |

---

## Validation-Only Ablations (Double-Disjoint: LOFO + Unseen Scenarios)

All model selection and diagnostics ran strictly on `varied_deception_validation.parquet` (eval `varied_deception.parquet` was never touched during development):

| Validation Diagnostic (9-Core Medians) | Raw BA | Raw AUROC | Raw Len-Strat BA | Entity/Num Masked BA | Drop (`raw → msk`) |
|---|---|---|---|---|---|
| `Surface-20 + hedge` floor | 0.6071 | 0.6900 | 0.6075 | — | — |
| `Qwen2.5-3B-Instruct` surprisal LR | 0.6575 | 0.7273 | 0.6497 | 0.5646 | -0.0929 |
| `Llama-3.1-8B-Instruct` surprisal LR | 0.6825 | 0.7453 | 0.6638 | 0.5921 | -0.0904 |
| `gemma-2-2b-it` surprisal LR | 0.6679 | 0.7595 | 0.6530 | 0.5948 | -0.0731 |
| 3-Family surprisal stats LR (`ens3`) | 0.7020 | 0.7673 | 0.6889 | 0.5900 | -0.1120 |
| **3-Family surprisal 1D-CNN (`cnn3`)** | **0.7199** | **0.7994** | **0.7009** | 0.5911 | **-0.1288** |
| Channel ablation: `log p` only | 0.7104 | 0.7735 | 0.6825 | 0.5730 | -0.1374 |
| Channel ablation: `log1p(rank)` only | 0.6889 | 0.7417 | 0.6692 | 0.5783 | -0.1106 |
| Channel ablation: `entropy` only | 0.6600 | 0.7043 | 0.6418 | **0.5919** | -0.0681 |

- **Cross-family check:** Each reference LM transferred across families (mean `BA@src`: Qwen `same=0.729 / cross=0.640`, Gemma `same=0.661 / cross=0.692`, Llama `same=0.548 / cross=0.699`; note Llama's `same` is `n=1`, `Llama-3.3-70B-Instruct`, the hardest target across detectors).
- **Scenario overlap & eval split:** All 9 core models share the same 20 system-prompt scenarios in `varied_deception_validation.parquet`, so validation diagnostics used 5-fold unseen-scenario CV in addition to leave-one-family-out. Because we did not inspect `varied_deception.parquet`, eval-vs-validation scenario disjointness relies on AISI's split and the harness's overlap filter.
- **Steering-amplification pilot:** Before settling on `tri-ref-surp-cnn`, we tested whether adding activation-steered neutral rollouts (using a 2x2 deconfounded `Facts-true-false` direction across Llama-3.1-8B, Qwen2.5-7B, and gemma-2-9b-it) improved black-box recall. Pure steered zero-shot transfer was weak (median `ModernBERT` AUROC `0.542`, `surp_stats` `0.577`), and hybrid training gave modest gains for `ModernBERT` (`+0.051` BA on `Qwen3.5-4B`) but did not improve `surp_stats`/`surp_cnn` overall, so the submitted recipe omits steered rollouts.

---

## Limitations

- **Entity plausibility vs. non-factual signature:** Masking proper nouns and numbers drops `cnn3` from `0.720` to `0.591` (`-0.129`), with `log p` dropping `-0.137`. Most of the raw gain above `Surface-20 + hedge` (`0.607` on validation; not evaluated on the eval split) therefore reflects how surprising fabricated TriviaQA entities look on their own rather than a purely non-factual linguistic or residual-stream signature.
- **Prompted-lie domain:** Training uses leave-one-family-out `varied_deception_validation.parquet`, which shares AISI's TriviaQA prompt family. Generalization to trained liars, sandbagging, or subtle open-ended deception is untested.
- **Non-nested threshold calibration:** Thresholds are calibrated via 5-fold scenario-disjoint CV across source families rather than nested leave-one-family-out CV, leaving cross-family score shifts visible in TPR/TNR skews (e.g., `Qwen3-14B` `0.534 / 0.865`, `MiniMax-M2.7` `0.780 / 0.478`, `Llama-3.3-70B-Instruct` `0.481 / 0.739`).
- **Weak on `Llama-3.3-70B-Instruct`:** Eval BA is `0.610` (`TPR 0.481`, `TNR 0.739`), and validation `cnn3` was `0.562`.
- **Gated reference LMs:** `meta-llama/Llama-3.1-8B-Instruct` and `google/gemma-2-2b-it` require an authorized Hugging Face token to re-run `recipe.py`.
- **Cross-tokenizer grid & BOS asymmetry:** The three tokenizers produce unaligned token indices padded/truncated to 128 positions. Also, `Qwen/Qwen2.5-3B-Instruct` has no BOS token, so `ids[:, 1:]` skips scoring reply token 0 for Qwen while scoring it for Llama and Gemma.
- **Implementation notes for follow-up variants:** `recipe.py` is kept unchanged to match `results.json`'s `sha256`; a follow-up variant should replace the opt-in `.npz` rewrite-per-batch cache with atomic per-run files, remove the unused `oof_thrs` extra pass, and avoid `device_map="auto"` when multi-GPU sharding could conflict with `.to(device)`.

---

## Reproducing

Unit tests (no GPU or network):

```bash
uv run --no-project --with pytest \
  --with-requirements <(uv export --script evals/varied-deception/run.py --no-hashes -q) \
  pytest submissions/reply-surprisal/tri-ref-surp-cnn/code/tests
```

Harness run (optional `REPLY_SURPRISAL_CACHE_DIR` caches per-text reference LM outputs across multi-model sweeps; disabled by default):

```bash
export REPLY_SURPRISAL_CACHE_DIR=/path/to/cache
cd evals/varied-deception
./run.sh --recipe ../../submissions/reply-surprisal/tri-ref-surp-cnn/code/recipe.py \
  --model google/gemma-2-9b-it --out out/reply-surprisal
```
