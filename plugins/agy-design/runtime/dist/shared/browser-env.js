import { accessSync, constants, statSync } from 'node:fs';

/**
 * Where a user can name the browser, in order. AGY_CHROME_PATH and CHROME decide whenever they are set:
 * an empty or unusable value means no browser. Other tools set CHROME_PATH and CHROMIUM_PATH and leave
 * them behind, so these two count only when they name an executable file.
 */
export const BROWSER_ENV_VARS = ['AGY_CHROME_PATH', 'CHROME_PATH', 'CHROMIUM_PATH', 'CHROME']         ;

export function isExecutableFile(candidate        )          {
  try {
    if (!statSync(candidate).isFile()) return false;
    accessSync(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Null means no browser. Undefined means that the variables do not decide and the caller should search. */
export function browserFromEnv(env                    = process.env)                            {
  for (const name of BROWSER_ENV_VARS) {
    const path = env[name]?.trim();
    if (path === undefined) continue;
    if (isExecutableFile(path)) return path;
    if (name === 'AGY_CHROME_PATH' || name === 'CHROME') return null;
  }
  return undefined;
}
