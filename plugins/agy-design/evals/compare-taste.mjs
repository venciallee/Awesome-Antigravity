#!/usr/bin/env node
/** Build one offline comparison from two trusted local raster files. */
import { createHash, randomInt } from 'node:crypto';
import { closeSync, fstatSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

function candidate(path) {
  const fd = openSync(path, 'r');
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 16 * 1024 * 1024) throw Error('Expected a local image up to 16 MiB');
    const bytes = readFileSync(fd);
    const signature = bytes.subarray(0, 12).toString('hex');
    const mime = signature.startsWith('89504e470d0a1a0a') ? 'png' :
      signature.startsWith('ffd8ff') ? 'jpeg' :
      signature.startsWith('52494646') && signature.endsWith('57454250') ? 'webp' : null;
    if (!mime) throw Error('Expected PNG, JPEG or WebP');
    const digest = createHash('sha256').update(bytes).digest('hex');
    return { digest, url: 'data:image/' + mime + ';base64,' + bytes.toString('base64') };
  } finally {
    closeSync(fd);
  }
}

// This function runs in the offline page. It sends no data and stores no preferences.
function review() {
  const form = document.querySelector('form');
  const images = Array.from(document.images);
  const result = document.querySelector('output');
  const get = key => form.elements.namedItem(key).value.trim();
  form.addEventListener('submit', e => {
    e.preventDefault();
    if (images.some(img => !img.complete || !img.naturalWidth)) {
      result.textContent = 'Both images must load. 两张图都需加载成功。';
      return;
    }
    if (!get('first') || !get('why') || !get('cost')) {
      result.textContent = 'Describe the visible difference. 请写下画面中的具体依据。';
      return;
    }
    const ids = images.map(img => img.dataset.digest);
    const pick = get('pick');
    const record = {
      version: 1, scope: 'this comparison only', order: ids,
      firstRead: get('first'), choice: pick, selected: pick === 'tie' || pick === 'neither' ? null : ids[Number(pick)],
      reason: get('why'), tradeoff: get('cost'),
    };
    form.querySelector('fieldset').disabled = true;
    result.textContent = JSON.stringify(record, null, 2);
    const link = document.querySelector('#save');
    link.href = URL.createObjectURL(new Blob([result.textContent], { type: 'application/json' }));
    link.hidden = false;
  });
}

export function comparison(leftPath, rightPath, swap = Boolean(randomInt(2))) {
  const original = [candidate(leftPath), candidate(rightPath)];
  if (original[0].digest === original[1].digest) throw Error('Identical inputs');
  const shown = swap ? [...original].reverse() : original;
  const figures = shown.map(({ digest, url }, i) =>
    '<figure><figcaption>' + (i + 1) + '</figcaption><img alt="Option ' + (i + 1) +
    '" data-digest="' + digest + '" src="' + url + '"></figure>').join('');
  const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>First read · 画面对照</title>
<style>
*{box-sizing:border-box}body{font:16px/1.6 system-ui;color:#192622;background:#f7f7f4;padding:3vw;max-width:1580px;margin:auto}
h1{font-size:1.5rem}section{display:grid;grid-template-columns:1fr 1fr;gap:2vw}
figure{min-width:0;margin:0}img{display:block;width:100%;height:min(69vh,820px);object-fit:contain;object-position:top;background:#e8ebe8}
figcaption{font-weight:bold}form,output{display:block;max-width:820px;margin:24px auto}
fieldset{padding:0;margin:0;border:none}label{display:block;margin:14px 0}
input,select,button{font:inherit;color:inherit;background:white;padding:10px;border:1px solid #758681;border-radius:6px;width:100%}
button{background:#194f40;color:white;cursor:pointer}output{white-space:pre-wrap;overflow-wrap:anywhere}
@media(max-width:660px){section{grid-template-columns:1fr}img{height:auto;max-height:85vh}}
</style>
<h1>First read · 先看图，再说出判断</h1>
<section>${figures}</section>
<form><fieldset>
<label>What stands out and what comes next? 第一眼看到了什么，接下来会做什么？<input required name="first"></label>
<label>Which better serves this moment? 哪张更适合当前任务？<select required name="pick">
<option value="">选择 / Choose</option><option value="0">1</option><option value="1">2</option>
<option value="tie">相当 / Tie</option><option value="neither">都不合适 / Neither</option></select></label>
<label>Visible reason · 哪个具体细节影响了你的判断？<input required name="why"></label>
<label>Tradeoff · 牺牲了什么，另一版值得保留什么？<input required name="cost"></label>
<button>记录本次判断 / Record locally</button></fieldset>
<p>Only this pair. Reloading clears the form. 仅本轮，不联网。请在刷新前保存。</p>
<a hidden id="save" download="comparison.json">保存记录 / Save JSON</a><output aria-live="polite"></output></form>
<script>(${review.toString()})()</script></html>`;
  return { html, sourceOrder: original.map(x => x.digest) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [, , a, b, output] = process.argv;
  if (!a || !b || !output) throw Error('Usage: node evals/compare-taste.mjs A B OUTPUT.html');
  const { html, sourceOrder } = comparison(a, b);
  writeFileSync(output, html, { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ sourceOrder }));
}
