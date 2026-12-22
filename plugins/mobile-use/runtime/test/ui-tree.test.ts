import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parseAndroidUiAutomatorXml,
  parseIosAccessibilityTree,
  pruneUiTree,
  StaleRefError,
  UiTreeCache,
} from '../src/drivers/ui-tree.ts';

const SAMPLE_ANDROID_XML = `<?xml version="1.0" encoding="UTF-8"?>
<hierarchy rotation="0">
  <node index="0" text="" resource-id="" class="android.widget.FrameLayout" content-desc="" clickable="false" enabled="true" visible-to-user="true" bounds="[0,0][1080,2400]">
    <node index="1" text="Send" resource-id="com.example.demoapp:id/send_btn" class="android.widget.Button" content-desc="Send message" clickable="true" enabled="true" visible-to-user="true" bounds="[864,2160][1080,2400]" />
    <node index="2" text="Hidden item" resource-id="com.example.demoapp:id/hidden" class="android.widget.TextView" content-desc="" clickable="false" enabled="true" visible-to-user="false" bounds="[0,0][200,100]" />
  </node>
</hierarchy>`;

test('parseAndroidUiAutomatorXml normalizes bounds and pruneUiTree filters invisible nodes', () => {
  const raw = parseAndroidUiAutomatorXml(SAMPLE_ANDROID_XML, { width: 1080, height: 2400 });
  assert.equal(raw.length, 3);

  const snap = pruneUiTree(raw, {
    platform: 'android',
    deviceId: 'emulator-5554',
    treeVersion: 1,
  });

  // FrameLayout (non-interactive, no text) and Hidden item (visible=false) are pruned
  assert.equal(snap.returnedNodes, 1);
  const btn = snap.nodes[0]!;
  assert.equal(btn.ref, '@e1');
  assert.equal(btn.role, 'Button');
  assert.equal(btn.label, 'Send message');
  assert.equal(btn.testId, 'com.example.demoapp:id/send_btn');
  assert.deepEqual(btn.center, [0.9, 0.95]);
});

test('parseIosAccessibilityTree handles normalized and point frames and caps at 150 nodes', () => {
  const children = Array.from({ length: 180 }, (_, i) => ({
    role: 'Button',
    label: `Row ${i + 1}`,
    identifier: `row_${i + 1}`,
    frame: { x: 10, y: i * 4, width: 100, height: 40 },
  }));

  const raw = parseIosAccessibilityTree({ role: 'Application', children }, { width: 400, height: 800 });
  const snap = pruneUiTree(raw, {
    platform: 'ios',
    deviceId: 'SIM-1',
    treeVersion: 2,
  });

  assert.equal(snap.returnedNodes, 150);
  assert.equal(snap.truncated, true);
  assert.equal(snap.formattedLines.length, 150);

  const filtered = pruneUiTree(raw, {
    platform: 'ios',
    deviceId: 'SIM-1',
    treeVersion: 3,
    filter: 'Row 42',
  });
  assert.equal(filtered.returnedNodes, 1);
  assert.equal(filtered.nodes[0]!.label, 'Row 42');

  const withSwitch = parseIosAccessibilityTree(
    [{ AXType: 'AXCheckBox', AXLabel: 'Auto-Correction', AXValue: 1, frame: { x: 10, y: 100, width: 300, height: 44 } }],
    { width: 400, height: 800 },
  );
  assert.equal(withSwitch[0]!.text, '1');
});

test('UiTreeCache resolves refs and throws StaleRefError when expired or missing', () => {
  const cache = new UiTreeCache();
  assert.throws(
    () => cache.resolveNode('android', 'emulator-5554', { ref: '@e1' }),
    (err: unknown) => err instanceof StaleRefError && err.code === 'STALE_REF',
  );

  const raw = parseAndroidUiAutomatorXml(SAMPLE_ANDROID_XML, { width: 1080, height: 2400 });
  cache.set(pruneUiTree(raw, { platform: 'android', deviceId: 'emulator-5554', treeVersion: 1 }));

  const resolved = cache.resolveNode('android', 'emulator-5554', { ref: '@e1' });
  assert.equal(resolved.text, 'Send');

  const byText = cache.resolveNode('android', 'emulator-5554', { text: 'send message' });
  assert.equal(byText.ref, '@e1');

  cache.invalidate('android', 'emulator-5554');
  assert.throws(
    () => cache.resolveNode('android', 'emulator-5554', { ref: '@e1' }),
    (err: unknown) => err instanceof StaleRefError,
  );
});
