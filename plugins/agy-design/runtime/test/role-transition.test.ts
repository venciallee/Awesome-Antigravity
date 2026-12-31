import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RawCdpClient, findChromiumBinary } from '../src/export/cdp.ts';
import { readRelationships } from '../src/eval/continuity.ts';
import { factIdentity } from '../src/eval/frame-facts.ts';
import { describeRole } from '../src/eval/role-states.ts';
import { isRoleColor } from '../src/shared/role-color.ts';

test('a color dependency probe leaves no synthetic transitions on the control or its text', {
  skip: !findChromiumBinary(),
}, async () => {
  const c = new RawCdpClient({width:360,height:680});
  try {
    await c.launch();
    await c.setContent('<style>:root{--ag-inherited-paper:#ececec}button,span{background:var(--ag-inherited-paper);transition:background-color 5s linear}button:hover{outline:0}</style>'+
      '<button data-design-role="action"><span>Save</span></button>');
    const inspect = () => c.evaluate(`(() => {
      const style = e => getComputedStyle(e).backgroundColor;
      const paints = [...document.querySelectorAll('button,span')].map(style);
      return {paints,animations:document.getAnimations().length,sheets:document.adoptedStyleSheets.length};
    })()`);
    const original = await inspect();
    const frame = await c.evaluate<ReturnType<typeof readRelationships>>(
      '('+readRelationships.toString()+')(["--ag-inherited-paper"],'+
      [factIdentity,isRoleColor,describeRole].map(f=>f.toString()).join(',')+')',
    );
    assert.deepEqual(await inspect(), original);
    assert.deepEqual(frame.items[0]?.response,[false,true]);
    // Transitions in the design must still work after measuring it.
    await c.evaluate('document.documentElement.style.setProperty("--ag-inherited-paper","#345678")');
    const next = await inspect() as {animations:number};
    assert.equal(next.animations,2);
  } finally {
    await c.close();
  }
});
