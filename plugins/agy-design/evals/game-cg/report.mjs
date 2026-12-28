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
  const flags = Object.keys(config.gates).map((key, i) =>
    ['启动', '行为', '约束', '恢复'][i] + ' ' + task.gates[key]).join('　');
  return `<details id="${task.id}"><summary><span>${task.id} · ${esc(task.profile)}</span>
    <b class="${task.verdict}">${verdicts[task.verdict]}</b> <small>${flags}</small></summary>
    <p>${esc(task.observation)}</p><p>${refs(config.profiles[task.id].refs)}</p>${trackRows}</details>`;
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
