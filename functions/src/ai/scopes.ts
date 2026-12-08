/** OAuth scopes understood by the Trip Guru AI integration. */
export const SCOPE_DESCRIPTIONS = {
  'profile:read': 'See your profile, fitness goals and body weight',
  'profile:write': 'Log your body weight',
  'workouts:read': 'See your workout history, PRs, recovery and the exercise library',
  'workouts:write': 'Log and edit workouts',
  'plans:read': 'See your weekly split, planned workouts and rep targets',
  'plans:write': 'Change your weekly split and planned workouts',
  'nutrition:read': 'See your diet, food and water logs',
  'nutrition:write': 'Log food and water',
  'analytics:read': 'See training, weight and nutrition trends and reports',
} as const;

export type Scope = keyof typeof SCOPE_DESCRIPTIONS;

export const ALL_SCOPES = Object.keys(SCOPE_DESCRIPTIONS) as Scope[];

/** Standard scope a client asks for to receive a refresh token. Always allowed. */
export const OFFLINE_ACCESS = 'offline_access';

export function isScope(value: string): value is Scope {
  return Object.prototype.hasOwnProperty.call(SCOPE_DESCRIPTIONS, value);
}

/**
 * Parses a space-separated scope string. Unknown scopes are dropped.
 * No scope requested → every scope (the user can still untick some on the consent screen).
 */
export function parseRequestedScopes(raw: string | undefined | null): Scope[] {
  const parts = (raw ?? '').split(/\s+/).filter(Boolean);
  const known = parts.filter(isScope);
  if (known.length === 0) return [...ALL_SCOPES];
  return Array.from(new Set(known));
}
