import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { BoardRender } from '../eval/board-render.ts';
import type { McpContentBlock, McpToolResult } from './server.ts';

const MAX_REASON_CHARS = 120;

/** On by default. AGY_DESIGN_INLINE_RENDER=0 is for hosts that cannot show pictures in tool results. */
function picturesEnabled(env: NodeJS.ProcessEnv): boolean {
  return env.AGY_DESIGN_INLINE_RENDER !== '0';
}

function picture(jpeg: Buffer): McpContentBlock {
  return { type: 'image', data: jpeg.toString('base64'), mimeType: 'image/jpeg' };
}

/** The status line with the render's path, then the picture. A failed render never fails the save. */
export async function savedBoardResult(
  status: string,
  structuredContent: Record<string, unknown>,
  render: () => Promise<BoardRender>,
  env: NodeJS.ProcessEnv = process.env,
): Promise<McpToolResult> {
  try {
    const { path, jpeg } = await render();
    return {
      content: [
        { type: 'text', text: `${status} render=${path}` },
        ...(picturesEnabled(env) ? [picture(jpeg)] : []),
      ],
      structuredContent,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const reason = message.split('\n')[0]!.slice(0, MAX_REASON_CHARS);
    return { content: [{ type: 'text', text: `${status} render=unavailable (${reason})` }], structuredContent };
  }
}

/** The summary, then the pictures, then the findings, so that the boards are seen before the verdicts on them. */
export function probeResult(
  workspaceRoot: string,
  summary: string,
  findings: string,
  renders: readonly { boardId: string; path: string }[],
  structuredContent: Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env,
): McpToolResult {
  if (!renders.length) {
    return { content: [{ type: 'text', text: [summary, findings].filter(Boolean).join('\n') }], structuredContent };
  }
  const shown: McpContentBlock[] = picturesEnabled(env)
    ? renders.map(r => picture(readFileSync(resolve(workspaceRoot, r.path))))
    : [{ type: 'text', text: `Renders: ${renders.map(r => `${r.boardId}=${r.path}`).join(', ')}` }];
  return {
    content: [
      { type: 'text', text: summary },
      ...shown,
      ...(findings ? [{ type: 'text' as const, text: findings }] : []),
    ],
    structuredContent,
  };
}
