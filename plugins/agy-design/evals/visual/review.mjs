// Serialized into a self-contained offline page. No local storage or requests.
function review(deck, actor) {
  const el = (id) => document.getElementById(id);
  const pics = [...document.images];
  const form = document.querySelector('form');
  const rows = [];
  let i = 0;
  function start() {
    const entry = deck[i];
    form.reset();
    el('count').textContent = i + 1 + ' / ' + deck.length;
    el('task').textContent = entry.task;
    el('next').textContent = i === deck.length - 1 ? '完成 · Finish' : '下一组 · Next';
    el('next').disabled = true;
    el('status').textContent = 'Loading…';
    pics.forEach((pic, j) => {
      pic.src = entry.images[j].url;
    });
    Promise.all(pics.map((pic) => pic.decode()))
      .then(() => {
        if (
          pics.some((p, j) => p.naturalWidth !== entry.images[j].w || p.naturalHeight !== entry.images[j].h)
        )
          throw Error('size');
        el('status').textContent = '';
        el('next').disabled = false;
      })
      .catch(() => {
        el('status').textContent = '图片无法读取 · Invalid screenshot';
      });
  }
  el('zoom').onchange = () => el('pair').classList.toggle('large', el('zoom').checked);
  form.onsubmit = (e) => {
    e.preventDefault();
    const input = new FormData(form);
    const why = input.get('why').trim();
    if (!why || el('next').disabled) {
      el('status').textContent = '请写下判断依据 · Provide a reason';
      return;
    }
    const { pair, images } = deck[i];
    const order = images.map((x) => x.hash);
    const read = (k) => order[input.get(k)] ?? input.get(k);
    rows.push({ pair, order, craft: read('craft'), task: read('task'), why });
    if (++i < deck.length) {
      start();
      scrollTo(0, 0);
      return;
    }
    el('status').textContent = '';
    form.hidden = true;
    const a = el('save');
    a.hidden = false;
    a.href = URL.createObjectURL(
      new Blob([JSON.stringify({ version: 1, actor, rows }, null, 2)], { type: 'application/json' }),
    );
    a.focus();
  };
  start();
}

export function page(deck, actor = 'human') {
  const pick = (name, label) => `<label>${label}<select name="${name}" required>
    <option value="">请选择 · Choose</option><option value="0">1</option><option value="1">2</option>
    <option value="tie">相当 · Tie</option><option value="neither">都不选 · Neither</option></select></label>`;
  const data = JSON.stringify(deck).replaceAll('<', '\\u003c');
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>Visual review · 视觉盲评</title>
<style>
*{box-sizing:border-box}body{margin:auto;max-width:1800px;padding:2vw;font:16px/1.55 system-ui;background:#f2f3f0;color:#172d29}
header,section,fieldset{display:flex;align-items:center;justify-content:space-between;gap:1.5vw}
h1{font-size:1.3rem;margin:0}section{align-items:start}figure{margin:1em 0;min-width:0;flex:1;text-align:center}
img{display:block;width:100%;height:min(60vh,820px);object-fit:contain;object-position:top}
.large{display:block}.large img{height:auto;max-width:100%;width:auto;margin:auto}
fieldset{flex-wrap:wrap;border:none;padding:0}form,footer{margin:0 auto;max-width:900px}
select,button,input,a{font:inherit;color:inherit;background:white;border:1px solid #798581;padding:9px;border-radius:6px}
select{display:block;width:100%}label{flex:auto}button,a{background:#154b42;color:white;cursor:pointer}
a{padding:12px;text-decoration:none}footer{margin-top:1em}small{display:block;margin-top:16px}
@media(max-width:700px){section,header{display:block}img{height:auto;max-height:70vh}}
</style>
<header><b id="count"></b><h1 id="task"></h1><div><label><input type="checkbox" id="zoom">逐张查看 · Expand</label></div></header>
<section id="pair"><figure>1<img alt="1"></figure><figure>2<img alt="2"></figure></section>
<form><fieldset>${pick('craft', '视觉完成度 · Craft')}${pick('task', '任务适配 · Fit')}
<label>依据 · Visible reason<br><input name="why" maxlength="500" required></label><button id="next"></button></fieldset></form>
<footer><span id="status" role="status"></span><a id="save" hidden download="review.json">保存评审 · Save JSON</a>
<small>仅本次记录，刷新清空。Local session only. Reload clears entries.</small></footer>
<script>(${review.toString()})(${data},"${actor}")</script></html>`;
}
