import { spawn, spawnSync } from 'node:child_process';
                                                       
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { browserFromEnv, isExecutableFile } from '../shared/browser-env.js';

                                   
                      
                 
                  
                             
                     
                        
                                                                                                   
                    
                         
 

                              
            
            
                
                 
                 
 

                                       
                                   
                   
                     
                           
                     
 

                                       
                      
                                
                            
                 
                      
                       
                     
                        
                      
                       
                      
                              
                              
                                    
 

                          
                                                    
                               
                                       
 

function findPlaywrightChromium(cacheRoot        )                {
  if (!existsSync(cacheRoot)) return null;
  try {
    const dirs = readdirSync(cacheRoot)
      .filter((d) => d.startsWith('chromium-'))
      .sort()
      .reverse();
    for (const dir of dirs) {
      const candidates =
        process.platform === 'darwin'
          ? [
              join(cacheRoot, dir, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
              join(cacheRoot, dir, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
            ]
          : process.platform === 'win32'
            ? [join(cacheRoot, dir, 'chrome-win', 'chrome.exe')]
            : [join(cacheRoot, dir, 'chrome-linux', 'chrome')];
      for (const c of candidates) {
        if (isExecutableFile(c)) return c;
      }
    }
  } catch {
    return null;
  }
  return null;
}

function resolveOnPath(binaryNames                   )                {
  const cmd = process.platform === 'win32' ? 'where' : 'which';
  for (const name of binaryNames) {
    const res = spawnSync(cmd, [name], { encoding: 'utf8', timeout: 2000 });
    if (res.status === 0 && res.stdout) {
      const firstLine = res.stdout.trim().split(/\r?\n/)[0]?.trim();
      if (firstLine && isExecutableFile(firstLine)) return firstLine;
    }
  }
  return null;
}

/**
 * Discovers a local Chromium / Chrome / Edge / Brave binary without heavy npm dependencies.
 */
export function findChromiumBinary()                {
  const fromEnv = browserFromEnv();
  if (fromEnv !== undefined) return fromEnv;

  const home = homedir();

  if (process.platform === 'darwin') {
    const macCandidates = [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
      '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
    ];
    for (const c of macCandidates) {
      if (isExecutableFile(c)) return c;
    }
    const pw = findPlaywrightChromium(join(home, 'Library', 'Caches', 'ms-playwright'));
    if (pw) return pw;
    return resolveOnPath(['google-chrome', 'chromium', 'chromium-browser']);
  }

  if (process.platform === 'win32') {
    const pf = process.env['ProgramFiles'] ?? 'C:\\Program Files';
    const pf86 = process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)';
    const localApp = process.env['LocalAppData'] ?? join(home, 'AppData', 'Local');
    const winCandidates = [
      join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      join(localApp, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    ];
    for (const c of winCandidates) {
      if (isExecutableFile(c)) return c;
    }
    const pw = findPlaywrightChromium(join(localApp, 'ms-playwright'));
    if (pw) return pw;
    return resolveOnPath(['chrome.exe', 'msedge.exe']);
  }

  // Linux / BSD
  const fromPath = resolveOnPath([
    'google-chrome',
    'google-chrome-stable',
    'chromium',
    'chromium-browser',
    'microsoft-edge',
    'brave-browser',
  ]);
  if (fromPath) return fromPath;
  const linuxCandidates = [
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/snap/bin/chromium',
  ];
  for (const c of linuxCandidates) {
    if (isExecutableFile(c)) return c;
  }
  return findPlaywrightChromium(join(home, '.cache', 'ms-playwright'));
}

function sleep(ms        )                {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Keep disposable profiles off the login keychain, even when tests override HOME.
export function temporaryProfileArgs(userDataDir        , platform = process.platform)           {
  const args = [`--user-data-dir=${userDataDir}`];
  if (platform === 'darwin') args.push('--use-mock-keychain');
  return args;
}

/**
 * Zero-dependency Node 22+ Chrome DevTools Protocol client using global WebSocket.
 * Shared across export/ and eval/ pipelines.
 */
export class RawCdpClient {
                   opts                                                                          ;
          proc                      = null;
          userDataDir                = null;
          ws                   = null;
          sessionId                = null;
          targetId                = null;
          nextId = 1;
                   pending = new Map                        ();
                   eventListeners = new Map                                                        ();
          closed = false;

  constructor(opts                   = {}) {
    this.opts = {
      chromePath: opts.chromePath,
      width: opts.width ?? 1280,
      height: opts.height ?? 720,
      deviceScaleFactor: opts.deviceScaleFactor ?? 1,
      timeoutMs: opts.timeoutMs ?? 20000,
      enableWebGL: opts.enableWebGL ?? false,
      offline: opts.offline ?? false,
      stableRaster: opts.stableRaster ?? false,
    };
  }

  static findChromiumBinary()                {
    return findChromiumBinary();
  }

  async launch()                {
    if (this.ws) return;
    if (typeof WebSocket === 'undefined') {
      throw new Error('Node 22+ global WebSocket is required for RawCdpClient');
    }

    const chromePath = this.opts.chromePath ?? findChromiumBinary();
    if (!chromePath) {
      throw new Error('Chromium binary not found. Install Chrome/Chromium or set AGY_CHROME_PATH.');
    }

    this.closed = false;
    try {
      await this.start(chromePath);
    } catch (error) {
      await this.close();
      throw error;
    }
  }

          async start(chromePath        )                {
    this.userDataDir = mkdtempSync(join(tmpdir(), 'agy-cdp-'));

    const args = [
      '--headless=new',
      '--remote-debugging-port=0',
      ...temporaryProfileArgs(this.userDataDir),
      '--hide-scrollbars',
      '--disable-background-networking',
      '--disable-default-apps',
      '--disable-extensions',
      '--disable-sync',
      '--metrics-recording-only',
      '--mute-audio',
      '--no-first-run',
      '--font-render-hinting=none',
      '--force-color-profile=srgb',
      `--window-size=${this.opts.width},${this.opts.height}`,
    ];

    if (process.platform === 'linux') {
      args.push('--no-sandbox', '--disable-dev-shm-usage');
    }
    if (this.opts.offline) {
      args.push('--host-resolver-rules=MAP * ~NOTFOUND', '--webrtc-ip-handling-policy=disable_non_proxied_udp');
    }
    // Avoid GPU tile and incremental repaint variations for exact static crops.
    if (this.opts.stableRaster) {
      args.push('--disable-gpu-rasterization', '--disable-partial-raster');
    }
    if (this.opts.enableWebGL) {
      args.push('--use-gl=angle', '--enable-unsafe-swiftshader');
    }

    const proc = spawn(chromePath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    this.proc = proc;
    // Without a listener, a browser that cannot start ends this whole process.
    let spawnError                   ;
    proc.on('error', (error) => { spawnError = error; });

    let stderrText = '';
    let stderrWsUrl                = null;
    proc.stderr?.on('data', (chunk        ) => {
      const text = chunk.toString('utf8');
      stderrText += text;
      const match = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderrText);
      if (match?.[1]) {
        stderrWsUrl = match[1];
      }
    });

    const activePortFile = join(this.userDataDir, 'DevToolsActivePort');
    const deadline = Date.now() + Math.min(this.opts.timeoutMs, 30000);
    let wsEndpoint                = null;

    while (Date.now() < deadline) {
      if (spawnError) throw new Error(`Chromium could not start: ${spawnError.message}`);
      if (proc.exitCode !== null) {
        throw new Error(`Chromium exited prematurely (code ${proc.exitCode}): ${stderrText.slice(0, 400)}`);
      }
      if (stderrWsUrl) {
        wsEndpoint = stderrWsUrl;
        break;
      }
      if (existsSync(activePortFile)) {
        try {
          const lines = readFileSync(activePortFile, 'utf8')
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean);
          const port = lines[0];
          const path = lines[1];
          if (port && path) {
            wsEndpoint = `ws://127.0.0.1:${port}${path}`;
            break;
          }
        } catch {
          // File may still be mid-write
        }
      }
      await sleep(50);
    }

    if (!wsEndpoint) {
      throw new Error(`Timed out waiting for Chromium DevTools endpoint. Stderr: ${stderrText.slice(0, 400)}`);
    }

    await this.connectWebSocket(wsEndpoint);

    const created = await this.sendBrowser('Target.createTarget', { url: 'about:blank' });
    this.targetId = String(created['targetId'] ?? '');
    const attached = await this.sendBrowser('Target.attachToTarget', {
      targetId: this.targetId,
      flatten: true,
    });
    this.sessionId = String(attached['sessionId'] ?? '');

    await this.send('Page.enable');
    await this.send('Runtime.enable');
    await this.setViewport(this.opts.width, this.opts.height, this.opts.deviceScaleFactor);
  }

          async connectWebSocket(endpoint        )                {
    let lastErr               = null;
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        await new Promise      ((resolve, reject) => {
          const ws = new WebSocket(endpoint);
          const timer = setTimeout(() => {
            ws.close();
            reject(new Error('Timed out connecting to Chromium CDP WebSocket'));
          }, 5000);

          ws.addEventListener('open', () => {
            clearTimeout(timer);
            this.ws = ws;
            resolve();
          });
          ws.addEventListener('error', () => {
            clearTimeout(timer);
            reject(new Error(`WebSocket connection failed for ${endpoint}`));
          });
          ws.addEventListener('message', (event) => {
            this.handleMessage(String(event.data));
          });
          ws.addEventListener('close', () => {
            for (const [id, entry] of this.pending.entries()) {
              clearTimeout(entry.timer);
              entry.reject(new Error('CDP WebSocket closed before response'));
              this.pending.delete(id);
            }
          });
        });
        return;
      } catch (err) {
        lastErr = err instanceof Error ? err : new Error(String(err));
        await sleep(150 * (attempt + 1));
      }
    }
    throw lastErr ?? new Error(`WebSocket connection failed for ${endpoint}`);
  }

          handleMessage(raw        )       {
    let msg                         ;
    try {
      msg = JSON.parse(raw)                           ;
    } catch {
      return;
    }

    if (typeof msg['id'] === 'number') {
      const pending = this.pending.get(msg['id']);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pending.delete(msg['id']);
      const errObj = msg['error']                                                   ;
      if (errObj) {
        pending.reject(new Error(`CDP error (${errObj.code ?? -1}): ${errObj.message ?? 'unknown'}`));
      } else {
        pending.resolve((msg['result']                           ) ?? {});
      }
      return;
    }

    if (typeof msg['method'] === 'string') {
      const listeners = this.eventListeners.get(msg['method']);
      if (listeners) {
        const params = (msg['params']                           ) ?? {};
        for (const fn of listeners) {
          fn(params);
        }
      }
    }
  }

          sendRaw(payload                         )                                   {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('CDP WebSocket is not connected'));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP command timed out: ${String(payload['method'])}`));
      }, this.opts.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ ...payload, id }));
    });
  }

          sendBrowser(method        , params                          = {})                                   {
    return this.sendRaw({ method, params });
  }

  async send                             (method        , params                          = {})             {
    if (!this.sessionId) {
      await this.launch();
    }
    const res = await this.sendRaw({ method, params, sessionId: this.sessionId });
    return res     ;
  }

  on(method        , handler                                           )             {
    let set = this.eventListeners.get(method);
    if (!set) {
      set = new Set();
      this.eventListeners.set(method, set);
    }
    set.add(handler);
    return () => {
      set?.delete(handler);
    };
  }

  onceEvent(method        , timeoutMs = 10000)                                   {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new Error(`Timed out waiting for CDP event ${method}`));
      }, timeoutMs);
      const off = this.on(method, (params) => {
        clearTimeout(timer);
        off();
        resolve(params);
      });
    });
  }

  async setViewport(width        , height        , deviceScaleFactor = 1, mobile = false)                {
    await this.send('Emulation.setDeviceMetricsOverride', {
      width: Math.max(1, Math.round(width)),
      height: Math.max(1, Math.round(height)),
      deviceScaleFactor,
      mobile,
    });
  }

  async navigate(url        )                {
    const loadPromise = this.onceEvent('Page.loadEventFired', this.opts.timeoutMs);
    await this.send('Page.navigate', { url });
    await loadPromise;
    await this.waitReady();
  }

  async setContent(html        )                {
    const frameTree = await this.send                                          ('Page.getFrameTree');
    const frameId = frameTree.frameTree.frame.id;
    await this.send('Page.setDocumentContent', { frameId, html });
    await this.waitReady();
  }

  async waitReady()                {
    await this.evaluate(
      `(async () => {
        if (document.fonts && document.fonts.ready) {
          await document.fonts.ready;
          const loads = [];
          for (const f of document.fonts) {
            if (f.status === 'unloaded') loads.push(f.load().catch(() => {}));
          }
          await Promise.all(loads);
        }
        const imgs = Array.from(document.images || []);
        await Promise.all(imgs.map((img) => img.decode ? img.decode().catch(() => {}) : Promise.resolve()));
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        return true;
      })()`,
      { awaitPromise: true, returnByValue: true },
    );
  }

  async evaluate             (
    expression        ,
    opts                                                      = {},
  )             {
    const res = await this.send  
                                                   
                                                                                 
      ('Runtime.evaluate', {
      expression,
      awaitPromise: opts.awaitPromise ?? true,
      returnByValue: opts.returnByValue ?? true,
    });
    if (res.exceptionDetails) {
      const detail = res.exceptionDetails.exception?.description ?? res.exceptionDetails.text ?? 'Evaluation error';
      throw new Error(`CDP evaluate failed: ${detail}`);
    }
    return res.result?.value     ;
  }

  async screenshot(opts                       = {})                  {
    if (opts.omitBackground) {
      await this.send('Emulation.setDefaultBackgroundColorOverride', {
        color: { r: 0, g: 0, b: 0, a: 0 },
      });
    }
    try {
      const params                          = {
        format: opts.format ?? 'png',
        fromSurface: true,
      };
      if (opts.quality !== undefined) params['quality'] = opts.quality;
      if (opts.clip) params['clip'] = { ...opts.clip, scale: opts.clip.scale ?? 1 };
      if (opts.fullPage) params['captureBeyondViewport'] = true;

      const res = await this.send                  ('Page.captureScreenshot', params);
      return Buffer.from(res.data, 'base64');
    } finally {
      if (opts.omitBackground) {
        await this.send('Emulation.setDefaultBackgroundColorOverride', {});
      }
    }
  }

  async printToPdf(opts                       = {})                  {
    const params                          = {
      printBackground: opts.printBackground ?? true,
      preferCSSPageSize: opts.preferCSSPageSize ?? true,
      marginTop: opts.marginTop ?? 0,
      marginBottom: opts.marginBottom ?? 0,
      marginLeft: opts.marginLeft ?? 0,
      marginRight: opts.marginRight ?? 0,
      scale: opts.scale ?? 1,
      displayHeaderFooter: opts.displayHeaderFooter ?? false,
      generateTaggedPDF: opts.generateTaggedPDF ?? true,
      generateDocumentOutline: opts.generateDocumentOutline ?? true,
      transferMode: 'ReturnAsStream',
    };
    if (opts.landscape !== undefined) params['landscape'] = opts.landscape;
    if (opts.paperWidth !== undefined) params['paperWidth'] = opts.paperWidth;
    if (opts.paperHeight !== undefined) params['paperHeight'] = opts.paperHeight;
    if (opts.pageRanges !== undefined) params['pageRanges'] = opts.pageRanges;

    const res = await this.send                                    ('Page.printToPDF', params);
    if (res.stream) {
      const chunks           = [];
      let eof = false;
      while (!eof) {
        const read = await this.send                                                         ('IO.read', {
          handle: res.stream,
          size: 262144,
        });
        if (read.data) {
          chunks.push(Buffer.from(read.data, read.base64Encoded ? 'base64' : 'utf8'));
        }
        eof = Boolean(read.eof);
      }
      await this.send('IO.close', { handle: res.stream }).catch(() => {});
      return Buffer.concat(chunks);
    }
    return Buffer.from(res.data ?? '', 'base64');
  }

  async close()                {
    if (this.closed) return;
    this.closed = true;

    try {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        await this.sendBrowser('Browser.close').catch(() => {});
        this.ws.close();
      }
    } catch {
      // Ignore shutdown races
    }
    this.ws = null;
    this.sessionId = null;

    const proc = this.proc;
    this.proc = null;
    if (proc && proc.exitCode === null) {
      try {
        proc.kill('SIGTERM');
      } catch {
        // Ignore
      }
      await sleep(150);
      if (proc.exitCode === null) {
        try {
          proc.kill('SIGKILL');
        } catch {
          // Ignore
        }
      }
    }

    if (this.userDataDir) {
      const dir = this.userDataDir;
      this.userDataDir = null;
      try {
        // Retry, because an ending browser may still write here.
        rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      } catch {
        // Ignore cleanup errors
      }
    }
  }
}
