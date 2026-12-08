/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { __calls, __script } from './fakes/genai';
import { askAi } from '../src/ai/askAi';
import { runAskAi } from '../src/ai/gemini';
import { ALICE, ctxFor, day, get, seed, today } from './helpers';

beforeEach(() => {
  seed();
  __script.length = 0;
  __calls.length = 0;
});

const call = (name: string, args: any) => ({ functionCall: { name, args } });

async function ask(message: string | undefined, history: any[] = [], decisions?: Record<string, boolean>) {
  return runAskAi({ apiKey: 'test-key', ctx: await ctxFor(ALICE), userName: 'Alice', history, message, decisions });
}

test('answers from real data via function calling', async () => {
  __script.push(() => [call('get_workout_history', { from: day(-7) })]);
  __script.push((contents) => {
    const resp = contents[contents.length - 1].parts[0].functionResponse.response;
    assert.equal(resp.ok, true);
    return [{ text: `You trained ${resp.data.gymWorkouts} times.` }];
  });
  const r = await ask('How many times did I train this week?');
  assert.equal(r.reply, 'You trained 2 times.');
  assert.deepEqual(r.activity.map((a) => [a.tool, a.status]), [['get_workout_history', 'ok']]);
  // System prompt carries today's date and the no-fabrication rule; all tools declared.
  const cfg = __calls[0].config;
  assert.match(cfg.systemInstruction, new RegExp(today()));
  assert.match(cfg.systemInstruction, /Never invent/);
  assert.ok(cfg.tools[0].functionDeclarations.length >= 30);
});

test('write call pauses for confirmation and saves nothing until approved', async () => {
  __script.push(() => [call('log_water', { amount_ml: 500 })]);
  const paused = await ask('I drank half a litre of water');
  assert.equal(paused.reply, undefined);
  assert.equal(paused.pendingActions?.length, 1);
  assert.match(paused.pendingActions![0].preview, /500 ml/);
  assert.equal(get(`users/${ALICE}/waterLogs/${today()}`), undefined, 'nothing written yet');

  __script.push((contents) => {
    const resp = contents[contents.length - 1].parts[0].functionResponse.response;
    assert.equal(resp.ok, true);
    return [{ text: 'Logged 500 ml.' }];
  });
  const done = await ask(undefined, paused.history, { [paused.pendingActions![0].callId]: true });
  assert.equal(done.reply, 'Logged 500 ml.');
  assert.equal(get(`users/${ALICE}/waterLogs/${today()}`).totalMl, 500);
});

test('declined action is not saved and the model is told it was declined', async () => {
  __script.push(() => [call('log_body_weight', { weight_kg: 59 })]);
  const paused = await ask('log my weight 59');
  __script.push((contents) => {
    const resp = contents[contents.length - 1].parts[0].functionResponse.response;
    assert.equal(resp.error.code, 'declined');
    return [{ text: 'OK, not saved.' }];
  });
  const r = await ask(undefined, paused.history, { [paused.pendingActions![0].callId]: false });
  assert.equal(r.reply, 'OK, not saved.');
  assert.equal(get(`users/${ALICE}/fittrackBodyStats/${today()}`), undefined);
});

test('sending a new message instead of deciding counts as declining', async () => {
  __script.push(() => [call('log_water', { amount_ml: 250 })]);
  const paused = await ask('add a glass of water');
  __script.push(() => [{ text: 'Sure, what else?' }]);
  const r = await ask('actually never mind', paused.history);
  assert.equal(r.reply, 'Sure, what else?');
  assert.equal(get(`users/${ALICE}/waterLogs/${today()}`), undefined);
});

test('invalid write arguments are reported back to the model, never executed', async () => {
  __script.push(() => [call('log_water', { amount_ml: 999999 })]);
  __script.push((contents) => {
    const resp = contents[contents.length - 1].parts[0].functionResponse.response;
    assert.equal(resp.error.code, 'invalid_input');
    return [{ text: 'That amount looks wrong.' }];
  });
  const r = await ask('I drank 999 litres');
  assert.equal(r.pendingActions, undefined);
  assert.equal(r.reply, 'That amount looks wrong.');
  assert.equal(get(`users/${ALICE}/waterLogs/${today()}`), undefined);
});

test('falls back to the next model when the first is unavailable', async () => {
  __script.push(() => {
    throw Object.assign(new Error('quota'), { status: 429 });
  });
  __script.push(() => [{ text: 'hi from fallback' }]);
  const r = await ask('hello');
  assert.equal(r.reply, 'hi from fallback');
  assert.notEqual(__calls[0].model, __calls[1].model);
});

// The Firebase web SDK encodes `undefined` object fields as null before sending, so the
// callable must accept the request in that shape (this broke every message from the app).
test('callable accepts the request shape the web SDK actually sends', async () => {
  process.env.GEMINI_API_KEY = 'test-key';
  const invoke = (data: any) => askAi.run({ data, auth: { uid: ALICE, token: { name: 'Alice' } } } as any);

  __script.push(() => [call('log_water', { amount_ml: 250 })]);
  const paused: any = await invoke({ history: [], message: 'log a glass of water', decisions: null });
  assert.equal(paused.pendingActions.length, 1);

  __script.push(() => [{ text: 'Done.' }]);
  const done: any = await invoke({ history: paused.history, message: null, decisions: { [paused.pendingActions[0].callId]: true } });
  assert.equal(done.reply, 'Done.');
});
