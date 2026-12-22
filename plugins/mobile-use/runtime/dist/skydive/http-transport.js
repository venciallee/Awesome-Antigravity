import https from 'node:https';

const SHARED_IPV4_HTTPS_AGENT = new https.Agent({
  keepAlive: true,
  keepAliveMsecs: 30_000,
  maxSockets: 8,
  maxFreeSockets: 4,
  family: 4,
});

export function hasConfiguredHttpProxy(env                    = process.env)          {
  return Boolean(
    env.HTTPS_PROXY ||
      env.https_proxy ||
      env.HTTP_PROXY ||
      env.http_proxy ||
      env.ALL_PROXY ||
      env.all_proxy,
  );
}

/**
 * IPv4 Keep-Alive HTTPS fetch implementation for Fast-Stream SSE turns.
 * - Eliminates Node undici IPv6 Happy-Eyeballs 10s connect stalls on dual-stack hosts.
 * - Reuses warm TLS sockets across consecutive turns (0ms handshake tax from turn 2 onward).
 * - Falls back to global fetch automatically when a proxy env var is configured or for non-HTTPS URLs.
 */
export function createKeepAliveFastStreamFetch(
  agent              = SHARED_IPV4_HTTPS_AGENT,
)               {
  return function keepAliveFetch(input                             , init              = {})                    {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    let url     ;
    try {
      url = new URL(rawUrl);
    } catch {
      return fetch(input, init);
    }
    if (url.protocol !== 'https:' || hasConfiguredHttpProxy()) {
      return fetch(input, init);
    }

    const method = (init.method ?? 'GET').toUpperCase();
    const redirectMode = init.redirect ?? 'follow';
    const headers                         = {};
    if (init.headers) {
      const h = new Headers(init.headers);
      h.forEach((v, k) => {
        headers[k] = v;
      });
    }

    let bodyBuf                = null;
    if (typeof init.body === 'string') {
      bodyBuf = Buffer.from(init.body, 'utf8');
    } else if (init.body instanceof Uint8Array) {
      bodyBuf = Buffer.from(init.body);
    } else if (init.body != null) {
      return fetch(input, init);
    }
    if (bodyBuf && !headers['content-length']) {
      headers['content-length'] = String(bodyBuf.byteLength);
    }

    return new Promise          ((resolve, reject) => {
      if (init.signal?.aborted) {
        reject(init.signal.reason ?? new DOMException('Aborted', 'AbortError'));
        return;
      }

      const req = https.request(
        {
          hostname: url.hostname,
          port: url.port ? Number(url.port) : 443,
          path: `${url.pathname}${url.search}`,
          method,
          agent,
          family: 4,
          headers,
          timeout: 45_000,
        },
        (res) => {
          const status = res.statusCode ?? 0;
          if (redirectMode === 'error' && status >= 300 && status < 400) {
            res.resume();
            reject(new TypeError(`Redirect blocked (${status})`));
            return;
          }
          const respHeaders = new Headers();
          for (const [k, v] of Object.entries(res.headers)) {
            if (Array.isArray(v)) respHeaders.set(k, v.join(', '));
            else if (typeof v === 'string') respHeaders.set(k, v);
          }

          const stream = new ReadableStream            ({
            start(controller) {
              res.on('data', (chunk        ) => {
                controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
              });
              res.on('end', () => {
                try {
                  controller.close();
                } catch {
                  // Ignore if already cancelled
                }
              });
              res.on('error', (err) => {
                try {
                  controller.error(err);
                } catch {
                  // Ignore if already closed
                }
              });
            },
            cancel() {
              res.destroy();
            },
          });

          resolve(new Response(stream, { status, headers: respHeaders }));
        },
      );

      const onAbort = () => {
        req.destroy(init.signal?.reason instanceof Error ? init.signal.reason : new DOMException('Aborted', 'AbortError'));
      };
      if (init.signal) {
        init.signal.addEventListener('abort', onAbort, { once: true });
      }
      req.on('close', () => {
        init.signal?.removeEventListener('abort', onAbort);
      });
      req.on('timeout', () => {
        req.destroy(new Error('HTTPS request timed out'));
      });
      req.on('error', reject);

      if (bodyBuf) req.write(bodyBuf);
      req.end();
    });
  };
}

export const defaultFastStreamFetch               = createKeepAliveFastStreamFetch();

/**
 * Best-effort DNS + TCP + TLS pre-connect into the shared IPv4 keep-alive pool.
 * Overlaps Turn 1 handshake (~150-250ms) with local UI tree warm-up.
 */
export function preconnectFastStreamEndpoint(
  endpointUrl        ,
  agent              = SHARED_IPV4_HTTPS_AGENT,
)       {
  if (hasConfiguredHttpProxy()) return;
  let url     ;
  try {
    url = new URL(endpointUrl);
  } catch {
    return;
  }
  if (url.protocol !== 'https:') return;
  try {
    const req = https.request(
      {
        hostname: url.hostname,
        port: url.port ? Number(url.port) : 443,
        path: url.pathname,
        method: 'HEAD',
        agent,
        family: 4,
        timeout: 3_000,
      },
      (res) => {
        res.resume();
      },
    );
    req.on('error', () => {
      // Best-effort warmup; ignore errors
    });
    req.on('timeout', () => {
      req.destroy();
    });
    req.end();
  } catch {
    // Ignore warmup failures
  }
}
