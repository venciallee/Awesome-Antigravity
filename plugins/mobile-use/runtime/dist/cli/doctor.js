import { defaultCommandRunner,                    } from '../utils/exec.js';

                                                       

                                  
               
                                         
                    
                     
                   
                      
 

                               
                           
                      
             
          
                 
                     
    
                     
                 
                     
    
                                                
                            
                        
 

async function checkBinary(
  runner               ,
  name        ,
  command        ,
  args          ,
  meta                                                                                  ,
)                           {
  const res = await runner(command, args, { timeoutMs: 6000 });
  if (res.exitCode === 0) {
    const firstLine = (res.stdout || res.stderr).split(/\r?\n/).find((l) => l.trim().length > 0)?.trim();
    return {
      name,
      platform: meta.platform,
      required: meta.required,
      available: true,
      version: firstLine?.slice(0, 120),
    };
  }
  return {
    name,
    platform: meta.platform,
    required: meta.required,
    available: false,
    fixCommand: meta.fixCommand,
  };
}

async function checkIosRuntime(runner               )                           {
  const res = await runner('xcrun', ['simctl', 'list', 'runtimes', 'available', '-j'], {
    timeoutMs: 10_000,
  });
  if (res.exitCode === 0 && res.stdout.trim()) {
    try {
      const parsed = JSON.parse(res.stdout)     
                                                                                        
       ;
      const iosRuntimes = (parsed.runtimes ?? []).filter(
        (r) =>
          r.isAvailable !== false &&
          ((r.name ?? '').includes('iOS') || (r.identifier ?? '').includes('iOS')),
      );
      if (iosRuntimes.length > 0) {
        return {
          name: 'ios-simulator-runtime',
          platform: 'ios',
          required: true,
          available: true,
          version: iosRuntimes.map((r) => r.name ?? r.identifier).slice(0, 3).join(', '),
        };
      }
    } catch {
      // Fall through to unavailable
    }
  }
  return {
    name: 'ios-simulator-runtime',
    platform: 'ios',
    required: true,
    available: false,
    fixCommand: 'xcodebuild -downloadPlatform iOS',
  };
}

async function checkAndroidTarget(runner               )                           {
  const devicesRes = await runner('adb', ['devices'], { timeoutMs: 6000 });
  const onlineDevices = devicesRes.exitCode === 0
    ? devicesRes.stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.length > 0 && !l.startsWith('List of devices') && !l.startsWith('*'))
        .filter((l) => /\sdevice(\s|$)/.test(l))
    : [];

  if (onlineDevices.length > 0) {
    return {
      name: 'android-target',
      platform: 'android',
      required: true,
      available: true,
      version: `${onlineDevices.length} connected device(s)`,
    };
  }

  const avdRes = await runner('emulator', ['-list-avds'], { timeoutMs: 6000 });
  const avds = avdRes.exitCode === 0
    ? avdRes.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
    : [];

  if (avds.length > 0) {
    return {
      name: 'android-target',
      platform: 'android',
      required: true,
      available: true,
      version: `${avds.length} AVD(s): ${avds.slice(0, 2).join(', ')}`,
    };
  }

  return {
    name: 'android-target',
    platform: 'android',
    required: true,
    available: false,
    fixCommand: 'Connect an Android device with USB debugging enabled (adb devices), or install Android Studio SDK Emulator & create an AVD',
  };
}

export async function runDoctor(
  platform                 = 'all',
  runner                = defaultCommandRunner,
)                        {
  const tasks                                  = [];

  if (platform === 'all' || platform === 'ios') {
    tasks.push(
      checkBinary(runner, 'xcodebuild', 'xcodebuild', ['-version'], {
        platform: 'ios',
        required: true,
        fixCommand: 'xcode-select --install && open -a Xcode',
      }),
      checkBinary(runner, 'simctl', 'xcrun', ['--find', 'simctl'], {
        platform: 'ios',
        required: true,
        fixCommand: 'sudo xcode-select -s /Applications/Xcode.app/Contents/Developer',
      }),
      checkIosRuntime(runner),
      checkBinary(runner, 'xctrace', 'xcrun', ['xctrace', 'version'], {
        platform: 'ios',
        required: false,
        fixCommand: 'Open Xcode once to finish installing Instruments / xctrace command-line tools',
      }),
      checkBinary(runner, 'serve-sim', 'which', ['serve-sim'], {
        platform: 'ios',
        required: false,
        fixCommand: 'npm install -g serve-sim',
      }),
      checkBinary(runner, 'idb', 'which', ['idb'], {
        platform: 'ios',
        required: false,
        fixCommand: 'brew tap facebook/fb && brew install idb-companion && pipx install fb-idb',
      }),
    );
  }

  if (platform === 'all' || platform === 'android') {
    tasks.push(
      checkBinary(runner, 'adb', 'adb', ['version'], {
        platform: 'android',
        required: true,
        fixCommand: 'brew install --cask android-platform-tools',
      }),
      checkAndroidTarget(runner),
      checkBinary(runner, 'emulator', 'which', ['emulator'], {
        platform: 'android',
        required: false,
        fixCommand: 'Add $ANDROID_HOME/emulator to PATH (install via Android Studio SDK Manager)',
      }),
      checkBinary(runner, 'scrcpy', 'scrcpy', ['--version'], {
        platform: 'android',
        required: false,
        fixCommand: 'brew install scrcpy',
      }),
      checkBinary(runner, 'ws-scrcpy', 'which', ['ws-scrcpy'], {
        platform: 'android',
        required: false,
        fixCommand: 'Install ws-scrcpy for low-latency browser streaming on /android',
      }),
    );
  }

  const checks = await Promise.all(tasks);

  const iosChecks = checks.filter((c) => c.platform === 'ios' && c.required);
  const androidChecks = checks.filter((c) => c.platform === 'android' && c.required);

  const fixCommands = checks
    .filter((c) => !c.available && c.fixCommand)
    .map((c) => `[${c.platform}${c.required ? ':required' : ':optional'}] ${c.name}: ${c.fixCommand}`);

  const iosReady = iosChecks.length > 0 && iosChecks.every((c) => c.available);
  const androidReady = androidChecks.length > 0 && androidChecks.every((c) => c.available);
  const hasIosTouch = checks.some((c) => (c.name === 'idb' || c.name === 'serve-sim') && c.available);
  const recommendedPlatform                           =
    iosReady && !androidReady ? 'ios' : androidReady && !iosReady ? 'android' : null;

  return {
    platform,
    nodeVersion: process.version,
    os: `${process.platform}/${process.arch}`,
    ready: {
      ios: iosReady,
      android: androidReady,
    },
    interactiveReady: {
      ios: iosReady && hasIosTouch,
      android: androidReady,
    },
    recommendedPlatform,
    checks,
    fixCommands,
  };
}

// Direct CLI invocation
const isMain = process.argv[1]?.endsWith('doctor.js') || process.argv[1]?.endsWith('doctor.ts');
if (isMain) {
  const arg = (process.argv[2]                              ) ?? 'all';
  runDoctor(arg).then((report) => {
    console.log(JSON.stringify(report, null, 2));
  });
}
