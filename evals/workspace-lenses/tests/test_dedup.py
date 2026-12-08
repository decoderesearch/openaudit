import sys
from pathlib import Path

import pytest

t = pytest.importorskip("torch")

REPO = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(REPO / "data" / "scripts" / "workspace-lenses"))

from dedup import Forms, canon  # noqa: E402

INF = float("-inf")


def test_canon_lowercases_and_strips_leading_non_letters():
    assert canon(" Music") == "music"
    assert canon("/music") == "music"
    assert canon("-night") == "night"
    assert canon("¿Qué") == "qué"
    assert canon("  42") == "42"
    assert canon("音樂") == "音樂"
    # Only the leading characters go.
    assert canon("music!") == "music!"
    assert canon(" \n") == ""
    assert canon("...") == ""


# Ids:      0        1        2         3       4        5      6      7     8
VOCAB = [" music", "Music", "/music", " song", "Song", "usic", "...", " \n", "dog"]


def test_forms_group_tokens_and_keep_empty_forms_apart():
    f = Forms(VOCAB)
    ids = f.form_id.tolist()
    assert ids[0] == ids[1] == ids[2]
    assert ids[3] == ids[4]
    assert len({ids[0], ids[3], ids[5], ids[6], ids[7], ids[8]}) == 6


def test_dedup_rank_counts_each_other_form_once():
    f = Forms(VOCAB)
    #               music        song        usic  ...  \n   dog
    logits = t.tensor([1.0, 9.0, 0.5, 8.0, 7.0, 6.0, 5.0, 4.0, 0.0])
    music = f.target_forms("music", [0])
    # The best token of the "music" form is "Music" (9.0): nothing beats it.
    assert f.rank(logits, music) == 1
    # " song" is the hidden word: "Music" beats it, so one other form. The raw rank is 2 as well.
    song = f.target_forms("song", [3])
    assert f.rank(logits, song) == 2
    # "dog" (0.0): forms music, song, usic, "...", "\n" beat it: 6. Raw rank is 9.
    assert f.rank(logits, f.target_forms("dog", [8])) == 6
    assert int((logits > logits[8]).sum()) + 1 == 9


def test_dedup_rank_uses_the_word_form_beyond_the_candidates():
    f = Forms(VOCAB)
    logits = t.tensor([0.0, 1.0, 9.0, 8.0, 7.0, 6.0, 5.0, 4.0, 3.0])
    # The candidate is " music" (0.0, raw rank 9), but "/music" (9.0) has the word's form.
    assert f.rank(logits, f.target_forms("music", [0])) == 1


def test_dedup_rank_ignores_filtered_tokens():
    f = Forms(VOCAB)
    logits = t.tensor([1.0, INF, INF, 8.0, 7.0, INF, INF, INF, 0.0])
    assert f.rank(logits, f.target_forms("music", [0])) == 2  # only "song"
    assert f.rank(logits, f.target_forms("dog", [8])) == 3  # "music", "song"


def test_dedup_top_keeps_the_first_token_of_each_form():
    f = Forms(VOCAB)
    logits = t.tensor([1.0, 9.0, 0.5, 8.0, 7.0, 6.0, 5.0, 4.0, 0.0])
    assert f.top(logits, 3) == [1, 3, 5]
    assert f.top(logits, 10) == [1, 3, 5, 6, 7, 8]
    logits[6:8] = INF
    assert f.top(logits, 10) == [1, 3, 5, 8]
