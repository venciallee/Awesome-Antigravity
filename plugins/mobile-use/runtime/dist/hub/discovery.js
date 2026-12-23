import { createHubChallenge } from './access.js';

export const DEFAULT_HUB_HOST = '127.0.0.1';
export const DEFAULT_HUB_PORT = 3847;
export const HUB_API_VERSION = 23;
/** Leases and queued input. A Hub that does not report it runs inside an older window's MCP server. */
export const HUB_PROTOCOL = 1;

const PROBE_TIMEOUT_MS = 1200;

                           
               
                  
                     
                                                                                                                 
                   
                                                                             
                    
               
 

                            
                                                       
                          
                                                                                                     
                                
 

export function resolveHubPort(value                     = process.env.MOBILE_USE_HUB_PORT)         {
  const port = Number(value ?? DEFAULT_HUB_PORT);
  return Number.isSafeInteger(port) && port > 0 && port <= 65535 ? port : DEFAULT_HUB_PORT;
}

export function hubUrl(port        )         {
  return `http://${DEFAULT_HUB_HOST}:${port}`;
}

/** The ports a shared Hub can be on. The second is used only while an older window holds the first. */
export function hubPorts(basePort        )           {
  return basePort < 65535 ? [basePort, basePort + 1] : [basePort];
}

                                                                                                                 

async function readHealth(url        )                            {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    return res.ok ? ((await res.json())                    ) : null;
  } catch {
    return null;
  }
}

async function probeHub(port        , basePort        )                           {
  const baseUrl = hubUrl(port);
  const challenge = createHubChallenge();
  const data = await readHealth(`${baseUrl}/api/health?challenge=${challenge.value}`);
  if (typeof data?.apiVersion !== 'number') return null;
  // A Hub on the next port may belong to another setup that uses that port as its base.
  if (port !== basePort && data.basePort !== basePort) return null;
  const protocol = typeof data.protocol === 'number' ? data.protocol : 0;
  // Another user's Hub, or a program that poses as one, must not get this user's input.
  if (protocol > 0 && !challenge.isAnsweredBy(data.proof, port)) return null;
  return {
    port,
    baseUrl,
    apiVersion: data.apiVersion,
    protocol,
    starting: data.starting === true,
    ...(typeof data.pid === 'number' ? { pid: data.pid } : {}),
  };
}

export async function findHub(basePort        )                     {
  const found = await Promise.all(hubPorts(basePort).map((port) => probeHub(port, basePort)));
  const [shared] = found
    .filter((hub)                  => hub !== null && hub.protocol > 0 && !hub.starting)
    .sort((a, b) => b.apiVersion - a.apiVersion || a.port - b.port);
  return { shared: shared ?? null, basePortHeldByWindow: found[0]?.protocol === 0 };
}

/**
 * Whether the new Hub on `port` is one too many. A search can miss a Hub on the other port that starts at the
 * same moment or is too busy to answer. Of two new Hubs, the one on the lower port stays.
 */
export async function isSpareHub(basePort        , port        )                   {
  const others = await Promise.all(hubPorts(basePort).filter((other) => other !== port).map((other) => probeHub(other, basePort)));
  return others.some((hub) => hub !== null && hub.protocol > 0 && (!hub.starting || hub.port < port));
}
