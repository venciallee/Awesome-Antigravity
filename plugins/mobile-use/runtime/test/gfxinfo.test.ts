import assert from 'node:assert/strict';
import test from 'node:test';
import { parseGfxInfo } from '../src/perf/gfxinfo.ts';

const SAMPLE_GFXINFO = `
Applications Graphics Acceleration Info:
Uptime: 123456 Realtime: 123456

** Graphics info for pid 4210 [com.example.demoapp] **

Stats since: 1000000000ns
Total frames rendered: 120
Janky frames: 4 (3.33%)
50th percentile: 6ms
90th percentile: 11ms
95th percentile: 14ms
99th percentile: 22ms
Number Missed Vsync: 2
Number High input latency: 0
Number Slow UI thread: 3
Number Slow bitmap uploads: 1
Number Slow issue draw commands: 2

---PROFILEDATA---
Flags,IntendedVsync,Vsync,OldestInputEvent,NewestInputEvent,HandleInputStart,AnimationStart,PerformTraversalsStart,DrawStart,SyncQueued,SyncStart,IssueDrawCommandsStart,SwapBuffers,FrameCompleted,DequeueBufferDuration,QueueBufferDuration,
0,1000000000,1000000000,0,0,1000100000,1000200000,1000300000,1000500000,1001000000,1002000000,1003000000,1005000000,1006000000,10000,10000,
0,1016000000,1016000000,0,0,1016100000,1016200000,1016300000,1016500000,1017000000,1018000000,1019000000,1025000000,1026000000,10000,10000,
0,1032000000,1032000000,0,0,1032100000,1032200000,1032300000,1032500000,1033000000,1034000000,1035000000,1045000000,1051000000,10000,10000,
1,1050000000,1050000000,0,0,1050100000,1050200000,1050300000,1050500000,1051000000,1052000000,1053000000,1090000000,1099000000,10000,10000,
---PROFILEDATA---
`;

test('parseGfxInfo extracts summary and bottleneck counters for 60Hz', () => {
  const m = parseGfxInfo(SAMPLE_GFXINFO, 60);
  assert.equal(m.totalFrames, 120);
  assert.equal(m.jankyFrames, 4);
  assert.equal(m.jankyPercent, 3.33);
  assert.equal(m.p50Ms, 6);
  assert.equal(m.p90Ms, 11);
  assert.equal(m.p95Ms, 14);
  assert.equal(m.p99Ms, 22);
  assert.equal(m.slowUiThreadCount, 3);
  assert.equal(m.slowBitmapUploads, 1);
  assert.equal(m.slowIssueDrawCommands, 2);
  assert.equal(m.frameBudgetMs, 16.67);
  assert.equal(m.source, 'hybrid');
});

test('parseGfxInfo falls back to PROFILEDATA when summary header is absent and skips flagged frames', () => {
  const onlyProfile = SAMPLE_GFXINFO.slice(SAMPLE_GFXINFO.indexOf('---PROFILEDATA---'));
  const m60 = parseGfxInfo(onlyProfile, 60);
  assert.equal(m60.source, 'profiledata');
  assert.equal(m60.totalFrames, 3); // 4th row has Flags=1 and must be ignored
  assert.equal(m60.jankyFrames, 1); // 19ms > 16.67ms
  assert.equal(m60.p50Ms, 10);
  assert.equal(m60.p99Ms, 19);

  const m120 = parseGfxInfo(onlyProfile, 120);
  assert.equal(m120.frameBudgetMs, 8.33);
  assert.equal(m120.jankyFrames, 2); // 10ms and 19ms both > 8.33ms
});
