"""Guard the unseen architecture trial against leakage and scoring regressions."""
import json
import sys
from collections import Counter
from pathlib import Path
from xml.etree import ElementTree as ET

import pytest

ROOT = Path(__file__).parent
sys.path.insert(0, str(ROOT / "evals"))
sys.path.insert(0, str(ROOT / "src/shared/scripts"))
import check  # noqa: E402
from stress import trial  # noqa: E402

CASES = trial.blind.read(trial.HERE / "cases.json")


def test_two_cases_per_skill_no_answers_in_prompts(tmp_path):
    assert sorted(Counter(q["skill"] for q in CASES).values()) == [2] * 5
    assert len(set(q["title"] for q in CASES)) == 10
    dest = tmp_path / "writing"
    trial.prepare(CASES, ROOT.parents[1] / "skills", dest)
    for case in CASES:
        body = (dest / (case["id"] + ".txt")).read_text()
        assert trial.FORMAT in body and case["material"] in body
        assert len(case["checks"]) == 5 and len(case["relations"]) == 3
        assert not any(c in body for c in case["checks"] + case["relations"])


def test_anonymous_modalities_and_reversal(tmp_path, monkeypatch):
    def render(svg, path, *, canvas, scale):
        assert canvas == (1000, 520)
        path.write_text(f"{scale} {svg}")

    monkeypatch.setattr(trial.blind, "render", render)
    source = tmp_path / "src"
    for arm, mark in [("new", "apple"), ("base", "pear")]:
        (source / arm).mkdir(parents=True)
        for case in CASES:
            trial.blind.dump(source / arm / (case["id"] + ".json"),
                             dict(svg=mark, title="draft", before=mark, after="conclusion", alt="hidden"))
    dest = tmp_path / "packets"
    trial.packets(CASES, source, dest)
    for mode, rubric in [("text", trial.TEXT), ("art", trial.ART)]:
        for folder in (dest / mode / "first").iterdir():
            second = dest / mode / "swapped" / folder.name
            p, q = [json.loads((f / "input.txt").read_text().removeprefix(rubric))
                    for f in (folder, second)]
            for i, (one, two) in enumerate(zip(p, q, strict=True)):
                assert one["id"] == two["id"] and "skill" not in one
                if mode == "art":
                    assert "material" not in one and "A" not in one and "checks" not in one
                    for j in (0, 1):
                        assert (folder / f"{i}-{j}-A.png").read_text() == (
                            second / f"{i}-{j}-B.png").read_text()
                else:
                    assert "relations" not in one and "svg" not in one["A"] and "alt" not in one["A"]
                    assert not list(folder.glob("*.png"))
                    assert one["A"] == two["B"] and one["B"] == two["A"]


def ballot(n, missing=(), fatal=""):
    return dict(checks=[("-缺依据" if i in missing else "+有依据") for i in range(n)], fatal=fatal)


def test_no_compensation_for_architecture_or_visual_failure():
    good = trial.grade(ballot(8), ballot(3), False)
    broken = trial.grade(ballot(8, (0,)), ballot(3), False)
    clipped = trial.grade(ballot(8), ballot(3, fatal="标签截断"), False)
    assert good["usable"] and not broken["usable"] and not clipped["usable"]
    assert not trial.grade(ballot(8), ballot(3), True)["usable"]
    assert trial.compare(broken, good, list("AAAA"), "A") == dict(
        reasoning="loss", visual="win", density="tie")
    assert trial.compare(clipped, good, list("AAAA"), "A")["visual"] == "loss"
    assert trial.compare(good, good, list("ABA="), "A")["visual"] == "tie"
    with pytest.raises(ValueError):
        trial.grade(ballot(7), ballot(3), False)


def test_unstable_votes_and_failed_control_are_not_wins():
    key = {q["id"]: "A" if i % 2 else "B" for i, q in enumerate(CASES)}
    key["q11"] = "A"
    votes = {}
    for order in ("first", "swapped"):
        art = votes["art-" + order] = {}
        text = votes["text-" + order] = {}
        for slug, side in key.items():
            other = "A" if side == "B" else "B"
            if order == "swapped":
                side, other = other, side
            if slug != "q11":
                text[slug] = {side: ballot(8), other: ballot(8, (0,))}
            art[slug] = {side: ballot(3), other: ballot(3, (0, 1), fatal="压字" if slug == "q11" else ""),
                         "votes": [side + " 对齐"] * 4}
    assert trial.assess(CASES, key, votes, [])["improved"]
    votes["art-first"]["q01"]["votes"] = ["A 说明"] * 4
    votes["art-first"]["q11"]["B"]["fatal"] = ""
    score = trial.assess(CASES, key, votes, [])
    assert score["axes"]["visual"]["unstable"] == 1
    assert not score["improved"] and score["axes"]["reasoning"]["improved"]
    del votes["art-first"]["q01"]
    with pytest.raises(ValueError):
        trial.assess(CASES, key, votes, [])


def test_archived_negative_result_is_replayable():
    archive = trial.HERE / "archive"
    old = trial.blind.read(archive / "cases.json")
    assert {c["title"] for c in old}.isdisjoint({c["title"] for c in CASES})
    files = archive / "results"
    score = trial.assess(old, trial.blind.read(files / "key.json"),
                         trial.blind.read(files / "votes.json"), [])
    assert not score["improved"]
    assert score["calibration"] == [True, True]
    assert score["axes"]["density"]["loss"] == 5


def test_chart_renderer_uses_real_half_width(monkeypatch, tmp_path):
    seen = []

    def record(cmd, **kwargs):
        seen.append((cmd[2], cmd[4]))

    monkeypatch.setattr(trial.blind.subprocess, "run", record)
    example = trial.calibration()[1]["new"]["svg"]
    for scale in (1, .5):
        trial.blind.render(example, tmp_path / "test.png", canvas=(1000, 520), scale=scale)
    assert seen == [("1000", "520"), ("500", "260")]
    with pytest.raises(ValueError):
        trial.blind.render(example, tmp_path / "test.png")


def test_completed_ballots_preserve_evidence_per_dimension():
    root = trial.HERE / "archive"
    cases = trial.blind.read(root / "cases.json")
    files = root / "results"
    score = trial.assess(cases, trial.blind.read(files / "key.json"),
                         trial.blind.read(files / "votes.json"), [])
    for arm, expected in (("base", (83, 31)), ("new", (98, 22))):
        rows = [r[arm] for c in score["cases"].values() for r in c["rounds"]]
        assert (sum(r["reasoning"] for r in rows), sum(r["density"] for r in rows)) == expected
        for case in cases:
            sample = trial.blind.read(root / "samples" / arm / (case["id"] + ".json"))
            assert all(sample[k] for k in ("title", "before", "svg", "alt", "after"))


def test_second_run_is_complete_and_reproducible():
    files = trial.HERE / "results"
    scores = trial.assess(CASES, trial.blind.read(files / "key.json"),
                          trial.blind.read(files / "votes.json"), trial.blind.read(files / "failures.json"))
    assert scores["calibration"] == [True, True]
    assert scores["usable"] == {"base": 0, "new": 1}
    assert not scores["improved"]
    for axis, expected in {"reasoning": (5, 1, 3, 1), "density": (6, 0, 3, 1),
                           "visual": (2, 2, 1, 5)}.items():
        result = scores["axes"][axis]
        assert tuple(result[k] for k in ("win", "loss", "tie", "unstable")) == expected
    for arm, expected in [("base", (82, 16)), ("new", (118, 34))]:
        rows = [r[arm] for c in scores["cases"].values() for r in c["rounds"]]
        assert (sum(r["reasoning"] for r in rows), sum(r["density"] for r in rows)) == expected
        for case in CASES:
            sample = trial.blind.read(trial.HERE / "samples" / arm / (case["id"] + ".json"))
            assert ET.fromstring(sample["svg"]).get("viewBox") == "0 0 1000 520"
            assert all(sample[k] for k in ("title", "before", "alt", "after"))


def test_reference_line_detects_real_draft_overlap():
    draft = trial.blind.read(trial.HERE / "samples/new/q09.json")
    assert any("5.2%" in issue for issue in check.line_over_labels(ET.fromstring(draft["svg"])))
