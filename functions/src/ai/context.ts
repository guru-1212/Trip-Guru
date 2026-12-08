import * as admin from 'firebase-admin';
import { getLocalDateString } from '@/lib/water/waterUtils';
import { DEFAULT_TIMEZONE } from './config';
import type { Scope } from './scopes';
import type { ToolMeta } from './envelope';

/**
 * Everything a tool needs to act for one authenticated user.
 *
 * The user is ALWAYS derived from a verified credential (Firebase ID token for
 * Ask AI, an OAuth access token for MCP). Tools never accept a user id argument.
 */
export interface ToolContext {
  /** The signed-in Firebase user. Diet and water data live under this uid. */
  authUid: string;
  /**
   * Whose FitTrack (workouts, profile, plans) data to use. Same as authUid unless the
   * user is an accepted training partner of another account, exactly like the app.
   */
  fittrackUid: string;
  timezone: string;
  /** Today's date (YYYY-MM-DD) in the user's timezone. */
  today: string;
  /** Scopes granted to the calling client. */
  scopes: Set<Scope>;
  /** Which assistant/client is calling, for the audit log ("ask-ai", "mcp:<client>"). */
  client: string;
  db: admin.firestore.Firestore;
}

function db(): admin.firestore.Firestore {
  if (!admin.apps.length) admin.initializeApp();
  return admin.firestore();
}

/** Mirrors the app's getFitTrackOwnerId(), but verifies the partnership server-side. */
async function resolveFitTrackUid(firestore: admin.firestore.Firestore, uid: string): Promise<string> {
  const userSnap = await firestore.doc(`users/${uid}`).get();
  const linked = userSnap.get('fittrackLinkedOwnerId') as string | undefined;
  if (!linked || linked === uid) return uid;
  const partner = await firestore.doc(`fittrackPartners/${linked}_${uid}`).get();
  return partner.exists && partner.get('inviteStatus') === 'accepted' ? linked : uid;
}

function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export async function createToolContext(
  authUid: string,
  scopes: Iterable<Scope>,
  client: string
): Promise<ToolContext> {
  const firestore = db();
  const fittrackUid = await resolveFitTrackUid(firestore, authUid);
  const profileSnap = await firestore.doc(`users/${fittrackUid}/fittrack/profile`).get();
  const tzRaw = (profileSnap.get('timezone') as string | undefined) ?? DEFAULT_TIMEZONE;
  const timezone = isValidTimezone(tzRaw) ? tzRaw : DEFAULT_TIMEZONE;

  // The shared app logic uses dayjs() "local time" (e.g. "this week", "3 days ago").
  // Run it in the user's timezone, as it does in their browser.
  process.env.TZ = timezone;

  return {
    authUid,
    fittrackUid,
    timezone,
    today: getLocalDateString(new Date(), timezone),
    scopes: new Set(scopes),
    client,
    db: firestore,
  };
}

export function baseMeta(ctx: ToolContext, extra: Partial<ToolMeta> = {}): ToolMeta {
  return { generatedAt: new Date().toISOString(), timezone: ctx.timezone, ...extra };
}
