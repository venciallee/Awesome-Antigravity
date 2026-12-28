// Original fictional interface studies. Rebuild the bundled PNGs with local Chromium.
import { RawCdpClient } from '../../runtime/dist/export/cdp.js';
import { writeFileSync } from 'node:fs';

const sheets = {
  orbit: [
    390,
    844,
    '#0d1621',
    '#edf4fd',
    `
  <nav>HARBOR <span>Buoy 04</span></nav>
  <div style="margin-top:76px;text-align:center;color:#9aafbe">NEXT HIGH TIDE</div>
  <div style="margin:36px auto 54px;width:298px;height:298px;border-radius:100%;background:conic-gradient(from 220deg,#79e1d4 0 58%,#293849 58% 78%,transparent 78%);padding:7px">
  <div style="background:#0d1621;border-radius:100%;height:100%;display:grid;place-content:center;text-align:center">
  <small style="color:#79e1d4">IN 2 H 18 MIN</small><b style="font-size:73px;letter-spacing:-4px">17:42</b>3.6 meters</div></div>
  <nav>Low tide<span>23:51　0.8 m</span></nav><nav>First light<span>06:12</span></nav>
  <footer style="background:#79e1d4;color:#10212c;border-radius:30px;text-align:center;padding:18px;margin-top:42px">Set tide alert</footer>`,
  ],
  folio: [
    1200,
    800,
    '#f7f2e7',
    '#28231e',
    `
  <nav>PLATE　/　08 <span>COLLECTION　　 ABOUT　　 INDEX</span></nav>
  <div style="display:flex;gap:48px;align-items:center;height:630px"><section style="width:48%"><small>SPRING SELECTION　·　NO. 08</small>
  <h1 style="font:110px/.91 Georgia,serif;letter-spacing:-6px;margin:42px 0">Paper<br><i>in Motion</i></h1>
  <p style="font:24px/1.45 Georgia,serif;max-width:380px">A study of folding, repetition and the space between two prints.</p>
  <b style="display:inline-block;border-bottom:2px solid;padding-bottom:9px;margin-top:40px">Explore the collection　↗</b></section>
  <svg width="520" height="590" viewBox="0 0 520 590"><rect width="520" height="590" fill="#e84323"/>${Array.from({ length: 18 }, (_, i) => `<ellipse cx="260" cy="305" rx="145" ry="335" fill="none" stroke="#fff0ca" stroke-width="4" transform="rotate(${i * 10} 260 305)"/>`).join('')}</svg></div>`,
  ],
  dispatch: [
    1200,
    800,
    '#fafbf9',
    '#16342d',
    `
  <nav>STAGE / 06 <span>Rehearsals　　 Venues　　 Production</span></nav>
  <h1 style="font-size:52px;margin:30px 0 10px;letter-spacing:-2px">Sound checks</h1><p>Friday 18　 /　 Main building　 /　 Local time</p>
  <div style="margin:24px 0 10px"><nav style="padding-left:190px">${[9, 10, 11, 12, 13, 14, 15].map((h) => `<span>${h}:00</span>`).join('')}</nav>
  ${['Main stage', 'Studio', 'Courtyard', 'Balcony'].map((s, i) => `<nav><b style="width:190px">${s}</b><div style="flex:1;background:repeating-linear-gradient(to right,#d4dfda 0 1px,transparent 1px 16.66%);padding:2px 0"><div style="padding:14px;margin-left:${[0, 33.33, 50, 16.66][i]}%;width:${[48, 33, 48, 32][i]}%;background:${i === 1 ? '#175747;color:white' : '#dce8df'};border-radius:6px">${['Quartet', 'Open · 11:00 – 13:00', 'Brass ensemble', 'Solo piano'][i]}</div></div></nav>`).join('')}</div>
  <nav>Studio　/　2 hours available <span style="padding:14px 24px;background:#c3ed68;border-radius:6px">Book studio　→</span></nav>`,
  ],
  field: [
    390,
    844,
    '#f6f1e5',
    '#253c2c',
    `
  <nav>Field notes <span>03　/　12</span></nav>
  <svg viewBox="0 0 330 335" style="margin:12px 0"><path d="M80 330Q115 170 242 23" stroke="#384932" stroke-width="3" fill="none"/>
  ${Array.from({ length: 8 }, (_, i) => `<path transform="translate(${100 + i * 15 + i * i * 0.46} ${270 - i * 31}) rotate(${i % 2 ? 55 : -54}) scale(${1.1 - i * 0.06})" d="M0 0 Q-42 -55 0 -128 Q41 -57 0 0" fill="${i % 2 ? '#3f6140' : '#84975a'}" />`).join('')}</svg>
  <small>FIG. 03　/　WOODLAND</small><h1 style="font:italic 55px Georgia;margin:18px 0">Understory</h1>
  <p style="font:22px/1.55 Georgia">Below the canopy, a second forest grows in the spaces where sunlight reaches the ground.</p>
  <nav>Read the field guide <span>→</span></nav>`,
  ],
  delta: [
    1200,
    800,
    '#fff',
    '#242333',
    `
  <nav>RESERVOIR　 /　 EAST BANK <span>Weekly report　　 Download ↓</span></nav>
  <p style="margin-top:40px">Water storage　/　Million cubic meters</p>
  <div style="font-size:96px;letter-spacing:-5px">84.2 <span style="font-size:24px;letter-spacing:0;color:#5942be">+6.0 since Monday</span></div>
  <svg viewBox="0 0 1100 355" style="margin-top:40px">
  ${[0, 1, 2, 3].map((i) => `<path stroke="#dddce4" d="M60 ${40 + i * 90}h1010"/><text x="5" y="${45 + i * 90}">${90 - i * 5}</text>`).join('')}
  <path fill="#efecff" d="M60 252L227 215 394 244 561 193 728 160 895 92 1062 144V310H60Z"/>
  <path fill="none" stroke="#5942be" stroke-width="5" d="M60 252L227 215 394 244 561 193 728 160 895 92 1062 144"/>
  <circle cx="895" cy="92" r="8" fill="#5942be"/><text x="854" y="72">Peak 87.1</text></svg>
  <nav style="padding-left:60px">${'Mon Tue Wed Thu Fri Sat Sun'
    .split(' ')
    .map((s) => `<span>${s}</span>`)
    .join('')}</nav>`,
  ],
  signal: [
    1200,
    675,
    '#222222',
    '#f4fbf1',
    `
  <nav>RESEARCH SERIES <span>CHAPTER　03 / 08</span></nav>
  <div style="overflow:hidden;display:flex;margin-top:40px"><b style="font-size:318px;line-height:1;letter-spacing:-28px;padding-right:60px">03</b>
  <div style="flex:1;background:repeating-linear-gradient(115deg,#cff94c 0 23px,transparent 23px 56px)"></div></div>
  <div style="font-size:66px;letter-spacing:-3px;margin-top:40px">The speed of change</div>`,
  ],
};
const client = new RawCdpClient();
try {
  await client.launch();
  for (const [id, [w, h, bg, fg, body]] of Object.entries(sheets)) {
    await client.setViewport(w, h, 1);
    await client.setContent(
      `<!doctype html><style>*{box-sizing:border-box}body{margin:0;background:${bg};color:${fg};padding:${w < 500 ? 26 : 50}px;font: ${w < 500 ? 16 : 18}px Arial,sans-serif}nav{display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid color-mix(in srgb,currentColor 20%,transparent);padding:16px 0;font-size:.88em}small{letter-spacing:2px}svg{display:block}</style>${body}`,
    );
    if (
      await client.evaluate(
        'document.documentElement.scrollHeight>innerHeight || document.documentElement.scrollWidth>innerWidth',
      )
    )
      throw Error('Overflow: ' + id);
    writeFileSync(new URL('./library/' + id + '.png', import.meta.url), await client.screenshot());
    const variation = {
      orbit:
        'body{padding-top:12px}body>div:nth-child(2){margin-top:24px!important}body>div:nth-child(3){margin-bottom:10px!important;transform:scale(.83)}footer{margin-top:22px!important}',
      folio:
        'section{order:2}h1{font:700 86px/.98 Arial!important;letter-spacing:-4px!important}i{font-style:normal}svg{border-radius:260px 260px 0 0}',
      dispatch:
        'body{background:#162822;color:#f4faf4}nav div div{color:#16342d}nav:nth-child(3) div div{color:#fff}nav:last-child span{color:#16342d}h1{font:44px Georgia!important}',
    }[id];
    if (variation) {
      await client.evaluate(
        'document.head.appendChild(document.createElement("style")).textContent=' + JSON.stringify(variation),
      );
      await client.waitReady();
      if (
        await client.evaluate(
          'document.documentElement.scrollHeight>innerHeight || document.documentElement.scrollWidth>innerWidth',
        )
      )
        throw Error('Variant overflow: ' + id);
      writeFileSync(new URL('./library/' + id + '-alt.png', import.meta.url), await client.screenshot());
    }
  }
} finally {
  await client.close();
}
