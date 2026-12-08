import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TOOLS, inputJsonSchema } from '../src/ai/registry';
import { geminiFunctionDeclarations } from '../src/ai/gemini';
import { ALL_SCOPES, parseRequestedScopes } from '../src/ai/scopes';

test('tool names are unique, snake_case and action-oriented', () => {
  const names = TOOLS.map((t) => t.name);
  assert.equal(new Set(names).size, names.length);
  for (const n of names) {
    assert.match(n, /^(get|log|update|save|search|suggest)_[a-z_]+$/, n);
  }
  assert.ok(TOOLS.length >= 30, `expected a full catalogue, got ${TOOLS.length}`);
});

test('every tool has a useful description, valid scope and object input schema', () => {
  for (const t of TOOLS) {
    assert.ok(t.description.length >= 60, `${t.name} description too short`);
    assert.ok(ALL_SCOPES.includes(t.scope), `${t.name} scope ${t.scope}`);
    const schema = inputJsonSchema(t);
    assert.equal(schema.type, 'object', t.name);
  }
});

test('write tools require a preview and use a write scope; reads use read scopes', () => {
  for (const t of TOOLS) {
    if (t.access === 'write') {
      assert.ok(t.preview, `${t.name} needs preview`);
      assert.match(t.scope, /:write$/, t.name);
    } else {
      assert.match(t.scope, /:read$/, t.name);
    }
  }
});

test('no tool accepts a user id argument (user always comes from the credential)', () => {
  for (const t of TOOLS) {
    const props = Object.keys((inputJsonSchema(t).properties ?? {}) as object);
    for (const p of props) assert.doesNotMatch(p, /uid|user_?id|owner/i, `${t.name}.${p}`);
  }
});

test('Gemini declarations only use supported JSON-schema keywords', () => {
  const decls = geminiFunctionDeclarations();
  assert.equal(decls.length, TOOLS.length);
  const text = JSON.stringify(decls.map((d) => d.parametersJsonSchema));
  assert.doesNotMatch(text, /"pattern"|"\$schema"|"exclusiveMinimum"/);
});

test('scope parsing drops unknown scopes and defaults to all', () => {
  assert.deepEqual(parseRequestedScopes('workouts:read bogus nutrition:write'), ['workouts:read', 'nutrition:write']);
  assert.deepEqual(parseRequestedScopes(undefined), ALL_SCOPES);
  assert.deepEqual(parseRequestedScopes('offline_access'), ALL_SCOPES);
});
