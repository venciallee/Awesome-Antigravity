import { prepareFastStreamImage,                                    } from './image-prep.js';
import { buildSkyDiveFastLinePrompt, StreamLineCommandParser } from './command-parser.js';
import { defaultFastStreamFetch } from './http-transport.js';
import {
  GOOGLE_OPENAI_BASE_URL,
  isOpenRouterChatModel,
  OPENROUTER_BASE_URL,
  resolveSkyDiveTransportMode,
                     
                      
                     
} from './types.js';

                                           
                             
                  
 

                                 
               
                       
                     
                           
                              
                          
                             
                                                                                  
                         
                                                                                      
                   
                                                                                                          
                       
                                                                                       
                       
                                                                        
                         
                                                                                             
                                           
                                                                            
                       
                                                                                                  
                               
                                                                                    
                                                   
 

                                  
                        
                        
 

                                  
                  
                             
                
 

                                          
                                          
                                        
                                                                                  
                                                                                                          
                                        
 

                                                               
                        
                               
                      
                            
                          
 

export function resolveOpenAiCompatibleEndpoint(config               )         {
  if (config.provider === 'openrouter') {
    return `${OPENROUTER_BASE_URL}/chat/completions`;
  }
  if (config.provider === 'gemini-live' && resolveSkyDiveTransportMode(config) === 'fast-stream') {
    return `${GOOGLE_OPENAI_BASE_URL}/chat/completions`;
  }
  const base = (config.baseUrl || ['https:', '', 'api.deepseek.com', 'v1'].join('/')).replace(/\/+$/, '');
  return base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
}

const PIXEL_VISION_CUE_RE =
  /\b(color|colour|red|blue|green|yellow|purple|orange|icon|image|photo|picture|chart|graph|map|canvas|game|pixel|avatar|logo|dark mode|light mode)\b/i;

export function shouldAttachFastStreamImage(input                )          {
  if (input.forceImage) return true;
  const effectiveNodeCount = input.axNodeCount ?? (input.uiTreeLines ?? []).length;
  if (effectiveNodeCount < 3) return true;
  if (PIXEL_VISION_CUE_RE.test(input.goal)) return true;
  return false;
}

/** The exact user text of an append-only turn. History must store the same text to keep the cached prefix. */
export function buildAppendOnlyUserTurn(input                )         {
  const parts           = [];
  if (input.axBlock?.trim()) {
    parts.push(input.axBlock.trim());
  } else if (input.uiTreeLines && input.uiTreeLines.length > 0) {
    parts.push(`Visible UI elements:\n${input.uiTreeLines.slice(0, 40).join('\n')}`);
  } else {
    parts.push(`Frame #${input.frame.seq}`);
  }
  if (input.lastErrorNote?.trim()) {
    parts.push(`Previous action error: ${input.lastErrorNote.trim()}`);
  }
  if (input.steeringNotes.length > 0) {
    parts.push(`Live user steering:\n${input.steeringNotes.join('\n')}`);
  }
  return parts.join('\n');
}

function buildTelemetryPrompt(input                , compact = false)         {
  const telemetryLines = compact
    ? [
        `Goal: ${input.goal}`,
        `Frame #${input.frame.seq} | maxActions=${input.maxActionsPerBatch}`,
      ]
    : [
        `Goal: ${input.goal}`,
        `Frame #${input.frame.seq} | diff=${Math.round(input.frame.diffRatio * 100)}% | frameAgeMs=${input.frameAgeMs} | lastModelRttMs=${input.lastRttMs ?? 'n/a'}`,
        `Max actions this turn: ${input.maxActionsPerBatch}`,
      ];
  if (input.uiTreeLines && input.uiTreeLines.length > 0) {
    telemetryLines.push(`Visible UI elements:\n${input.uiTreeLines.slice(0, 40).join('\n')}`);
  }
  if (input.recentExecSummary.length > 0) {
    telemetryLines.push(`Completed actions so far (${input.recentExecSummary.length}):\n${input.recentExecSummary.slice(-6).map((s, i) => `${i + 1}. ${s}`).join('\n')}`);
  }
  if (input.steeringNotes.length > 0) {
    telemetryLines.push(`Live user steering:\n${input.steeringNotes.join('\n')}`);
  }
  return telemetryLines.join('\n');
}

export function extractFastStreamUsage(payload         )                         {
  if (!payload || typeof payload !== 'object') return null;
  const usage = (payload                                       ).usage;
  if (!usage || typeof usage !== 'object') return null;
  const promptTokens = typeof usage.prompt_tokens === 'number' && Number.isFinite(usage.prompt_tokens)
    ? usage.prompt_tokens
    : undefined;
  const details = usage.prompt_tokens_details                                       ;
  const rawCached =
    details?.cached_tokens ??
    usage.cached_tokens ??
    usage.prompt_cache_hit_tokens;
  const cachedTokens = typeof rawCached === 'number' && Number.isFinite(rawCached)
    ? rawCached
    : undefined;
  if (promptTokens === undefined && cachedTokens === undefined) return null;
  return {
    ...(promptTokens !== undefined ? { promptTokens } : {}),
    ...(cachedTokens !== undefined ? { cachedTokens } : {}),
  };
}

function extractDeltaText(payload         )         {
  if (!payload || typeof payload !== 'object') return '';
  const rec = payload     
                     
                                                                             
                                                                               
       
   ;
  const choice = rec.choices?.[0];
  const content = choice?.delta?.content ?? choice?.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((p) => p.text ?? '').join('');
  return '';
}

function hasFinishReason(payload                         )          {
  return Boolean((payload.choices                                                  )?.[0]?.finish_reason);
}

/**
 * Fast-Stream HTTP SSE client: sends stream: true to any OpenAI-compatible vision endpoint
 * (including Google's OpenAI-compatible endpoint for gemini-*-flash* models), parses line-by-line
 * commands incrementally via StreamLineCommandParser, and invokes onCommand immediately on each
 * completed line. Gracefully falls back to non-streaming JSON or JSON-object payloads.
 */
export async function runFastStreamTurn(
  config               ,
  input                ,
  callbacks                          ,
  signal              ,
  fetchImpl               = defaultFastStreamFetch,
)                                {
  if (!config.apiKey) {
    throw new Error('Missing API key for SkyDive Fast-Stream provider.');
  }
  const router = config.provider === 'openrouter';
  if (router && !isOpenRouterChatModel(config.model)) {
    throw new Error('Choose a vision chat model (provider/model). Realtime and batch models cannot use chat completions.');
  }
  const endpoint = resolveOpenAiCompatibleEndpoint(config);
  const endpointHost = new URL(endpoint).hostname;
  const attachImage = shouldAttachFastStreamImage(input);
  const useAppendOnly = Boolean(input.appendOnly || input.axBlock);
  const userText = useAppendOnly ? buildAppendOnlyUserTurn(input) : buildTelemetryPrompt(input, true);
  let userContent          = userText;
  if (attachImage) {
    const prepared = await prepareFastStreamImage(input.frame, input.imagePrepOptions);
    userContent = [
      { type: 'text', text: userText },
      {
        type: 'image_url',
        image_url: {
          url: `data:${prepared.mimeType};base64,${prepared.bytes.toString('base64')}`,
          detail: 'low',
        },
      },
    ];
  }

  const historyMessages = (useAppendOnly ? (input.turnHistory ?? []) : (input.turnHistory ?? []).slice(-12)).map((m) => ({
    role: m.role,
    content: m.content,
  }));

  const systemPrompt = useAppendOnly
    ? buildSkyDiveFastLinePrompt(config.systemPrompt, {
        goal: input.goal,
        maxActionsPerBatch: input.maxActionsPerBatch,
      })
    : buildSkyDiveFastLinePrompt(config.systemPrompt);

  const isGoogleFlash =
    endpointHost === 'generativelanguage.googleapis.com' &&
    /flash/i.test(config.model);
  const isOpenAiDirectReasoning =
    endpointHost === 'api.openai.com' &&
    /^(?:gpt-(?:5|6)|o[134](?:$|-))/i.test(config.model);

  const buildRequestBody = (includeReasoningEffort         , includeStreamOptions         ) =>
    JSON.stringify({
      model: config.model,
      stream: true,
      ...(includeStreamOptions ? { stream_options: { include_usage: true } } : {}),
      ...(endpointHost === 'api.deepseek.com' && config.model === 'deepseek-flash'
        ? { thinking: { type: 'disabled' } }
        : {}),
      ...(isGoogleFlash && includeReasoningEffort ? { reasoning_effort: 'minimal' } : {}),
      ...(router && config.model === 'openai/gpt-6.1-terra'
        ? { reasoning: { effort: 'low' }, max_tokens: 1024 }
        : isOpenAiDirectReasoning
          ? includeReasoningEffort
            ? { reasoning_effort: 'none', temperature: 0.1, max_completion_tokens: 128 }
            : { max_completion_tokens: 512 }
          : { temperature: 0.1, max_tokens: 128 }),
      messages: [
        { role: 'system', content: systemPrompt },
        ...historyMessages,
        { role: 'user', content: userContent },
      ],
    });

  const t0 = Date.now();
  const sendFastReq = (includeReasoningEffort         , includeStreamOptions         ) =>
    fetchImpl(endpoint, {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: {
        'content-type': 'application/json',
        accept: 'text/event-stream, application/json',
        authorization: `Bearer ${config.apiKey}`,
      },
      body: buildRequestBody(includeReasoningEffort, includeStreamOptions),
    });

  const useOptionalParams = !input.omitOptionalParams;
  let res = await sendFastReq(useOptionalParams, useOptionalParams);
  if (res.status === 400 && useOptionalParams) {
    // Fallback cleanly if an endpoint rejects stream_options, minimal/none reasoning_effort, or temperature
    try { await res.text(); } catch { /* ignore */ }
    res = await sendFastReq(false, false);
    if (res.ok) callbacks?.onOptionalParamsRejected?.();
  }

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

  const parser = new StreamLineCommandParser({ maxActions: input.maxActionsPerBatch });
  let ttftMs                = null;
  let firstActionMs                = null;
  let emittedCount = 0;
  let parsedUsage                             ;

  const emitCommands = (cmds                  ) => {
    for (const cmd of cmds) {
      const elapsedMs = Math.max(0, Date.now() - t0);
      if (firstActionMs === null) {
        firstActionMs = elapsedMs;
      }
      callbacks?.onCommand?.(cmd, emittedCount, elapsedMs);
      emittedCount += 1;
    }
  };

  const flushParser = () => {
    const flushed = parser.flush();
    if (flushed.thought) callbacks?.onThought?.(flushed.thought);
    emitCommands(flushed.commands);
    return flushed;
  };

  const contentType = (res.headers?.get?.('content-type') ?? '').toLowerCase();
  const isSse = contentType.includes('text/event-stream') && Boolean(res.body);

  if (!isSse) {
    const payload = (await res.json())     
                      
                                      
                                                                                                                     
     ;
    if (router && (payload.error || payload.choices?.[0]?.error || !payload.choices?.[0]?.message?.content)) {
      throw new Error('OpenRouter returned no usable response. Check model access and image support.');
    }
    const usage = extractFastStreamUsage(payload);
    if (usage) parsedUsage = usage;
    const rawText = extractDeltaText(payload);
    if (rawText) {
      ttftMs = Math.max(0, Date.now() - t0);
      callbacks?.onFirstToken?.(ttftMs);
      const fed = parser.feed(rawText);
      if (fed.thought) callbacks?.onThought?.(fed.thought);
      emitCommands(fed.commands);
    }
    const flushed = flushParser();
    const streamEndMs = Math.max(0, Date.now() - t0);
    return {
      thought: flushed.thought,
      commands: flushed.allCommands,
      rttMs: streamEndMs,
      ttftMs,
      firstActionMs,
      streamEndMs,
      usedJsonFallback: flushed.usedJsonFallback,
      ...(parsedUsage ? { usage: parsedUsage } : {}),
    };
  }

  const reader = res.body .getReader();
  const decoder = new TextDecoder();
  let sseBuf = '';
  let sawDone = false;
  /** Some endpoints stamp a finish reason on every chunk, where it does not mark the end of the reply. */
  let finishReasonMarksEnd = true;

  const processSseLine = (rawLine        ) => {
    const line = rawLine.replace(/\r$/, '');
    if (!line || line.startsWith(':')) return;
    if (!line.startsWith('data:')) return;
    const dataStr = line.slice(5).trim();
    if (!dataStr) return;
    if (dataStr === '[DONE]') {
      sawDone = true;
      return;
    }
    let chunkObj                         ;
    try {
      chunkObj = JSON.parse(dataStr)                           ;
    } catch {
      return;
    }
    const usage = extractFastStreamUsage(chunkObj);
    if (usage) parsedUsage = usage;
    const deltaText = extractDeltaText(chunkObj);
    if (!deltaText) {
      // The last line needs no newline to be complete, so run it without waiting for [DONE].
      if (finishReasonMarksEnd && hasFinishReason(chunkObj)) flushParser();
      return;
    }
    if (hasFinishReason(chunkObj)) finishReasonMarksEnd = false;
    if (ttftMs === null) {
      ttftMs = Math.max(0, Date.now() - t0);
      callbacks?.onFirstToken?.(ttftMs);
    }
    const fed = parser.feed(deltaText);
    if (fed.thought) callbacks?.onThought?.(fed.thought);
    emitCommands(fed.commands);
  };

  const onStreamAbort = () => {
    void reader.cancel().catch(() => {});
  };
  if (signal) {
    if (signal.aborted) {
      onStreamAbort();
    } else {
      signal.addEventListener('abort', onStreamAbort, { once: true });
    }
  }

  try {
    while (!sawDone) {
      if (signal?.aborted) {
        throw signal.reason ?? new DOMException('Aborted', 'AbortError');
      }
      const { value, done } = await reader.read();
      if (signal?.aborted) {
        throw signal.reason ?? new DOMException('Aborted', 'AbortError');
      }
      if (done) break;
      sseBuf += decoder.decode(value, { stream: true });
      let nl = sseBuf.indexOf('\n');
      while (nl !== -1) {
        const line = sseBuf.slice(0, nl);
        sseBuf = sseBuf.slice(nl + 1);
        processSseLine(line);
        if (sawDone || signal?.aborted) break;
        nl = sseBuf.indexOf('\n');
      }
    }
    sseBuf += decoder.decode();
    if (!sawDone && !signal?.aborted && sseBuf.trim()) {
      for (const line of sseBuf.split('\n')) {
        processSseLine(line);
        if (sawDone || signal?.aborted) break;
      }
    }
  } finally {
    signal?.removeEventListener('abort', onStreamAbort);
    try { reader.releaseLock(); } catch { /* ignore */ }
  }

  const flushed = flushParser();
  const streamEndMs = Math.max(0, Date.now() - t0);

  return {
    thought: flushed.thought,
    commands: flushed.allCommands,
    rttMs: streamEndMs,
    ttftMs,
    firstActionMs,
    streamEndMs,
    usedJsonFallback: flushed.usedJsonFallback,
    ...(parsedUsage ? { usage: parsedUsage } : {}),
  };
}
