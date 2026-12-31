import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { getDesignDir } from '../storage/topology.ts';
import { compareActionScope, type CurrentActions } from './revision-scope.ts';
import { plannedClicks } from './action-coverage.ts';
import { readRun, replayInputs } from './revisions.ts';

interface CheckPlan {
  difference?: ReturnType<typeof compareActionScope>;
  runId: string;
  boardIds: string[];
  matchesBuild: boolean;
  automatic?: { tested: number; failed: number; examples: string[] };
  priorStatus: 'failed' | 'passed' | 'unverified';
  plannedSteps: number;
  checkedSteps: number;
  failedSteps: number;
  nonActionWarnings: number;
  firstFailure?: { boardId: string; click: string; scale?: number };
}

const runName = /^run-(\d{1,16})(?:-[a-f0-9]{1,64})?$/;
const safeId = (x: unknown): x is string =>
  typeof x === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(x) && !Object.hasOwn(Object.prototype, x);

// Discovery is metadata only. Never run a saved action automatically or return
// its query, field contents, expected copy, markup or absolute file path.
export function recentChecks(
  root: string,
  focus: readonly string[],
  known: readonly string[],
  build?: string,
  current?: CurrentActions,
) {
  if (!focus.length) return;
  const plans: CheckPlan[] = [];
  try {
    const dir = join(realpathSync(getDesignDir(root)), '.eval');
    if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return;
    const ids = readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && runName.test(d.name))
      .map((d) => d.name)
      .sort((a, b) => Number(runName.exec(b)![1]) - Number(runName.exec(a)![1]) || b.localeCompare(a));
    let partial = ids.length > 24;
    const seen = new Set<string>(),
      available = new Set(known),
      selected = new Set(focus);
    let bytes = 0;
    for (const id of ids.slice(0, 24)) {
      try {
        const file = join(dir, id, 'report.json');
        const stat = lstatSync(file, { throwIfNoEntry: false });
        if (!stat?.isFile() || realpathSync(file) !== file) continue;
        bytes += stat.size;
        if (bytes > 8 * 1024 * 1024) {
          partial = true;
          break;
        }
        const report = readRun(root, id);
        if (!report.replay) continue;
        const input = replayInputs(report),
          boards = input.boardIds;
        if (
          !Array.isArray(boards) ||
          !boards.some((b) => selected.has(b)) ||
          boards.length > 16 ||
          !boards.every((b) => safeId(b) && available.has(b))
        )
          continue;
        if (
          !input.layers.includes(3) ||
          !Array.isArray(input.interactionChecks) ||
          !Array.isArray(input.journeys) ||
          !Array.isArray(input.playbackChecks)
        )
          continue;
        const actions =
          plannedClicks(input.interactionChecks) +
          input.playbackChecks.length +
          input.journeys.reduce((n, j) => n + j.steps.length, 0);
        if (!actions) continue;
        const key = JSON.stringify([report.proof.planHash, boards]);
        if (current && report.boardUids && boards.some(id => report.boardUids![id] !== current.boards.get(id))) continue;
        if (seen.has(key)) continue;
        if (plans.length === 6) {
          partial = true;
          break;
        }
        const steps = report.interactions.filter((f) => f.mode === 'journey');
        const failed = steps.filter((f) => !f.passed);
        const failures =
          failed.length +
          report.routes.filter((f) => !f.passed).length +
          report.playback.filter((f) => !f.passed).length;
        const first = failed[0] as { boardId: string; click: string; narrowScale?: number } | undefined;
        const priorStatus = report.proof.status;
        if (!['failed', 'passed', 'unverified'].includes(priorStatus)) continue;
        const previous = report.interactions.filter(s => s.mode === 'auto' && selected.has(s.boardId));
        const inactive = previous.filter(s => s.passed === false && safeId(s.click));
        const difference = current ? compareActionScope({
          runId: id, boardIds: boards, boardUids: report.boardUids,
          checks: input.interactionChecks,
          automatic: report.automaticTargets ?? report.interactions.filter(s => s.mode === 'auto'),
        }, current) : undefined;
        plans.push({
          ...(difference ? { difference } : {}),
          ...(inactive.length && selected.size === 1 ? {
            automatic: { tested: previous.length, failed: inactive.length,
              examples: inactive.slice(0,12).map(s=>s.click) },
          } : {}),
          runId: id,
          boardIds: boards,
          priorStatus,
          matchesBuild: !!build && report.proof.build === build,
          plannedSteps: actions,
          checkedSteps: steps.length + report.routes.length + report.playback.length,
          failedSteps: failures,
          nonActionWarnings: report.findings.filter((f) => !f.id.startsWith('ACTION-') && f.severity !== 'P2')
            .length,
          ...(first && safeId(first.click) && boards.includes(first.boardId)
            ? {
                firstFailure: {
                  boardId: first.boardId,
                  click: first.click,
                  ...([1, 2].includes(first.narrowScale ?? 0) ? { scale: first.narrowScale } : {}),
                },
              }
            : {}),
        });
        seen.add(key);
      } catch {
        partial = true;
      }
    }
    if (plans.length) return { plans, partial };
  } catch {
    return;
  }
}
