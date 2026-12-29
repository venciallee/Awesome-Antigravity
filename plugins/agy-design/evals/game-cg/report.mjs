import { config, library, rubric, scoreReview } from './score.mjs';

function esc(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

const names = { game: '游戏', cg: 'CG 动画', agent: 'Agent' };
const verdicts = { pass: '通过', fail: '失败', unverified: '未验证' };
const value = n => n == null ? '—' : n.toFixed(2);
const cards = new Map(library.map(ref => [ref.id, ref]));
const refs = ids => ids.map(id =>
  `<a href="#ref-${esc(id)}">${esc(cards.get(id).title)}</a>`).join(' · ');
const score = n => `<b>${value(n)}</b>` + (n === null ? '' :
  ` <meter min="0" max="5" value="${n}" aria-label="评分"></meter>`);

function dimension(d, summary) {
  const pair = config.pairs[d.id];
  const items = d.items.map((it, i) => {
    const s = summary.items[i];
    return `<tr><th>${esc(it.name)}<br>${value(s.mean)} <small>${s.n}/${s.possible}</small></th>
      <td>${esc(it.poor)}</td><td>${esc(it.adequate)}</td><td>${esc(it.excellent)}</td></tr>`;
  }).join('');
  return `<details id="dim-${d.id}"><summary><span>${d.level} · ${esc(d.title)}</span>
    ${score(summary.mean)} <small>${summary.n}/${summary.possible} 题 · ${summary.observed}/${summary.applicable} 项次</small></summary>
    <p>基础权重 ${d.weight}% · ${refs(d.refs)}</p>
    <div class="scroll"><table><thead><tr><th>观察项 · 已评/适用</th><th>1 分</th><th>3 分</th><th>5 分</th></tr></thead>
    <tbody>${items}</tbody></table></div>
    <p>反例　${esc(pair.negative)}<br>正例　${esc(pair.positive)}</p>
    <p>低于 3 分的作品　${summary.low.map(id => `<a href="#${id}">${id}</a>`).join(' · ') || '无记录'}</p></details>`;
}

function taskCard(task) {
  const trackRows = task.tracks.map(track => {
    const rows = track.dimensions.map(d =>
      `<tr><th>${esc(d.title)}</th><td>${d.values.map(v => v === 'na' ? '×' : v ?? '—').join(' / ')}</td>
      <td>${value(d.score)}</td><td>${esc(d.evidence || '缺少证据')}${d.panel ? ' · ' + esc(d.panel) : ''}</td></tr>`).join('');
    return `<h3>${names[track.track]} · 诊断均分 ${value(track.diagnosticMean)} · 权重覆盖 ${Math.round(track.coverage * 100)}%</h3>
      <p>缺证取上下界 ${track.range.join(' – ')}　完整评分 ${value(track.score)}</p>
      <div class="scroll"><table><thead><tr><th>维度</th><th>四项分值</th><th>均分</th><th>观察证据</th></tr></thead>
      <tbody>${rows}</tbody></table></div>`;
  }).join('');
  const checks = Object.values(task.checks).map(item =>
    `<li><b>${esc(item.result)}</b> · ${esc(item.label)}　${esc(item.evidence || '未提供记录')}</li>`).join('');
  const flags = Object.keys(config.gates).map((key, i) =>
    ['启动', '行为', '约束', '恢复'][i] + ' ' + task.gates[key]).join('　');
  return `<details id="${task.id}"><summary><span>${task.id} · ${esc(task.profile)}</span>
    <b class="${task.verdict}">${verdicts[task.verdict]}</b> <small>${flags}</small></summary>
    <p>${esc(task.observation)}</p>${checks ? `<ul>${checks}</ul>` : ''}<p>${refs(config.profiles[task.id].refs)}</p>${trackRows}</details>`;
}

export function renderReport(input) {
  const report = scoreReview(input);
  const stats = report.totals;
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
  <title>${esc(report.run)} · AGY Design</title>
  <style>
    body{font:16px/1.65 system-ui,sans-serif;margin:auto;padding:4vw;max-width:1080px;color:#172f35;background:#faf9f5}
    h1{font-size:clamp(28px,4vw,46px);margin:.3em 0;line-height:1.2}h2{margin:2em 0 .5em}
    a,.pass{color:#00665c}.fail{color:#a53818}small{color:#516369}nav{display:flex;gap:1.3em;flex-wrap:wrap}
    details{border-top:1px solid #ccd7d6;padding:.6em .25em}summary{cursor:pointer}summary span{display:inline-block;min-width:15em}
    summary small{float:right}summary::after{content:'';display:block;clear:both}
    .scroll{overflow:auto}table{border-collapse:collapse;width:100%;min-width:680px;text-align:left;font-size:14px}
    th,td{padding:10px;border-bottom:1px solid #dae3e3;vertical-align:top;overflow-wrap:anywhere}
    th:first-child,td:nth-child(2){min-width:7em}th{background:#eef3f1}meter{accent-color:#007569;width:7em}
    article{margin:1em 0;padding-left:1em;border-left:3px solid #a8c7be}article:target,details:target{background:#fff1be}
    @media(max-width:680px){summary small{float:none;display:block;margin-left:1.3em}summary span{min-width:10em}meter{display:none}}
  </style>
  <header><small>AGY DESIGN　/　GAME & CG　·　V${report.version}</small><h1>${esc(report.run)}</h1>
    ${report.inputVersion === 1 ? '<p>导入了旧版记录。新增五题保留未验证。</p>' : ''}
    <p><b class="pass">${stats.pass} 通过</b>　<b class="fail">${stats.fail} 失败</b>　${stats.unverified} 未验证</p>
    <nav><a href="#game">游戏</a><a href="#cg">CG 动画</a><a href="#agent">Agent</a><a href="#tasks">逐题证据</a><a href="#library">参考库</a></nav>
    <p>展开维度查看标准和反例。诊断均分采用 1–5 分制，只含已评项，每题一票。低于 3 分表示低于合格锚点。题型重点权重乘 1.25，仅用于题内加权。缺证记 —，不适用记 ×。完整评分需要证据齐全，作品还须通过 L0。</p></header>
    ${Object.entries(rubric).map(([track, dims]) =>
      `<h2 id="${track}">${names[track]}</h2>` + dims.map((d, i) => dimension(d, report.dimensions[track][i])).join('')).join('')}
    <h2 id="tasks">逐题证据</h2><p>+ 通过　− 失败　? 未验证。各项按上表顺序。交互题分开评游戏与动画，基础验收只计一次。</p>
    ${report.cases.map(taskCard).join('')}
    <h2 id="library">参考库</h2><p>以下是学习入口与观察练习，外部作品不作为本轮实测样本。</p>
    ${library.map(r => `<article id="ref-${r.id}"><small>${esc(r.type)}　</small><a href="${esc(r.url)}" rel="noreferrer">${esc(r.title)}</a>
      <br>${esc(r.focus)}<br>${esc(r.exercise)}</article>`).join('')}
  </html>`;
}

// Pairs are from controlled replays only. Filenames are fixed by the replay harness.
const comparisons = [
  ['G06', 'support-150', '支撑脚', '比较前掌与地砖接缝。反例只在中途横移，结束位置相同。'],
  ['G07', 'west-aim', '目光方向', '头还没动时，两只眼睛是否都看向左门？'],
  ['C06', 'open-hold', '上半脸反应', '比较眼睑开度和颊部高度。反例两版共用同一套眼周动作。'],
  ['C07', 'left', '投影方向', '主灯在左。观察亮斑和桌面影子是否落在物体两侧。'],
  ['X03', 'approach', '抓取时序', '指尖还留有间隙，反例中的印章已离开托座。'],
];

export function frameReport(results, controls, detected) {
  const sections = comparisons.map(([id, label, title, hint]) => {
    const file = id + '-' + label + '.png';
    const row = results.find(r => r.id === id);
    const control = controls.find(r => r.id === id);
    const verified = row?.passed && detected.has(id);
    const figure = (dir, caption) =>
      `<figure><img src="${dir}/${file}" alt="${id} ${caption}"><figcaption>${caption}</figcaption></figure>`;
    return `<section><h2>${id}　${title}</h2><p>${hint}</p>
      ${verified ? `<div>${figure('current', '正常回放')}${figure('controls', '注入故障')}</div>`
        : '<strong>配对未通过，请检查运行记录。</strong>'}
      <p><code>${esc(row?.error || control?.error || '未检出预期故障')}</code></p></section>`;
  });
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self'; style-src 'unsafe-inline'">
    <title>AGY Design · 动作与光影回放</title><style>
    body{margin:3em auto;max-width:780px;padding:0 5%;font:16px/1.6 system-ui;color:#eaf1f3;background:#121d2b}
    section{border-top:1px solid #496078;margin-top:2em}h2,a{color:#86e1c5}strong{color:#ffb885}
    div{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,280px),1fr));gap:18px}
    figure{margin:0}img{display:block;width:100%}figcaption{margin:.4em 0}code{overflow-wrap:anywhere;color:#a7bdce}</style>
    <h1>动作与光影 · 同帧对照</h1>
    <p>每组来自同一固定画板的两次浏览器回放。只验证指定的可见差异。情绪解读、操作体验与生成质量需要另外评审。</p>
    <a href="summary.md">全部回放摘要</a>　<a href="report.json">检查结果和像素测量</a>
    ${sections.join('')}</html>`;
}
