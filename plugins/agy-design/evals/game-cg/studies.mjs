// Small visible controls for the additional development cases. The reviewer
// still has to judge performance, optical plausibility and the full brief.
export const studies = {
  G06: {
    duration: 1000,
    body: '<i class="torso"></i><i class="paw"></i><i class="stone"></i>',
    run({ $, clock }) {
      $('.stone').style.cssText = 'left:94px;top:147px;background:silver';
      clock(t => {
        const travel = t * 0.16;
        const swing = Math.max(0, (t - 500) / 500);
        $('.torso').style.cssText = 'left:' + (44 + travel) + 'px;top:60px;width:80px';
        $('.paw').style.cssText = 'left:' + (94 + swing * 152) + 'px;top:' +
          (117 - 48 * Math.sin(Math.PI * swing)) + 'px;background:orange';
      });
    },
  },
  G07: {
    duration: 1000, actions: ['left', 'right'],
    body: '<i class="head"></i><i class="eye"></i>',
    run({ $, clock, show, onAction }) {
      clock(t => {
        const turn = Math.min(52, Math.max(0, t - 400) * 0.14);
        $('.head').style.cssText = 'left:' + (110 + turn) + 'px;top:35px;width:88px;height:94px';
        $('.eye').style.cssText = 'background:white;top:56px;left:' +
          (136 + turn + Math.min(28, t * 0.14)) + 'px';
      });
      onAction('left', () => show('locked'));
      onAction('right', () => show('open'));
    },
  },
  C06: {
    duration: 1400,
    body: '<i class="brow"></i><i class="shoulders"></i><i style="left:148px;top:66px"></i>',
    run({ $, clock }) {
      clock(t => {
        const reaction = Math.min(1, t / 200, Math.max(0, (1200 - t) / 500));
        const tension = Math.min(1, Math.max(0, t - 260) / 240, Math.max(0, (1300 - t) / 600));
        $('.brow').style.cssText = 'background:white;left:140px;width:40px;height:6px;top:' + (52 - reaction * 28) + 'px';
        $('.shoulders').style.cssText = 'left:91px;width:138px;top:' + (129 - tension * 30) + 'px';
      });
    },
  },
  C07: {
    duration: 1000, actions: ['move','shade','right'],
    body: '<canvas width="320" height="180" style="position:absolute;inset:0"></canvas>',
    run({ $, onAction }) {
      // Orthographic mirror sphere. Reflect rays against a white cylindrical
      // cup in front of it. The flag blocks only the direct specular term.
      const ctx = $('canvas').getContext('2d');
      let cup = -2, light = -0.42, blocked = false;
      function paint() {
        ctx.fillStyle = '#111927'; ctx.fillRect(0,0,320,180);
        ctx.fillStyle = '#efebe2'; ctx.fillRect(92 + cup * 22,54,34,68);
        const pixels = ctx.createImageData(140,140);
        for (let i = 0; i < 19600; i++) {
          const x = (i % 140 - 69.5) / 70, y = (Math.floor(i / 140) - 69.5) / 70;
          const z = Math.sqrt(1 - x*x - y*y);
          if (!(z > 0)) continue;
          const dx = 2*x*z, dy = 2*y*z, dz = 2*z*z - 1;
          const a = dx*dx + dz*dz, b = (x-cup)*dx + (z-3)*dz;
          const dist = (-b - Math.sqrt(b*b - a*((x-cup)**2 + (z-3)**2 - 0.45**2))) / a;
          const reflected = dist > 0 && Math.abs(y + dist*dy) < 0.82;
          const gloss = blocked ? 0 : 235 * Math.exp(-180 * ((x-light)**2 + (y+0.48)**2));
          const c = (reflected ? 192 : 52 - 28*y) + gloss;
          pixels.data.set([c,c+5,c+12,255],4*i);
        }
        ctx.putImageData(pixels,160,20);
      }
      onAction('move', () => { cup = -0.85; paint(); });
      onAction('shade', () => { blocked = true; paint(); });
      onAction('right', () => { light = 0.42; blocked = false; paint(); });
      paint();
    },
  },
  C08: {
    duration: 1000, actions: ['enter','exit','critical','beyond'],
    body: '<canvas width="320" height="180" style="position:absolute;inset:0"></canvas>',
    run({ $, onAction, show }) {
      const c = $('canvas').getContext('2d');
      function ray(angle, from, to) {
        const a = angle*Math.PI/180, s = from/to*Math.sin(a);
        c.fillStyle = '#112338'; c.fillRect(0,0,320,90);
        c.fillStyle = '#13415f'; c.fillRect(0,90,320,90);
        c.fillStyle = '#9eb0bb'; c.fillRect(159,0,2,180);
        c.beginPath(); c.moveTo(160-80*Math.sin(a),90-80*Math.cos(a)); c.lineTo(160,90);
        if (s > 1) c.lineTo(160+80*Math.sin(a),90-80*Math.cos(a));
        else c.lineTo(160+80*s,90+80*Math.sqrt(1-s*s));
        c.lineWidth=4; c.strokeStyle='#ffe968'; c.stroke();
        show(s > 1 ? 'TIR' : (Math.asin(s)*180/Math.PI).toFixed(2));
      }
      onAction('enter', () => ray(30,1,1.5));
      onAction('exit', () => ray(30,1.5,1));
      onAction('critical', () => ray(40,1.5,1));
      onAction('beyond', () => ray(45,1.5,1));
      ray(30,1,1.5);
    },
  },
  C09: {
    duration: 1000, actions: ['mesh','samples'],
    body: '<canvas width="320" height="180" style="position:absolute;inset:0"></canvas>',
    run({ $, onAction }) {
      const canvas=$('canvas'), c=canvas.getContext('2d');
      let sides=8, scale=1;
      function draw() {
        const tmp=document.createElement('canvas');
        tmp.width=320*scale; tmp.height=180*scale;
        const g=tmp.getContext('2d');
        g.scale(scale,scale);
        g.fillStyle='#101010'; g.fillRect(0,0,320,180);
        g.fillStyle='#fefefe'; g.beginPath();
        for(let i=0;i<sides;i++) g.lineTo(160+132*Math.cos(i*2*Math.PI/sides),90+72*Math.sin(i*2*Math.PI/sides));
        g.closePath(); g.fill();
        c.imageSmoothingQuality='high'; c.drawImage(tmp,0,0,320,180);
      }
      onAction('mesh',()=>{sides=sides===8?128:8;draw()});
      onAction('samples',()=>{scale=scale===1?4:1;draw()});
      draw();
    },
  },
  X03: {
    duration: 1200, actions: ['reach','cancel'],
    body: '<i class="parcel" style="left:160px;top:110px"></i><i class="hand"></i>',
    run({ $, onAction, clock, seek, show }) {
      let active=false;
      clock(t=>{
        const at=active?t:0;
        const lift=Math.max(0,Math.min(68,(at-400)*0.17));
        $('.hand').style.cssText='background:orange;left:'+Math.min(160,40+at*0.3)+'px;top:'+(86-lift)+'px';
        $('.parcel').style.top=(110-lift)+'px';
        show(at>=400?'held':'free');
      });
      onAction('reach',()=>{active=true;seek(0)});
      onAction('cancel',()=>{active=false;seek(0)});
    },
  },
};
