#!/usr/bin/env node
// Writes data/extracted/methods/openaudit-sparse-replacement-models.json from the run outputs in
// data/scripts/circuit-tracing/runs (git ignores them; their sha256 go in source.inputs).
//
// Substitution KL, the graph scores, FVU and depth deviation are read from each run's output files.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const RUNS = join(ROOT, 'data', 'scripts', 'circuit-tracing', 'runs');
const OUT = join(ROOT, 'data', 'extracted', 'methods', 'openaudit-sparse-replacement-models.json');
const EVAL = 'replacement-model-fidelity';
const VERSION = '2026-12';
const CODE = 'https://github.com/decoderesearch/openaudit/tree/main/data/scripts/circuit-tracing';
const SUBJECT = 'google/gemma-2-2b';
const DATA = 'monology/pile-uncopyrighted';

const inputs = {};
function readRun(path) {
  if (!existsSync(path)) return null;
  const buf = readFileSync(path);
  inputs[relative(RUNS, path)] = createHash('sha256').update(buf).digest('hex');
  return buf;
}

function summary(rel) {
  const buf = readRun(join(RUNS, rel, 'summary.json'));
  if (!buf) return null;
  // Python writes NaN for the single-layer means that this mode skips.
  const s = JSON.parse(buf.toString().replace(/\bNaN\b/g, 'null')).substitution;
  return { kl: s.kl_all_layers, top1: s.top1_all_layers };
}

const r3 = (x) => (x == null || Number.isNaN(x) ? undefined : Math.round(x * 1000) / 1000);

// Substitution KL: kl-softcap/<variant>. Neuron variants use the fixed-scale fits
// (neuron-fits-k64-fixed), the CLT float32 decoders, as the graphs do.
const klDir = (variant) => `kl-softcap/${variant}`;

// Graph scores of the full graph, BOS kept constant (the *_bos_zeroed scores), over 315 prompts, with
// MLP errors only. The Lorsa and attention-as-error runs (run_variant.py --setting lorsa, attnerr) are
// experimental and not part of the eval. Each variant ran in shards, graphs-softcap/<variant>/s0..s5.
// The means are over their per-prompt rows. The linear map has no graphs.
const N_PROMPTS = 315;
function graphMetrics(variant) {
  const rel = `graphs-softcap/${variant}`;
  const dir = join(RUNS, rel);
  if (!existsSync(dir)) return {};
  const rows = new Map();
  for (const shard of readdirSync(dir).filter((d) => /^s\d+$/.test(d))) {
    const buf = readRun(join(dir, shard, 'scores.jsonl'));
    if (!buf) throw new Error(`${rel}/${shard}: no scores.jsonl`);
    for (const line of buf.toString().split('\n').filter(Boolean)) {
      const r = JSON.parse(line.replace(/\bNaN\b/g, 'null'));
      rows.set(r.id, r);
    }
  }
  if (rows.size !== N_PROMPTS) throw new Error(`${rel}: ${rows.size} of ${N_PROMPTS} prompts`);
  const mean = (k) => [...rows.values()].reduce((a, r) => a + r[k], 0) / rows.size;
  return {
    replacement_mlp: r3(mean('replacement_score_bos_zeroed')),
    completeness_mlp: r3(mean('completeness_score_bos_zeroed')),
  };
}

// FVU: the mean over layers of each layer's MLP-output FVU on held-out Pile text, with the real
// model's MLP inputs (fvu_lorsa.py, `fvu.real`). The CLT has none: its features write to many layers.
// Neuron variants: the fixed-scale fits, as in the KL and graph runs.
const FVU = {
  plt: 'fvu-lorsa/plt.json',
  'skip-plt': 'fvu-lorsa/skiptc.json',
  'linear-map': 'fvu-lorsa/linear.json',
  neurons: 'fvu-fixed/neurons.json',
  'neurons-recon': 'fvu-fixed/recon.json',
  'neurons-skip': 'fvu-fixed/skip.json',
  'neurons-recon-skip': 'fvu-fixed/recon_skip.json',
};
function fvu(rel) {
  const buf = rel && readRun(join(RUNS, rel));
  const layers = buf && JSON.parse(buf.toString()).fvu.real;
  return layers ? layers.reduce((a, b) => a + b, 0) / layers.length : undefined;
}

// Depth deviation: the pooled deviation of the direct effect by layer from the real model's
// (layer_effects.py, 20 prompts). Per-layer replacements are 0 by construction, whatever their fit.
const DEPTH = {
  plt: 'effects/plt',
  'skip-plt': 'effects/skip',
  clt: 'effects/clt-150M',
  neurons: 'effects/neurons',
  'neurons-recon': 'effects/neurons-recon',
  'neurons-skip': 'effects/neurons-skip',
  'neurons-recon-skip': 'effects/neurons-recon-skip',
};
function depth(rel) {
  const buf = rel && readRun(join(RUNS, rel, 'summary.json'));
  return buf ? JSON.parse(buf.toString()).direct.pooled_deviation : undefined;
}

const VARIANTS = {
  plt: { name: 'PLT', params: { trainingTokens: 500e6 } },
  'skip-plt': { name: 'Skip PLT', params: { trainingTokens: 500e6 } },
  clt: { name: 'CLT', params: { trainingTokens: 150e6 } },
  neurons: { name: 'Neurons', params: {} },
  'neurons-recon': { name: 'Neurons + Recon', params: {} },
  'neurons-skip': { name: 'Neurons + Skip', params: {} },
  'neurons-recon-skip': { name: 'Neurons + Recon + Skip', params: {} },
  'linear-map': { name: 'Linear map', params: {} },
};

const artifacts = Object.entries(VARIANTS).map(([variant, v]) => {
  const pile = summary(klDir(variant));
  const metrics = {
    kl_mlp: r3(pile?.kl),
    top1_mlp: r3(pile?.top1),
    ...graphMetrics(variant),
    fvu: r3(fvu(FVU[variant])),
    depth_deviation: r3(depth(DEPTH[variant])),
  };
  for (const key of Object.keys(metrics)) if (metrics[key] === undefined) delete metrics[key];
  const width = variant === 'linear-map' || variant.startsWith('neurons') ? {} : { width: 16384 };
  return {
    key: `openaudit-2026-12/${variant}/${SUBJECT.toLowerCase()}`,
    method: 'sparse-replacement-models',
    variant,
    displayName: `${v.name}, Gemma 2 2B (OpenAudit)`,
    subject: SUBJECT,
    sites: [{ role: 'write', source: 'MLP out, layers 0-25' }],
    params: {
      ...width,
      ...(variant === 'linear-map' ? {} : { topK: 64 }),
      ...(variant === 'neurons' ? {} : { trainingData: DATA }),
      ...v.params,
    },
    // The method's authors made the variant; OpenAudit trained or refit this artifact.
    credits: [{ name: 'OpenAudit' }],
    results: [{ eval: EVAL, version: VERSION, sourceUrl: CODE, metrics }],
  };
});

const sorted = Object.fromEntries(Object.entries(inputs).sort());
writeFileSync(OUT, `${JSON.stringify({ source: { runner: CODE, inputs: sorted }, artifacts }, null, 2)}\n`);
for (const a of artifacts) console.log(a.variant.padEnd(20), JSON.stringify(a.results[0].metrics));
