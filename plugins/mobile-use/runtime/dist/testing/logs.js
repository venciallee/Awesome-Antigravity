                                 
                     
                       
                     
                   
                     
                       
                          
                        
 

const CRASH_PATTERNS = [
  /FATAL EXCEPTION/i,
  /AndroidRuntime.*Exception/i,
  /EXC_BAD_ACCESS/,
  /EXC_CRASH/,
  /\bSIGSEGV\b/,
  /\bSIGABRT\b/,
  /\bSIGBUS\b/,
  /Fatal error:/i,
  /NSInternalInconsistencyException/,
  /Terminating app due to uncaught exception/i,
  /OutOfMemoryError/,
];

const ANR_PATTERNS = [
  /\bANR in\b/i,
  /Input dispatching timed out/i,
  /Application Not Responding/i,
  /Watchdog.*timeout/i,
  /0x8badf00d/i,
];

const ERROR_PATTERNS = [
  /\sE[\/\s]/,
  /\bERROR\b/i,
  /\bFault\b/i,
  /\bException\b/,
];

const WARN_PATTERNS = [
  /\sW[\/\s]/,
  /\bWARN(?:ING)?\b/i,
];

export function classifyLogs(
  rawLogs        ,
  options   
                    
                                              
                      
    = {},
)                 {
  const allLines = rawLogs
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0);

  const filterLower = options.filter?.trim().toLowerCase();
  const level = options.level ?? 'all';
  const maxLines = Math.max(1, Math.min(options.maxLines ?? 120, 400));

  let crashCount = 0;
  let anrCount = 0;
  let errorCount = 0;
  let warningCount = 0;
  const fatalExcerpts           = [];
  const filtered           = [];

  for (const line of allLines) {
    if (filterLower && !line.toLowerCase().includes(filterLower)) {
      continue;
    }

    const isCrash = CRASH_PATTERNS.some((rx) => rx.test(line));
    const isAnr = ANR_PATTERNS.some((rx) => rx.test(line));
    const isError = isCrash || isAnr || ERROR_PATTERNS.some((rx) => rx.test(line));
    const isWarn = !isError && WARN_PATTERNS.some((rx) => rx.test(line));

    if (isCrash) {
      crashCount += 1;
      if (fatalExcerpts.length < 20) fatalExcerpts.push(line);
    }
    if (isAnr) {
      anrCount += 1;
      if (fatalExcerpts.length < 20) fatalExcerpts.push(line);
    }
    if (isError) errorCount += 1;
    else if (isWarn) warningCount += 1;

    if (level === 'error' && !isError) continue;
    if (level === 'warn' && !isError && !isWarn) continue;

    filtered.push(line);
  }

  return {
    totalLines: allLines.length,
    matchedLines: filtered.length,
    crashCount,
    anrCount,
    errorCount,
    warningCount,
    fatalExcerpts,
    recentLines: filtered.slice(-maxLines),
  };
}
