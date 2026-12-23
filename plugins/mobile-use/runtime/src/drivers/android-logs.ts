/** An installed app, as Android marks it in its logs. */
export interface AndroidApp {
  packageName: string;
  /** The uid without the user. All processes of the app have it, and it stays the same when the app starts again. */
  appId: number;
  /** Other packages have the same uid. For some preinstalled apps, such as Settings, even the system has it. */
  sharesUid: boolean;
}

interface LogEntry {
  /** The line as `logcat -v time` prints it, without the uid. */
  line: string;
  /** Undefined for users of the system that logcat prints by name, such as `root`. */
  appId?: number;
  pid: string;
  tag: string;
  message: string;
}

const UIDS_PER_USER = 100_000;
const FIRST_APP_ID = 10_000;

/** For example `12-18 10:00:03.300 E/AndroidRuntime(10207: 4220): FATAL EXCEPTION: main` */
const ENTRY = /^(\S+ \S+ [A-Z]\/(.*?))\(\s*(\w+):\s*(\d+)\):(.*)$/;
const DIVIDER = /^--------- /;
/** They report the start, the end, the crashes and the ANRs of every app. */
const ACTIVITY_TAGS = new Set(['ActivityManager', 'ActivityTaskManager']);

function escapeRegExp(text: string): string {
  return text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
}

/** Reads the output of `dumpsys package <name>`. Returns undefined if the app is not installed. */
export function parseAndroidApp(dump: string, packageName: string): AndroidApp | undefined {
  const name = escapeRegExp(packageName);
  // Android 14 and later print appId, earlier versions print userId.
  const details = new RegExp(`^ *Package \\[${name}\\].*\\n\\s+(?:appId|userId)=(\\d+).*\\n(\\s+sharedUser=)?`, 'm').exec(dump);
  if (details) {
    return { packageName, appId: Number(details[1]) % UIDS_PER_USER, sharesUid: details[2] !== undefined };
  }
  if (dump.includes(`Unable to find package: ${packageName}`)) return undefined;
  throw new Error(`dumpsys package did not say which uid ${packageName} has: ${dump.trim().slice(0, 200)}`);
}

function parseEntries(logs: string): LogEntry[] {
  const lines = logs.split(/\r?\n/).filter((line) => line && !DIVIDER.test(line));
  const entries = lines.flatMap((line): LogEntry[] => {
    const match = ENTRY.exec(line);
    if (!match) return [];
    const [, head, tag, uid, pid, message] = match as unknown as [string, string, string, string, string, string];
    return [{
      line: `${head}(${pid.padStart(5)}):${message}`,
      appId: /^\d+$/.test(uid) ? Number(uid) % UIDS_PER_USER : undefined,
      pid,
      tag: tag.trim(),
      message,
    }];
  });
  if (lines.length > 0 && entries.length === 0) {
    throw new Error(`The Android logs do not say which uid wrote a line: ${lines[0]!.slice(0, 200)}`);
  }
  return entries;
}

/**
 * Selects the lines of one app from the output of `logcat -v time -v uid`: those that its processes wrote, also
 * those that have ended, and those in which the system reports about it. An ANR is only in the latter.
 * `livePids` are needed only if the app shares its uid.
 */
export function selectAppLogs(logs: string, app: AndroidApp, livePids: readonly string[] = []): string {
  const entries = parseEntries(logs);
  // com.example.app.other is another app, and com.example.app:remote is a process of this one.
  const name = `(?<![\\w.])${escapeRegExp(app.packageName)}(?!\\.?\\w)`;
  const namesApp = new RegExp(name);
  // A Java crash and a native crash say which process they are about.
  const namesCrashedProcess = new RegExp(`(?:Process: |>>> )${name}(?::\\S*)?(?:, PID| <<<)`);
  const pids = new Set([
    ...livePids,
    ...entries.filter((entry) => namesCrashedProcess.test(entry.message)).map((entry) => entry.pid),
  ]);

  const wroteByApp = (entry: LogEntry) => pids.has(entry.pid) || (!app.sharesUid && entry.appId === app.appId);
  // Other apps can name this one in their own crashes.
  const reportsAboutApp = (entry: LogEntry) => (
    (entry.appId === undefined || entry.appId < FIRST_APP_ID) &&
    (ACTIVITY_TAGS.has(entry.tag) || /\bANR in\b/.test(entry.message)) &&
    namesApp.test(entry.message)
  );
  return entries
    .filter((entry) => wroteByApp(entry) || reportsAboutApp(entry))
    .map((entry) => entry.line)
    .join('\n');
}
