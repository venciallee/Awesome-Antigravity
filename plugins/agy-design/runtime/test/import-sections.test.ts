import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { importFromClaudeDesign, inferSection } from '../src/import/claude-design.ts';
import { readManifest, upsertBoard, ensureDesignWorkspace } from '../src/storage/workspace.ts';
import { migrateTopologyToV2, writeManifestBack } from '../src/storage/topology.ts';
import { studioContext } from '../src/storage/studio-context.ts';

test('a group needs one covering heading in the nearest intersecting row', () => {
  const left = { id: 'west', x: 0, y: -120, w: 960 },
    right = { id: 'east', x: 1000, y: -120, w: 800 };
  const target = { x: 0, y: 0, w: 390 };
  assert.equal(inferSection(target, [left, right]), 'west');
  assert.equal(inferSection(target, [right, left, { ...left, id: 'old', y: -500 }]), 'west');
  for (const b of [
    { ...target, x: 880 },
    { ...target, y: -300 },
    { w: 390, y: 1 },
    { ...target, w: 0 },
  ]) {
    assert.equal(inferSection(b, [left, right]), undefined);
  }
  assert.equal(inferSection(target, [left, { ...left, id: 'other' }]), undefined);
  assert.equal(inferSection(target, [left, { ...left, id: 'narrow', y: -50, w: 160 }]), undefined);
});

for (const version of [1, 2])
  test(
    'native page sections feed continuation without overwriting local placement, format ' + version,
    async (t) => {
      const root = mkdtempSync(join(tmpdir(), 'group-test-')),
        src = mkdtempSync(join(tmpdir(), 'section-bundle-'));
      t.after(() => {
        for (const p of [root, src]) rmSync(p, { recursive: true, force: true });
      });
      ensureDesignWorkspace(root);
      if (version === 2) await migrateTopologyToV2(root);
      const local = readManifest(root);
      local.sections.gallery = {
        id: 'gallery',
        title: 'Keep this',
        x: 33,
        y: -200,
        w: 500,
        h: 100,
        color: '#222222',
      };
      writeManifestBack(root, local);
      const pages = [
        { id: 'a', name: 'Prints' },
        { id: 'b', name: 'Audio' },
      ];
      const annotations = ['a', 'b'].map((page) => ({
        id: 'gallery',
        kind: 'title1',
        x: 0,
        y: -200,
        w: 200,
        maxW: 900,
        page,
        text: 'Gallery ' + page,
      }));
      const artboards = ['first', 'sibling', 'alternative', 'audio'].map((id, i) => ({
        file: id + '.dc.html',
        title: id,
        page: i === 3 ? 'b' : 'a',
        w: 390,
        h: 844,
        x: [0, 450, 1000, 0][i],
        y: 0,
      }));
      for (const board of artboards)
        writeFileSync(join(src, board.file), '<main data-surface-mode="light">Exhibit</main>');
      const save = () =>
        writeFileSync(join(src, 'canvas.json'), JSON.stringify({ pages, artboards, annotations }));
      save();
      const run = () => importFromClaudeDesign(root, { mode: 'bundle', sourcePath: src });
      await run();
      let m = readManifest(root);
      const key = m.boards.first!.sectionId!;
      assert(key && key !== 'gallery');
      assert.equal(m.sections.gallery!.title, 'Keep this');
      assert.equal(m.boards.sibling!.sectionId, key);
      assert.equal(m.boards.alternative!.sectionId, undefined);
      assert.notEqual(m.boards.audio!.sectionId, key);
      assert.equal(m.sections[m.boards.audio!.sectionId!]!.title, 'Gallery b');
      const study = studioContext(root, m, { boardId: 'first', taskKind: 'extend' });
      assert.equal(study.section?.id, key);
      assert.equal(study.referenceSet![0]!.examples[1]!.id, 'sibling');
      const file = join(root, '.design/boards/first.html');
      const original = readFileSync(file);
      await run();
      m = readManifest(root);
      assert.equal(Object.keys(m.sections).length, 3);
      assert.equal(m.boards.first!.sectionId, key);
      upsertBoard(root, { id: 'first', html: original.toString(), sectionId: 'gallery' });
      const customized = readManifest(root);
      customized.sections[key]!.title = 'Local edit';
      writeManifestBack(root,customized);
      annotations.reverse();
      artboards[1]!.page = 'b';
      save();
      await run();
      m = readManifest(root);
      await run();
      m = readManifest(root);
      assert.equal(m.sections[key]!.title, 'Local edit');
      assert.equal(Object.keys(m.sections).length, 3);
      assert.equal(m.sections[m.boards.audio!.sectionId!]!.title, 'Gallery b');
      assert.equal(m.boards.first!.sectionId, 'gallery');
      assert.equal(m.boards.sibling!.sectionId, m.boards.audio!.sectionId);
      assert.deepEqual(readFileSync(file), original);
    },
  );
