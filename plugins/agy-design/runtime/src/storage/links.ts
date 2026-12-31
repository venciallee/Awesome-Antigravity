import { posix } from 'node:path';
import type { CanvasManifest, FlowEdge } from '../types.ts';
import { shortHash } from './topology.ts';

export function attribute(tag: string, name: string): string | undefined {
  const m = new RegExp('\\s' + name + '\\s*=\\s*(?:"([^"]*)"|\\x27([^\\x27]*)\\x27|([^\\s>]+))', 'i').exec(
    tag,
  );
  return m?.[1] ?? m?.[2] ?? m?.[3];
}

export function localLinks(html: string) {
  const items: { source?: string; to: string; trigger: string }[] = [];
  for (const tag of html
    .replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .match(/<[a-z][^>]*\sdata-flow-to\s*=[^>]*>/gi) ?? []) {
    const to = attribute(tag, 'data-flow-to');
    if (to)
      items.push({
        source: attribute(tag, 'data-ue-id'),
        to,
        trigger: attribute(tag, 'data-flow-trigger') ?? 'tap',
      });
  }
  return items;
}

// Manual routes own their source. Replacing markup only removes inferred edges.
export function syncBoardLinks(manifest: CanvasManifest, id: string, body: string) {
  let dirty = false;
  const manual = new Set<string>();
  for (const e of Object.values(manifest.edges))
    if (e.sourceBoardId === id) {
      if (e.inferred) {
        delete manifest.edges[e.id];
        dirty = true;
      } else if (e.sourceUeId) manual.add(e.sourceUeId);
    }
  for (const link of localLinks(body)) {
    if (!link.source || manual.has(link.source) || !/^[\w-]+$/.test(link.to) || link.trigger !== 'tap')
      continue;
    const key = 'auto-' + shortHash(JSON.stringify([id, link.source, link.to]));
    const edge: FlowEdge = {
      id: key,
      inferred: true,
      sourceBoardId: id,
      sourceUeId: link.source,
      trigger: 'tap',
      branches: [{ id: 'go', targetBoardId: link.to, label: link.to, transition: 'instant' }],
    };
    manifest.edges[key] = edge;
    dirty = true;
  }
  return dirty;
}

export interface LinkCounts {
  mapped: number;
  unresolved: number;
  unsupportedScripts: number;
}
export function rewriteBoardLinks(
  html: string,
  source: string,
  targets: Map<string, string>,
  counts: LinkCounts,
): string {
  let n = 0;
  return html.replace(/<!--[\s\S]*?-->|<a\s[^>]*>/gi, (tag) => {
    if (tag.startsWith('<!--')) return tag;
    const href = attribute(tag, 'href');
    if (!href || /^(?:[a-z][\w+.-]*:|\/\/|#)/i.test(href)) return tag;
    const parts = /^([^?#]+\.dc\.html)([?#].*)?$/i.exec(href);
    if (!parts) return tag;
    let name;
    try {
      name = decodeURIComponent(parts[1]!);
    } catch {
      counts.unresolved++;
      return tag;
    }
    const target = targets.get(
      posix.normalize(name.startsWith('/') ? name.slice(1) : posix.join(posix.dirname(source), name)),
    );
    if (!target || !/^[a-zA-Z0-9_-]+$/.test(target)) {
      counts.unresolved++;
      return tag;
    }
    counts.mapped++;
    const uid = attribute(tag, 'data-ue-id')
      ? ''
      : ' data-ue-id="link-' + shortHash(source + ':' + n++) + '"';
    const route = attribute(tag, 'data-flow-to') ? '' : ' data-flow-to="' + target + '"';
    return tag.replace(
      /(\shref\s*=\s*)(?:"[^"]*"|'[^']*'|[^\s>]+)/i,
      (_, key: string) =>
        key + '"' + target + '.html' + (parts[2] ?? '').replaceAll('"', '&quot;') + '"' + uid + route,
    );
  });
}
