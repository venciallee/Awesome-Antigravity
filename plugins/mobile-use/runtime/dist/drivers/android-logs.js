/** An installed app, as Android marks it in its logs. */
                             
                      
                                                                                                                     
                
                                                                                                                
                     
 

/** What else is needed to select the lines of an app that shares its uid. */
                            
                                                                 
                              
                                
                              
 

                           
                                                                 
               
                                                                                  
               
              
              
                  
 

const UIDS_PER_USER = 100_000;
const FIRST_APP_ID = 10_000;
const FIRST_ISOLATED_ID = 99_000;

/** For example `12-18 10:00:03.300 E/AndroidRuntime(10207: 4220): FATAL EXCEPTION: main` */
const ENTRY = /^(\S+ \S+ [A-Z]\/(.*?))\(\s*(?:(\w+):)?\s*(\d+)\):(.*)$/s;
/** The tags of a Java crash and of a native crash. */
const CRASH_TAGS = new Set(['AndroidRuntime', 'DEBUG']);
/** Both say which process crashed. */
const CRASHED_PROCESS = /(?:\bProcess: |>>> )([^\s:,]+)\S*?(?:, PID| <<<)/;
/** Android requires a dot in the name of a process. Programs of the system are paths or have no dot. */
const APP_PROCESS = /^\w+(?:\.\w+)+$/;
const DIVIDER = /^--------- /;
/** They report the start, the end, the crashes and the ANRs of every app. */
const ACTIVITY_TAGS = new Set(['ActivityManager', 'ActivityTaskManager']);

function escapeRegExp(text        )         {
  return text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
}

/** Reads the output of `dumpsys package <name>`. Returns undefined if the app is not installed. */
export function parseAndroidApp(dump        , packageName        )                         {
  const name = escapeRegExp(packageName);
  // Android 14 and later print appId, earlier versions print userId.
  const details = new RegExp(`^ *Package \\[${name}\\].*\\n\\s+(?:appId|userId)=(\\d+).*\\n(\\s+sharedUser=)?`, 'm').exec(dump);
  if (details) {
    return { packageName, appId: Number(details[1]) % UIDS_PER_USER, sharesUid: details[2] !== undefined };
  }
  if (dump.includes(`Unable to find package: ${packageName}`)) return undefined;
  throw new Error(`dumpsys package did not say which uid ${packageName} has: ${dump.trim().slice(0, 200)}`);
}

/** Undefined for users of the system that logcat prints by name, such as `root`. */
function toAppId(uid        )                     {
  if (/^\d+$/.test(uid)) return Number(uid) % UIDS_PER_USER;
  // logcat prints names of up to five characters: u0_a7 is the uid 10007, and u0_i5 an isolated process.
  const app = /^u\d+_([ai])(\d+)$/.exec(uid);
  return app ? (app[1] === 'a' ? FIRST_APP_ID : FIRST_ISOLATED_ID) + Number(app[2]) : undefined;
}

/**
 * Reads the output of `logcat -v time`, with or without `-v uid`. Throws if it is something else: old versions of
 * Android print an error there without reporting that logcat failed.
 */
export function parseAndroidLogs(output        )             {
  const lines = output.split(/\r?\n/).filter((line) => line && !DIVIDER.test(line));
  const entries = lines.flatMap((line)             => {
    const match = ENTRY.exec(line);
    if (!match) return [];
    const [, head = '', tag = '', uid, pid = '', message = ''] = match;
    return [{ line: `${head}(${pid.padStart(5)}):${message}`, uid, pid, tag: tag.trim(), message }];
  });
  if (lines.length > 0 && entries.length === 0) {
    throw new Error(`logcat did not print logs: ${lines[0] .slice(0, 200)}`);
  }
  return entries;
}

/**
 * Selects the lines of one app from entries with a uid: those that its processes wrote, also those that have ended,
 * and those in which the system reports about it. An ANR is only in the latter. Returns them without the uid.
 */
export function selectAppLogs(entries                     , app            , shared            )         {
  const withoutUid = entries.find((entry) => entry.uid === undefined);
  if (withoutUid) throw new Error(`The Android logs do not say which uid wrote a line: ${withoutUid.line.slice(0, 200)}`);

  const hasUidOfApp = (entry          ) => toAppId(entry.uid ) === app.appId;
  const isCrashOfApp = (entry          ) => {
    const process = CRASH_TAGS.has(entry.tag) ? CRASHED_PROCESS.exec(entry.message)?.[1] : undefined;
    if (process === app.packageName) return true;
    if (!process || !shared || !hasUidOfApp(entry)) return false;
    // A process can have any name. If no other app with this uid is called like that, it may belong to this one.
    return APP_PROCESS.test(process) && !shared.packages.includes(process);
  };
  const pids = new Set([...(shared?.livePids ?? []), ...entries.filter(isCrashOfApp).map((entry) => entry.pid)]);
  const wroteByApp = (entry          ) => pids.has(entry.pid) || (!shared && hasUidOfApp(entry));

  // com.example.app.other is another app, and com.example.app:remote is a process of this one.
  const namesApp = new RegExp(`(?<![\\w.])${escapeRegExp(app.packageName)}(?!\\.?\\w)`);
  // Other apps can name this one in their own crashes.
  const reportsAboutApp = (entry          ) => (
    (toAppId(entry.uid ) ?? 0) < FIRST_APP_ID &&
    (ACTIVITY_TAGS.has(entry.tag) || /\bANR in\b/.test(entry.message)) &&
    namesApp.test(entry.message)
  );
  return entries
    .filter((entry) => wroteByApp(entry) || reportsAboutApp(entry))
    .map((entry) => entry.line)
    .join('\n');
}
