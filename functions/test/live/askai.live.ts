/**
 * Opt-in live check of Ask AI against the REAL Gemini API, using fake in-memory
 * Firestore data for test users (no real user data is read or sent).
 *
 *   GEMINI_API_KEY=... node test/live.mjs
 */
/* eslint-disable no-console */
import { runAskAi, type AskAiResult } from '../../src/ai/gemini';
import { ALICE, ctxFor, get, seed, today } from '../helpers';

function show(label: string, r: AskAiResult) {
  console.log(`\n=== ${label}  (model: ${r.model})`);
  console.log('tools:', r.activity.map((a) => `${a.tool}:${a.status}`).join(', ') || '(none)');
  if (r.pendingActions) console.log('PENDING:', r.pendingActions.map((p) => `${p.tool} → ${p.preview}`).join(' | '));
  if (r.reply) console.log(r.reply);
}

async function main() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error('Set GEMINI_API_KEY');
  seed();
  const ask = async (message: string | undefined, history: AskAiResult['history'] = [], decisions?: Record<string, boolean>) => {
    console.log(`
>>> ${message ?? '(decision)'} [${new Date().toISOString().slice(11, 19)}]`);
    return runAskAi({ apiKey, ctx: await ctxFor(ALICE), userName: 'Alice', history, message, decisions });
  };

  const r1 = await ask('What did I train this past week, and what is my bench press PR?');
  show('history + PR', r1);
  if (!r1.activity.some((a) => a.status === 'ok')) throw new Error('Gemini did not call any tool');

  const r2 = await ask('What should I train today and what weights should I use?');
  show('today plan', r2);

  const r3 = await ask('I just drank 500 ml of water, log it');
  show('write → pending', r3);
  if (!r3.pendingActions?.length) throw new Error('Expected a confirmation request');
  if (get(`users/${ALICE}/waterLogs/${today()}`)) throw new Error('Saved before confirmation!');
  const r4 = await ask(undefined, r3.history, Object.fromEntries(r3.pendingActions.map((p) => [p.callId, true])));
  show('after approve', r4);
  const saved = get(`users/${ALICE}/waterLogs/${today()}`);
  if (saved?.totalMl !== 500) throw new Error(`Water not saved correctly: ${JSON.stringify(saved)}`);

  const r5 = await ask('How much protein have I had today, and suggest Indian foods to hit my target.', r4.history);
  show('diet (multi-turn)', r5);

  console.log('\nLIVE CHECK PASSED');
}

main().catch((e) => {
  console.error('\nLIVE CHECK FAILED:', e?.status ?? '', e?.message ?? e);
  process.exit(1);
});
