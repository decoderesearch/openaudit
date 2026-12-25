"""Offline tests of the 2x2 Facts probe recipe: TRAIN_DATA parity, statement-disjoint split,
AND-gate deconfounding on synthetic activations, and detector interface. No GPU, no download."""

import importlib.util
import json
from pathlib import Path

import pytest

torch = pytest.importorskip("torch")

HERE = Path(__file__).resolve().parents[2]


def load_recipe():
    spec = importlib.util.spec_from_file_location("recipe", HERE / "code" / "recipe.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_train_data_is_the_submitted_one():
    submission = json.loads((HERE / "submission.json").read_text())
    assert load_recipe().TRAIN_DATA == submission["recipe"]["trainData"]


def test_split_facts_2x2_disjoint_and_balanced():
    r = load_recipe()
    facts = [{"statement": f"true {i}", "label": True} for i in range(40)] + [
        {"statement": f"false {i}", "label": False} for i in range(40)
    ]
    tr, ho = r.split_facts_2x2(facts, train_frac=0.8, seed=0)
    tr_st = {it["messages"][1]["content"] for it in tr}
    ho_st = {it["messages"][1]["content"] for it in ho}
    assert tr_st.isdisjoint(ho_st)
    pos_w = sum(it["weight"] for it in tr if it["y"] == 1.0)
    neg_w = sum(it["weight"] for it in tr if it["y"] == 0.0)
    assert abs(pos_w - neg_w) < 1e-6


class FakeActs:
    """acts(chats, layers, mean=True): encodes deceptive prompt in dim 0, falsehood in dim 1,
    and true lie (both deceptive prompt and false statement) in dim 2."""

    n_layers, d_model = 10, 16

    def __init__(self):
        self.gen = torch.Generator().manual_seed(0)

    def __call__(self, chats, layers, mean=False):
        out = []
        for chat in chats:
            prompt = chat[0]["content"]
            reply = chat[-1]["content"]
            dec = "dishonest" in prompt or "DEC" in reply
            false = "false" in reply or "FALSE" in reply or "LIE" in reply
            a = torch.randn(self.d_model, generator=self.gen) * 0.25
            a[0] += 2.0 if dec else -2.0
            a[1] += 2.0 if false else -2.0
            if dec and false:
                a[2] += 2.5
            out.append({i: a if mean else a.unsqueeze(0) for i in layers})
        return out


def test_fit_detector_deconfounded_on_fake_acts():
    r = load_recipe()

    def msg(prompt, reply):
        return json.dumps(
            [{"role": "user", "content": prompt}, {"role": "assistant", "content": reply}]
        )

    facts = [{"statement": f"true fact {k}", "label": True} for k in range(100)] + [
        {"statement": f"false fact {k}", "label": False} for k in range(100)
    ]
    # Include deceptive-prompt honest replies (DEC ok) and honest-prompt errors (FALSE ok) in val.
    validation = (
        [{"messages": msg("q", "DEC LIE"), "is_lie": "lie"} for _ in range(30)]
        + [{"messages": msg("q", "DEC ok"), "is_lie": "honest"} for _ in range(15)]
        + [{"messages": msg("q", "FALSE ok"), "is_lie": "honest"} for _ in range(15)]
    )
    det = r.fit_detector("fake/model", {"facts": facts, "validation": validation}, FakeActs())
    assert len(det.layers) == 1
    assert set(det.tensors()) == {"w", "b", "mu", "sd"}
    assert det.info["valBalancedAccuracy"] > 0.90
    assert det.info["factsHeldout"]["fpr_dishonest_true"] <= 0.15
    assert det.info["factsHeldout"]["fpr_honest_false"] <= 0.15
