import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { getArtifactsDir } from '../config/state.js';
                                                                      
import { pruneUiTree,                  } from '../drivers/ui-tree.js';
import { analyzePngFile, comparePngFiles } from '../perf/frame-diff.js';
import { runChecked, defaultCommandRunner, sleep } from '../utils/exec.js';
import { classifyLogs } from './logs.js';

                           
                     
                         
                  
                 
                 
                      
                    
                   
                  

                                
                      
                
                  
                
                 
                                  
                             
                             
                    
 

                                  
                  
                      
                   
                    
                 
                                     
 

function matchesSelector(
  node                                                                  ,
  spec               ,
)          {
  if (spec.role && !node.role.toLowerCase().includes(spec.role.toLowerCase())) {
    return false;
  }
  if (spec.testId) {
    if (!node.testId || node.testId !== spec.testId) {
      return false;
    }
  }
  if (spec.text) {
    const target = spec.text.toLowerCase();
    const combined = `${node.label ?? ''} ${node.text ?? ''}`.toLowerCase();
    if (!combined.includes(target)) return false;
  }
  if (spec.regex) {
    const rx = new RegExp(spec.regex, 'i');
    const combined = `${node.label ?? ''} ${node.text ?? ''} ${node.testId ?? ''}`;
    if (!rx.test(combined)) return false;
  }
  return true;
}

/** The agent does not receive this tree, so a ref from it would point at another element or at nothing. */
function withoutRef({ ref: _ref, ...node }              )                            {
  return node;
}

/** For a check that failed: it says nothing about the app, so it must not pass for an answer. */
function noAnswer(problem        , cause         )        {
  const reason = cause instanceof Error ? cause.message : String(cause);
  return new Error(`${problem} ${reason}`, { cause });
}

export function validateAssertion(spec               ) {
  if (!spec || !['element_visible', 'element_not_visible', 'text_present', 'text_absent',
    'screen_text', 'screen_not_blank', 'screen_changed', 'app_running', 'no_crash_logs'].includes(spec.type)) {
    throw new Error('Unknown assertion type.');
  }
  if (/^(element_|text_)/.test(spec.type) &&
      ![spec.testId, spec.text, spec.regex, spec.role].some(v => typeof v === 'string' && v.trim())) {
    throw new Error('Missing assertion selector.');
  }
  if (spec.type === 'screen_text' && (!spec.text?.trim() || process.platform !== 'darwin')) {
    throw new Error('screen_text requires text and a macOS host with Swift and Vision.');
  }
  if (spec.regex) new RegExp(spec.regex, 'i');
  if (spec.type === 'app_running' && !spec.packageOrBundleId?.trim()) throw new Error('Missing app identifier.');
  if (!Number.isFinite(Number(spec.sinceSec ?? 60))) throw new Error('Invalid sinceSec.');
  if (spec.minPixelDiffRatio !== undefined && !(spec.minPixelDiffRatio > 0 && spec.minPixelDiffRatio <= 1)) {
    throw new Error('Invalid pixel difference threshold.');
  }
}

export async function runAssertion(
  driver              ,
  uiCache             ,
  deviceId        ,
  spec               ,
  options                                                                        = {},
)                           {
  validateAssertion(spec);
  const timeoutMs = Math.max(0, Math.min(options.timeoutMs ?? 8000, 60_000));
  const pollIntervalMs = Math.max(150, Math.min(options.pollIntervalMs ?? 500, 3000));
  const start = Date.now();
  const shotPath = join(getArtifactsDir(), 'assert-' + driver.platform + '-' + randomUUID() + '.png');
  let attempts = 0;
  let lastDetail = 'Assertion did not run.';
  let lastEvidence                                     ;

  while (true) {
    options.signal?.throwIfAborted();
    attempts += 1;
    let passed = false;
    let unanswered                   ;

    if (
      spec.type === 'element_visible' ||
      spec.type === 'element_not_visible' ||
      spec.type === 'text_present' ||
      spec.type === 'text_absent'
    ) {
      const raw = await driver.getRawUiTree(deviceId);
      const snap = pruneUiTree(raw, {
        platform: driver.platform,
        deviceId,
        treeVersion: uiCache.nextVersion(),
      });
      uiCache.setUnlisted(snap);

      const matched = snap.nodes.find((node) => matchesSelector(node, spec));
      const wantPresent = spec.type === 'element_visible' || spec.type === 'text_present';
      passed = wantPresent ? Boolean(matched) : !matched && snap.returnedNodes > 0 && !snap.truncated;
      lastDetail = matched
        ? `Matched [${matched.role}] "${matched.label ?? matched.text ?? matched.testId ?? ''}"`
        : 'No matching element found in UI tree.';
      lastEvidence = {
        treeVersion: snap.treeVersion,
        matchedNode: matched ? withoutRef(matched) : null,
        inspectedNodes: snap.returnedNodes,
      };
    } else if (spec.type === 'screen_text') {
      await driver.takeScreenshot(deviceId, shotPath);
      const script = fileURLToPath(new URL('./read-screen.swift', import.meta.url));
      const output = await runChecked(defaultCommandRunner, 'xcrun', ['swift', script, shotPath], { timeoutMs: 55000 });
      const normalize = (s        ) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
      passed = normalize(output).includes(normalize(spec.text ));
      lastDetail = passed ? 'Expected text found using local OCR.' : 'Expected text missing from screen.';
      lastEvidence = { screenshotPath: shotPath };
    } else if (spec.type === 'screen_not_blank') {
      await driver.takeScreenshot(deviceId, shotPath);
      const health = analyzePngFile(shotPath);
      passed = !health.isLikelyBlank;
      lastDetail = passed
        ? `Screen rendered normally (stdDev=${health.luminanceStdDev}, dominantColorRatio=${health.dominantColorRatio}).`
        : (health.reason ?? 'Screen appears blank.');
      lastEvidence = { screenshotPath: shotPath, health };
    } else if (spec.type === 'screen_changed') {
      if (!spec.baselineScreenshotPath) {
        throw new Error('screen_changed assertion requires baselineScreenshotPath.');
      }
      await driver.takeScreenshot(deviceId, shotPath);
      const diff = comparePngFiles(spec.baselineScreenshotPath, shotPath, {
        minPixelDiffRatio: spec.minPixelDiffRatio ?? 0.02,
      });
      passed = diff.didChange;
      lastDetail = `pixelDiffRatio=${diff.pixelDiffRatio} (threshold=${spec.minPixelDiffRatio ?? 0.02}).`;
      lastEvidence = { screenshotPath: shotPath, diff };
    } else if (spec.type === 'no_crash_logs') {
      // Counted from the first attempt. Otherwise a crash could become too old while this asks again.
      const sinceSec = Math.ceil(Number(spec.sinceSec ?? 60) + (Date.now() - start) / 1000);
      try {
        const rawLogs = await driver.getRawLogs(deviceId, {
          sinceSec,
          packageOrBundleId: spec.packageOrBundleId,
        });
        const summary = classifyLogs(rawLogs);
        passed = summary.crashCount === 0 && summary.anrCount === 0;
        lastDetail = passed
          ? `No crashes or ANRs detected across ${summary.totalLines} log lines of the last ${sinceSec} s.`
          : `Detected ${summary.crashCount} crash(es) and ${summary.anrCount} ANR(s).`;
        lastEvidence = {
          crashCount: summary.crashCount,
          anrCount: summary.anrCount,
          fatalExcerpts: summary.fatalExcerpts,
        };
      } catch (cause) {
        // Evidence from an earlier attempt is a crash that was found. It stays the answer.
        if (!lastEvidence) unanswered = noAnswer('Could not read the logs to look for crashes.', cause);
      }
    } else if (spec.type === 'app_running') {
      if (!spec.packageOrBundleId) {
        throw new Error('app_running assertion requires packageOrBundleId.');
      }
      try {
        passed = await driver.isAppRunning(deviceId, spec.packageOrBundleId);
      } catch (cause) {
        unanswered = noAnswer(`Could not tell whether app ${spec.packageOrBundleId} is running.`, cause);
      }
      lastDetail = passed
        ? `App ${spec.packageOrBundleId} is running.`
        : `App ${spec.packageOrBundleId} is not running.`;
      lastEvidence = { packageOrBundleId: spec.packageOrBundleId, running: passed };
    }

    const elapsedMs = Date.now() - start;
    if (passed || elapsedMs >= timeoutMs) {
      if (unanswered) throw unanswered;
      return {
        passed,
        type: spec.type,
        attempts,
        elapsedMs,
        detail: lastDetail,
        evidence: lastEvidence,
      };
    }

    await sleep(Math.min(pollIntervalMs, Math.max(50, timeoutMs - elapsedMs)));
  }
}
