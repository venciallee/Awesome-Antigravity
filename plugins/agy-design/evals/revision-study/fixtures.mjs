// Synthetic challenge data. These are engineering fixtures, never human judgements.
const domains = [
  [
    'diff',
    'Inspect the change',
    [
      'Garden schedule',
      'Seed catalog',
      'Watering rule',
      'Trail index',
      'Paint palette',
      'Paper sizes',
      'Weekly recipe',
      'Tile layout',
    ],
  ],
  [
    'log',
    'Read the event',
    [
      'Gallery opening',
      'Bird count',
      'Lantern parade',
      'Tide watch',
      'Archive scan',
      'Weather station',
      'Parcel queue',
      'Train departures',
    ],
  ],
  [
    'list',
    'Find the entry',
    [
      'Library returns',
      'Studio classes',
      'Museum passes',
      'Cycling club',
      'Tea tasting',
      'Festival slots',
      'Boat tours',
      'Orchard boxes',
    ],
  ],
];
export function fixtures() {
  return domains.flatMap(([family, verb, topics], k) =>
    topics.map((title, i) => {
      const id = family + '-' + (i + 1),
        seed = 11 + i * 7 + k * 9,
        row = 3 + (i % 4),
        control = i >= 6;
      const key = (n) => [String(seed + n), String(10 + i) + ':' + String(20 + n), '#' + (seed * 10 + n)][k];
      const marker = (n) =>
        [
          ['−', '+'],
          ['!', '✓'],
          ['○', '◆'],
        ][k][n % 2];
      const detail = (n) => {
        const term = title.toLowerCase().replace(' ', '_');
        return [
          'set_' + term + '(batch, options, ' + (seed + n) + ')',
          title + ' · batch ' + n + ' completed in ' + (seed + n) + ' ms',
          title +
            ' / group ' +
            n +
            ' / section ' +
            String.fromCharCode(65 + n) +
            ' / ' +
            (seed + n) +
            ' seats',
        ][k];
      };
      const count = k === 2 ? 26 : 14;
      const rows = Array.from({ length: count }, (_, n) =>
        [
          '<div class="entry" data-ue-id="row-' + n + '">',
          '<b data-ue-id="key-' + n + '">' + key(n) + '</b>',
          '<strong data-ue-id="mark-' + n + '">' + marker(n) + '</strong>',
          '<span data-ue-id="text-' + n + '">' + detail(n) + '</span></div>',
        ].join(''),
      ).join('');
      const w = [320, 360, 375, 390][i % 4],
        dark = (i + k) % 2;
      const board = {
        id: 'reader',
        platform: 'web',
        w,
        h: 740,
        html:
          '<article data-ue-id="reader-page"><h1>' +
          title +
          '</h1><button data-ue-id="details" data-action="inspect">Details</button><p data-ue-id="summary" hidden>' +
          count +
          ' records</p><section data-ue-id="items">' +
          rows +
          '</section></article>',
        css: `article{--paper:${dark ? '#131824' : '#fffefa'};--ink:${dark ? '#f5f6fc' : '#172134'};--inset:16px;--control:${dark ? '#303d59' : '#e2ebff'};padding:var(--inset);background:var(--paper);color:var(--ink);font:1rem/1.5 system-ui;min-height:100%;box-sizing:border-box}
      h1{margin:0 0 8px;font:600 1.25rem/1.3 system-ui}button{font:inherit;min-height:46px;padding:0 16px;border:none;border-radius:12px;color:var(--ink);background:var(--control)}
      section{margin-top:12px;overflow-x:${i % 3 === 1 && !control ? 'hidden' : 'auto'};font:.875rem/1.65 ${k ? 'system-ui' : 'monospace'}}
      .entry{display:flex;align-items:flex-start;border-top:1px solid ${dark ? '#384255' : '#dee0ea'};padding:${4 + (i % 4) * 4}px 0;${control ? '' : 'width:max-content;min-width:100%'}}
      b,strong{flex:none;background:var(--paper);text-align:center}
      b{width:${k ? 3.6 : 2}em}strong{width:1.6em;${i % 3 === 2 && !control ? 'visibility:hidden' : ''}}
      span{min-width:0;${control ? 'overflow-wrap:anywhere' : 'white-space:pre'}}`,
        logicJs: 'onAction("inspect",()=>{boardRoot.querySelector("p").hidden=false})',
      };
      return {
        synthetic: true,
        id,
        family,
        source: id,
        product: title,
        template: family + '-rows',
        needsRevision: !control,
        task: verb + ' for ' + key(row) + '. Read its symbol and last value together.',
        question: 'What number ends the entry for ' + key(row) + ' (ignore units and punctuation)?',
        answer: String(seed + row),
        board,
        focus: row,
        peers: Array.from({ length: count }, (_, n) => ({
          identity: 'key-' + n,
          sign: 'mark-' + n,
          text: 'text-' + n,
          scroller: 'items',
        })),
        interactionChecks: [
          {
            boardId: 'reader',
            click: 'details',
            expect: [{ ueId: 'summary', text: count + ' records', change: 'appears' }],
          },
        ],
      };
    }),
  );
}
