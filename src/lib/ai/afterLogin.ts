/**
 * Remembers where to return after signing in (used when an AI assistant sends the
 * user to /connect-ai while signed out). Only same-site /connect-ai paths are allowed,
 * so this can't be abused as an open redirect.
 */
const KEY = 'tg_after_login';

export function rememberAfterLogin(path: string): void {
  if (path.startsWith('/connect-ai')) sessionStorage.setItem(KEY, path);
}

export function takeAfterLogin(): string | null {
  if (typeof window === 'undefined') return null;
  const path = sessionStorage.getItem(KEY);
  sessionStorage.removeItem(KEY);
  return path && /^\/connect-ai(\?request=[A-Za-z0-9_%-]+)?$/.test(path) ? path : null;
}
