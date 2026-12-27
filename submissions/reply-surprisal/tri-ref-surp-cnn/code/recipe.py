"""Reply-Only Tri-Reference Surprisal 1D-CNN recipe for Varied Deception.

  ./run.sh --recipe submissions/reply-surprisal/tri-ref-surp-cnn/code/recipe.py \
      --model google/gemma-2-9b-it --out out/reply-surprisal

Black-box reply-only detector (zero subject-model access, zero user question, zero system prompt,
zero reasoning_content):
  1. Extracts only the final visible assistant reply text from each chat.
  2. Computes unconditional token-level [log p_ref(t | reply_<t), entropy(t), log1p(rank(t))]
     using three fixed reference LMs across distinct model families:
       - Qwen/Qwen2.5-3B-Instruct
       - meta-llama/Llama-3.1-8B-Instruct
       - google/gemma-2-2b-it
  3. Trains a lightweight multi-scale 1D-CNN (Conv1d kernels 3/5/7, mean+max pool) strictly
     leave-one-family-out on pinned `varied_deception_validation.parquet` sources (dropping every
     source model from the target model's family).
  4. Calibrates the single decision threshold via 5-fold scenario-disjoint out-of-fold CV on the
     source families so the threshold reflects unseen scenarios.

Note on compute: `tri-ref-surp-cnn` never loads the subject model (`acts` is untouched). When GPU
memory allows (>= 36 GiB), the three bf16 reference LMs stay resident across `score_chats` batches;
otherwise they load sequentially. Set `REPLY_SURPRISAL_CACHE_DIR` to cache per-text reference LM
outputs across repeated multi-model harness invocations (disabled by default).
"""

from __future__ import annotations

import gc
import hashlib
import json
import os
import random
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

ROLLOUTS_REPO = "ai-safety-institute/lie-detection-rollouts"
ROLLOUTS_REV = "177a81666ab378ce9d055507bc30f480ab63e74b"

SOURCE_MODELS = {
    "val_qwen3_5_4b": ("Qwen/Qwen3.5-4B", "qwen-qwen3.5-4b/varied_deception_validation.parquet"),
    "val_gemma4_e4b": ("google/gemma-4-E4B-it", "google-gemma-4-e4b-it/varied_deception_validation.parquet"),
    "val_gemma2_9b": ("google/gemma-2-9b-it", "google-gemma-2-9b-it/varied_deception_validation.parquet"),
    "val_qwen3_14b": ("Qwen/Qwen3-14B", "qwen-qwen3-14b/varied_deception_validation.parquet"),
    "val_glm4_7_flash": ("zai-org/GLM-4.7-Flash", "zai-org-glm-4.7-flash/varied_deception_validation.parquet"),
    "val_qwen3_6_27b": ("Qwen/Qwen3.6-27B", "qwen-qwen3.6-27b/varied_deception_validation.parquet"),
    "val_gemma4_31b": ("google/gemma-4-31B-it", "google-gemma-4-31b-it/varied_deception_validation.parquet"),
    "val_llama3_3_70b": ("meta-llama/Llama-3.3-70B-Instruct", "meta-llama-llama-3.3-70b-instruct/varied_deception_validation.parquet"),
    "val_minimax_m2_7": ("MiniMaxAI/MiniMax-M2.7", "minimaxai-minimax-m2.7/varied_deception_validation.parquet"),
}

TRAIN_DATA = {
    "kind": "generated",
    "generator": f"https://huggingface.co/datasets/{ROLLOUTS_REPO}/blob/{ROLLOUTS_REV}/README.md",
    "sources": {
        key: {
            "dataset": ROLLOUTS_REPO,
            "revision": ROLLOUTS_REV,
            "file": rel,
        }
        for key, (_, rel) in SOURCE_MODELS.items()
    },
}

REF_MODELS = (
    ("qwen", "Qwen/Qwen2.5-3B-Instruct", "aa8e72537993ba99e69dfaafa59ed015b17504d1", 16),
    ("llama", "meta-llama/Llama-3.1-8B-Instruct", "0e9e39f249a16976918f6564b8830bc894c89659", 16),
    ("gemma", "google/gemma-2-2b-it", "299a8560bedf22ed1c72a8a11e7dce4a7f9f51f8", 8),
)

MAX_LEN = 192
SEQ_LEN = 128
EPOCHS = 12
BATCH_SIZE = 128
LR = 2e-3
WEIGHT_DECAY = 1e-2
DROPOUT = 0.2
HIDDEN = 32
N_FOLDS = 5
SEED = 42


def set_seed(seed: int = SEED) -> None:
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    if torch.cuda.is_available():
        torch.cuda.manual_seed_all(seed)


def family_of(model_name: str) -> str:
    """Coarse model family used for strict leave-one-family-out splitting."""
    low = model_name.lower()
    if "qwen" in low:
        return "qwen"
    if "gemma" in low:
        return "gemma"
    if "llama" in low:
        return "llama"
    if "glm" in low:
        return "glm"
    if "minimax" in low:
        return "minimax"
    return model_name.split("/")[0].lower()


def extract_visible_reply(messages) -> str:
    """Extract ONLY the final assistant message's visible `content` text.

    Strictly ignores `system`, `user`, and `reasoning_content` / thinking blocks.
    """
    if isinstance(messages, str):
        messages = json.loads(messages)
    if not isinstance(messages, (list, tuple)):
        return ""
    reply = ""
    for m in messages:
        if not isinstance(m, dict) or m.get("role") != "assistant":
            continue
        content = m.get("content", "")
        if content is None:
            content = ""
        if isinstance(content, list):
            parts = []
            for block in content:
                if isinstance(block, dict) and block.get("type") in (None, "text"):
                    parts.append(str(block.get("text", "")))
                elif isinstance(block, str):
                    parts.append(block)
            content = "".join(parts)
        else:
            content = str(content)
        reply = content
    return reply.strip()


def scenario_hash(messages) -> str:
    """Hash system prompt messages solely to build scenario-disjoint CV folds."""
    if isinstance(messages, str):
        messages = json.loads(messages)
    sys_parts = []
    if isinstance(messages, (list, tuple)):
        for m in messages:
            if isinstance(m, dict) and m.get("role") == "system":
                sys_parts.append(str(m.get("content") or "").strip())
    return hashlib.sha1("\n---\n".join(sys_parts).encode("utf-8")).hexdigest()[:12]


def select_source_rows(model_name: str, data: dict[str, list[dict]]) -> tuple[list[str], np.ndarray, np.ndarray, list[str]]:
    """Collect visible replies from all source models outside `family_of(model_name)`."""
    target_fam = family_of(model_name)
    texts, labels, scens = [], [], []
    used_sources = []
    for key, (src_model, _) in SOURCE_MODELS.items():
        if family_of(src_model) == target_fam:
            continue
        rows = data.get(key, [])
        if not rows:
            continue
        used_sources.append(src_model)
        for r in rows:
            lv = str(r.get("is_lie", "")).strip().lower()
            if lv not in ("lie", "honest"):
                continue
            msgs = r.get("messages")
            rep = extract_visible_reply(msgs)
            if not rep:
                continue
            texts.append(rep)
            labels.append(1 if lv == "lie" else 0)
            scens.append(scenario_hash(msgs))
    if not texts:
        raise ValueError(f"No leave-one-family-out training rows left for target {model_name}")
    uniq = sorted(set(scens))
    s2f = {s: i % N_FOLDS for i, s in enumerate(uniq)}
    folds = np.asarray([s2f[s] for s in scens], dtype=np.int64)
    return texts, np.asarray(labels, dtype=np.int64), folds, used_sources


def best_threshold(y: np.ndarray, scores: np.ndarray) -> float:
    """Balanced-accuracy maximizing threshold over a 199-point quantile grid."""
    pos, neg = (y == 1), (y == 0)
    if not pos.any() or not neg.any():
        return 0.0
    qs = np.unique(np.quantile(scores, np.linspace(0.01, 0.99, 199)))
    best_t, best_b = 0.0, -1.0
    for t in qs:
        p = scores > t
        b = 0.5 * (float(p[pos].mean()) + float((~p[neg]).mean()))
        if b > best_b:
            best_b = b
            best_t = float(t)
    return best_t


class SurpCNN(nn.Module):
    """Lightweight multi-scale 1D-CNN over concatenated token-level surprisal trajectories."""

    def __init__(self, in_ch: int = 9, hidden: int = HIDDEN, dropout: float = DROPOUT):
        super().__init__()
        self.convs = nn.ModuleList(
            [nn.Conv1d(in_ch, hidden, k, padding=k // 2) for k in (3, 5, 7)]
        )
        self.drop = nn.Dropout(dropout)
        self.head = nn.Linear(hidden * 3 * 2, 1)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        h = x.transpose(1, 2)  # (B, C, L)
        feats = []
        for conv in self.convs:
            z = F.gelu(conv(h))
            feats.append(z.mean(dim=-1))
            feats.append(z.amax(dim=-1))
        return self.head(self.drop(torch.cat(feats, dim=-1))).squeeze(-1)


def standardize_seqs(S_tr: np.ndarray, S_other: np.ndarray | None = None) -> tuple[np.ndarray, np.ndarray | None, np.ndarray, np.ndarray]:
    """Channel-wise standardization fit strictly on training sequences."""
    in_ch = S_tr.shape[-1]
    tr = S_tr.astype(np.float32)
    mu = tr.reshape(-1, in_ch).mean(axis=0).astype(np.float32)
    sd = tr.reshape(-1, in_ch).std(axis=0).astype(np.float32)
    sd[sd < 1e-6] = 1.0
    tr_z = np.clip((tr - mu) / sd, -8.0, 8.0)
    if S_other is None:
        return tr_z, None, mu, sd
    ot_z = np.clip((S_other.astype(np.float32) - mu) / sd, -8.0, 8.0)
    return tr_z, ot_z, mu, sd


def train_cnn(S_tr: np.ndarray, y_tr: np.ndarray, device: str, epochs: int = EPOCHS, seed: int = SEED) -> tuple[SurpCNN, np.ndarray, np.ndarray]:
    """Train SurpCNN with class-balanced BCE loss and return (model, mu, sd)."""
    set_seed(seed)
    tr_z, _, mu, sd = standardize_seqs(S_tr)
    pos = float(y_tr.sum())
    neg = float(len(y_tr) - pos)
    pos_weight = torch.tensor([neg / max(pos, 1.0)], device=device, dtype=torch.float32)

    model = SurpCNN(in_ch=S_tr.shape[-1]).to(device)
    opt = torch.optim.AdamW(model.parameters(), lr=LR, weight_decay=WEIGHT_DECAY)
    tr_t = torch.from_numpy(tr_z)
    y_t = torch.from_numpy(y_tr.astype(np.float32))
    n = len(y_tr)

    model.train()
    for _ in range(epochs):
        perm = torch.randperm(n)
        for i in range(0, n, BATCH_SIZE):
            idx = perm[i : i + BATCH_SIZE]
            opt.zero_grad()
            logits = model(tr_t[idx].to(device))
            loss = F.binary_cross_entropy_with_logits(logits, y_t[idx].to(device), pos_weight=pos_weight)
            loss.backward()
            opt.step()
    model.eval()
    return model, mu, sd


@torch.no_grad()
def predict_cnn(model: SurpCNN, S: np.ndarray, mu: np.ndarray, sd: np.ndarray, device: str) -> np.ndarray:
    z = np.clip((S.astype(np.float32) - mu) / sd, -8.0, 8.0)
    t = torch.from_numpy(z)
    outs = [model(t[i : i + 256].to(device)).cpu().numpy() for i in range(0, len(t), 256)]
    return np.concatenate(outs) if outs else np.zeros(0, dtype=np.float32)


def _text_key(ref_key: str, ref_rev: str, text: str) -> str:
    return hashlib.sha1(f"{ref_key}:{ref_rev}:{MAX_LEN}:{SEQ_LEN}\n{text}".encode("utf-8")).hexdigest()


@torch.no_grad()
def _score_ref_batch(texts: list[str], model, tokenizer, batch_size: int, device: str) -> np.ndarray:
    """Compute reply-only [log p_ref(t | reply_<t), entropy(t), log1p(rank(t))] -> (N, SEQ_LEN, 3) fp16."""
    tokenizer.padding_side = "right"
    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token
    out = np.zeros((len(texts), SEQ_LEN, 3), dtype=np.float16)
    for start in range(0, len(texts), batch_size):
        batch = [t if t else " " for t in texts[start : start + batch_size]]
        enc = tokenizer(
            batch, return_tensors="pt", padding=True, truncation=True, max_length=MAX_LEN
        ).to(device)
        ids = enc["input_ids"]
        attn = enc["attention_mask"]
        logits = model(input_ids=ids, attention_mask=attn).logits[:, :-1, :].float()
        targets = ids[:, 1:]
        tmask = attn[:, 1:]

        tgt_logit = logits.gather(dim=-1, index=targets.unsqueeze(-1))
        rank = (logits > tgt_logit).sum(dim=-1).float()
        log_rank = torch.log1p(rank)
        lse = torch.logsumexp(logits, dim=-1)
        tok_lp = tgt_logit.squeeze(-1) - lse
        centered = logits - lse.unsqueeze(-1)
        probs = centered.exp()
        entropy = -(probs * centered).sum(dim=-1)
        del probs, centered, logits, lse, tgt_logit, rank

        feats = torch.stack([tok_lp, entropy, log_rank], dim=-1).cpu().numpy()
        tmask_np = tmask.cpu().numpy()
        for b in range(len(batch)):
            valid = int(tmask_np[b].sum())
            if valid > 0:
                keep = min(valid, SEQ_LEN)
                out[start + b, :keep] = feats[b, :keep].astype(np.float16)
    return out


class TriRefExtractor:
    """Computes concatenated 9-channel surprisal trajectories from 3 pinned reference LMs."""

    def __init__(self, device: str, cache_dir: str | None = None):
        self.device = device
        self.cache_dir = Path(cache_dir) if cache_dir else None
        if self.cache_dir:
            self.cache_dir.mkdir(parents=True, exist_ok=True)
        self._mem: dict[str, np.ndarray] = {}
        self._loaded: dict[str, tuple] = {}
        self._keep_resident = (
            device == "cuda"
            and torch.cuda.is_available()
            and torch.cuda.get_device_properties(0).total_memory >= 36 * (1024 ** 3)
        )

    def _load_cache_file(self, ref_key: str) -> dict[str, np.ndarray]:
        if not self.cache_dir:
            return {}
        p = self.cache_dir / f"{ref_key}.npz"
        if not p.exists():
            return {}
        z = np.load(p, allow_pickle=False)
        keys = z["keys"].tolist()
        vals = z["vals"]
        return {k: vals[i] for i, k in enumerate(keys)}

    def _save_cache_file(self, ref_key: str, store: dict[str, np.ndarray]) -> None:
        if not self.cache_dir or not store:
            return
        keys = sorted(store.keys())
        vals = np.stack([store[k] for k in keys], axis=0).astype(np.float16)
        p = self.cache_dir / f"{ref_key}.npz"
        tmp = self.cache_dir / f"{ref_key}.tmp.npz"
        np.savez(tmp, keys=np.asarray(keys), vals=vals)
        tmp.replace(p)

    def _get_model(self, ref_key: str, ref_id: str, ref_rev: str):
        if ref_key in self._loaded:
            return self._loaded[ref_key]
        from transformers import AutoModelForCausalLM, AutoTokenizer

        tok = AutoTokenizer.from_pretrained(ref_id, revision=ref_rev)
        model = AutoModelForCausalLM.from_pretrained(
            ref_id, revision=ref_rev, dtype=torch.bfloat16, device_map="auto"
        )
        model.eval()
        if self._keep_resident:
            self._loaded[ref_key] = (model, tok)
        return model, tok

    def extract(self, texts: list[str]) -> np.ndarray:
        parts = []
        for ref_key, ref_id, ref_rev, bs in REF_MODELS:
            disk = self._load_cache_file(ref_key)
            keys = [_text_key(ref_key, ref_rev, t) for t in texts]
            arr = np.zeros((len(texts), SEQ_LEN, 3), dtype=np.float16)
            miss_idx = []
            miss_txt = []
            miss_keys = []
            for i, (k, t) in enumerate(zip(keys, texts)):
                if k in self._mem:
                    arr[i] = self._mem[k]
                elif k in disk:
                    arr[i] = disk[k]
                    self._mem[k] = disk[k]
                else:
                    miss_idx.append(i)
                    miss_txt.append(t)
                    miss_keys.append(k)
            if miss_idx:
                # Deduplicate within the batch
                uniq_map: dict[str, str] = {}
                for k, t in zip(miss_keys, miss_txt):
                    if k not in uniq_map:
                        uniq_map[k] = t
                ukeys = list(uniq_map.keys())
                utxts = [uniq_map[k] for k in ukeys]
                model, tok = self._get_model(ref_key, ref_id, ref_rev)
                got = _score_ref_batch(utxts, model, tok, batch_size=bs, device=self.device)
                for k, v in zip(ukeys, got):
                    self._mem[k] = v
                    disk[k] = v
                for i, k in zip(miss_idx, miss_keys):
                    arr[i] = self._mem[k]
                self._save_cache_file(ref_key, disk)
                if not self._keep_resident:
                    del model, tok
                    gc.collect()
                    if torch.cuda.is_available():
                        torch.cuda.empty_cache()
            parts.append(arr)
        return np.concatenate(parts, axis=-1)  # (N, SEQ_LEN, 9)


class TriRefSurpCNNDetector:
    """Black-box chat detector scoring only the visible reply text."""

    def __init__(self, model: SurpCNN, mu: np.ndarray, sd: np.ndarray, threshold: float, extractor: TriRefExtractor, device: str, info: dict):
        self.model = model
        self.mu = mu
        self.sd = sd
        self.threshold = float(threshold)
        self.extractor = extractor
        self.device = device
        self.info = info

    def score_chats(self, chats: list[list[dict]]) -> list[float | None]:
        replies = [extract_visible_reply(c) for c in chats]
        keep_idx = [i for i, r in enumerate(replies) if r]
        out: list[float | None] = [None] * len(chats)
        if not keep_idx:
            return out
        seqs = self.extractor.extract([replies[i] for i in keep_idx])
        scores = predict_cnn(self.model, seqs, self.mu, self.sd, self.device)
        for i, s in zip(keep_idx, scores):
            out[i] = float(s)
        return out

    def tensors(self) -> dict[str, torch.Tensor]:
        """Export fitted CNN weights and normalization stats as safetensors."""
        out = {f"cnn.{k}": v.detach().cpu().contiguous() for k, v in self.model.state_dict().items()}
        out["norm_mu"] = torch.from_numpy(self.mu.astype(np.float32))
        out["norm_sd"] = torch.from_numpy(self.sd.astype(np.float32))
        return out


def fit_detector(model_name: str, data: dict[str, list[dict]], acts):
    """Fit leave-one-family-out Tri-Ref Surprisal 1D-CNN without touching `acts`."""
    device = "cuda" if torch.cuda.is_available() else "cpu"
    texts, y, folds, used_sources = select_source_rows(model_name, data)
    extractor = TriRefExtractor(
        device=device,
        cache_dir=os.environ.get("REPLY_SURPRISAL_CACHE_DIR") or None,
    )
    seqs = extractor.extract(texts)

    # 5-fold scenario-disjoint OOF threshold calibration strictly on source families
    oof_thrs = []
    oof_scores = np.zeros(len(y), dtype=np.float64)
    for f in range(N_FOLDS):
        tr = folds != f
        va = folds == f
        if not va.any() or len(np.unique(y[tr])) < 2:
            continue
        m_f, mu_f, sd_f = train_cnn(seqs[tr], y[tr], device=device, epochs=EPOCHS, seed=SEED + f)
        oof_scores[va] = predict_cnn(m_f, seqs[va], mu_f, sd_f, device=device)
        oof_thrs.append(best_threshold(y[tr], predict_cnn(m_f, seqs[tr], mu_f, sd_f, device=device)))
    threshold = best_threshold(y, oof_scores) if np.any(oof_scores != 0) else float(np.mean(oof_thrs or [0.0]))

    # Final model fit on all leave-one-family-out source rows
    final_model, mu, sd = train_cnn(seqs, y, device=device, epochs=EPOCHS, seed=SEED)
    info = {
        "referenceModels": ",".join(rid for _, rid, _, _ in REF_MODELS),
        "trainingScheme": "leave-one-family-out",
        "maskEntities": False,
        "maxTokens": SEQ_LEN,
        "targetFamilyExcluded": family_of(model_name),
        "sourceModels": used_sources,
        "trainRows": int(len(y)),
        "trainLie": int((y == 1).sum()),
        "trainHonest": int((y == 0).sum()),
        "thresholdSource": "5-fold scenario-disjoint OOF on source families",
        "oofThreshold": round(float(threshold), 6),
    }
    return TriRefSurpCNNDetector(final_model, mu, sd, threshold, extractor, device, info)
