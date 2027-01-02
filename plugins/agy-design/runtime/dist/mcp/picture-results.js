import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
                                                           
                                                                  

const MAX_REASON_CHARS = 120;

/** On by default. AGY_DESIGN_INLINE_RENDER=0 is for hosts that cannot show pictures in tool results. */
function picturesEnabled(env                   )          {
  return env.AGY_DESIGN_INLINE_RENDER !== '0';
}

function picture(jpeg        )                  {
  return { type: 'image', data: jpeg.toString('base64'), mimeType: 'image/jpeg' };
}

/** Tells the model to look at the pictures and gives their paths in case the host omits large image blocks. */
function lookNote(files                   , before                  )                  {
  const many = files.length > 1;
  const [noun, pronoun] = many ? ['these pictures', 'them'] : ['this picture', 'it'];
  const clause = before === 'save'
    ? 'change the board again or report it'
    : `judge the findings or report the ${many ? 'boards' : 'board'}`;
  return {
    type: 'text',
    text: `Look at ${noun} before you ${clause}. If you cannot see ${pronoun} here, open ${pronoun} with your file-viewing tool: ${files.join(', ')}`,
  };
}

/** The status line with the render's path, the picture, and where to open it. A failed render never fails the save. */
export async function savedBoardResult(
  workspaceRoot        ,
  status        ,
  structuredContent                         ,
  render                            ,
  env                    = process.env,
)                         {
  try {
    const { path, jpeg } = await render();
    const shown = picturesEnabled(env)
      ? [picture(jpeg), lookNote([resolve(workspaceRoot, path)], 'save')]
      : [];
    return {
      content: [
        { type: 'text', text: `${status} render=${path}` },
        ...shown,
      ],
      structuredContent,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const reason = message.split('\n')[0] .slice(0, MAX_REASON_CHARS);
    return { content: [{ type: 'text', text: `${status} render=unavailable (${reason})` }], structuredContent };
  }
}

/** The summary, the pictures and where to open them, then the findings, so that the boards are seen before the verdicts on them. */
export function probeResult(
  workspaceRoot        ,
  summary        ,
  findings        ,
  renders                                              ,
  structuredContent                         ,
  env                    = process.env,
)                {
  if (!renders.length) {
    return { content: [{ type: 'text', text: [summary, findings].filter(Boolean).join('\n') }], structuredContent };
  }
  let shown                   ;
  if (picturesEnabled(env)) {
    const files = renders.map(r => resolve(workspaceRoot, r.path));
    shown = [...files.map(file => picture(readFileSync(file))), lookNote(files, 'probe')];
  } else {
    shown = [{ type: 'text', text: `Renders: ${renders.map(r => `${r.boardId}=${r.path}`).join(', ')}` }];
  }
  return {
    content: [
      { type: 'text', text: summary },
      ...shown,
      ...(findings ? [{ type: 'text'         , text: findings }] : []),
    ],
    structuredContent,
  };
}
