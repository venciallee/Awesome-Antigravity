                                                                               

                                 
               
                       
                     
                           
                              
                          
                             
 

                                  
                  
                             
                
 

export function buildSkyDiveSystemPrompt(extra         )         {
  const base = [
    'You are SkyDive Mobile, a full-duplex real-time mobile UI agent.',
    'You continuously observe live frames from an iOS Simulator or Android Emulator while executing actions asynchronously.',
    'Coordinates are normalized in [0.0, 1.0] where (0,0) is top-left and (1,1) is bottom-right.',
    'Act decisively when the target element is visible. Never repeat an action that already took effect in the current frame.',
    'If the UI is still mid-transition or loading, emit a short wait or wait for the next frame instead of double-tapping.',
    'Always return a single JSON object with keys:',
    '  "thought": concise 1-sentence observation,',
    '  "actions": array of 1..3 commands, each one of:',
    '    {"type":"tap","x":0.5,"y":0.5,"label":"..."}',
    '    {"type":"swipe","from":{"x":0.5,"y":0.75},"to":{"x":0.5,"y":0.25},"durationMs":180,"label":"..."}',
    '    {"type":"type","text":"...","submit":false,"label":"..."}',
    '    {"type":"key","key":"home|back|enter|escape","label":"..."}',
    '    {"type":"wait","ms":250,"label":"..."}',
    '    {"type":"done","reason":"goal completed"}',
    'Output valid JSON only with no markdown code fences.',
  ];
  if (extra?.trim()) {
    base.push(`Additional user instructions: ${extra.trim()}`);
  }
  return base.join('\n');
}

export function parseSkyDiveCommands(rawText        , maxActions = 3)   
                  
                             
  {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  let parsed                                 = null;
  try {
    parsed = JSON.parse(cleaned)                           ;
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        parsed = JSON.parse(cleaned.slice(start, end + 1))                           ;
      } catch {
        parsed = null;
      }
    }
  }

  if (!parsed || typeof parsed !== 'object') {
    return {
      thought: cleaned.slice(0, 160) || 'No structured action returned.',
      commands: [],
    };
  }

  const thought = typeof parsed.thought === 'string' ? parsed.thought.trim() : '';
  const rawActions = Array.isArray(parsed.actions)
    ? parsed.actions
    : Array.isArray(parsed.commands)
      ? parsed.commands
      : [];

  const clamp = (n         , fallback = 0.5)         => {
    const v = Number(n);
    if (!Number.isFinite(v)) return fallback;
    return Math.max(0, Math.min(1, v));
  };

  const commands                   = [];
  for (const item of rawActions.slice(0, Math.max(1, maxActions))) {
    if (!item || typeof item !== 'object') continue;
    const rec = item                           ;
    const type = String(rec.type ?? '').toLowerCase();
    const label = typeof rec.label === 'string' ? rec.label : undefined;

    if (type === 'tap') {
      commands.push({ type: 'tap', x: clamp(rec.x), y: clamp(rec.y), label });
    } else if (type === 'swipe') {
      const from = (rec.from ?? {})                           ;
      const to = (rec.to ?? {})                           ;
      commands.push({
        type: 'swipe',
        from: { x: clamp(from.x, 0.5), y: clamp(from.y, 0.75) },
        to: { x: clamp(to.x, 0.5), y: clamp(to.y, 0.25) },
        durationMs: typeof rec.durationMs === 'number' ? Math.max(60, Math.min(800, rec.durationMs)) : 180,
        label,
      });
    } else if (type === 'type' && typeof rec.text === 'string') {
      commands.push({ type: 'type', text: rec.text, submit: Boolean(rec.submit), label });
    } else if (type === 'key' && typeof rec.key === 'string') {
      const allowed = new Set(['home', 'back', 'lock', 'escape', 'enter', 'volume_up', 'volume_down']);
      const k = rec.key.toLowerCase();
      if (allowed.has(k)) {
        commands.push({ type: 'key', key: k                                                                         , label });
      }
    } else if (type === 'wait') {
      commands.push({
        type: 'wait',
        ms: typeof rec.ms === 'number' ? Math.max(50, Math.min(2000, rec.ms)) : 250,
        label,
      });
    } else if (type === 'done') {
      commands.push({
        type: 'done',
        reason: typeof rec.reason === 'string' ? rec.reason : thought || 'Goal completed',
      });
    }
  }

  if (parsed.done === true && !commands.some((c) => c.type === 'done')) {
    commands.push({ type: 'done', reason: thought || 'Goal completed' });
  }

  return { thought, commands };
}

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
  const base = (config.baseUrl || ['https:', '', 'api.deepseek.com', 'v1'].join('/')).replace(/\/+$/, '');
  const endpoint = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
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

  const t0 = Date.now();
  const res = await fetchImpl(endpoint, {
    method: 'POST',
    signal,
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${config.apiKey}`,
    },
    body: JSON.stringify({
      model: config.model,
      temperature: 0.1,
      max_tokens: 360,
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

  const rttMs = Date.now() - t0;
  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    throw new Error(`SkyDive model HTTP ${res.status}: ${errBody.slice(0, 220)}`);
  }

  const payload = (await res.json())     
                                                                                                  
   ;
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
  const modelName = config.model.startsWith('models/') ? config.model : `models/${config.model}`;
  return {
    setup: {
      model: modelName,
      generationConfig: {
        responseModalities: ['TEXT'],
      },
      systemInstruction: {
        parts: [{ text: buildSkyDiveSystemPrompt(config.systemPrompt) }],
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
                        from: { type: 'OBJECT' },
                        to: { type: 'OBJECT' },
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
 * Native Full-Duplex Gemini Live WebSocket session (BidiGenerateContent).
 * Streams continuous JPEG video frames via realtimeInput.video while asynchronously
 * receiving toolCall / text responses mid-stream.
 */
export class GeminiLiveSession {
                   config               ;
                   callbacks                     ;
          ws                   = null;
          ready = false;
          lastInputSentAt = Date.now();

  constructor(config               , callbacks                     ) {
    this.config = config;
    this.callbacks = callbacks;
  }

  connect(initialGoal        )       {
    if (!this.config.apiKey) {
      this.callbacks.onError(new Error('Missing Gemini API key for Gemini Live WebSocket session.'));
      return;
    }
    const base = (this.config.baseUrl || ['wss:', '', 'generativelanguage.googleapis.com'].join('/')).replace(/\/+$/, '');
    const wsUrl = base.includes('BidiGenerateContent')
      ? `${base}${base.includes('?') ? '&' : '?'}key=${encodeURIComponent(this.config.apiKey)}`
      : `${base}/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(this.config.apiKey)}`;

    const ws = new WebSocket(wsUrl);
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
      this.callbacks.onClose(ev.code, ev.reason || 'closed');
    });
  }

  sendFrame(frame               )          {
    if (!this.ws || !this.ready || this.ws.readyState !== WebSocket.OPEN) return false;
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
    if (!this.ws || !this.ready || this.ws.readyState !== WebSocket.OPEN) return false;
    this.lastInputSentAt = Date.now();
    this.sendJson({
      realtimeInput: { text },
    });
    return true;
  }

  close()       {
    this.ready = false;
    try {
      this.ws?.close();
    } catch {
      // Ignore close error
    }
    this.ws = null;
  }

          sendJson(payload         )       {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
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
      this.sendText(`Goal: ${initialGoal}\nWatch incoming live video frames and call mobile_act as soon as you see the target UI.`);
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
