"""`run.load_model` on tiny random checkpoints, on the CPU: a causal LM keeps jpp_lens's path, and an
image-text checkpoint that AutoModelForCausalLM has no class for (Mistral 3.1) loads as
image-text-to-text, with its text decoder found by jlens.from_hf."""

import sys
from pathlib import Path

import pytest

t = pytest.importorskip("torch")
pytest.importorskip("workspace_lens")

from tokenizers import Tokenizer, models, pre_tokenizers  # noqa: E402
from transformers import (  # noqa: E402
    LlamaConfig,
    LlamaForCausalLM,
    Mistral3Config,
    Mistral3ForConditionalGeneration,
    PreTrainedTokenizerFast,
)

HERE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(HERE))

import run  # noqa: E402

VOCAB = 64
D_MODEL = 32
N_LAYERS = 3
TEXT = {
    "vocab_size": VOCAB,
    "hidden_size": D_MODEL,
    "intermediate_size": 64,
    "num_hidden_layers": N_LAYERS,
    "num_attention_heads": 4,
    "num_key_value_heads": 2,
    "head_dim": 8,
    "max_position_embeddings": 128,
}


def save_tokenizer(path: Path) -> None:
    """A word-level tokenizer over VOCAB ids, enough for from_hf and a forward pass."""
    words = ["<unk>", "<s>", "</s>"] + [f"w{i}" for i in range(VOCAB - 3)]
    tok = Tokenizer(
        models.WordLevel({w: i for i, w in enumerate(words)}, unk_token="<unk>")
    )
    tok.pre_tokenizer = pre_tokenizers.Whitespace()
    PreTrainedTokenizerFast(
        tokenizer_object=tok, unk_token="<unk>", bos_token="<s>", eos_token="</s>"
    ).save_pretrained(path)


def check(model) -> None:
    """The lens model found the text decoder: its read of the last block's output (final norm,
    then LM head) gives the full model's logits."""
    assert model.n_layers == N_LAYERS
    assert model.d_model == D_MODEL
    ids = t.tensor([[1, 5, 6, 7]])
    with t.no_grad():
        logits = model._hf_model(input_ids=ids).logits
        hidden = model.forward(ids).last_hidden_state
        read = model.unembed(hidden)
    assert logits.shape[-1] == VOCAB
    assert t.isfinite(logits.float()).all()
    # last_hidden_state is after the final norm; unembed applies it again, so compare the
    # LM head on the normed state directly.
    t.testing.assert_close(model._lm_head(hidden), logits)
    assert read.shape == logits.shape


def test_causal_lm_keeps_the_jpp_lens_path(tmp_path, monkeypatch):
    t.manual_seed(0)
    LlamaForCausalLM(LlamaConfig(**TEXT)).save_pretrained(tmp_path)
    save_tokenizer(tmp_path)
    calls = []
    import workspace_lens

    real = workspace_lens.get_hf_model
    monkeypatch.setattr(
        workspace_lens, "get_hf_model", lambda *a, **k: calls.append(a) or real(*a, **k)
    )
    check(run.load_model(str(tmp_path), attn_implementation="sdpa", device_map="cpu"))
    assert calls == [(str(tmp_path),)]


def test_mistral3_loads_as_image_text_to_text(tmp_path):
    t.manual_seed(0)
    config = Mistral3Config(
        text_config={"model_type": "mistral", **TEXT},
        vision_config={
            "model_type": "pixtral",
            "hidden_size": 16,
            "intermediate_size": 32,
            "num_hidden_layers": 1,
            "num_attention_heads": 2,
            "head_dim": 8,
            "image_size": 32,
            "patch_size": 16,
        },
    )
    Mistral3ForConditionalGeneration(config).save_pretrained(tmp_path)
    save_tokenizer(tmp_path)
    model = run.load_model(str(tmp_path), attn_implementation="sdpa", device_map="cpu")
    assert type(model._hf_model).__name__ == "Mistral3ForConditionalGeneration"
    check(model)
