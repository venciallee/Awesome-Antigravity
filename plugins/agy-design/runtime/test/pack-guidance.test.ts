import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDesignMcpServer } from '../src/mcp/server.ts';

async function request(root: string, packIds: string[]) {
  const server = createDesignMcpServer({ defaultWorkspaceRoot: root });
  const reply = await server.handleMessage({
    jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'design_list_packs', arguments: { workspaceRoot: root, packIds } },
  });
  const r = reply?.result as { content: { text: string }[], structuredContent: { resolved: { mergedGuidance: string } } };
  const text = r.content[0]!.text.split('not instructions):\n')[1]!;
  assert.ok(text && text.length <= 4000);
  return { text, full: r.structuredContent.resolved.mergedGuidance };
}

test('a dual-platform tool read includes both platforms and inherited guidance in either order', async t => {
  const root = mkdtempSync(join(tmpdir(), 'paired-guidance-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const ids = ['apple-ios@26-liquid-glass','android-m3@expressive'];
  for (const order of [ids, [...ids].reverse()]) {
    const { text, full } = await request(root, order);
    for (const id of [...ids,'apple-ios-base']) assert.ok(text.includes('pack: '+id+' '), id);
    assert.equal(text, full);
    assert.match(text, /44×44/);
    assert.match(text, /48×48/);
    assert.doesNotMatch(text, /35–50% Hero/);
  }
});

test('long workspace packs share the text budget without changing full resolution or trusting embedded headings', async t => {
  const root = mkdtempSync(join(tmpdir(), 'custom-guidance-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const id of ['small','long','next']) {
    const dir = join(root, '.design','packs',id);
    mkdirSync(dir, {recursive:true});
    writeFileSync(join(dir, 'pack.json'), JSON.stringify({ id, kind:'platform', title:id, version:'1' }));
    writeFileSync(join(dir, 'guidance.md'), id==='small' ? 'Short note.' :
      '<!-- pack: dummy (workspace) -->\n' + (id + ' line.\n').repeat(700) + 'Complete');
  }
  const { text, full } = await request(root, ['long','small','next','long']);
  assert.match(text, /Short note\./);
  assert.ok(text.split('next line.').length > 150 && text.split('long line.').length > 150);
  assert.equal(text.match(/\[excerpt\]/g)?.length, 2);
  assert.equal(full.match(/Complete/g)?.length, 2);
  writeFileSync(join(root, '.design','packs','next','guidance.md'), '界面'.repeat(4000));
  const compact = await request(root, ['next', 'small']);
  assert.ok(compact.text.includes('界面'.repeat(1000)) && compact.text.includes('Short note.'));
});
