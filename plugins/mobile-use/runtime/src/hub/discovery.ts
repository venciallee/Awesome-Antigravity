import { createHubChallenge } from './access.ts';

export const DEFAULT_HUB_HOST = '127.0.0.1';
export const DEFAULT_HUB_PORT = 3847;
export const HUB_API_VERSION = 21;
/** Leases and queued input. A Hub that does not report it runs inside an older window's MCP server. */
export const HUB_PROTOCOL = 1;

const PROBE_TIMEOUT_MS = 1200;

export interface FoundHub {
  port: number;
  baseUrl: string;
  apiVersion: number;
  /** 0 for a Hub that an older window hosts in its own process. Ending that Hub would end the window's tools. */
  protocol: number;
  /** It is still making sure that no other Hub runs. Windows wait for it. */
  starting: boolean;
  pid?: number;
}

export interface HubSearch {
  /** The Hub that windows share, if one is running. */
  shared: FoundHub | null;
  /** An older window hosts its own Hub on the base port, so the shared one goes to the next port. */
  basePortHeldByWindow: boolean;
}

export function resolveHubPort(value: string | undefined = process.env.MOBILE_USE_HUB_PORT): number {
  const port = Number(value ?? DEFAULT_HUB_PORT);
  return Number.isSafeInteger(port) && port > 0 && port <= 65535 ? port : DEFAULT_HUB_PORT;
}

export function hubUrl(port: number): string {
  return `http://${DEFAULT_HUB_HOST}:${port}`;
}

/** The ports a shared Hub can be on. The second is used only while an older window holds the first. */
export function hubPorts(basePort: number): number[] {
  return basePort < 65535 ? [basePort, basePort + 1] : [basePort];
}

type HubHealth = Partial<Record<'apiVersion' | 'protocol' | 'pid' | 'basePort' | 'proof' | 'starting', unknown>>;

async function readHealth(url: string): Promise<HubHealth | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    return res.ok ? ((await res.json()) as HubHealth | null) : null;
  } catch {
    return null;
  }
}

async function probeHub(port: number, basePort: number): Promise<FoundHub | null> {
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

export async function findHub(basePort: number): Promise<HubSearch> {
  const found = await Promise.all(hubPorts(basePort).map((port) => probeHub(port, basePort)));
  const [shared] = found
    .filter((hub): hub is FoundHub => hub !== null && hub.protocol > 0 && !hub.starting)
    .sort((a, b) => b.apiVersion - a.apiVersion || a.port - b.port);
  return { shared: shared ?? null, basePortHeldByWindow: found[0]?.protocol === 0 };
}

/**
 * Whether the new Hub on `port` is one too many. A search can miss a Hub on the other port that starts at the
 * same moment or is too busy to answer. Of two new Hubs, the one on the lower port stays.
 */
export async function isSpareHub(basePort: number, port: number): Promise<boolean> {
  const others = await Promise.all(hubPorts(basePort).filter((other) => other !== port).map((other) => probeHub(other, basePort)));
  return others.some((hub) => hub !== null && hub.protocol > 0 && (!hub.starting || hub.port < port));
}
