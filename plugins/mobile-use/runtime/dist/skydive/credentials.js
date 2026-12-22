import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { getStateBaseDir, readLocalConfig, readLegacyKey, writeLocalConfig } from '../config/state.js';
import {
  getDefaultBaseUrl, GOOGLE_OPENAI_BASE_URL, isOpenRouterChatModel, mergeSkyDiveConfig, OPENROUTER_BASE_URL,
  sanitizeSkyDiveConfig, toPublicSkyDiveConfig,                    
} from './types.js';

                                                 
                                       
                        
                                           
                         
  

                           
                      
                                         
                                                    
                                                   
                                         
 

export class CredentialError extends Error {}

const hash = (s        ) => createHash('sha256').update(s).digest('hex');
const execute = promisify(execFile);
const helperEnv = { PATH: '/usr/bin:/bin', HOME: process.env.HOME };
const serviceName = 'com.antigravity.mobile-use.skydive';

export class MacKeychain                     {
           available = process.platform === 'darwin';
                   service        ;
          binary                  ;

  constructor(service = process.env.MOBILE_USE_STATE_DIR
    ? serviceName + '.' + hash(getStateBaseDir()) : serviceName) {
    this.service = service;
  }

          async compile()                  {
    const source = fileURLToPath(new URL('./keychain-helper.swift', import.meta.url));
    const dir = join(getStateBaseDir(), 'keychain');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const bin = join(dir, 'helper-' + hash(readFileSync(source, 'utf8')));
    if (!existsSync(bin)) {
      const tmp = bin + '-' + randomUUID();
      await execute('/usr/bin/swiftc', [source, '-o', tmp], { timeout: 45000, env: helperEnv });
      chmodSync(tmp, 0o700);
      renameSync(tmp, bin);
    }
    return bin;
  }

          async request(op        , account        , secret         ) {
    if (process.platform !== 'darwin') throw new CredentialError('Keychain requires macOS. Use session storage.');
    try {
      const bin = await (this.binary ??= this.compile());
      const output = new Promise        ((resolve, reject) => {
        const child = execFile(bin, [], { timeout: 30000, env: helperEnv },
          (err, stdout) => err ? reject(err) : resolve(stdout));
        child.stdin .on('error', reject);
        child.stdin .end(JSON.stringify({ op, service: this.service, account, secret }));
      });
      const result = JSON.parse(await output);
      if (!result.ok) throw new Error();
      return result                                        ;
    } catch {
      this.binary = undefined;
      throw new CredentialError('Keychain unavailable. Check macOS Keychain access and Xcode Command Line Tools.');
    }
  }

  async has(id        ) { return (await this.request('has', id)).found === true; }
  async get(id        ) { return (await this.request('get', id)).secret; }
  async set(id        , key        ) {
    await this.request('set', id, key);
    if (await this.get(id) !== key) throw new CredentialError('Keychain verification failed.');
  }
  async remove(id        ) { await this.request('delete', id); }
}

// Resolve credentials from the actual destination, never a caller-provided vendor label.
export function credentialScope(config               )         {
  const base = (config.baseUrl || getDefaultBaseUrl(config.provider)).replace(/\/+$/, '');
  if (config.provider === 'gemini-live') {
    const canonicalGoogle = base.replace(/\/chat\/completions$/, '').replace(/\/+$/, '');
    if (base !== getDefaultBaseUrl('gemini-live') && canonicalGoogle !== GOOGLE_OPENAI_BASE_URL) {
      throw new CredentialError('Invalid Gemini Live endpoint.');
    }
    return 'vendor:google';
  }
  if (config.provider === 'openrouter') return 'vendor:openrouter';
  let url     ;
  try { url = new URL(base); } catch { throw new CredentialError('Invalid endpoint.'); }
  if (url.username || url.password || url.search || url.hash ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)))) {
    throw new CredentialError('Use HTTPS without credentials, query or fragment. HTTP is only allowed on loopback.');
  }
  const canonical = url.href.replace(/\/chat\/completions$/, '').replace(/\/+$/, '');
  if (canonical === 'https://generativelanguage.googleapis.com/v1beta/openai') return 'vendor:google';
  if (canonical === 'https://api.deepseek.com/v1' || canonical === 'https://api.deepseek.com') return 'vendor:deepseek';
  if (canonical === 'https://api.openai.com/v1') return 'vendor:openai';
  if (canonical === OPENROUTER_BASE_URL) return 'vendor:openrouter';
  return 'custom:' + hash(canonical);
}

export class HubCredentials {
                   store          ;
                   session = new Map                ();
          selection                ;
          queue = Promise.resolve();

  constructor(store           = new MacKeychain()) { this.store = store; }

  // Serialize migration and mutations. A failed migration leaves the original file untouched.
          locked   (action                  )             {
    const next = this.queue.then(async () => {
      const legacy = readLegacyKey();
      if (legacy) {
        const id = credentialScope(legacy);
        const existing = await this.store.get(id);
        if (existing && existing !== legacy.apiKey) {
          throw new CredentialError('Legacy key conflicts with Keychain. Original configuration retained.');
        }
        if (!existing) await this.store.set(id, legacy.apiKey);
        if (await this.store.get(id) !== legacy.apiKey) throw new CredentialError('Migration verification failed.');
        writeLocalConfig({}, legacy.apiKey);
      }
      return action();
    });
    this.queue = next.then(() => {}, () => {});
    return next;
  }

          settings(patch          ) {
    if (patch.provider === 'openai-compatible' && !patch.baseUrl?.trim() && patch.baseUrl !== undefined) throw new CredentialError('Missing endpoint.');
    if (patch.provider !== undefined && !['gemini-live','openai-compatible','openrouter'].includes(patch.provider))
      throw new CredentialError('Unknown provider.');
    if (patch.persistence !== undefined && !['keychain','session'].includes(patch.persistence))
      throw new CredentialError('Invalid persistence mode.');
    const config = mergeSkyDiveConfig(this.selection ?? readLocalConfig().skydive, patch);
    if (config.provider === 'openrouter' && !patch.clearApiKey && !isOpenRouterChatModel(config.model)) {
      throw new CredentialError('Choose a vision chat model (provider/model). Realtime and batch models cannot use chat completions.');
    }
    delete config.apiKey;
    const id = credentialScope(config);
    if (patch.expectedScope !== undefined && patch.expectedScope !== id) throw new CredentialError('Endpoint changed. Refresh settings.');
    return { config, id };
  }

          async describe(config               , id        ) {
    const inSession = this.session.has(id);
    let persisted = false;
    let keychainAvailable = this.store.available !== false;
    if (keychainAvailable) {
      try { persisted = await this.store.has(id); }
      catch { keychainAvailable = false; }
    }
    return { ...toPublicSkyDiveConfig(config), scope: id, hasApiKey: inSession || persisted,
      inSession, persisted, keychainAvailable };
  }

  status(patch           = {}) {
    return this.locked(() => {
      const { config, id } = this.settings(patch);
      return this.describe(config, id);
    });
  }

  save(patch          ) {
    return this.locked(async () => {
      const { config, id } = this.settings(patch);
      if (patch.clearApiKey) {
        const storage = patch.storage ?? 'all';
        if (!['all', 'keychain', 'session'].includes(storage)) throw new CredentialError('Invalid storage.');
        if (storage !== 'session' && this.store.available !== false) await this.store.remove(id);
        if (storage !== 'keychain') this.session.delete(id);
        if (this.selection && credentialScope(this.selection) === id && !this.session.has(id)) this.selection = undefined;
        return this.describe(config, id);
      }
      const key = patch.apiKey?.trim();
      if (key && /[\r\n]/.test(key)) throw new CredentialError('Invalid key.');
      if (key && patch.persistence === 'session') {
        this.session.set(id, key);
      } else if (key) {
        await this.store.set(id, key);
        this.session.delete(id);
      }
      if (this.session.has(id)) this.selection = config;
      else {
        writeLocalConfig({ skydive: config });
        this.selection = undefined;
      }
      return this.describe(config, id);
    });
  }

  resolve(patch           = {}) {
    return this.locked(async () => {
      const { config, id } = this.settings(patch);
      return { ...config, apiKey: patch.apiKey?.trim() || this.session.get(id) || await this.store.get(id) };
    });
  }

  clear() { this.session.clear(); this.selection = undefined; }
}
