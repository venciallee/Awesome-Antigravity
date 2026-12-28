"""Decision review protocol and visual regressions."""
from collections import Counter
from pathlib import Path
import json
import sys
import xml.etree.ElementTree as ET

import pytest

ROOT = Path(__file__).parent
sys.path.insert(0, str(ROOT / "evals"))
sys.path.insert(0, str(ROOT / "src/shared/scripts"))
from decision import run  # noqa: E402
import check  # noqa: E402


def test_crossed_cases_and_no_judge_notes(tmp_path):
    cases = run.CASES
    assert len({case["id"] for case in cases}) == 10
    assert sorted(Counter(case["topic"] for case in cases).values()) == [2] * 5
    assert sorted(Counter(case["skill"] for case in cases).values()) == [2] * 5
    assert len({(case["topic"], case["skill"]) for case in cases}) == 10
    run.prepare(ROOT.parents[1] / "skills", tmp_path / "prompts")
    for case in cases:
        text = (tmp_path / "prompts" / (case["id"] + ".txt")).read_text()
        assert run.FORMAT in text and case["material"] in text
        assert len(case["criteria"]) == 6
        assert not any(c in text for c in case["criteria"] + run.COMMON)


def vote(*missing, fatal=""):
    return {"checks": ["-未给证据" if i in missing else "+有证据" for i in range(1, 11)],
            "fatal": fatal}


def test_gates_apply_before_score_comparison():
    perfect = run.grade(vote())
    eight = run.grade(vote(3, 4))
    assert eight["ready"] and run.preference(perfect, eight) == "win"
    for required in (1, 2, 6, 10):
        nine = run.grade(vote(required))
        assert not nine["ready"]
        assert run.preference(nine, eight) == "loss"
    assert run.preference(run.grade(vote(3)), eight) == "tie"
    assert run.preference(run.grade(vote(1)), run.grade(vote(fatal="算错"))) == "both_fail"
    assert not run.grade(vote(3, 4, 5))["ready"]
    with pytest.raises(ValueError):
        run.grade({"checks": ["+"] * 10, "fatal": ""})


def test_calibration_is_held_out_and_can_veto():
    names = [c["id"] for c in run.CASES] + ["acceptance"]
    key = dict.fromkeys(names, "A")
    first = {k: {"A": vote(), "B": vote(6)} for k in names}
    swapped = {k: {"B": vote(), "A": vote(6)} for k in names}
    result = run.assess(key, first, swapped, [])
    assert result["improved"] and result["ready"] == {"candidate": 10, "base": 0}
    assert "acceptance" not in result["cases"]
    swapped["acceptance"]["A"] = vote()
    swapped[names[0]]["A"] = vote()
    result = run.assess(key, first, swapped, [(names[1], "candidate")])
    assert not result["calibrated"] and not result["improved"]
    assert result["cases"][names[0]]["outcome"] == "unstable"
    assert result["cases"][names[1]]["candidate"][0]["score"] == 0
    first.pop(names[0])
    with pytest.raises(ValueError):
        run.assess(key, first, swapped, [])


def test_previous_missed_reference_line():
    sample = json.loads((ROOT / "evals/samples/candidate/performance.json").read_text())
    svg = ET.fromstring(sample["svg"])
    assert any("400 MiB" in issue for issue in check.line_over_labels(svg))
    line = svg.find(".//{*}line[@x1='674.8']")
    line.set("y1", "223")
    assert not check.line_over_labels(svg)


def test_first_delivery_repairs_are_syntax_only():
    failures = run.blind.read(run.HERE / "results/failures.json")
    assert sorted(failures) == [["capacity", "base"], ["retry", "base"]]
    for slug, pos, extra in [("capacity", 371, "}"), ("retry", 329, "]")]:
        raw = (run.HERE / "results" / (slug + ".raw.txt")).read_text()
        with pytest.raises(json.JSONDecodeError):
            json.loads(raw)
        assert raw[pos] == extra
        assert json.loads(raw[:pos] + raw[pos+1:]) == run.blind.read(
            run.HERE / "samples/base" / (slug + ".json"))


def test_review_packets_are_reversed_and_graded(tmp_path, monkeypatch):
    def render(svg, path):
        assert ET.fromstring(svg).get("viewBox") == "0 0 820 360"
        path.write_text(svg)

    monkeypatch.setattr(run.blind, "render", render)
    dest = tmp_path / "blind"
    run.packets(run.HERE / "samples", dest)
    for folder in (dest / "first").iterdir():
        reverse = dest / "swapped" / folder.name
        a, b = [json.loads((p / "prompt.txt").read_text().removeprefix(run.RUBRIC))
                for p in (folder, reverse)]
        for x, y in zip(a, b, strict=True):
            assert x["id"] == y["id"] and "skill" not in x
            assert x["A"]["before"] == y["B"]["before"]
            assert (folder / x["A"]["image"]).read_text() == (reverse / y["B"]["image"]).read_text()
        for p in (folder, reverse):
            run.blind.dump(p / "answer.json", {x["id"]: {"A": vote(), "B": vote()} for x in a})
    run.collect(dest)
    assert len(run.blind.read(dest / "first.json")) == 11


def test_saved_trial_replays_with_and_without_delivery_failures():
    root = run.HERE / "results"
    inputs = [run.blind.read(root / f"{name}.json") for name in ("key", "first", "swapped")]
    failures = [tuple(pair) for pair in run.blind.read(root / "failures.json")]
    for broken, total in [(failures, 98), ([], 125)]:
        result = run.assess(*inputs, broken)
        assert result["calibrated"] and result["improved"]
        assert result["ready"] == {"base": 1, "candidate": 8}
        rows = result["cases"].values()
        assert Counter(row["outcome"] for row in rows) == {"win": 8, "unstable": 2}
        assert sum(g["score"] for row in rows for g in row["base"]) == total
        assert sum(g["score"] for row in rows for g in row["candidate"]) == 165
