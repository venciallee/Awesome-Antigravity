import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { loadProjectConfig, resolveThresholds } from '../src/config/project.ts';
import type { MobileDriver, RawUiNode } from '../src/drivers/types.ts';
import { UiTreeCache } from '../src/drivers/ui-tree.ts';
import { runAssertion } from '../src/testing/assert.ts';
import { classifyLogs } from '../src/testing/logs.ts';
import { encodePng } from '../src/utils/png.ts';

test('classifyLogs detects Android crashes, ANRs, errors, and warnings', () => {
  const sample = [
    '12-18 10:00:01.100 I/DemoApp(100): Boot complete',
    '12-18 10:00:02.200 W/DemoApp(100): Slow disk read',
    '12-18 10:00:03.300 E/AndroidRuntime(100): FATAL EXCEPTION: main',
    '12-18 10:00:04.400 E/ActivityManager(50): ANR in com.example.demoapp',
  ].join('\n');

  const res = classifyLogs(sample);
  assert.equal(res.totalLines, 4);
  assert.equal(res.crashCount, 1);
  assert.equal(res.anrCount, 1);
  assert.equal(res.errorCount, 2);
  assert.equal(res.warningCount, 1);
  assert.equal(res.fatalExcerpts.length, 2);
});

test('runAssertion polls until element_visible succeeds and checks no_crash_logs', async () => {
  let treeCallCount = 0;
  const fakeDriver = {
    platform: 'android' as const,
    async getRawUiTree(): Promise<RawUiNode[]> {
      treeCallCount += 1;
      if (treeCallCount < 2) return [];
      return [
        {
          role: 'TextView',
          text: 'Offline mode enabled',
          visible: true,
          enabled: true,
          interactive: false,
          bounds: { x: 0.1, y: 0.1, width: 0.8, height: 0.05 },
        },
      ];
    },
    async getRawLogs() {
      return '12-18 10:00:01.000 I/DemoApp: Network offline banner shown';
    },
    async takeScreenshot(_id: string, outPath: string) {
      const data = new Uint8Array(64 * 64 * 4);
      for (let i = 0; i < 64 * 64; i++) {
        data[i * 4] = (i * 7) & 0xff;
        data[i * 4 + 1] = (i * 13) & 0xff;
        data[i * 4 + 2] = 180;
        data[i * 4 + 3] = 255;
      }
      writeFileSync(outPath, encodePng({ width: 64, height: 64, data }));
    },
    async isAppRunning() {
      return true;
    },
  } as unknown as MobileDriver;

  const cache = new UiTreeCache();
  const vis = await runAssertion(
    fakeDriver,
    cache,
    'emulator-5554',
    { type: 'element_visible', text: 'Offline mode' },
    { timeoutMs: 2000, pollIntervalMs: 150 },
  );
  assert.equal(vis.passed, true);
  assert.equal(vis.attempts, 2);

  const logs = await runAssertion(
    fakeDriver,
    cache,
    'emulator-5554',
    { type: 'no_crash_logs' },
    { timeoutMs: 100 },
  );
  assert.equal(logs.passed, true);

  const running = await runAssertion(
    fakeDriver,
    cache,
    'emulator-5554',
    { type: 'app_running', packageOrBundleId: 'com.example.demoapp' },
    { timeoutMs: 100 },
  );
  assert.equal(running.passed, true);
});

test('app_running asks again after a failed check and never reports it as a stopped app', async () => {
  const spec = { type: 'app_running', packageOrBundleId: 'com.example.demoapp' } as const;
  const failed = () => { throw new Error('launchctl list: Timed out after 30000 ms'); };
  const check = (answers: Array<() => boolean>, timeoutMs: number) => {
    let calls = 0;
    const driver = {
      platform: 'ios' as const,
      isAppRunning: async () => answers[Math.min(calls++, answers.length - 1)]!(),
    } as unknown as MobileDriver;
    return runAssertion(driver, new UiTreeCache(), 'sim', spec, { timeoutMs, pollIntervalMs: 150 });
  };

  const recovered = await check([failed, failed, () => true], 5000);
  assert.equal(recovered.passed, true);
  assert.equal(recovered.attempts, 3);

  await assert.rejects(check([failed], 200), /Could not tell whether app com\.example\.demoapp is running.*Timed out after 30000 ms/);

  const stopped = await check([failed, () => false], 200);
  assert.equal(stopped.passed, false);
  assert.match(stopped.detail, /is not running/);
});

test('no_crash_logs asks again after a failed read and never reports it as a log without crashes', async () => {
  const failed = () => { throw new Error('log show: Timed out after 20000 ms'); };
  const clean = () => '12-18 10:00:01.000 I/DemoApp(100): Boot complete';
  const crash = () => '12-18 10:00:03.300 E/AndroidRuntime(100): FATAL EXCEPTION: main';
  const check = (answers: Array<() => string>, timeoutMs: number) => {
    let calls = 0;
    const driver = {
      platform: 'ios' as const,
      getRawLogs: async () => answers[Math.min(calls++, answers.length - 1)]!(),
    } as unknown as MobileDriver;
    return runAssertion(driver, new UiTreeCache(), 'sim', { type: 'no_crash_logs' }, { timeoutMs, pollIntervalMs: 150 });
  };

  const recovered = await check([failed, failed, clean], 5000);
  assert.equal(recovered.passed, true);
  assert.equal(recovered.attempts, 3);

  await assert.rejects(check([failed], 200), /Could not read the logs.*Timed out after 20000 ms/);

  // A crash that was found stays found, even if the logs cannot be read again.
  const crashed = await check([crash, failed], 1000);
  assert.equal(crashed.passed, false);
  assert.match(crashed.detail, /Detected 1 crash/);
  assert.equal(crashed.evidence?.crashCount, 1);
});

test('no_crash_logs does not lose a crash that becomes older than sinceSec while it asks again', async () => {
  const windows: number[] = [];
  const crashedAt = Date.now() - 59_500;
  const driver = {
    platform: 'android' as const,
    getRawLogs: async (_id: string, { sinceSec }: { sinceSec: number }) => {
      windows.push(sinceSec);
      return Date.now() - crashedAt <= sinceSec * 1000 ? 'E/AndroidRuntime(100): FATAL EXCEPTION: main' : '';
    },
  } as unknown as MobileDriver;
  const result = await runAssertion(
    driver, new UiTreeCache(), 'emulator-5554', { type: 'no_crash_logs' }, { timeoutMs: 1500, pollIntervalMs: 200 },
  );
  assert.equal(result.passed, false);
  assert.ok(windows[0]! <= 61, `the first window has ${windows[0]} s`);
});

test('no_crash_logs asks for whole seconds and refuses a sinceSec that is no number', async () => {
  const windowFor = async (sinceSec: unknown) => {
    let seen: unknown;
    const driver = {
      platform: 'ios' as const,
      getRawLogs: async (_id: string, options: { sinceSec: unknown }) => {
        seen = options.sinceSec;
        return '';
      },
    } as unknown as MobileDriver;
    await runAssertion(driver, new UiTreeCache(), 'sim', { type: 'no_crash_logs', sinceSec: sinceSec as number }, { timeoutMs: 0 });
    return seen;
  };
  // log show refuses fractions, and a number can arrive as text.
  for (const [given, expected] of [[0.5, 1], [30.5, 31], ['300', 300], [undefined, 60]] as const) {
    const seen = await windowFor(given);
    assert.ok(seen === expected || seen === expected + 1, `${given} became ${seen}`);
  }
  for (const given of ['5 minutes', NaN, Infinity]) await assert.rejects(windowFor(given), /Invalid sinceSec/);
});

test('loadProjectConfig discovers .agents/mobile-use.json from nested directory', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mobile-use-proj-'));
  try {
    mkdirSync(join(dir, '.agents'), { recursive: true });
    mkdirSync(join(dir, 'packages', 'app'), { recursive: true });
    writeFileSync(
      join(dir, '.agents', 'mobile-use.json'),
      JSON.stringify({
        projectName: 'Example App',
        thresholds: { jankyPercent: 3.5 },
        scenarios: [{ id: 's1', name: 'Feed', deepLink: 'demoapp://feed' }],
      }),
    );
    const loaded = loadProjectConfig(join(dir, 'packages', 'app'));
    assert.ok(loaded.path?.endsWith('.agents/mobile-use.json'));
    assert.equal(loaded.config.projectName, 'Example App');
    const merged = resolveThresholds(loaded.config.thresholds, { p95Ms60Hz: 15 });
    assert.equal(merged.jankyPercent, 3.5);
    assert.equal(merged.p95Ms60Hz, 15);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
