// The choice belongs to the current brief. It must not change a project's platform.
export const cgModes = {
  game: 'Game',
  cg: 'CG animation',
  transition: 'Cutscene to gameplay',
};
export type CgMode = keyof typeof cgModes;
export type AskMode = { mode?: CgMode; banana: boolean };
export type OpenDesignPrompt = (intent: AskMode) => void;

export function cgMode(value: string): CgMode | undefined {
  return Object.hasOwn(cgModes, value) ? value as CgMode : undefined;
}

export function designPrompt(brief: string, mode: CgMode | undefined, banana: boolean): string {
  const text = brief.trim();
  if (!text) return '';
  // Preserve an explicit workflow even if it differs from the current selector.
  if (/^\/design\s+banana(?:\s|$)/i.test(text)) return text;
  const explicit = /^\/design-cg(?:\s|$)/i.test(text);
  if (!mode && !explicit) {
    return banana ? '/design banana ' + text.replace(/^\/design(?:\s+|$)/i, '') : text;
  }
  const body = text.replace(/^\/design(?:-cg)?(?:\s+|$)/i, '');
  const prefix = explicit ? '/design-cg' : '/design-cg ' + mode;
  const request = [prefix, body].filter(Boolean).join(' ');
  return banana && body ? request + '\nUse Banana for concept art only. Keep the result playable or replayable.' : request;
}
