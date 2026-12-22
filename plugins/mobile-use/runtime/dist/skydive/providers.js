import { probeAiortcAvailability, WEBRTC_INSTALL_COMMAND } from '../hub/webrtc.js';
import { encodePng } from '../utils/png.js';
import {
  buildSkyDiveFastLinePrompt,
  buildSkyDiveSystemPrompt,
  parseSkyDiveCommands,
  StreamLineCommandParser,
} from './command-parser.js';
import {
  extractFastStreamUsage,
  resolveOpenAiCompatibleEndpoint,
  runFastStreamTurn,
  shouldAttachFastStreamImage,
                                
                               
                            
                       
                      
                       
} from './fast-stream-client.js';
import {
  isOpenRouterChatModel,
  resolveSkyDiveTransportMode,
                     
                     
} from './types.js';

export {
  buildSkyDiveFastLinePrompt,
  buildSkyDiveSystemPrompt,
  extractFastStreamUsage,
  parseSkyDiveCommands,
  resolveOpenAiCompatibleEndpoint,
  runFastStreamTurn,
  shouldAttachFastStreamImage,
  StreamLineCommandParser,
                                
                               
                            
                       
                      
                       
};

/**
 * OpenAI-compatible Vision HTTP client (works with DeepSeek V4.1 Flash, Gemini OpenAI-compat,
 * OpenRouter, vLLM, or any OpenAI-compatible multimodal endpoint).
 */
export async function runOpenAiCompatibleTurn(
  config               ,
  input                ,
  signal              ,
  fetchImpl               = fetch,
)                           {
  if (!config.apiKey) {
    throw new Error('Missing API key for SkyDive OpenAI-compatible provider.');
  }
  const router = config.provider === 'openrouter';
  if (router && !isOpenRouterChatModel(config.model)) throw new Error('Choose a vision chat model (provider/model). Realtime and batch models cannot use chat completions.');
  const endpoint = resolveOpenAiCompatibleEndpoint(config);
  const dataUrl = `data:${input.frame.mimeType};base64,${input.frame.bytes.toString('base64')}`;

  const telemetryLines = [
    `Goal: ${input.goal}`,
    `Frame #${input.frame.seq} | diff=${Math.round(input.frame.diffRatio * 100)}% | frameAgeMs=${input.frameAgeMs} | lastModelRttMs=${input.lastRttMs ?? 'n/a'}`,
    `Max actions this turn: ${input.maxActionsPerBatch}`,
  ];
  if (input.recentExecSummary.length > 0) {
    telemetryLines.push(`Recent executed actions:\n${input.recentExecSummary.slice(-5).join('\n')}`);
  }
  if (input.steeringNotes.length > 0) {
    telemetryLines.push(`Live user steering:\n${input.steeringNotes.join('\n')}`);
  }

  const endpointHost = new URL(endpoint).hostname;
  const isOpenAiDirectReasoning =
    endpointHost === 'api.openai.com' &&
    /^(?:gpt-(?:5|6)|o[134](?:$|-))/i.test(config.model);

  const t0 = Date.now();
  const sendTurnReq = (includeReasoningNone         ) =>
    fetchImpl(endpoint, {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model: config.model,
        ...(endpointHost === 'api.deepseek.com' && config.model === 'deepseek-flash'
          ? { thinking: { type: 'disabled' } } : {}),
        ...(router && config.model === 'openai/gpt-6.1-terra'
          ? { response_format: { type: 'json_object' }, reasoning: { effort: 'low' }, max_tokens: 1024 }
          : isOpenAiDirectReasoning
            ? includeReasoningNone
              ? { reasoning_effort: 'none', temperature: 0.1, max_completion_tokens: 360 }
              : { max_completion_tokens: 768 }
            : { temperature: 0.1, max_tokens: 360 }),
        messages: [
          { role: 'system', content: buildSkyDiveSystemPrompt(config.systemPrompt) },
          {
            role: 'user',
            content: [
              { type: 'text', text: telemetryLines.join('\n') },
              { type: 'image_url', image_url: { url: dataUrl, detail: 'low' } },
            ],
          },
        ],
      }),
    });

  let res = await sendTurnReq(true);
  if (res.status === 400 && isOpenAiDirectReasoning) {
    try { await res.text(); } catch { /* ignore */ }
    res = await sendTurnReq(false);
  }

  const rttMs = Date.now() - t0;
  if (!res.ok) {
    if (router) {
      const hint                         = {
        401: 'Check the OpenRouter API key.', 402: 'Insufficient OpenRouter credits.',
        404: 'Check the model ID and image support.', 429: 'Rate limit reached. Try again later.',
      };
      throw new Error('OpenRouter HTTP ' + res.status + ' ' + (hint[res.status] ?? 'Check model access and image support.'));
    }
    throw new Error('SkyDive model HTTP ' + res.status);
  }

  const payload = (await res.json())     
                    
                                                                                                                   
   ;
  if (router && (payload.error || payload.choices?.[0]?.error || !payload.choices?.[0]?.message?.content)) {
    throw new Error('OpenRouter returned no usable response. Check model access and image support.');
  }
  const content = payload.choices?.[0]?.message?.content;
  const rawText = typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((p) => p.text ?? '').join('\n')
      : '';

  const { thought, commands } = parseSkyDiveCommands(rawText, input.maxActionsPerBatch);
  return { thought, commands, rttMs };
}

                                      
                      
                                                                                                                               
                                                
                                
                                                  
 

export function buildGeminiLiveSetupMessage(config               )                          {
  const point = { type: 'OBJECT', properties: { x: { type: 'NUMBER' }, y: { type: 'NUMBER' } }, required: ['x', 'y'] };
  const modelName = config.model.startsWith('models/') ? config.model : `models/${config.model}`;
  return {
    setup: {
      model: modelName,
      generationConfig: {
        responseModalities: ['AUDIO'],
      },
      systemInstruction: {
        parts: [{ text: buildSkyDiveSystemPrompt(config.systemPrompt, true) }],
      },
      tools: [
        {
          functionDeclarations: [
            {
              name: 'mobile_act',
              description: 'Execute 1 to 3 real-time mobile UI actions (tap, swipe, type, key, wait, done) using normalized [0..1] coordinates.',
              parameters: {
                type: 'OBJECT',
                properties: {
                  thought: { type: 'STRING' },
                  actions: {
                    type: 'ARRAY',
                    items: {
                      type: 'OBJECT',
                      properties: {
                        type: { type: 'STRING' },
                        x: { type: 'NUMBER' },
                        y: { type: 'NUMBER' },
                        from: point,
                        to: point,
                        durationMs: { type: 'NUMBER' },
                        text: { type: 'STRING' },
                        submit: { type: 'BOOLEAN' },
                        key: { type: 'STRING' },
                        ms: { type: 'NUMBER' },
                        reason: { type: 'STRING' },
                        label: { type: 'STRING' },
                      },
                    },
                  },
                },
                required: ['actions'],
              },
            },
          ],
        },
      ],
    },
  };
}

/**
 * Gemini Live WebSocket session (BidiGenerateContent).
 * Streams continuous JPEG video frames via realtimeInput.video while asynchronously
 * receiving toolCall / text responses mid-stream.
 */
export class GeminiLiveSession {
                   config               ;
                   callbacks                     ;
          ws                   = null;
          closed = false;
          ready = false;
          lastInputSentAt = Date.now();

  constructor(config               , callbacks                     ) {
    this.config = config;
    this.callbacks = callbacks;
  }

  async connect(initialGoal        )                {
    if (!this.config.apiKey) {
      this.callbacks.onError(new Error('Missing Gemini API key for Gemini Live WebSocket session.'));
      return;
    }
    let ws           ;
    try {
      const moduleName = 'ws';
      const { WebSocket: Client } = await import(moduleName);
      if (this.closed) return;
      ws = new Client('wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent', {
        headers: { 'x-goog-api-key': this.config.apiKey },
        followRedirects: false,
      });
    } catch {
      this.callbacks.onError(new Error('Gemini Live requires the ws package. Run npm install in the runtime folder.'));
      return;
    }
    this.ws = ws;

    ws.addEventListener('open', () => {
      this.sendJson(buildGeminiLiveSetupMessage(this.config));
    });

    ws.addEventListener('message', (event) => {
      void this.handleMessage(event.data, initialGoal);
    });

    ws.addEventListener('error', () => {
      this.callbacks.onError(new Error('Gemini Live WebSocket connection error.'));
    });

    ws.addEventListener('close', (ev) => {
      this.ready = false;
      this.callbacks.onClose(ev.code, 'closed');
    });
  }

  sendFrame(frame               )          {
    if (!this.ws || !this.ready || this.ws.readyState !== 1) return false;
    this.lastInputSentAt = Date.now();
    this.sendJson({
      realtimeInput: {
        video: {
          mimeType: frame.mimeType,
          data: frame.bytes.toString('base64'),
        },
      },
    });
    return true;
  }

  sendText(text        )          {
    if (!this.ws || !this.ready || this.ws.readyState !== 1) return false;
    this.lastInputSentAt = Date.now();
    this.sendJson({
      realtimeInput: { text },
    });
    return true;
  }

  close()       {
    this.closed = true;
    this.ready = false;
    try {
      this.ws?.close();
    } catch {
      // Ignore close error
    }
    this.ws = null;
  }

          sendJson(payload         )       {
    if (this.ws && this.ws.readyState === 1) {
      this.ws.send(JSON.stringify(payload));
    }
  }

          async handleMessage(rawData         , initialGoal        )                {
    let text = '';
    if (typeof rawData === 'string') {
      text = rawData;
    } else if (rawData instanceof Blob) {
      text = await rawData.text();
    } else if (rawData instanceof ArrayBuffer) {
      text = Buffer.from(rawData).toString('utf8');
    }
    if (!text) return;

    let msg                         ;
    try {
      msg = JSON.parse(text)                           ;
    } catch {
      return;
    }

    if (msg.setupComplete !== undefined && !this.ready) {
      this.ready = true;
      this.callbacks.onReady();
      if (initialGoal) this.sendText(`Goal: ${initialGoal}\nWatch incoming live video frames and call mobile_act as soon as you see the target UI.`);
      return;
    }

    const rttMs = Math.max(1, Date.now() - this.lastInputSentAt);

    if (msg.toolCall && typeof msg.toolCall === 'object') {
      const tc = msg.toolCall                                                                                             ;
      const calls = tc.functionCalls ?? [];
      const responses                                                                         = [];
      for (const call of calls) {
        const id = call.id ?? `call-${Date.now()}`;
        const name = call.name ?? 'mobile_act';
        const result = await this.callbacks.onToolCall(id, name, call.args ?? {}, rttMs);
        responses.push({ id, name, response: result });
      }
      if (responses.length > 0) {
        this.sendJson({ toolResponse: { functionResponses: responses } });
      }
    }

    if (msg.serverContent && typeof msg.serverContent === 'object') {
      const sc = msg.serverContent                                                        ;
      const joined = (sc.modelTurn?.parts ?? [])
        .map((p) => p.text ?? '')
        .filter(Boolean)
        .join('\n')
        .trim();
      if (joined) {
        this.callbacks.onText(joined, rttMs);
      }
    }
  }
}

// Probe only the selected endpoint. No driver, session goal or device frame is used.
export async function probeSkyDiveModel(config               , fetchImpl = fetch) {
  const started = Date.now();
  const transportMode = resolveSkyDiveTransportMode(config);
  if (transportMode === 'live-webrtc') {
    if (!config.apiKey?.trim()) {
      const label = /^gpt-live(?:$|-)/i.test(config.model.trim().replace(/^openai\//i, ''))
        ? 'OpenAI'
        : 'Gemini';
      throw new Error(`Missing ${label} API key for ${config.model}.`);
    }
    const avail = await probeAiortcAvailability();
    if (!avail.available) {
      throw new Error(
        `${avail.reason ?? 'Python aiortc helper unavailable.'} Install manually with: ${WEBRTC_INSTALL_COMMAND}`,
      );
    }
    return { check: 'duplex_webrtc_ready', elapsedMs: Date.now() - started };
  }
  if (transportMode === 'live-ws') {
    await new Promise      ((resolve, reject) => {
      const timer = setTimeout(() => finish(new Error('Live setup timed out.')), 15000);
      const session = new GeminiLiveSession({ ...config, systemPrompt: undefined }, {
        onReady: () => finish(),
        onError: () => finish(new Error('Live setup failed. Check model and key.')),
        onClose: code => finish(new Error('Live setup closed (' + code + ').')),
        onText: () => {},
        onToolCall: async () => ({ ok: false }),
      });
      function finish(error        ) {
        clearTimeout(timer);
        session.close();
        if (error) reject(error);
        else resolve();
      }
      try { session.connect(''); }
      catch { finish(new Error('Cannot open Live connection.')); }
    });
    return { check: 'live_setup', elapsedMs: Date.now() - started };
  }

  const size = 128;
  const data = new Uint8Array(size * size * 4);
  const right = Math.random() < 0.5;
  for (let i = 0; i < size * size; i++) {
    const red = (i % size >= size / 2) === right;
    data[i * 4 + (red ? 0 : 2)] = 255;
    data[i * 4 + 3] = 255;
  }
  const result = await runOpenAiCompatibleTurn({ ...config, systemPrompt: undefined }, {
    goal: 'Tap the center of the red half of the image.',
    frame: {
      seq: 1, mimeType: 'image/png', bytes: encodePng({ width: size, height: size, data }),
      capturedAtMs: Date.now(), monotonicUs: process.hrtime.bigint() / 1000n, diffRatio: 1,
    },
    frameAgeMs: 0, lastRttMs: null, recentExecSummary: [], steeringNotes: [], maxActionsPerBatch: 1,
  }, AbortSignal.timeout(20000), fetchImpl);
  const action = result.commands[0];
  if (
    action?.type !== 'tap' ||
    typeof action.x !== 'number' ||
    typeof action.y !== 'number' ||
    Math.abs(action.x - (right ? .75 : .25)) > .2 ||
    Math.abs(action.y - .5) > .25
  ) {
    throw new Error('No valid tap on the synthetic image. Check vision and action output.');
  }
  return { check: 'image_action', elapsedMs: Date.now() - started };
}
