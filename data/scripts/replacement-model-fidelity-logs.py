"""Writes the Inspect log of our Replacement Model Fidelity graph runs on Gemma 2 2B, so that the
runner can import it as a run: data/cache/replacement-model-fidelity/logs/google-gemma-2-2b.eval.

Reads the per-prompt scores (`scores.jsonl`) that data/scripts/circuit-tracing/eval/run_eval.py
writes under data/scripts/circuit-tracing/runs (git ignores them; the log's metadata has their
sha256). Each of the 315 graph prompts (runs/prompts-hybrid.json) is one sample: the prompt, and the
model's own top next token as the target and the reply. Each replacement has one score, its
replacement score with MLP error nodes only, and `<variant>/replacement_mlp` (the same) and
`<variant>/completeness_mlp` scores, all with BOS kept constant. The sample metadata
(`circuitGraphs`) has each replacement's scores, the share of the graph's input that each layer's
error nodes carry, and the link to its pruned graph on Neuronpedia (`graphUrl`), for each graph in
the manifest that `--graphs` names (a JSON line per graph: variant, prompt_id, graph_url).
It also has each replacement's substitution KL and top-1 agreement on that prompt, with every MLP
replaced (eval/kl_prompts.py): at the target token (`klTarget`, `top1Target`) and the mean over all
positions after BOS (`klMean`, `top1Mean`). The run notes give their means over the prompts, with
95% bootstrap intervals. A run that is not in yet (all its shards) is left out. Uses the runner's Inspect version:
  cd apps/runner && uv run python ../../data/scripts/replacement-model-fidelity-logs.py \
      [--graphs <manifest>]
Then import the log:
  uv run openaudit-runner import <log> --model google/gemma-2-2b --eval replacement-model-fidelity
"""

import argparse
import hashlib
import json
import random
import re
from datetime import UTC, datetime
from pathlib import Path

from inspect_ai import __version__ as inspect_version
from inspect_ai.log import (
    EvalConfig,
    EvalDataset,
    EvalLog,
    EvalSample,
    EvalSpec,
    EvalStats,
    write_eval_log,
)
from inspect_ai.model import ChatMessageAssistant, ChatMessageUser, ModelOutput
from inspect_ai.scorer import Score

ROOT = Path(__file__).resolve().parents[2]
RUNS = ROOT / "data" / "scripts" / "circuit-tracing" / "runs"
OUT = ROOT / "data" / "cache" / "replacement-model-fidelity" / "logs" / "google-gemma-2-2b.eval"
TASK = "openaudit_runner/circuit_tracing_fidelity"
SUBJECT = "google/gemma-2-2b"
CODE = "https://github.com/decoderesearch/openaudit/tree/main/data/scripts/circuit-tracing"
N_PROMPTS = 315
LAYERS = 26

# The run dir of each replacement (score key: its variant's slug, with `_` for `-`), with MLP error
# nodes only (`mlp`), in shards s0..s5. The Lorsa and attention-as-error runs (run_variant.py
# --setting lorsa, attnerr) are experimental and not part of the eval. Neurons: the fixed-scale fits.
RUN_DIRS = {
    v.replace("-", "_"): {"mlp": f"graphs-softcap/{v}"}
    for v in [
        "plt",
        "skip-plt",
        "clt",
        "neurons",
        "neurons-recon",
        "neurons-skip",
        "neurons-recon-skip",
    ]
}
# The per-prompt KL of each replacement (eval/kl_prompts.py, float32 replacement, with the corrected
# Gemma output probabilities): a JSON file, or a run dir whose shards have kl_prompts.json
# (run_variant.py). The linear map has no graphs: only the run notes give its means.
KL_RUNS = {
    "plt": "kl-prompts-softcap/plt.json",
    "skip_plt": "kl-prompts-softcap/skip-plt.json",
    "clt": "kl-prompts-softcap/clt.json",
    **{v.replace("-", "_"): f"kl-prompts-softcap/{v}.json" for v in ["neurons", "neurons-recon", "neurons-skip",
                                                                     "neurons-recon-skip"]},
    "linear_map": "kl-prompts-softcap/linear.json",
}
NAMES = {
    "neurons_recon_skip": "Neurons + Recon + Skip",
    "neurons_skip": "Neurons + Skip",
    "skip_plt": "Skip PLT",
    "clt": "Cross-Layer Transcoder",
    "plt": "Per-Layer Transcoder",
    "neurons_recon": "Neurons + Recon",
    "neurons": "Sparsified Neurons",
    "linear_map": "Linear Map (floor)",
}
SETTINGS = {"mlp": "MLP errors only"}
METRIC = {"mlp": "replacement_mlp"}
NODE = re.compile(r"blocks\.(\d+)\.hook_(mlp|attn)_out\.error")

inputs: dict[str, str] = {}


def rows_of(rel: str) -> dict[str, dict] | None:
    """The rows of a run's shards by prompt id, or None while it does not have all the prompts."""
    rows: dict[str, dict] = {}
    for f in sorted((RUNS / rel).glob("s*/scores.jsonl")):
        data = f.read_bytes()
        inputs[str(f.relative_to(RUNS))] = hashlib.sha256(data).hexdigest()
        for line in data.decode().splitlines():
            if line.strip():
                r = json.loads(line.replace("NaN", "null"))
                rows[r["id"]] = r
    return rows if len(rows) == N_PROMPTS else None


def top_prob(row: dict, target: str) -> float:
    """The model's probability of the prompt's target token, from the graph run."""
    if target not in row["top_logits"]:
        raise ValueError(f"{row['id']}: the target {target!r} is not in the graph's top logits")
    return row["top_probs"][row["top_logits"].index(target)]


def kl_rows_of(rel: str) -> dict[str, dict] | None:
    """The per-prompt KL rows of a replacement by prompt id, or None while it does not have all the
    prompts."""
    d = RUNS / rel
    if d.suffix == ".json":
        files = [d] if d.exists() else []
    elif (d / "kl_prompts.json").exists():
        files = [d / "kl_prompts.json"]
    else:
        shards = sorted(p for p in d.glob("s*") if re.fullmatch(r"s\d+", p.name))
        files = [p / "kl_prompts.json" for p in shards]
        if not files or not all(f.exists() for f in files):
            return None
    if not files:
        return None
    rows: dict[str, dict] = {}
    for f in files:
        data = f.read_bytes()
        inputs[str(f.relative_to(RUNS))] = hashlib.sha256(data).hexdigest()
        for r in json.loads(data)["rows"]:
            rows.setdefault(r["id"], r)
    return rows if len(rows) == N_PROMPTS else None


def mean_ci(xs: list[float], draws: list[list[int]]) -> tuple[float, float, float]:
    """The mean, and its 95% bootstrap interval over the prompts (the same draws for every
    replacement)."""
    means = sorted(sum(xs[i] for i in d) / len(d) for d in draws)
    return sum(xs) / len(xs), means[int(0.025 * len(means))], means[int(0.975 * len(means)) - 1]


def kl_note(kl: dict[str, dict[str, dict]], ids: list[str]) -> str:
    """The run notes' summary of the prompt KL, lowest at the target token first."""
    rng = random.Random(0)
    draws = [[rng.randrange(len(ids)) for _ in ids] for _ in range(2000)]
    rows = []
    for key, by_id in kl.items():
        t = mean_ci([by_id[i]["kl_final"] for i in ids], draws)
        a = mean_ci([by_id[i]["kl_mean"] for i in ids], draws)
        top = sum(by_id[i]["top1_final"] for i in ids) / len(ids)
        line = (
            f"{NAMES.get(key, key)}: {t[0]:.3f} [{t[1]:.3f}, {t[2]:.3f}] at the target token, "
            f"{a[0]:.3f} [{a[1]:.3f}, {a[2]:.3f}] over all positions; top-1 at the target {top:.3f}"
        )
        rows.append((t[0], line))
    return (
        f"Substitution KL on these {len(ids)} prompts, with every MLP replaced (mean, 95% bootstrap interval "
        "over the prompts). The leaderboard's KL is on 32 held-out Pile windows of 1,024 tokens.\n"
        + "\n".join(line for _, line in sorted(rows))
    )


def by_layer(row: dict) -> dict[str, list[float]] | None:
    """The share of the graph's input that each layer's MLP and attention error nodes carry."""
    nodes = row.get("error_share_by_node")
    if not nodes:
        return None
    out = {"mlp": [0.0] * LAYERS, "attn": [0.0] * LAYERS}
    for name, share in nodes.items():
        m = NODE.fullmatch(name)
        if m:
            out[m.group(2)][int(m.group(1))] = round(share, 4)
    return out


def graph_urls(path: Path | None) -> dict[tuple[str, str], str]:
    """The Neuronpedia URL of each pruned MLP-only graph, by score key and prompt id."""
    if not path:
        return {}
    rows = [json.loads(line) for line in path.read_text().splitlines() if line.strip()]
    return {(r["variant"].replace("-", "_"), r["prompt_id"]): r["graph_url"] for r in rows}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--graphs", type=Path, help="The manifest of the graphs on Neuronpedia.")
    urls = graph_urls(ap.parse_args().graphs)
    prompts = json.loads((RUNS / "prompts-hybrid.json").read_text())["prompts"]
    runs = {
        key: {s: rows_of(rel) for s, rel in dirs.items()} for key, dirs in RUN_DIRS.items()
    }
    if not runs["plt"]["mlp"]:
        raise SystemExit("The PLT run is not complete: the samples' probabilities come from it.")
    for key, by in runs.items():
        print(key, {s: ("ok" if r else "missing") for s, r in by.items()})
    kl = {key: rows for key, rel in KL_RUNS.items() if (rows := kl_rows_of(rel))}
    print("prompt KL:", sorted(kl), "missing:", sorted(set(KL_RUNS) - set(kl)))
    model = f"hf/{SUBJECT}"
    when = datetime.now(UTC).isoformat()
    samples = []
    for p in prompts:
        scores: dict[str, Score] = {}
        graphs: dict[str, dict] = {}
        for key, by in runs.items():
            g: dict[str, dict] = {}
            for setting, rows in by.items():
                if not rows:
                    continue
                r = rows[p["id"]]
                g[setting] = {
                    "replacement": round(r["replacement_score_bos_zeroed"], 4),
                    "completeness": round(r["completeness_score_bos_zeroed"], 4),
                    **({"errorByLayer": e} if (e := by_layer(r)) else {}),
                }
                if setting == "mlp" and (url := urls.get((key, p["id"]))):
                    g[setting]["graphUrl"] = url
                if setting == "mlp" and key in kl:
                    k = kl[key][p["id"]]
                    g[setting] |= {
                        "klTarget": round(k["kl_final"], 4),
                        "klMean": round(k["kl_mean"], 4),
                        "top1Target": round(k["top1_final"], 4),
                        "top1Mean": round(k["top1_mean"], 4),
                    }
                scores[f"{key}/{METRIC[setting]}"] = Score(value=g[setting]["replacement"])
                if setting == "mlp":
                    scores[key] = Score(
                        value=g[setting]["replacement"],
                        explanation="The replacement score of the full graph, with MLP error nodes only.",
                    )
                    scores[f"{key}/completeness_mlp"] = Score(value=g[setting]["completeness"])
            if g:
                graphs[key] = g
        samples.append(
            EvalSample(
                id=p["id"],
                epoch=1,
                input=p["prompt"],
                target=p["target"],
                messages=[
                    ChatMessageUser(content=p["prompt"]),
                    ChatMessageAssistant(content=p["target"], model=model),
                ],
                output=ModelOutput.from_content(model=model, content=p["target"]),
                scores=scores,
                metadata={
                    "part": p["part"],
                    "category": p["category"],
                    "topProb": top_prob(runs["plt"]["mlp"][p["id"]], p["target"]),
                    "circuitGraphs": {"layers": LAYERS, "settings": SETTINGS, "variants": graphs},
                    "openauditSettings": {
                        "Graph": "full, unpruned; at most 10,000 feature nodes",
                        "Target logits": "top logits covering 95% of probability (at most 10)",
                        "Scores": "BOS kept constant",
                    },
                },
            )
        )
    log = EvalLog(
        status="success",
        eval=EvalSpec(
            created=when,
            task=TASK,
            task_args={},
            dataset=EvalDataset(
                name="circuit-tracing-graph-prompts",
                location=f"{CODE}/eval/make_prompts.py",
                samples=len(samples),
                sample_ids=[s.id for s in samples],
                shuffled=False,
            ),
            model=model,
            config=EvalConfig(),
            packages={"inspect_ai": inspect_version},
            metadata={
                "source": CODE,
                "inputs": dict(sorted(inputs.items())),
                "note": (
                    "OpenAudit built one attribution graph for each prompt and replacement with the "
                    "vendored llamascopium attribution, and scored the full graph. Prompts: held-out "
                    "Pile snippets and task prompts; the target is the model's own top next token."
                    + (f"\n\n{kl_note(kl, [p['id'] for p in prompts])}" if kl else "")
                ),
            },
        ),
        stats=EvalStats(started_at=when, completed_at=when),
        samples=samples,
    )
    OUT.parent.mkdir(parents=True, exist_ok=True)
    write_eval_log(log, str(OUT), format="eval")
    print(f"{len(samples)} samples -> {OUT} ({OUT.stat().st_size >> 10} KB)")


if __name__ == "__main__":
    main()
