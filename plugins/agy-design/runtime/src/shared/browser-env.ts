import { accessSync, constants, statSync } from 'node:fs';

/** Where a user can name the browser. The first variable that is set decides. */
export const BROWSER_ENV_VARS = ['AGY_CHROME_PATH', 'CHROME_PATH', 'CHROMIUM_PATH', 'CHROME'] as const;

export function isExecutableFile(candidate: string): boolean {
  try {
    if (!statSync(candidate).isFile()) return false;
    accessSync(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Undefined when no variable is set. Null when the setting is empty, which turns the browser off, or unusable. */
export function browserFromEnv(env: NodeJS.ProcessEnv = process.env): string | null | undefined {
  const name = BROWSER_ENV_VARS.find(key => env[key] !== undefined);
  if (!name) return undefined;
  const path = env[name]!.trim();
  return isExecutableFile(path) ? path : null;
}
