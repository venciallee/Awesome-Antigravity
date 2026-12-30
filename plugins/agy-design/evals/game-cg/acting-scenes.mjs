// Small deterministic probes of the briefs. The verifier sees only the rendered preview.
const body = '<canvas width="320" height="180" style="position:relative;display:block"></canvas>';

export const actingScenes = {
  G06: {
    body, duration: 1200, actions: ['step', 'stop', 'reset'],
    run({ $, clock, seek, onAction, show }) {
      const ctx = $('canvas').getContext('2d');
      let moving = false, stop = false;
      clock(ms => {
        const t = moving ? ms : 0;
        const roll = Math.min(1, Math.max(0, (t - 300) / 300));
        const swing = Math.sin(Math.PI * Math.max(0, (t - 600) / 600));
        const dx = 120 * Math.max(0, (t - 600) / 600);
        ctx.fillStyle = '#182438';
        ctx.fillRect(0, 0, 320, 180);
        ctx.fillStyle = '#526778';
        ctx.fillRect(0, 141, 320, 39);
        ctx.fillStyle = '#8debd1';
        for (const x of [116, 236]) ctx.fillRect(x, 141, 4, 39);
        ctx.fillStyle = '#6986a8';
        ctx.fillRect(152, 106, 26, 35);
        ctx.save();
        ctx.translate(118 + dx, 141 - 38 * swing);
        ctx.rotate(0.42 * roll * (1 - dx / 120));
        ctx.fillStyle = '#df754a';
        ctx.fillRect(-52, -36, 29, 31);
        ctx.fillRect(-52, -18, 52, 12);
        ctx.fillStyle = '#ffc66d';
        ctx.fillRect(-52, -7, 46, 7);
        ctx.fillStyle = '#fff2d8';
        ctx.fillRect(-6, -7, 6, 7);
        ctx.restore();
        show(!moving ? 'ready' : stop && t === 1200 ? 'settled' : 'moving');
      });
      onAction('step', () => { moving = true; stop = false; seek(0); });
      onAction('stop', () => { stop = true; });
      onAction('reset', () => { moving = stop = false; seek(0); });
    },
  },
  G07: {
    body, duration: 1200, actions: ['west', 'east', 'left', 'right'],
    run({ $, clock, seek, onAction, show }) {
      const ctx = $('canvas').getContext('2d');
      let goal = -1;
      clock(t => {
        ctx.fillStyle = '#182438';
        ctx.fillRect(0, 0, 320, 180);
        ctx.fillStyle = '#336877';
        for (const x of [10, 265]) ctx.fillRect(x, 38, 45, 108);
        const turn = goal * Math.min(18, Math.max(0, (t - 600) / 20));
        ctx.fillStyle = '#c6805a';
        ctx.fillRect(88 + turn, 27, 144, 110);
        const aim = goal * Math.min(12, t / 20);
        for (const x of [128, 192]) {
          ctx.fillStyle = '#ffe9ce';
          ctx.fillRect(x + turn - 22, 62, 44, 24);
          ctx.fillStyle = '#10151d';
          ctx.fillRect(x + turn + aim - 6, 66, 12, 16);
        }
        show('choose');
      });
      onAction('west', () => { goal = -1; seek(0); });
      onAction('east', () => { goal = 1; seek(0); });
      onAction('left', () => show(goal === -1 ? 'safe' : 'retry'));
      onAction('right', () => show(goal === 1 ? 'safe' : 'retry'));
    },
  },
  C06: {
    body, duration: 1800, actions: ['open', 'guarded'],
    run({ $, clock, seek, onAction }) {
      const ctx = $('canvas').getContext('2d');
      let guarded = false;
      clock(t => {
        const smile = Math.max(0, Math.min(1, (t - 900) / 450));
        const lift = guarded ? 1 : 8;
        const blink = Math.max(0, 1 - Math.abs(t - 700) / 120);
        ctx.fillStyle = '#182438';
        ctx.fillRect(0, 0, 320, 180);
        ctx.fillStyle = '#efaa78';
        ctx.beginPath();
        ctx.ellipse(160, 90, 114, 88, 0, 0, Math.PI * 2);
        ctx.fill();
        for (const x of [112, 208]) {
          const lid = (30 - lift * smile) * (1 - blink);
          ctx.save();
          ctx.beginPath();
          ctx.rect(x - 30, 91 - lift * smile - lid, 60, lid);
          ctx.clip();
          ctx.fillStyle = '#fff6e5';
          ctx.fillRect(x - 30, 61, 60, 30);
          ctx.fillStyle = '#183e44';
          ctx.fillRect(x + 1, 61, 16, 30);
          ctx.restore();
          ctx.fillStyle = '#412833';
          ctx.fillRect(x - 30, 87 - lift * smile - lid, 60, 4);
          ctx.fillStyle = '#de755f';
          ctx.fillRect(x - 20, 102 - lift * smile, 40, 9);
        }
        const rise = smile * (guarded ? 5 : 16);
        ctx.strokeStyle = '#842f43';
        ctx.lineWidth = 5;
        ctx.beginPath();
        ctx.moveTo(126, 137 - rise);
        ctx.quadraticCurveTo(160, 138 + rise, 194, 137 - rise);
        ctx.stroke();
      });
      onAction('open', () => { guarded = false; seek(0); });
      onAction('guarded', () => { guarded = true; seek(0); });
    },
  },
  C07: {
    body, duration: 2000,
    run({ $, clock }) {
      const ctx = $('canvas').getContext('2d');
      clock(t => {
        const direction = t / 1000 - 1;
        const blocked = Math.abs(direction) < 0.2;
        ctx.fillStyle = '#182438';
        ctx.fillRect(0, 0, 320, 180);
        ctx.fillStyle = '#4c6770';
        ctx.fillRect(0, 108, 320, 72);
        ctx.fillStyle = '#101724';
        for (const x of [82, 231]) {
          ctx.beginPath();
          ctx.ellipse(x - direction * 32, 138, blocked ? 19 : 32, 9, 0, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = '#7498ac';
        ctx.beginPath();
        ctx.arc(82, 94, 42, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#b57453';
        ctx.fillRect(195, 56, 72, 80);
        if (blocked) return;
        ctx.fillStyle = '#fff2ce';
        ctx.beginPath();
        ctx.arc(82 + direction * 20, 77, 7, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#df9e6d';
        ctx.fillRect(216 + direction * 17, 62, 30, 68);
      });
    },
  },
  X03: {
    body, duration: 1600, actions: ['lift', 'cancel', 'move'],
    run({ $, clock, seek, onAction, show }) {
      const ctx = $('canvas').getContext('2d');
      let far = false, time = 0, returning = false, from = 0, lifting = false;
      clock(t => {
        time = returning ? Math.max(0, from - t) : lifting ? t : 0;
        const gap = 24 * Math.max(0, 1 - time / 500);
        const rise = 70 * Math.max(0, Math.min(1, (time - 600) / 800));
        const x = far ? 245 : 125;
        ctx.fillStyle = '#182438';
        ctx.fillRect(0, 0, 320, 180);
        ctx.fillStyle = '#65cbbc';
        ctx.fillRect(x - 53, 143, 106, 15);
        ctx.fillStyle = '#ffc275';
        ctx.fillRect(x - 21, 101 - rise, 42, 42);
        ctx.fillStyle = '#9faabc';
        ctx.fillRect(66, 77 - rise, 118, 12);
        ctx.fillStyle = '#e5744d';
        for (const edge of [90 - gap, 146 + gap]) ctx.fillRect(edge, 86 - rise, 14, 45);
        show(far ? 'out' : rise ? 'held' : 'seated');
      });
      onAction('lift', () => {
        if (far || time) return;
        lifting = true;
        returning = false;
        seek(0);
      });
      onAction('cancel', () => {
        if (returning) return;
        from = time;
        returning = true;
        lifting = false;
        seek(0);
      });
      onAction('move', () => {
        if (time) return;
        far = !far;
        lifting = returning = false;
        seek(0);
      });
    },
  },
};
