import assert from 'node:assert/strict';
import test from 'node:test';
import type { RawUiNode } from '../src/drivers/types.ts';
import { omitSoftKeyboardKeys } from '../src/drivers/ui-tree.ts';
import { AxDiffTracker } from '../src/skydive/ax-diff.ts';

const KEY_HEIGHT = 0.062;

function node(label: string, x: number, y: number, width: number, extra: Partial<RawUiNode> = {}): RawUiNode {
  return {
    role: 'AXButton',
    label,
    visible: true,
    enabled: true,
    interactive: true,
    bounds: { x, y, width, height: KEY_HEIGHT },
    ...extra,
  };
}

const keyRow = (keys: string, x: number, y: number) =>
  [...keys].map((key, i) => node(key, x + i * 0.098, y, 0.098));

/** Geometry and ids match the iOS 27 system keyboard; labels are localized, ids are not. */
function systemKeyboard(rows: [string, string, string]): RawUiNode[] {
  return [
    ...keyRow(rows[0], 0.012, 0.683),
    ...keyRow(rows[1], 0.061, 0.745),
    node('shift', 0.012, 0.807, 0.128, { testId: 'shift' }),
    ...keyRow(rows[2], 0.158, 0.807),
    node('删除', 0.866, 0.807, 0.129, { testId: 'delete' }),
    node('数字', 0.012, 0.868, 0.123, { testId: 'more' }),
    node('表情符号', 0.134, 0.868, 0.123, { testId: 'emoji' }),
    node('选定', 0.257, 0.868, 0.491, { testId: 'space' }),
    node('确认', 0.748, 0.868, 0.246, { testId: 'Search' }),
    node('下一个键盘', 0.021, 0.922, 0.169, { text: 'English (US)' }),
    node('听写', 0.81, 0.921, 0.169, { testId: 'dictation' }),
  ];
}

const LETTERS: [string, string, string] = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'];
const SYMBOLS: [string, string, string] = ['1234567890', '-/:;()$&@"', '.,?!\''];
const labels = (nodes: readonly RawUiNode[]) => nodes.map((n) => n.label);

test('omitSoftKeyboardKeys keeps app controls plus submit/delete and drops the rest of the keyboard', () => {
  const app = [
    node('Search input', 0.02, 0.571, 0.811, { role: 'AXTextField', testId: 'search-input' }),
    node('A', 0.1, 0.3, 0.098),
  ];
  for (const rows of [LETTERS, SYMBOLS]) {
    const kept = omitSoftKeyboardKeys([...app, ...systemKeyboard(rows)]);
    assert.deepEqual(labels(kept), ['Search input', 'A', '删除', '确认']);
  }
});

test('omitSoftKeyboardKeys leaves in-app keypads and letter boards untouched', () => {
  const pinPad = [...keyRow('1234567890', 0.012, 0.7), node('Delete', 0.8, 0.8, 0.12, { testId: 'delete' })];
  assert.deepEqual(omitSoftKeyboardKeys(pinPad), pinPad);

  const wordGame = [
    ...LETTERS.flatMap((row, i) => keyRow(row, 0.012, 0.683 + i * KEY_HEIGHT)),
    node('Enter', 0.012, 0.807, 0.128, { testId: 'enter' }),
    node('Delete', 0.866, 0.807, 0.129, { testId: 'delete' }),
  ];
  assert.deepEqual(omitSoftKeyboardKeys(wordGame), wordGame);
});

test('omitSoftKeyboardKeys keeps app controls that share a system key id or a one-character label', () => {
  const app = [
    node('More options', 0.86, 0.076, 0.1, { testId: 'more' }),
    node('Emoji picker', 0.75, 0.6, 0.08, { testId: 'emoji' }),
    node('+', 0.04, 0.6, 0.08),
  ];
  const kept = omitSoftKeyboardKeys([...app, ...systemKeyboard(LETTERS)]);
  assert.deepEqual(labels(kept), ['More options', 'Emoji picker', '+', '删除', '确认']);
});

test('AxDiffTracker spends its node budget on results listed after the keyboard when asked to omit keys', () => {
  const tree = [
    node('Search input', 0.02, 0.1, 0.811, { role: 'AXTextField', testId: 'search-input' }),
    ...systemKeyboard(LETTERS),
    node('Shell Setup Guide', 0.1, 0.22, 0.8, { testId: 'result-shell-guide' }),
  ];
  const update = (omitSoftKeyboard: boolean) =>
    new AxDiffTracker({ maxNodes: 20, omitSoftKeyboard }).update(tree, { platform: 'ios', deviceId: 'SIM' });

  assert.doesNotMatch(update(false).text, /result-shell-guide/, 'keys exhaust the budget by default');
  const compact = update(true);
  assert.match(compact.text, /result-shell-guide/);
  assert.equal(compact.nodeCount, 4);
});
