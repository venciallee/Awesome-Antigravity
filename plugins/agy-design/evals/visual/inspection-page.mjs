// Static offline diagnostic. Never include local paths, external URLs or raw markup from inputs.
const escape = (s) =>
  String(s)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
function column(item, i) {
  const views = item.pictures
    .map(
      ({ kind, file, width, height }, j) =>
        '<img data-view="' +
        kind +
        '" alt="' +
        kind +
        '" width="' +
        width +
        '" height="' +
        height +
        '" src="' +
        file +
        '" ' +
        (j ? 'hidden' : '') +
        '>',
    )
    .join('');
  const { reading, color, composition } = item;
  const swatches = color.swatches
    .map((s) => '<li><i style="background:' + s.hex + '"></i>' + s.hex + '　' + s.area + '%</li>')
    .join('');
  const rows = reading
    ? '<p>可见文字片段 ' +
      reading.completeFragments +
      ' 个完整、' +
      reading.partialFragments +
      ' 个部分可见</p>' +
      '<p>主要左边界与片段数　' +
      reading.axes
        .slice(0, 6)
        .map(([x, n]) => x + 'px × ' + n)
        .join(' · ') +
      '</p>' +
      '<p>字号 / 行高 / 字重　' +
      reading.type
        .slice(0, 5)
        .map(([s, n]) => escape(s) + ' × ' + n)
        .join(' · ') +
      '</p>' +
      '<p>从上到下六段文字覆盖率　' +
      reading.bands.join(' / ') +
      ' %</p>' +
      '<p>横向超出　' +
      (reading.tracks
        .map((t) => escape(t.id ?? '—') + '　' + t.travel + ' px (' + escape(t.mode) + ')')
        .join(' · ') || '未观测到') +
      '</p>'
    : '<p>仅有图像。无法从中验证交互和文字几何。</p>';
  return (
    '<article><h2>' +
    (i ? '参照 ' + i + ' · ' + escape(item.source) : '当前画面') +
    '</h2><figure>' +
    views +
    '</figure>' +
    '<details><summary>查看证据与限制</summary>' +
    (i
      ? '<p>' + escape(item.strength) + '</p><p>' + escape(item.limit) + '</p>'
      : item.marks
        ? '<p>启动检查　' +
          escape(item.marks.reasons.join(', ') || '未观察到启动异常') +
          '。可见控件 ' +
          item.marks.controls +
          ' 个，错误 ' +
          item.errors.count +
          ' 个。</p>'
        : '') +
    rows +
    '<p>近似色块面积</p><ul>' +
    swatches +
    '</ul><p>局部对比与色差重心　' +
    escape(composition.contrastCenter?.join('%, ') ?? '—') +
    '%</p></details></article>'
  );
}
export function inspectionPage(report) {
  const { query, subject, references } = report;
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
 <meta http-equiv="Content-Security-Policy" content="default-src 'none';img-src 'self' data:;style-src 'unsafe-inline';script-src 'unsafe-inline'">
 <title>画面观察</title><style>
 body{font:16px/1.6 system-ui;margin:0 auto;padding:24px;max-width:1320px;background:#f5f5f0;color:#1b2925}
 h1{font-size:26px;margin:4px 0}h2{font-size:16px}p,small{color:#43544d}button{padding:9px 14px;border:1px solid #ccd4cf;background:transparent;color:inherit;font:inherit;font-size:14px;margin:4px 2px;border-radius:8px;cursor:pointer}button[aria-pressed=true]{background:#204d41;color:#fff}
 main{display:flex;align-items:start;gap:22px;overflow-x:auto}article{width:${query.width}px;flex:none}figure{margin:0;text-align:center}img{vertical-align:top}summary{cursor:pointer;font-weight:600;margin:14px 0}details{font-size:14px}i{display:inline-block;width:16px;height:16px;vertical-align:middle;margin-right:6px}ul{padding:0;list-style:none}
 </style><small>画面观察　/　${query.width} × ${query.height}　·　${escape(query.state)}　·　${query.textScale * 100}%</small>
 <h1>${escape(query.task)}</h1><p>先在原尺寸下判断画面重点与阅读顺序，再展开测量。色块面积和几何重心不能代替审美判断。</p>
 ${report.alignment?.status === 'mismatch' ? '<p>实际内容与要求的状态不同，暂不并排比较。请核对角色数量、状态顺序及可见范围。</p>' : report.alignment?.status === 'unverified' ? '<p>缺少可核实的角色记录，本次只显示当前画面。</p>' : ''}
 <nav>${['原尺寸', '缩略图', '灰度', '模糊'].map((t, i) => '<button aria-pressed="' + (i === 0) + '">' + t + '</button>').join('')}</nav>
 <p>${{ missing: '没有同条件参照。', 'project-only': '只有项目内参照，缺少专家示例。', 'expert-supplied': '有外部标注的专家示例，仍需独立判断。' }[report.coverage]}</p>
 <p>${subject.probe ? '回放证据　' + escape(subject.probe) + '。请另查操作步骤与失败状态。' : '仅存档图片，未验证启动和交互。'}</p>
 <main>${[subject, ...references].map(column).join('')}</main>
 <script>const tabs=[...document.querySelectorAll("button")];tabs.forEach((b,i)=>b.onclick=()=>{tabs.forEach((t,j)=>t.setAttribute('aria-pressed',i===j));document.querySelectorAll("figure").forEach(f=>[...f.children].forEach((img,j)=>img.hidden=i!==j))})</script></html>`;
}
