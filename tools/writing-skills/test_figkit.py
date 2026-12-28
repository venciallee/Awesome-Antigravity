"""Regression checks for SVG layout, with no browser or fonts required."""
import json
import sys
from pathlib import Path
from xml.etree import ElementTree as ET

import pytest

ROOT = Path(__file__).parent
sys.path.insert(0, str(ROOT / "src/shared/scripts"))
import figkit  # noqa: E402

CLAUDE = figkit.TOKENS["claude"]


def elements(root, role):
    return root.findall(f".//*[@data-role='{role}']")


def test_loop_has_space_inside_group():
    spec = json.loads((ROOT / "samples/claude/figs.json").read_text())[0]
    svg = ET.fromstring(figkit.draw_flow(spec, CLAUDE))
    assert len(elements(svg, "sketch")) == 4
    group, = elements(svg, "container")
    end = float(group.get("y")) + float(group.get("height"))
    label, = elements(svg, "edge-label")
    assert float(label.get("y")) + float(label.get("height")) < end < float(svg.get("height"))


def test_series_keeps_nodes_in_place_and_mutes_future_edges():
    spec = json.loads((ROOT / "samples/openai/figs.json").read_text())
    positions = []
    for index, step in enumerate(spec["steps"], 1):
        svg = ET.fromstring(figkit.draw_flow(spec, figkit.TOKENS["openai"], dict(step, index=index)))
        positions.append([el.get("transform") for el in elements(svg, "sketch")])
        if index == 1:
            assert elements(svg, "edge")[-1].get("marker-end") == "url(#arr-g)"
    assert positions[0] == positions[1] == positions[2]


def test_stage_strip_uses_column_order_and_shared_denominator():
    spec = {"stage_strip": True, "nodes": [
        {"id": "b", "label": "B", "row": 0, "col": 1, "value": 3, "highlight": True},
        {"id": "a", "label": "A", "row": 0, "col": 0, "value": 1},
    ]}
    svg = ET.fromstring(figkit.draw_flow(spec, CLAUDE))
    a, b = elements(svg, "stage-share")
    assert float(b.get("width")) == pytest.approx(3 * float(a.get("width")))
    assert "75%" in "".join(svg.itertext())
    assert not elements(svg, "sketch")


def test_custom_display_keeps_one_unit_and_fits_canvas():
    spec = json.loads((ROOT / "samples/cursor/figs.json").read_text())
    svg = ET.fromstring(figkit.draw_bars(spec, figkit.TOKENS["cursor"]))
    label, = [e for e in svg.findall("{*}text") if e.text.startswith("超过")]
    assert label.text == "超过 5,000 token"
    end = float(label.get("x")) + figkit.text_w(label.text, 15, mono=True)
    assert end < float(svg.get("width")) - 20
    assert len(elements(svg, "difference")) == 1


def test_zero_and_invalid_scales():
    spec = {"items": [{"label": "A", "value": 0}]}
    svg = ET.fromstring(figkit.draw_bars(spec, CLAUDE))
    assert float(elements(svg, "bar")[0].get("width")) == 0
    with pytest.raises(ValueError):
        figkit.draw_bars(dict(spec, max=0), CLAUDE)
    with pytest.raises(ValueError):
        figkit.draw_stack({"rows": [{"label": "A", "segments": [{"value": 2}]}], "max": 1}, CLAUDE)


def test_adjacent_narrow_segments_get_separate_labels():
    segments = [{"value": 1, "label": f"Segment {i}"} for i in range(5)]
    spec = {"rows": [{"label": "A", "segments": segments}], "max": 200}
    svg = ET.fromstring(figkit.draw_stack(spec, CLAUDE))
    assert len(elements(svg, "leader")) == 5
    labels = [(float(e.get("x")), float(e.get("y"))) for e in svg.findall("{*}text")
              if e.text.startswith("Segment")]
    assert len(labels) == 5
    for i, (x, y) in enumerate(labels):
        assert 12 < y < float(svg.get("height")) - 12
        for other_x, other_y in labels[:i]:
            assert y != other_y or abs(x - other_x) >= figkit.text_w("Segment 0", 12)
