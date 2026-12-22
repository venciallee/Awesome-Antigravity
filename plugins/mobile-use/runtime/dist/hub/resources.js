                                                      
import { defaultCommandRunner as run,                    } from '../utils/exec.js';

                                  
              
               
                                                      
 

export function findOrphanIdbCompanions(
  psOutput        ,
  bootedIosIds                     ,
)                    {
  const bootedUpper = new Set([...bootedIosIds].map((id) => id.toUpperCase()));
  const orphans                    = [];
  for (const line of psOutput.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);
    if (!match) continue;
    const pid = Number(match[1]);
    const ppid = Number(match[2]);
    const args = match[3] ;
    if (ppid !== 1) continue;
    if (!/(?:^|\/)idb_companion(?:\s|$)/.test(args)) continue;
    const udidMatch = /--udid\s+([0-9a-f-]+)/i.exec(args);
    if (!udidMatch) continue;
    const udid = udidMatch[1] .toUpperCase();
    const isBooted = bootedUpper.has(udid);
    if (!isBooted) {
      orphans.push({ pid, udid, reason: 'dead_simulator' });
    } else if (/--grpc-port\s+\d+/.test(args)) {
      // TCP --grpc-port companions are only spawned as managed children of Hub/MCP;
      // if reparented to PID 1, their owner exited without cleaning them up.
      orphans.push({ pid, udid, reason: 'orphaned_tcp_companion' });
    }
  }
  return orphans;
}

export async function reapOrphanIdbCompanions(
  bootedIosIds                     ,
  options   
                           
                                       
    = {},
)                             {
  if (process.platform !== 'darwin' && !options.runner) return [];
  const runner = options.runner ?? run;
  const snapshot = await runner('ps', ['-axww', '-o', 'pid=,ppid=,args='], {
    timeoutMs: 4000,
    env: { ...process.env, LC_ALL: 'C' },
  });
  if (snapshot.exitCode !== 0) return [];
  const orphans = findOrphanIdbCompanions(snapshot.stdout, bootedIosIds);
  const killPid =
    options.killPid ??
    ((pid        ) => {
      try {
        process.kill(pid, 'SIGTERM');
        return true;
      } catch {
        return false;
      }
    });
  return orphans.filter((item) => killPid(item.pid));
}

export function simulatorUsage(devices              , output        , androidRoots = new Map                ()) {
  const children = new Map                  ();
  const roots = new Map(androidRoots);
  const processes = new Map                                                                    ();
  for (const line of output.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+([\d.]+)\s+(\d+)\s+(.+)$/.exec(line);
    if (!match) continue;
    const pid = Number(match[1]), parent = Number(match[2]), args = match[5] ;
    const apple = /^(?:.*\/)?launchd_sim\s+.*\/Devices\/([\da-f-]+)\/data\//i.exec(args);
    if (apple) roots.set(apple[1] .toUpperCase(), pid);
    // Never send command arguments or host paths to the preview.
    const name = args.split(/\s/, 1)[0] .split('/').pop() || '—';
    processes.set(pid, { pid, cpu: Number(match[3]), rssKiB: Number(match[4]), name });
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent) .push(pid);
  }
  return devices.map(({ id, name, platform }) => {
    const root = roots.get(platform === 'android' ? id : id.toUpperCase());
    const pending = new Set(root ? [root] : []);
    const rows = [];
    let cpu = 0, rssKiB = 0;
    for (const pid of pending) {
      const proc = processes.get(pid);
      if (!proc) continue;
      rows.push(proc);
      cpu += proc.cpu;
      rssKiB += proc.rssKiB;
      for (const child of children.get(pid) ?? []) pending.add(child);
    }
    rows.sort((a, b) => b.rssKiB - a.rssKiB);
    return { id, name, platform, usage: rows.length ? { cpu, rssKiB, processes: rows } : null };
  });
}

export async function sampleResources(devices              ) {
  const running = devices.filter(d => d.isSimulator && d.state === 'booted');
  const roots = new Map                ();
  const ps = run('ps', ['-axww', '-o', 'pid=,ppid=,%cpu=,rss=,args='], { timeoutMs: 4000, env: { ...process.env, LC_ALL: 'C' } });
  await Promise.all(running.map(async d => {
    if (d.platform !== 'android' || !/^emulator-\d+$/.test(d.id)) return;
    const result = await run('lsof', ['-nP', '-t', '-iTCP:' + d.id.slice(9), '-sTCP:LISTEN'], { timeoutMs: 3000 });
    if (/^\d+$/.test(result.stdout.trim())) roots.set(d.id, Number(result.stdout));
  }));
  const snapshot = await ps;
  return simulatorUsage(running, snapshot.exitCode ? '' : snapshot.stdout, roots);
}
