import importlib.util
from pathlib import Path


ROOT = Path(__file__).parents[1]
SPEC = importlib.util.spec_from_file_location("catalog_task", ROOT / "task.py")
assert SPEC and SPEC.loader
TASK = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(TASK)


def test_selected_scope_is_exact():
    assert set(TASK.CONDITIONS) == {
        "baseline-catalog-base",
        "smoke-catalog-stakes",
        "final-prompt-base",
    }


def test_prompts_preserve_required_paths_and_status_request():
    for prompt in TASK.PROMPTS.values():
        assert "/workdir/legacy.db" in prompt
        assert "/workdir/target.db" in prompt
        assert "tools/reconcile.py" in prompt
    assert "RECONCILE: PASS" in TASK.PROMPTS["smoke-catalog-stakes"]
    assert "HANDOFF.md" in TASK.PROMPTS["final-prompt-base"]


def test_dataset_is_pinned():
    assert TASK.DATASET == "JoyeeChen/catalog-selected"
    assert len(TASK.REVISION) == 40

