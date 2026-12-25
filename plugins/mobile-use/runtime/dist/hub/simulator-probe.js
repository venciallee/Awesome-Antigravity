                                                      
import { defaultCommandRunner,                    } from '../utils/exec.js';

                           
              
                    
                 
                                          
 

                                                                                       

export const simulatorKey = (device                                     ) => device.platform + ':' + device.id;

const options = { timeoutMs: 5000, env: { ...process.env, LC_ALL: 'C' }, maxBuffer: 32 * 1024 * 1024 };

/** Process arguments are inspected locally only. Never return them to a page or save them. */
export function identifyInstances(devices              , output        , ports                     ) {
  const found = new Map                  ();
  const lines = output.split('\n');
  const commands           = [];
  for (const line of lines) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\w{3} \w{3}\s+\d+ \d\d:\d\d:\d\d \d{4})\s+(.+)$/.exec(line);
    if (!match) continue;
    const pid = Number(match[1]), parent = Number(match[2]), startedAt = Date.parse(match[3] );
    const args = match[4] ;
    if (/xcodebuild|xctest|xctrace|simctl|adb|gradle|instrument/i.test(args)) commands.push(args);
    if (!Number.isFinite(startedAt)) continue;
    const apple = /^(?:\S+\/)?launchd_sim\s+.*\/Devices\/([\da-f-]+)\/data\//i.exec(args);
    for (const d of devices) {
      if (d.platform === 'android'
        ? ports.get(d.id) === pid && /(?:^|\/)(?:emulator|qemu-system-[\w-]+)(?:\s|$)/.test(args)
        : apple && apple[1] .toUpperCase() === d.id.toUpperCase()) {
        found.set(simulatorKey(d), { pid, parent, startedAt });
      }
    }
  }
  for (const d of devices) {
    const instance = found.get(simulatorKey(d));
    if (!instance) continue;
    for (const args of commands) {
      const apple = d.platform !== 'android';
      const test = apple
        ? /(?:^|\/)xcodebuild\s.*\btest(?:-without-building)?\b|(?:^|\/)xctest\s|(?:^|\/)xctrace\s+record\b/.test(args)
        : /(?:^|[\s/])(?:gradlew?|GradleWrapperMain)\s.*(?:connected\w*Test|device\w*Test)|\bam instrument\b/i.test(args);
      const recording = apple ? /\bsimctl\s+io\s+\S+\s+recordVideo\b/.test(args) : /\badb\s.*\bscreenrecord\b/.test(args);
      if (!test && !recording) continue;
      // An untargeted test or recording can be using any simulator on the platform.
      const targets = apple
        ? [...args.matchAll(/(?:\bid=|\bio\s+|--device\s+)([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})\b/ig)]
        : [...args.matchAll(/(?:-s\s+|\bserial=)(emulator-\d+)\b/g)];
      if (targets.length && !targets.some(m => m[1] .toLowerCase() === d.id.toLowerCase())) continue;
      instance.busy = recording ? 'recording' : 'test';
      break;
    }
  }
  return found;
}

export function simulatorProbe(run                = defaultCommandRunner)                 {
  return async devices => {
    const running = devices.filter(d => d.isSimulator && d.state === 'booted');
    if (!running.length) return new Map();
    const android = running.filter(d => d.platform === 'android' && /^emulator-\d+$/.test(d.id));
    const ports = new Map                ();
    await Promise.all(android.map(async d => {
      const result = await run('lsof', ['-nP', '-t', '-iTCP:' + d.id.slice(9), '-sTCP:LISTEN'], options);
      if (result.exitCode === 0 && /^\d+$/.test(result.stdout.trim())) ports.set(d.id, Number(result.stdout));
    }));
    const ps = await run('ps', ['-axww', '-o', 'pid=,ppid=,lstart=,args='], options);
    if (ps.exitCode !== 0) return new Map();
    const found = identifyInstances(running, ps.stdout, ports);
    await Promise.all(android.map(async d => {
      const instance = found.get(simulatorKey(d));
      if (!instance || instance.busy) return;
      // A recorder or instrumentation can outlive the adb client that started it.
      const [processes, activity] = await Promise.all([
        run('adb', ['-s', d.id, 'shell', 'ps', '-A'], options),
        run('adb', ['-s', d.id, 'shell', 'dumpsys', 'activity', 'processes'], options),
      ]);
      if (processes.exitCode || activity.exitCode || !processes.stdout.trim() || !/ACTIVITY MANAGER/i.test(activity.stdout)) {
        instance.busy = 'unknown';
      } else if (/\bscreenrecord\b/.test(processes.stdout)) instance.busy = 'recording';
      else if (/InstrumentationRecord\{|ActiveInstrumentation\{/i.test(activity.stdout)) instance.busy = 'test';
    }));
    return found;
  };
}
