// A comma or space separates components only outside functions and quoted names.
function motionItems(value        )             {
  const items             = [];
  let item           = [];
  let depth = 0;
  let quote = '';
  let start = 0;
  for (let i = 0; i <= value.length; i++) {
    const ch = value[i] ?? ',';
    if (ch === '\\') {
      i++;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (depth === 0 && (ch === ',' || /\s/.test(ch))) {
      if (i > start) item.push(value.slice(start, i));
      if (ch === ',') {
        items.push(item);
        item = [];
      }
      start = i + 1;
    }
  }
  return items;
}

function normalizeCurve(value        )         {
  return value.toLowerCase().replace(/\s+/g, '').replace(/-?(?:\d*\.)?\d+/g, n => String(Number(n)));
}

export function motionChecker(durations                   , curves                   ) {
  const allowed = new Set(curves.map(normalizeCurve));
  return (prop        , value        )           => {
    const errors           = [];
    for (const item of motionItems(value.replace(/\s*!important\s*$/i, ''))) {
      // CSS assigns the first time to duration, the second to delay.
      // Treat duration tokens as occupying a slot, not an exemption for the list.
      let sawDuration = false;
      for (const token of item) {
        if (allowed.size && /^cubic-bezier\(/i.test(token) && !allowed.has(normalizeCurve(token))) {
          errors.push(token);
        }
        if (sawDuration || prop.endsWith('timing-function')) continue;
        if (/^var\(\s*--dur(?:ation)?[-,)\s]/i.test(token) ||
            /^var\([^,]+,\s*[\d.]+m?s\s*\)$/i.test(token) ||
            /^(?:calc|min|max|clamp)\(/i.test(token)) {
          sawDuration = true;
          continue;
        }
        const time = /^([+-]?(?:\d*\.)?\d+(?:e[+-]?\d+)?)(ms|s)$/i.exec(token);
        if (!time) continue;
        sawDuration = true;
        const ms = Number(time[1]) * (time[2]?.toLowerCase() === 's' ? 1000 : 1);
        if (ms < 0 || (ms !== 0 && durations.length && !durations.some(d => Math.abs(d - ms) <= 5))) {
          errors.push(token);
        }
      }
    }
    return errors;
  };
}
