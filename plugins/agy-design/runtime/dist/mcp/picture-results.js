import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
                                                                  
                                                           
                                                                  

const MAX_REASON_CHARS = 120;
const MOTION_PATTERN = /@keyframes\b|\banimation(?:-name)?\s*:|requestAnimationFrame|\.animate\s*\(|<video\b/i;
const MOTION_REMINDER =
  'This board has motion, and a picture shows one moment only. Call design_look to see it over time before you say that the motion works.';
const MOTION_FOLLOW_UP = 'design_look shows other times, clicks and drags.';

/** True when the board's sources declare motion that a single picture cannot show. */
export function declaresMotion(sources                   )          {
  return sources.some(source => MOTION_PATTERN.test(source));
}

/** On by default. AGY_DESIGN_INLINE_RENDER=0 is for hosts that cannot show pictures in tool results. */
function picturesEnabled(env                   )          {
  return env.AGY_DESIGN_INLINE_RENDER !== '0';
}

function picture(jpeg        )                  {
  return { type: 'image', data: jpeg.toString('base64'), mimeType: 'image/jpeg' };
}

/** Tells the model to look at the pictures and gives their paths in case the host omits large image blocks. */
function lookNote(files                   , before                           , note         )                  {
  const many = files.length > 1;
  const [noun, pronoun] = many ? ['these pictures', 'them'] : ['this picture', 'it'];
  const clause = before === 'save'
    ? 'change the board again or report it'
    : before === 'look'
      ? 'judge the motion or report the board'
      : `judge the findings or report the ${many ? 'boards' : 'board'}`;
  const text = `Look at ${noun} before you ${clause}. If you cannot see ${pronoun} here, open ${pronoun} with your file-viewing tool: ${files.join(', ')}`;
  return { type: 'text', text: note ? `${text}\n${note}` : text };
}

function formatShare(changed               )         {
  const pct = (changed ?? 0) * 100;
  const rounded = pct.toFixed(1);
  return pct > 0 && rounded === '0.0' ? '<0.1%' : `${rounded}%`;
}

function formatChanges(frames                      )         {
  return frames.slice(1).map(f => `${f.label} ${formatShare(f.changed)}`).join(', ');
}

function motionNote(workspaceRoot        , look           )         {
  const strip = resolve(workspaceRoot, look.path);
  const summary = look.still
    ? `Motion check: nothing changed. This board declares motion, but its picture did not change during its first second. If it should move without input, it does not. Frames side by side: ${strip}`
    : `Motion check: the motion runs. This board declares motion, and its picture changed during its first second, as expected (since the frame before: ${formatChanges(look.frames)}; any share above 0.0% is a real change). Frames side by side: ${strip}`;
  return `${summary}\n${MOTION_FOLLOW_UP}`;
}

/** The status line with the render's path, the picture, and where to open it. A failed render never fails the save. */
export async function savedBoardResult(
  workspaceRoot        ,
  status        ,
  structuredContent                         ,
  render                            ,
  env                    = process.env,
  sources                    = [],
  look                           ,
)                         {
  try {
    const { path, jpeg } = await render();
    const show = picturesEnabled(env);
    let note                    ;
    let data = structuredContent;
    if (show && declaresMotion(sources)) {
      if (look) {
        try {
          const measured = await look();
          note = motionNote(workspaceRoot, measured);
          data = {
            ...structuredContent,
            motion: { path: measured.path, frames: measured.frames, still: measured.still },
          };
        } catch {
          note = MOTION_REMINDER;
        }
      } else {
        note = MOTION_REMINDER;
      }
    }
    const shown = show
      ? [picture(jpeg), lookNote([resolve(workspaceRoot, path)], 'save', note)]
      : [];
    return {
      content: [
        { type: 'text', text: `${status} render=${path}` },
        ...shown,
      ],
      structuredContent: data,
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

/** The frame strip and pixel changes over time, with where to open the strip when pictures are on. */
export function lookResult(
  workspaceRoot        ,
  boardId        ,
  look           ,
  env                    = process.env,
)                {
  const { path, jpeg, frames, timed, still } = look;
  const count = frames.length;
  const changes = formatChanges(frames);
  const verdict = timed < 2
    ? undefined
    : still
      ? 'Nothing moved on its own between these times. If the board is meant to move, it does not.'
      : 'The picture changed between these times, so the motion runs. Any share above 0.0% is a real change.';
  const lines = [
    `Looked at board "${boardId}": ${count} ${count === 1 ? 'frame' : 'frames'}. strip=${path}`,
    ...(changes ? [`Changed since the frame before: ${changes}`] : []),
    ...(verdict ? [verdict] : []),
  ];
  const shown = picturesEnabled(env)
    ? [picture(jpeg), lookNote([resolve(workspaceRoot, path)], 'look')]
    : [];
  return {
    content: [
      { type: 'text', text: lines.join('\n') },
      ...shown,
    ],
    structuredContent: { boardId, path, frames, still },
  };
}
