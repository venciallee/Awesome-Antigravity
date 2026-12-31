import test from 'node:test';
import assert from 'node:assert/strict';
import { cgMode, designPrompt } from '../ui/ue/design-mode.ts';

test('route only explicit Game & CG modes, leaving normal Ask and Banana intact', () => {
  for (const mode of ['game', 'cg', 'transition']) {
    assert.equal(designPrompt('/design Show a bird', cgMode(mode), false), '/design-cg ' + mode + ' Show a bird');
  }
  for (const text of ['unknown', '__proto__', 'constructor', '']) assert.equal(cgMode(text), undefined);
  assert.equal(designPrompt('  ', 'game', true), '');
  assert.equal(designPrompt('Follow a running dog', cgMode('auto'), false), '/design-cg Follow a running dog');
  assert.equal(designPrompt('/design-cg cg Turn', 'auto', false), '/design-cg cg Turn');
  assert.equal(designPrompt('/design Move left', undefined, true), '/design banana Move left');
  assert.equal(designPrompt('Move left', undefined, false), 'Move left');
  assert.equal(designPrompt('/design banana tea', 'cg', true), '/design banana tea');
  assert.equal(designPrompt('/design-cg game Run', 'cg', false), '/design-cg game Run');
  assert.equal(designPrompt('/design-cg', 'cg', true), '/design-cg');
  for (const mode of ['auto', 'game', 'cg', 'transition'] as const) {
    const ordinary = designPrompt('跑步', mode, false);
    assert.doesNotMatch(ordinary, /Banana/);
    const enabled = designPrompt('跑步', mode, true);
    assert.ok(enabled.startsWith(ordinary + '\nUse Banana Design to generate concept art first.'));
    assert.match(enabled, /Then build the playable game or replayable animation/);
  }
});
