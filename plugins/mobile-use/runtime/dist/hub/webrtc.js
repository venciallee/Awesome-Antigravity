import { spawn,                   } from 'node:child_process';
import { randomUUID } from 'node:crypto';
                                                    
             
                    
                  
                    
                         
import { AIORTC_HELPER_SCRIPT } from './webrtc-helper-py.js';
import {
  buildSanitizedHelperEnv,
  filterLoopbackAnswerSdp,
  isLoopbackAddress,
  validateLocalSignalingRequest,
  validateLoopbackSdp,
                           
                                 
} from './webrtc-sdp.js';

export {
  AIORTC_HELPER_SCRIPT,
  buildSanitizedHelperEnv,
  filterLoopbackAnswerSdp,
  isLoopbackAddress,
  validateLocalSignalingRequest,
  validateLoopbackSdp,
                           
                                 
};

export const WEBRTC_INSTALL_COMMAND = 'python3 -m pip install aiortc av pillow';
export const WEBRTC_INSTALL_STEPS = [
  'Install optional local WebRTC dependencies manually (never auto-installed):',
  `  ${WEBRTC_INSTALL_COMMAND}`,
  'Restart Preview Hub or switch preview transport to WebRTC.',
]         ;

                                     
                     
                        
 

                               
                     
                        
                         
                                  
                         
                      
                        
                          
                 
                     
                         
 

                                     
                     
                   
              
                 
                    
 

                                    
           
                    
              
                 
                 
 

                                   
            
                 
                
                    
                          
                                   
 

                                     
                                                                
                       
                                                                 
                              
                                                                                                  
                         
                                                                              
                          
                                                                             
                     
                                                    
                                                                             
                                                             
                                                         
 

                             
                    
                    
                     
                   
                           
                                                     
                                         
                      
                           
                                                  
                                                        
 

                              
                                                             
                               
                                       
 

/**
 * Asynchronously probes whether Python aiortc + av + pillow are importable.
 * Never blocks the Node event loop and tolerates slow cold imports (~7s+).
 */
export async function probeAiortcAvailability(
  pythonBin = process.env.MOBILE_USE_WEBRTC_PYTHON ?? 'python3',
  timeoutMs = 15_000,
)                              {
  return await new Promise                    ((resolve) => {
    let settled = false;
    let stdout = '';
    let stderr = '';
    const finish = (res                    ) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(res);
    };

    let proc              ;
    try {
      proc = spawn(pythonBin, ['-c', 'import aiortc, av, PIL; print("ok")'], {
        env: buildSanitizedHelperEnv(),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      finish({
        available: false,
        reason: `Python helper unavailable: ${err instanceof Error ? err.message : String(err)}`,
      });
      return;
    }

    const timer = setTimeout(() => {
      try { proc.kill('SIGTERM'); } catch {}
      finish({
        available: false,
        reason: `Timed out probing Python aiortc/av/pillow after ${timeoutMs}ms.`,
      });
    }, timeoutMs);
    timer.unref?.();

    proc.stdout?.on('data', (chunk        ) => {
      stdout += chunk.toString('utf8');
    });
    proc.stderr?.on('data', (chunk        ) => {
      stderr += chunk.toString('utf8');
    });
    proc.on('error', (err) => {
      finish({
        available: false,
        reason: `Python helper unavailable: ${err.message}`,
      });
    });
    proc.on('exit', (code) => {
      if (code === 0 && stdout.includes('ok')) {
        finish({ available: true, reason: null });
      } else {
        const errDetail = stderr.trim().split('\n')[0] || 'aiortc/av/pillow not installed';
        finish({
          available: false,
          reason: `Optional local WebRTC helper requires Python aiortc, av, and pillow (${errDetail}).`,
        });
      }
    });
  });
}

/**
 * Optional local WebRTC preview bridge backed exclusively by `SharedStreamHub`.
 * Keeps SkyDive memory frame reads untouched, enforces loopback-only signaling & ICE,
 * caps concurrency and frame backlog (latest-frame-only), and cleans up on disconnect,
 * device switch, timeout, and shutdown.
 */
export class LocalWebRtcManager {
                   streamHub                 ;
                   maxSessions        ;
                   handshakeTimeoutMs        ;
                   idleTimeoutMs        ;
                   probeTimeoutMs        ;
                   pythonBin        ;
                   probeOverride                                                         ;
                   spawnOverride                                           ;

          availabilityCache                            = null;
          inFlightProbe                                     = null;
          helper                      = null;
          helperReadyPromise                       = null;
          helperStdoutBuf = '';
          helperWriteBlocked = false;
          disposed = false;

                   sessions = new Map                           ();
                   pendingOffers = new Map                            ();
          droppedFrames = 0;
          framesForwarded = 0;

  constructor(streamHub                 , options                     = {}) {
    this.streamHub = streamHub;
    this.maxSessions = Math.max(1, options.maxSessions ?? 2);
    this.handshakeTimeoutMs = Math.max(500, options.handshakeTimeoutMs ?? 15_000);
    this.idleTimeoutMs = Math.max(1000, options.idleTimeoutMs ?? 30_000);
    this.probeTimeoutMs = Math.max(500, options.probeTimeoutMs ?? 15_000);
    this.pythonBin = options.pythonBin ?? process.env.MOBILE_USE_WEBRTC_PYTHON ?? 'python3';
    this.probeOverride = options.probeAvailability;
    this.spawnOverride = options.spawnHelper;
  }

  async checkAvailability(force = false)                              {
    // Only cache positive availability durably; failures remain retryable.
    if (!force && this.availabilityCache?.available) {
      return this.availabilityCache;
    }
    if (this.inFlightProbe) {
      return await this.inFlightProbe;
    }
    const runProbe = async ()                              => {
      try {
        const res = this.probeOverride
          ? await this.probeOverride()
          : await probeAiortcAvailability(this.pythonBin, this.probeTimeoutMs);
        if (res.available) {
          this.availabilityCache = res;
        } else {
          this.availabilityCache = null;
        }
        return res;
      } finally {
        this.inFlightProbe = null;
      }
    };
    this.inFlightProbe = runProbe();
    return await this.inFlightProbe;
  }

  async getStatus()                        {
    const avail = await this.checkAvailability();
    return {
      available: avail.available,
      reason: avail.reason,
      installCommand: WEBRTC_INSTALL_COMMAND,
      installSteps: WEBRTC_INSTALL_STEPS,
      activeSessions: this.sessions.size,
      maxSessions: this.maxSessions,
      droppedFrames: this.droppedFrames,
      framesForwarded: this.framesForwarded,
      iceServers: [],
      loopbackOnly: true,
      helperRunning: Boolean(this.helper && !this.helper.killed),
    };
  }

  getDiagnostics() {
    return {
      available: this.availabilityCache?.available ?? null,
      activeSessions: this.sessions.size,
      maxSessions: this.maxSessions,
      droppedFrames: this.droppedFrames,
      framesForwarded: this.framesForwarded,
      helperRunning: Boolean(this.helper && !this.helper.killed),
      loopbackOnly: true,
    };
  }

  async createOfferAnswer(
    req                    ,
  )                                                {
    if (this.disposed) {
      return {
        ok: false,
        status: 503,
        error: 'Preview Hub is shutting down.',
        fallback: 'mjpeg',
      };
    }

    const sdpCheck = validateLoopbackSdp(req.sdp);
    if (!sdpCheck.ok) {
      return {
        ok: false,
        status: 400,
        error: sdpCheck.error ?? 'Non-loopback SDP rejected.',
        fallback: 'mjpeg',
      };
    }

    const avail = await this.checkAvailability();
    if (!avail.available) {
      return {
        ok: false,
        status: 503,
        error: avail.reason ?? 'Optional local WebRTC helper is not installed.',
        fallback: 'mjpeg',
        installCommand: WEBRTC_INSTALL_COMMAND,
        installSteps: WEBRTC_INSTALL_STEPS,
      };
    }

    // Reclaim any prior session from the same browser client (e.g. device switch or reconnect).
    if (req.clientId) {
      this.closeSessionsByClient(req.clientId, 'Replaced by new WebRTC session');
    }

    if (this.sessions.size >= this.maxSessions) {
      return {
        ok: false,
        status: 429,
        error: `Too many concurrent WebRTC preview sessions (limit ${this.maxSessions}).`,
        fallback: 'mjpeg',
      };
    }

    try {
      await this.ensureHelper();
    } catch (err) {
      return {
        ok: false,
        status: 503,
        error: err instanceof Error ? err.message : 'Failed to start local WebRTC helper.',
        fallback: 'mjpeg',
        installCommand: WEBRTC_INSTALL_COMMAND,
        installSteps: WEBRTC_INSTALL_STEPS,
      };
    }

    const sessionId = randomUUID();
    let session                           = null;

    const lease = await this.streamHub.acquire(req.platform, req.deviceId, {
      isCancelled: () => this.disposed,
      onFrame: (frame) => {
        if (session) {
          this.enqueueLatestFrame(session, frame);
        }
      },
      onClose: (reason) => {
        this.closeSession(sessionId, `Shared stream closed: ${reason}`);
      },
    });

    if (!lease) {
      return {
        ok: false,
        status: 503,
        error: 'Shared live video stream unavailable for this device.',
        fallback: 'mjpeg',
      };
    }

    session = {
      sessionId,
      clientId: req.clientId,
      platform: req.platform,
      deviceId: req.deviceId,
      lease,
      state: 'connecting',
      pendingFrame: null,
      lastSentSeq: 0,
      lastActivityAtMs: Date.now(),
      idleTimer: null,
      disconnectTimer: null,
    };
    this.sessions.set(sessionId, session);
    this.armIdleTimer(session);

    try {
      const answer = await this.sendOfferToHelper(sessionId, req.sdp, req.type ?? 'offer');
      const filteredSdp = filterLoopbackAnswerSdp(answer.sdp);
      const answerCheck = validateLoopbackSdp(filteredSdp);
      if (!answerCheck.ok || answerCheck.loopbackCandidateCount < 1) {
        this.closeSession(sessionId, 'Helper produced invalid loopback SDP');
        return {
          ok: false,
          status: 502,
          error: answerCheck.ok
            ? 'Helper returned no loopback ICE candidates.'
            : (answerCheck.error ?? 'Helper returned non-loopback ICE candidates.'),
          fallback: 'mjpeg',
        };
      }

      // Immediately seed the newly connected track with the latest shared in-memory frame if present.
      const existing = lease.getLatestFrame();
      if (existing) {
        this.enqueueLatestFrame(session, existing);
      }

      return {
        ok: true,
        sessionId,
        sdp: filteredSdp,
        type: 'answer',
        iceServers: [],
      };
    } catch (err) {
      this.closeSession(sessionId, err instanceof Error ? err.message : 'WebRTC offer failed');
      return {
        ok: false,
        status: 504,
        error: err instanceof Error ? err.message : 'WebRTC handshake failed.',
        fallback: 'mjpeg',
      };
    }
  }

  closeSession(sessionId        , _reason = 'Closed')          {
    const session = this.sessions.get(sessionId);
    if (!session) return false;
    this.sessions.delete(sessionId);

    if (session.idleTimer) {
      clearTimeout(session.idleTimer);
      session.idleTimer = null;
    }
    if (session.disconnectTimer) {
      clearTimeout(session.disconnectTimer);
      session.disconnectTimer = null;
    }
    session.pendingFrame = null;

    const pendingOffer = this.pendingOffers.get(sessionId);
    if (pendingOffer) {
      this.pendingOffers.delete(sessionId);
      clearTimeout(pendingOffer.timer);
      pendingOffer.reject(new Error('WebRTC session closed before handshake completed.'));
    }

    try {
      session.lease.release();
    } catch {
      // Ignore lease cleanup errors
    }

    this.writeToHelper({ cmd: 'close', sessionId });
    return true;
  }

  closeSessionsByClient(clientId        , reason = 'Client replaced')         {
    let closed = 0;
    for (const session of Array.from(this.sessions.values())) {
      if (session.clientId === clientId) {
        if (this.closeSession(session.sessionId, reason)) closed += 1;
      }
    }
    return closed;
  }

  stopDevice(platform          , deviceId        )         {
    let closed = 0;
    for (const session of Array.from(this.sessions.values())) {
      if (session.platform === platform && session.deviceId === deviceId) {
        if (this.closeSession(session.sessionId, 'Device stopped')) closed += 1;
      }
    }
    return closed;
  }

  close()       {
    this.disposed = true;
    for (const sid of Array.from(this.sessions.keys())) {
      this.closeSession(sid, 'Preview Hub closed');
    }
    for (const [sid, waiter] of Array.from(this.pendingOffers.entries())) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error('Preview Hub closed'));
      this.pendingOffers.delete(sid);
    }
    this.stopHelper();
  }

          armIdleTimer(session                   )       {
    if (session.idleTimer) clearTimeout(session.idleTimer);
    session.idleTimer = setTimeout(() => {
      session.idleTimer = null;
      if (Date.now() - session.lastActivityAtMs >= this.idleTimeoutMs) {
        this.closeSession(session.sessionId, 'WebRTC session idle timeout');
      } else if (this.sessions.has(session.sessionId)) {
        this.armIdleTimer(session);
      }
    }, this.idleTimeoutMs);
    session.idleTimer.unref?.();
  }

          enqueueLatestFrame(session                   , frame                   )       {
    if (!this.sessions.has(session.sessionId)) return;
    if (frame.seq <= session.lastSentSeq) return;
    session.lastActivityAtMs = Date.now();

    // Strict single-slot backlog cap: overwrite any unforwarded older frame.
    if (session.pendingFrame) {
      this.droppedFrames += 1;
    }
    session.pendingFrame = frame;
    this.flushPendingFrames();
  }

          flushPendingFrames()       {
    if (this.helperWriteBlocked || !this.helper?.stdin || this.helper.stdin.destroyed) {
      return;
    }

    for (const session of this.sessions.values()) {
      const frame = session.pendingFrame;
      if (!frame) continue;
      session.pendingFrame = null;
      session.lastSentSeq = frame.seq;
      this.framesForwarded += 1;

      const ok = this.writeToHelper({
        cmd: 'frame',
        sessionId: session.sessionId,
        seq: frame.seq,
        mimeType: frame.mimeType,
        capturedAtMs: frame.capturedAtMs,
        bytesB64: frame.bytes.toString('base64'),
      });
      if (!ok) {
        this.helperWriteBlocked = true;
        break;
      }
    }
  }

          writeToHelper(payload                         )          {
    const stdin = this.helper?.stdin;
    if (!stdin || stdin.destroyed || !stdin.writable) return false;
    try {
      return stdin.write(`${JSON.stringify(payload)}\n`);
    } catch {
      return false;
    }
  }

          async ensureHelper()                {
    if (this.helper && !this.helper.killed && this.helperReadyPromise) {
      return await this.helperReadyPromise;
    }

    const env = buildSanitizedHelperEnv();
    const proc = this.spawnOverride
      ? this.spawnOverride(env)
      : spawn(this.pythonBin, ['-c', AIORTC_HELPER_SCRIPT], {
          env,
          stdio: ['pipe', 'pipe', 'pipe'],
        });

    this.helper = proc;
    this.helperStdoutBuf = '';
    this.helperWriteBlocked = false;

    this.helperReadyPromise = new Promise      ((resolveReady, rejectReady) => {
      let settled = false;
      const readyTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        this.stopHelper();
        rejectReady(new Error('Timed out starting local WebRTC helper process.'));
      }, this.handshakeTimeoutMs);
      readyTimer.unref?.();

      const markReady = () => {
        if (settled) return;
        settled = true;
        clearTimeout(readyTimer);
        resolveReady();
      };

      const markFailed = (reason        ) => {
        if (!settled) {
          settled = true;
          clearTimeout(readyTimer);
          rejectReady(new Error(reason));
        }
        this.handleHelperExit(reason);
      };

      proc.stdin?.on('drain', () => {
        this.helperWriteBlocked = false;
        this.flushPendingFrames();
      });

      proc.stdout?.on('data', (chunk        ) => {
        this.helperStdoutBuf += chunk.toString('utf8');
        let idx = this.helperStdoutBuf.indexOf('\n');
        while (idx >= 0) {
          const line = this.helperStdoutBuf.slice(0, idx).trim();
          this.helperStdoutBuf = this.helperStdoutBuf.slice(idx + 1);
          if (line) {
            this.handleHelperMessage(line, markReady);
          }
          idx = this.helperStdoutBuf.indexOf('\n');
        }
      });

      proc.on('error', (err) => markFailed(`Local WebRTC helper error: ${err.message}`));
      proc.on('exit', (code, signal) =>
        markFailed(`Local WebRTC helper exited (code=${code ?? 'null'}, signal=${signal ?? 'null'})`),
      );
    });

    return await this.helperReadyPromise;
  }

          handleHelperMessage(line        , onReady            )       {
    let msg                         ;
    try {
      msg = JSON.parse(line)                           ;
    } catch {
      return;
    }

    const event = msg.event;
    const sid = typeof msg.sessionId === 'string' ? msg.sessionId : '';

    if (event === 'ready') {
      onReady();
      return;
    }

    if (event === 'answer' && sid && typeof msg.sdp === 'string') {
      const waiter = this.pendingOffers.get(sid);
      if (waiter) {
        this.pendingOffers.delete(sid);
        clearTimeout(waiter.timer);
        waiter.resolve({ sdp: msg.sdp, type: 'answer' });
      }
      return;
    }

    if (event === 'error' && sid) {
      const waiter = this.pendingOffers.get(sid);
      if (waiter) {
        this.pendingOffers.delete(sid);
        clearTimeout(waiter.timer);
        waiter.reject(new Error(typeof msg.error === 'string' ? msg.error : 'WebRTC helper error'));
      }
      return;
    }

    if (event === 'peer_state' && sid && typeof msg.state === 'string') {
      const session = this.sessions.get(sid);
      if (!session) return;
      session.lastActivityAtMs = Date.now();
      if (msg.state === 'connected') {
        session.state = 'connected';
        if (session.disconnectTimer) {
          clearTimeout(session.disconnectTimer);
          session.disconnectTimer = null;
        }
      } else if (msg.state === 'disconnected') {
        session.state = 'disconnected';
        if (!session.disconnectTimer) {
          session.disconnectTimer = setTimeout(() => {
            session.disconnectTimer = null;
            this.closeSession(sid, 'WebRTC peer disconnected');
          }, 5000);
          session.disconnectTimer.unref?.();
        }
      } else if (msg.state === 'failed' || msg.state === 'closed') {
        this.closeSession(sid, `WebRTC peer ${msg.state}`);
      }
    }
  }

          sendOfferToHelper(
    sessionId        ,
    sdp        ,
    type         ,
  )                                           {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingOffers.delete(sessionId);
        reject(new Error('WebRTC SDP handshake timed out.'));
      }, this.handshakeTimeoutMs);
      timer.unref?.();

      this.pendingOffers.set(sessionId, { resolve, reject, timer });
      const written = this.writeToHelper({ cmd: 'offer', sessionId, sdp, type });
      if (!written && (!this.helper?.stdin || this.helper.stdin.destroyed)) {
        clearTimeout(timer);
        this.pendingOffers.delete(sessionId);
        reject(new Error('Local WebRTC helper stdin is not writable.'));
      }
    });
  }

          handleHelperExit(reason        )       {
    this.helper = null;
    this.helperReadyPromise = null;
    this.helperWriteBlocked = false;
    for (const [sid, waiter] of Array.from(this.pendingOffers.entries())) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error(reason));
      this.pendingOffers.delete(sid);
    }
    for (const sid of Array.from(this.sessions.keys())) {
      this.closeSession(sid, reason);
    }
  }

          stopHelper()       {
    const proc = this.helper;
    this.helper = null;
    this.helperReadyPromise = null;
    this.helperWriteBlocked = false;
    if (!proc) return;
    try {
      if (proc.stdin && !proc.stdin.destroyed && proc.stdin.writable) {
        proc.stdin.write(`${JSON.stringify({ cmd: 'shutdown' })}\n`);
        proc.stdin.end();
      }
    } catch {
      // Ignore write error during shutdown
    }
    try {
      proc.kill('SIGTERM');
    } catch {
      // Process may have already exited
    }
  }
}
