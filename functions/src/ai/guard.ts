/**
 * Rate limiting and audit logging for the AI integration.
 *
 * Both live in top-level collections (aiRateLimits, aiAuditLogs) that no client can
 * read or write: firestore.rules has no match for them, so they are denied by default
 * and only reachable through the Admin SDK. Audit entries never contain tool
 * arguments or results (they may hold personal data) — only names, keys and outcomes.
 */
import * as admin from 'firebase-admin';

function db() {
  if (!admin.apps.length) admin.initializeApp();
  return admin.firestore();
}

/**
 * Fixed one-minute window counter. Returns false when `limit` is exceeded.
 * Fails open (returns true) if Firestore itself errors, so a counter problem never
 * locks the user out of their own data; the error is logged.
 */
export async function consumeRateLimit(bucket: string, limit: number): Promise<boolean> {
  const minute = Math.floor(Date.now() / 60_000);
  const ref = db().doc(`aiRateLimits/${bucket.replace(/[/]/g, '_')}_${minute}`);
  try {
    return await db().runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const count = (snap.get('count') as number | undefined) ?? 0;
      if (count >= limit) return false;
      tx.set(ref, {
        count: count + 1,
        expireAt: admin.firestore.Timestamp.fromMillis((minute + 10) * 60_000),
      });
      return true;
    });
  } catch (err) {
    console.error('[ai] rate limit check failed', (err as Error).message);
    return true;
  }
}

export interface AuditEntry {
  uid: string;
  client: string;
  tool: string;
  access: 'read' | 'write' | 'unknown';
  outcome: 'ok' | 'confirmation_requested' | 'error';
  errorCode?: string;
  argKeys?: string[];
  durationMs?: number;
}

export async function audit(entry: AuditEntry): Promise<void> {
  try {
    await db()
      .collection('aiAuditLogs')
      .add({
        ...entry,
        at: admin.firestore.FieldValue.serverTimestamp(),
        // Enable a Firestore TTL policy on `expireAt` to auto-delete after 90 days.
        expireAt: admin.firestore.Timestamp.fromMillis(Date.now() + 90 * 86_400_000),
      });
  } catch (err) {
    console.error('[ai] audit write failed', (err as Error).message);
  }
}
