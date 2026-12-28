"""Build a self-contained side-by-side gallery with no answer key or executable SVG."""
import argparse
import base64
import html
import tempfile
from pathlib import Path

import trial


def build(root, out):
    cases = trial.blind.read(root / "cases.json")
    key = trial.blind.read(root / "results/key.json")
    page = ['''<!doctype html><html lang="zh"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>架构图对照 / Architecture review</title>
<style>
body{max-width:1600px;margin:auto;background:#f3f5f7;padding:24px;color:#15263a;font:16px/1.65 system-ui}
h1,h2{line-height:1.35}a{color:#1f5692}section{margin:3em 0}summary{cursor:pointer;color:#215798}
article{background:white;border:1px solid #d8e1ed;border-radius:10px;padding:12px;min-width:0}
.row{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}
p{white-space:pre-wrap;overflow-wrap:anywhere}img{max-width:100%;display:block;margin:auto}
#half:checked~section img{width:500px}#full:checked~section .row{grid-template-columns:1fr}
#show:not(:checked)~section .copy{display:none}label{margin-right:1em}
@media(max-width:800px){.row{display:block}article{margin-bottom:1em}}
</style><h1>同题对照 / Architecture review</h1>
<input type="radio" name="size" id="half" checked><label for="half">半宽 / Half</label>
<input type="radio" name="size" id="full"><label for="full">原宽 / Full</label>
<input type="checkbox" id="show"><label for="show">正文 / Text</label>''']
    with tempfile.TemporaryDirectory() as tmp:
        png = Path(tmp) / "figure.png"
        for case in cases:
            slug = case["id"]
            page.append(f'<section><h2>{slug}　{html.escape(case["title"])}</h2>'
                        f'<details><summary>{html.escape(case["task"])}</summary>'
                        f'<p>{html.escape(case["material"])}</p></details><div class="row">')
            for letter in "AB":
                arm = "new" if key[slug] == letter else "base"
                draft = trial.blind.read(root / "samples" / arm / f"{slug}.json")
                trial.blind.render(draft["svg"], png, canvas=(1000, 520))
                data = base64.b64encode(png.read_bytes()).decode("ascii")
                page.append(f'<article><b>{letter}</b><div class="copy"><h3>{html.escape(draft["title"])}</h3>'
                            f'<p>{html.escape(draft["before"])}</p></div>'
                            f'<img alt="{html.escape(draft["alt"])}" src="data:image/png;base64,{data}">'
                            f'<p class="copy">{html.escape(draft["after"])}</p></article>')
            page.append('</div><ol>')
            page.extend(f'<li>{html.escape(q)}</li>' for q in case["relations"])
            page.append('</ol></section>')
    out.write_text("\n".join(page) + "</html>\n", encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("out", type=Path)
    args = parser.parse_args()
    build(args.root, args.out)
