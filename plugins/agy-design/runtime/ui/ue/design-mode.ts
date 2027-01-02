// The choice belongs to the current brief. It must not change a project's platform.
export const cgModes = {
  auto: { label: 'Game & CG', placeholder: 'Describe a game, scene or action…' },
  game: { label: 'Game', placeholder: 'What should the player do?' },
  cg: { label: 'CG animation', placeholder: 'Describe the shot, movement or light…' },
  transition: { label: 'CG → Game', placeholder: 'When does the player take control?' },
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
  const prefix = explicit || mode === 'auto' ? '/design-cg' : '/design-cg ' + mode;
  const request = [prefix, body].filter(Boolean).join(' ');
  return banana && body
    ? request + '\nUse Banana Design to generate concept art first. Then build the playable game or replayable animation using that visual direction. Return the saved work and playback evidence in this turn.'
    : request;
}
