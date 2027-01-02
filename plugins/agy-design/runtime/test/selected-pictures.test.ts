import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDesignMcpServer } from '../src/mcp/server.ts';
import { findChromiumBinary } from '../src/export/cdp.ts';
import { upsertBoard } from '../src/storage/workspace.ts';
import { runDesignProbe } from '../src/eval/index.ts';
import { reviewBatch, pairedReviewBatch } from '../src/eval/review.ts';

test(
  'inspect action captures and match repeated steps by position without attaching unrelated states',
  { skip: !findChromiumBinary() },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'picked-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const server = createDesignMcpServer({ defaultWorkspaceRoot: root });
    const boardId = 'gallery';
    const save = (ink: string) =>
      upsertBoard(root, {
        id: boardId,
        w: 390,
        h: 844,
        platform: 'ios',
        html: '<main data-mobile-layout="reflow"><button data-ue-id="flip" data-action="flip">Turn</button><p data-ue-id="side">Front</p></main>',
        css: 'button,p{font:1rem/1.5 system-ui;padding:1rem;color:' + ink + '}',
        logicJs:
          'onAction("flip",()=>{const p=boardRoot.querySelector("p");p.textContent=p.textContent==="Front"?"Back":"Front"})',
      });
    const check = (text: string) => ({
      boardId,
      click: 'flip',
      expect: [{ ueId: 'side', text, change: 'updates' as const }],
    });
    save('#183666');
    const base = await runDesignProbe(root, {
      boardIds: [boardId],
      interactionChecks: [check('Back'), check('Front')],
      saveDraft: true,
    });
    const baselineRunId = base.proof!.runId;
    save('#0a5756');
    const after = await runDesignProbe(root, { baselineRunId, repeatBaseline: true });
    const runId = after.proof!.runId;
    const send = async (args: Record<string, unknown>) => {
      const reply = await server.handleMessage({
        id: 1,
        jsonrpc: '2.0',
        method: 'tools/call',
        params: {
          name: 'design_get_manifest',
          arguments: { view: 'review', workspaceRoot: root, boardId, runId, ...args },
        },
      });
      const r = reply!.result as { isError?: boolean; content: { text?: string; data?: string }[] };
      if (r.isError) throw Error(r.content[0]?.text);
      return r.content
        .slice(1)
        .map((b) => createHash('sha256').update(Buffer.from(b.data!, 'base64')).digest('hex'));
    };
    const batch = reviewBatch(root, runId);
    const one = batch.images.find((i) => i.action === 'flip')!;
    assert.deepEqual(await send({}), []);
    assert.deepEqual(await send({ look: true, captureFiles: [one.file] }), [one.sha256]);
    const steps = pairedReviewBatch(root, runId, baselineRunId)
      .pairs.filter((p) => p.phase === 'action')
      .reverse();
    assert.equal(steps.length, 2);
    const captureFiles = steps.map((p) => p.after.file);
    const pair = { look: true, captureFiles, baselineRunId };
    assert.deepEqual(
      await send(pair),
      steps.flatMap((p) => [p.before.sha256, p.after.sha256]),
    );
    await assert.rejects(send({ captureFiles }), /look/);
    await assert.rejects(send({ ...pair, captureFiles: [one.file, one.file] }), /distinct/);
    await assert.rejects(send({ ...pair, captureFiles: [one.file, 'x', 'y'] }), /Select/);
    await assert.rejects(send({ ...pair, captureFiles: ['../secret.png'] }), /Select/);
    await assert.rejects(send({ ...pair, captureFiles: [steps[0]!.before.file] }), /Select/);
    await assert.rejects(send({ ...pair, runId: baselineRunId }), /Stale/);
    writeFileSync(join(root, steps[0]!.before.file), 'altered');
    await assert.rejects(send(pair), /changed/);
  },
);
