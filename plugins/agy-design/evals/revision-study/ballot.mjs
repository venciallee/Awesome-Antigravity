import { randomInt, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { check, json, save } from '../visual/core.mjs';
import { dimensions } from './analysis.mjs';
import { hash } from './baseline.mjs';

// Embed a presentation only. The mapping and the answers remain with the coordinator.
function screen(items, token, reading, diagnostic) {
  const $ = (id) => document.getElementById(id);
  let i = 0,
    started,
    step,
    result;
  const answers = [];
  const expand = $('expand');
  if (expand) expand.onchange = () => $('frames').classList.toggle('expanded', expand.checked);
  const names = {
    craft: '整体视觉更好',
    task: '更利于完成任务',
    delivery: '更愿意交付',
    color: '配色更协调',
    type: '排版更易读',
  };
  const buttons = ['左侧', '右侧', '相当', '都不选'];
  function next() {
    if (i === items.length) {
      $('app').replaceChildren();
      const a = document.createElement('a');
      a.textContent = '保存本轮记录';
      a.download = token + '.json';
      a.href = URL.createObjectURL(
        new Blob([JSON.stringify({ token, answers })], { type: 'application/json' }),
      );
      $('app').append(a);
      return;
    }
    const x = items[i];
    $('title').textContent = i + 1 + ' / ' + items.length + '　' + (reading ? '准备好后开始计时' : x.task);
    $('frames').replaceChildren();
    $('fields').replaceChildren();
    result = { ticket: x.ticket };
    step = 0;
    if (reading) {
      $('go').textContent = '开始阅读';
      return;
    }
    renderFrames(x);
    fields(diagnostic ? ['craft','task'] : ['craft', 'task', 'delivery']);
    $('go').textContent = '锁定选择，继续分项评价';
    $('go').disabled = true;
    Promise.all(Array.from(document.images, im => im.decode())).then(() => {
      $('go').disabled = false;
    }).catch(() => {
      $('go').textContent = '图片加载失败，无法提交';
    });
  }
  function fields(keys) {
    const group = $('fields');
    group.replaceChildren();
    for (const k of keys) {
      const row = document.createElement('fieldset');
      const label = document.createElement('legend');
      label.textContent = names[k];
      row.append(label);
      buttons.forEach((name, j) => {
        const l = document.createElement('label');
        const input = document.createElement('input');
        input.type = 'radio';
        input.name = k;
        input.required = true;
        input.value = String(j);
        l.append(input, name);
        row.append(l);
      });
      group.append(row);
    }
  }
  function renderFrames(x) {
    for (const [j, label] of x.states.entries()) {
      const figure = document.createElement('figure');
      const title = document.createElement('figcaption');
      title.textContent = label;
      figure.append(title);
      for (const side of x.pics) {
        const im = new Image();
        im.src = side[j];
        im.alt = label;
        im.title = label;
        figure.append(im);
      }
      $('frames').append(figure);
    }
  }
  $('form').onsubmit = async (e) => {
    e.preventDefault();
    if ($('go').disabled) return;
    const x = items[i];
    if (reading && !step) {
      $('go').disabled = true;
      $('frames').hidden = true;
      renderFrames(x);
      await Promise.all(Array.from(document.images, (im) => im.decode()));
      $('title').textContent = x.task;
      $('frames').hidden = false;
      const field = document.createElement('input');
      field.required = true;
      field.name = 'answer';
      field.placeholder = '输入答案';
      field.autocomplete = 'off';
      $('fields').append(field);
      $('go').textContent = '提交答案';
      $('go').disabled = false;
      step = 1;
      started = performance.now();
      return;
    }
    const selected = Object.fromEntries(new FormData(e.target));
    if (reading) {
      result.answer = selected.answer;
      result.ms = Math.round(performance.now() - started);
    } else if (!step) {
      result.first = selected;
      step = 1;
      fields(['color', 'type']);
      $('go').textContent = '提交分项评价';
      return;
    } else result.second = selected;
    answers.push(result);
    i++;
    next();
    window.scrollTo(0, 0);
  };
  next();
}
export function page(items, token, reading, responsive = false, diagnostic = false) {
  const safe = (x) => JSON.stringify(x).replaceAll('<', '\\u003c');
  return `<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
 <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline';script-src 'unsafe-inline';form-action 'none'">
 <title>阅读与界面评审</title><style>
 body{background:#f5f4ef;color:#202828;margin:0;font:16px/1.6 system-ui}main{max-width:900px;margin:auto;padding:20px 14px}
 header{position:sticky;top:0;background:#f5f4ef;padding:12px 0;border-bottom:1px solid #ccc;font-weight:600}
 figure{margin:16px 0 32px;text-align:center;overflow:auto;white-space:nowrap}img{vertical-align:top;margin:5px;border-radius:8px}
 fieldset{border:0;border-top:1px solid #ced3ce;padding:12px 0;margin:10px 0}legend{font-weight:600}label{display:inline-block;margin:5px 16px 6px 0}
 input,button,a{font:inherit;padding:12px}button,a{background:#194d45;color:white;border:0;border-radius:9px;display:inline-block;margin-top:12px}
 ${responsive ? 'main{max-width:1080px}figure{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;align-items:start}figcaption{grid-column:1/-1;white-space:normal}figure img{display:block;max-width:100%;margin:0 auto}header{z-index:1}#frames.expanded figure{display:block}#frames.expanded img{max-width:none;margin:8px auto}' : ''}
 </style><main id="app">${diagnostic?'<small>仅比较画面和任务信息，不用于交付验收。</small>':''}<header id="title"></header>${responsive ? '<label><input type="checkbox" id="expand"> 逐张查看原图</label>' : ''}<div id="frames"></div><form id="form"><div id="fields"></div><button id="go"></button></form></main>
 <script>(${screen.toString()})(${safe(items)},${safe(token)},${reading},${diagnostic})</script></html>`;
}
export function issue(dir, person, kind, entries, out) {
  check(
    /^[a-z0-9-]{4,48}$/.test(person) && ['panel', 'confirm', 'reading'].includes(kind),
    'Use a unique anonymous participant code and role',
  );
  const keys = join(dir, 'keys');
  mkdirSync(keys, { recursive: true, mode: 0o700 });
  const prior = readdirSync(keys).map((f) => json(join(keys, f)));
  check(!prior.some((k) => k.person === person), 'Separate readers, judges and re-reviewers');
  const token = randomUUID(),
    map = [],
    items = [];
  const seen = new Set();
  for (const e of entries) {
    check(!seen.has(e.id), 'One pair per task and participant');
    seen.add(e.id);
    const ticket = randomUUID(),
      swap = randomInt(2);
    const pics = swap ? [e.pics[1], e.pics[0]] : e.pics;
    const reading = kind === 'reading';
    map.push({ id: e.id, arm: e.arm, stamp: e.stamp, ticket, swap });
    items.splice(randomInt(items.length + 1), 0, {
      ticket,
      task: reading ? e.question : e.task,
      states: reading ? e.states.slice(2) : e.states,
      pics: reading ? [pics[0].slice(2)] : pics,
    });
  }
  check(items.length, 'No eligible pairs');
  save(join(keys, token + '.json'), { token, person, kind, map });
  const diagnostic = entries.every(e=>e.arm==='diagnostic');
  save(out, page(items, token, kind === 'reading', diagnostic || entries.every(e=>e.arm==='revision'),diagnostic));
  return token;
}
export function decode(key, response) {
  check(key.token === response.token && response.answers.length === key.map.length, 'Unmatched assignment');
  return key.map.map((m) => {
    const a = response.answers.filter((x) => x.ticket === m.ticket);
    check(a.length === 1, 'Missing or repeated ticket');
    const { first, second, ms, answer } = a[0];
    const record = { ...m, person: key.person, kind: key.kind };
    if (key.kind === 'reading') {
      check(
        Number.isSafeInteger(ms) && ms > 0 && typeof answer === 'string' && answer.trim(),
        'Incomplete reading',
      );
      return { ...record, ms, answer, side: m.swap ? 'after' : 'before' };
    }
    const labels = m.swap ? ['after', 'before', 'tie', 'neither'] : ['before', 'after', 'tie', 'neither'];
    for (const [i, k] of dimensions.entries()) {
      if (m.arm==='diagnostic' && k==='delivery') {
        check(first?.delivery === undefined, 'A diagnostic cannot include a delivery vote');
        continue;
      }
      const v = (i < 3 ? first : second)?.[k];
      check(['0', '1', '2', '3'].includes(v), 'Expected locked primary and secondary choices');
      record[k] = labels[Number(v)];
    }
    return record;
  });
}
export function receive(dir, response) {
  check(/^[0-9a-f-]{36}$/.test(response.token), 'Invalid ticket');
  const key = json(join(dir, 'keys', response.token + '.json'));
  const votes = decode(key, response);
  const folder = join(dir, 'votes');
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  save(join(folder, response.token + '.json'), { key: hash(key), response });
  return votes.length;
}
export function votes(dir) {
  const folder = join(dir, 'votes');
  return !existsSync(folder)
    ? []
    : readdirSync(folder).flatMap((file) => {
        const v = json(join(folder, file)),
          key = json(join(dir, 'keys', file));
        check(hash(key) === v.key, 'Changed assignment');
        return decode(key, v.response);
      });
}
