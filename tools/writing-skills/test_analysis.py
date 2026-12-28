"""Acceptance checks for all five writing entry points and the blind review protocol."""
import json
import sys
from pathlib import Path
from xml.etree import ElementTree as ET

import pytest

ROOT = Path(__file__).parent
sys.path.insert(0, str(ROOT / "src/shared/scripts"))
sys.path.insert(0, str(ROOT / "evals"))
import blind  # noqa: E402
import check  # noqa: E402
import figkit  # noqa: E402


def test_all_entry_points_include_shared_review_steps():
    installed = ROOT.parents[1] / "skills"
    skills = {p.name for p in installed.glob("write-*")}
    assert len(skills) == 5
    assert skills == {case["skill"] for case in blind.CASES}
    assert len({case["id"] for case in blind.CASES}) == 5
    for case in blind.CASES:
        body = (installed / case["skill"] / "SKILL.md").read_text()
        assert "references/analysis.md" in body
        assert "每张图下" in body and "手绘 SVG" in body
        prompt = blind.prompt(case, installed)
        assert case["material"] in prompt and case["check"] not in prompt


@pytest.mark.parametrize("theme", figkit.TOKENS)
def test_sequence_guide_example_and_arrow_direction(theme):
    guide = (ROOT / "src/shared/figure-spec.md").read_text()
    spec = json.loads(guide.split("## sequence")[1].split("```json")[1].split("```")[0])
    svg = ET.fromstring(figkit.draw_sequence(spec, figkit.TOKENS[theme]))
    assert len(svg.findall(".//*[@data-role='lifeline']")) == 3
    messages = svg.findall(".//*[@data-role='message']")
    assert len(messages) == 4
    assert messages[0].get("stroke-dasharray") is None
    assert messages[1].get("stroke-dasharray") and messages[1].get("marker-end") == "url(#arr-a)"
    assert messages[0].get("d").split()[0][1:] == messages[1].get("d").split()[-1][1:]
    spec["messages"][0]["to"] = "unknown"
    with pytest.raises(ValueError):
        figkit.draw_sequence(spec, figkit.TOKENS[theme])


def test_missing_post_figure_takeaway(tmp_path):
    p = tmp_path / "article.md"
    p.write_text("![回执和任务完成是两个事件](a.svg)\n\n![状态变更](b.svg)\n\n## 结束")
    assert sum("关键洞察" in issue for issue in check.check_article(p)["issues"]) == 2
    p.write_text("![回执和任务完成是两个事件](a.svg)\n\n回执只表示已接收，仍需查询最终状态。")
    assert not any("关键洞察" in issue for issue in check.check_article(p)["issues"])


def test_swap_key_and_reject_incomplete_scores():
    key = {case["id"]: "A" for case in blind.CASES}
    first = {i: dict(A=[5]*5, B=[4]*5, reason="evidence") for i in key}
    swapped = {i: dict(B=[5]*5, A=[4]*5, reason="evidence") for i in key}
    assert all(r["outcome"] == "win" for r in blind.compare(key, first, swapped).values())
    assert all(r["outcome"] == "unstable" for r in blind.compare(key, first, first).values())
    swapped["incident"]["B"][0] = 1
    first["incident"]["A"][0] = 1
    assert blind.compare(key, first, swapped)["incident"]["outcome"] == "loss"
    first["incident"]["A"][0] = None
    with pytest.raises(ValueError):
        blind.compare(key, first, swapped)


def test_no_active_content_in_reader_material(tmp_path):
    with pytest.raises(ValueError):
        blind.render('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 820 360">'
                     '<script/></svg>', tmp_path / "test.png")


def test_real_samples_are_renderable_and_anonymous(tmp_path, monkeypatch):
    def render_stub(svg, path):
        assert ET.fromstring(svg).get("viewBox") == "0 0 820 360"
        path.write_bytes(b"png")

    monkeypatch.setattr(blind, "render", render_stub)
    samples = ROOT / "evals/samples"
    first = tmp_path / "first"
    second = tmp_path / "second"
    blind.pair(samples / "base", samples / "candidate", first)
    key = blind.read(first / "key.json")
    blind.pair(samples / "base", samples / "candidate", second, reverse=key)
    assert not (first / "review/key.json").exists()
    assert len(list((first / "review").glob("*.png"))) == 10
    for before, after in zip(blind.read(first / "review/samples.json"),
                             blind.read(second / "review/samples.json"), strict=True):
        assert "skill" not in before and "svg" not in before["A"]
        assert before["id"] == after["id"]
        for side, other in [("A", "B"), ("B", "A")]:
            assert before[side]["before"] == after[other]["before"]
            assert before[side]["after"] == after[other]["after"]


def test_archived_verdicts_match_the_recorded_ballots():
    root = ROOT / "evals/results"
    key = blind.read(root / "first/key.json")
    reverse = blind.read(root / "swapped/key.json")
    assert all(reverse[k] != v for k, v in key.items())
    results = blind.compare(key, blind.read(root / "first/ballot.json"),
                             blind.read(root / "swapped/ballot.json"))
    assert {k: v["outcome"] for k, v in results.items()} == {
        "architecture": "win", "selection": "tie", "performance": "tie",
        "research": "unstable", "incident": "unstable",
    }
