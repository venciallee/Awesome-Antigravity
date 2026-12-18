                                 
                      
                      
                       
                
                
                
                
                            
                            
                                
                        
                                               
 

function round2(n        )         {
  return Math.round(n * 100) / 100;
}

function percentile(sorted          , p        )         {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return round2(sorted[idx] ?? 0);
}

function extractNumber(text        , regex        )                {
  const match = regex.exec(text);
  if (!match || !match[1]) return null;
  const val = Number(match[1]);
  return Number.isFinite(val) ? val : null;
}

/**
 * Parses Android `adb shell dumpsys gfxinfo <pkg> framestats` output.
 * Extracts both summary counters (when present) and raw PROFILEDATA frame timings.
 */
export function parseGfxInfo(rawOutput        , refreshRateHz           = 60)                 {
  const frameBudgetMs = refreshRateHz === 120 ? 8.33 : 16.67;

  const summaryTotal = extractNumber(rawOutput, /Total frames rendered:\s*(\d+)/i);
  const summaryJanky = extractNumber(rawOutput, /Janky frames:\s*(\d+)/i);
  const summaryP50 = extractNumber(rawOutput, /50th percentile:\s*([\d.]+)ms/i);
  const summaryP90 = extractNumber(rawOutput, /90th percentile:\s*([\d.]+)ms/i);
  const summaryP95 = extractNumber(rawOutput, /95th percentile:\s*([\d.]+)ms/i);
  const summaryP99 = extractNumber(rawOutput, /99th percentile:\s*([\d.]+)ms/i);

  const slowUiThreadCount = extractNumber(rawOutput, /Number Slow UI thread:\s*(\d+)/i) ?? 0;
  const slowBitmapUploads = extractNumber(rawOutput, /Number Slow bitmap uploads:\s*(\d+)/i) ?? 0;
  const slowIssueDrawCommands = extractNumber(rawOutput, /Number Slow issue draw commands:\s*(\d+)/i) ?? 0;

  // Also parse PROFILEDATA section if present (each line has nanosecond timestamps)
  const frameDurationsMs           = [];
  const profileMatch = /---PROFILEDATA---([\s\S]*?)---PROFILEDATA---/.exec(rawOutput);
  if (profileMatch && profileMatch[1]) {
    const lines = profileMatch[1]
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

    let intendedIdx = 1;
    let frameCompletedIdx = 13;

    for (const line of lines) {
      if (line.startsWith('Flags,')) {
        const cols = line.split(',');
        const iIdx = cols.indexOf('IntendedVsync');
        const cIdx = cols.indexOf('FrameCompleted');
        if (iIdx >= 0) intendedIdx = iIdx;
        if (cIdx >= 0) frameCompletedIdx = cIdx;
        continue;
      }
      const cols = line.split(',').filter((c) => c.length > 0);
      if (cols.length <= Math.max(intendedIdx, frameCompletedIdx)) continue;
      const flags = Number(cols[0]);
      if (flags !== 0) continue; // Skip outlier/first-frame flagged entries per Android docs
      const intendedNs = Number(cols[intendedIdx]);
      const completedNs = Number(cols[frameCompletedIdx]);
      if (Number.isFinite(intendedNs) && Number.isFinite(completedNs) && completedNs >= intendedNs) {
        const ms = (completedNs - intendedNs) / 1_000_000;
        if (ms >= 0 && ms < 10_000) {
          frameDurationsMs.push(ms);
        }
      }
    }
  }

  frameDurationsMs.sort((a, b) => a - b);

  const hasSummary = summaryTotal !== null && summaryJanky !== null;
  const hasProfile = frameDurationsMs.length > 0;

  const totalFrames = hasSummary ? summaryTotal : frameDurationsMs.length;
  const profileJanky = frameDurationsMs.filter((ms) => ms > frameBudgetMs).length;
  const jankyFrames =
    refreshRateHz === 120 && hasProfile
      ? profileJanky
      : hasSummary
        ? summaryJanky
        : profileJanky;

  const jankyPercent = totalFrames > 0 ? round2((jankyFrames / totalFrames) * 100) : 0;

  const p50Ms = summaryP50 ?? percentile(frameDurationsMs, 50);
  const p90Ms = summaryP90 ?? percentile(frameDurationsMs, 90);
  const p95Ms = summaryP95 ?? percentile(frameDurationsMs, 95);
  const p99Ms = summaryP99 ?? percentile(frameDurationsMs, 99);

  const source                           =
    hasSummary && hasProfile ? 'hybrid' : hasSummary ? 'summary' : 'profiledata';

  return {
    totalFrames,
    jankyFrames,
    jankyPercent,
    p50Ms: round2(p50Ms),
    p90Ms: round2(p90Ms),
    p95Ms: round2(p95Ms),
    p99Ms: round2(p99Ms),
    slowUiThreadCount,
    slowBitmapUploads,
    slowIssueDrawCommands,
    frameBudgetMs,
    source,
  };
}
