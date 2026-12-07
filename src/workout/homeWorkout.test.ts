import {
  HOME_EXERCISE_LIBRARY,
  HOME_ROUTINES,
  applyBuiltInOverride,
  buildHomeWorkoutSession,
  computeHomeWorkoutStats,
  createActiveHomeWorkout,
  estimateHomeMinutes,
  filterHomeExercises,
  formatHomeSessionShareText,
  formatHomeTarget,
  groupHomeExercisesByFocus,
  groupHomeSessionsByDate,
  hasNonMediaOverride,
  homeMediaExtension,
  homeMediaTypeFor,
  mergeHomeExercises,
  resolveRoutine,
  stripUndefined,
  validateHomeMediaFile,
  type HomeExerciseDoc,
  type HomeWorkoutSession,
} from './homeWorkout';

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(`Assertion Failed: ${message}`);
}

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

console.log('homeWorkout');

test('library ids are unique and prefixed', () => {
  const ids = HOME_EXERCISE_LIBRARY.map((e) => e.id);
  assert(new Set(ids).size === ids.length, 'duplicate ids');
  assert(ids.every((id) => id.startsWith('home-')), 'ids must start with home-');
});

test('library is equipment-free and well formed', () => {
  const banned = /dumbbell|barbell|kettlebell|band|machine|cable|bench|chair|bar\b|pull-up|chin-up/i;
  for (const e of HOME_EXERCISE_LIBRARY) {
    assert(!banned.test(e.name), `${e.name} looks like it needs equipment`);
    assert(e.builtIn, `${e.id} must be builtIn`);
    assert(e.defaultSets >= 1, `${e.id} sets`);
    assert(e.muscles.length > 0, `${e.id} muscles`);
    if (e.measure === 'reps') assert(e.defaultReps > 0 && e.defaultSeconds === 0, `${e.id} reps`);
    else assert(e.defaultSeconds > 0 && e.defaultReps === 0, `${e.id} seconds`);
  }
});

test('every routine resolves fully against the library', () => {
  const ids = new Set(HOME_ROUTINES.map((r) => r.id));
  assert(ids.size === HOME_ROUTINES.length, 'duplicate routine ids');
  for (const r of HOME_ROUTINES) {
    const list = resolveRoutine(r, HOME_EXERCISE_LIBRARY);
    assert(list.length === r.exerciseIds.length, `${r.id} has unknown exercise ids`);
    assert(list.length >= 5, `${r.id} too short`);
  }
});

test('every focus group has exercises', () => {
  const groups = groupHomeExercisesByFocus(HOME_EXERCISE_LIBRARY);
  assert(groups.length === 5, `expected 5 focus groups, got ${groups.length}`);
});

test('mergeHomeExercises applies built-in overrides and appends customs', () => {
  const docs: HomeExerciseDoc[] = [
    { id: 'home-push-up', builtIn: true, mediaUrl: 'https://x/p.gif', mediaType: 'gif', defaultReps: 20 },
    { id: 'home-custom-1', builtIn: false, name: 'Spiderman Push-Up', focus: 'Upper Body', muscles: ['Chest'], measure: 'reps', defaultSets: 4, defaultReps: 8, defaultSeconds: 0, restSeconds: 40, level: 'Advanced', tips: [] },
    { id: 'home-custom-bad', builtIn: false, name: '   ' },
  ];
  const merged = mergeHomeExercises(HOME_EXERCISE_LIBRARY, docs);
  assert(merged.length === HOME_EXERCISE_LIBRARY.length + 1, 'invalid custom must be skipped');
  const push = merged.find((e) => e.id === 'home-push-up')!;
  assert(push.mediaUrl === 'https://x/p.gif' && push.mediaType === 'gif', 'media applied');
  assert(push.defaultReps === 20 && push.builtIn, 'override applied, still builtIn');
  assert(push.name === 'Push-Up', 'name untouched');
  const custom = merged.find((e) => e.id === 'home-custom-1')!;
  assert(!custom.builtIn && custom.defaultSets === 4 && custom.level === 'Advanced', 'custom normalized');
});

test('custom doc reusing a built-in id does not duplicate it', () => {
  const merged = mergeHomeExercises(HOME_EXERCISE_LIBRARY, [{ id: 'home-plank', builtIn: false, name: 'Hijack' }]);
  assert(merged.length === HOME_EXERCISE_LIBRARY.length, 'no duplicate');
  assert(merged.find((e) => e.id === 'home-plank')!.name === 'Plank', 'built-in wins');
});

test('bad override values are rejected safely', () => {
  const base = HOME_EXERCISE_LIBRARY.find((e) => e.id === 'home-squat')!;
  const out = applyBuiltInOverride(base, {
    id: base.id,
    builtIn: true,
    defaultSets: 999,
    level: 'Godlike' as never,
  });
  assert(out.defaultSets === 20, `sets clamped, got ${out.defaultSets}`);
  assert(out.level === 'Beginner', 'invalid level falls back');
});

test('hasNonMediaOverride distinguishes media-only overrides', () => {
  assert(!hasNonMediaOverride(undefined), 'undefined');
  assert(!hasNonMediaOverride({ id: 'a', builtIn: true, mediaUrl: 'https://x' }), 'media only');
  assert(hasNonMediaOverride({ id: 'a', builtIn: true, defaultReps: 5 }), 'edited');
});

test('filterHomeExercises by search, muscle, focus and missing media', () => {
  const withMedia = mergeHomeExercises(HOME_EXERCISE_LIBRARY, [
    { id: 'home-plank', builtIn: true, mediaUrl: 'https://x/plank.gif' },
  ]);
  assert(filterHomeExercises(withMedia, { search: 'push' }).every((e) => /push/i.test(e.name)), 'search');
  assert(filterHomeExercises(withMedia, { focus: 'Core' }).every((e) => e.focus === 'Core'), 'focus');
  assert(filterHomeExercises(withMedia, { muscle: 'Back' }).every((e) => e.muscles.includes('Back')), 'muscle');
  const missing = filterHomeExercises(withMedia, { missingMediaOnly: true });
  assert(!missing.some((e) => e.id === 'home-plank'), 'plank has media');
  assert(missing.length === withMedia.length - 1, 'others missing');
});

test('createActiveHomeWorkout builds default sets', () => {
  const plank = HOME_EXERCISE_LIBRARY.find((e) => e.id === 'home-plank')!;
  const squat = HOME_EXERCISE_LIBRARY.find((e) => e.id === 'home-squat')!;
  const active = createActiveHomeWorkout([plank, squat], { id: 's1', title: 'Test', now: 1000 });
  assert(active.exercises.length === 2, 'two exercises');
  assert(active.exercises[0].sets.length === 3 && active.exercises[0].sets[0].target === 30, 'plank 3×30s');
  assert(active.exercises[1].sets[0].target === 15 && !active.exercises[1].sets[0].done, 'squat 15 reps');
});

test('buildHomeWorkoutSession keeps only completed sets and totals them', () => {
  const plank = HOME_EXERCISE_LIBRARY.find((e) => e.id === 'home-plank')!;
  const squat = HOME_EXERCISE_LIBRARY.find((e) => e.id === 'home-squat')!;
  const burpee = HOME_EXERCISE_LIBRARY.find((e) => e.id === 'home-burpee')!;
  const startedAt = new Date(2026, 11, 7, 7, 0, 0).getTime();
  const active = createActiveHomeWorkout([plank, squat, burpee], { id: 's1', title: 'Morning', routineId: 'r1', now: startedAt });
  active.exercises[0].sets[0] = { target: 30, actual: 45, done: true };
  active.exercises[0].sets[1] = { target: 30, actual: 30, done: true };
  active.exercises[1].sets[0] = { target: 15, actual: 12, done: true };
  // burpees: nothing done → dropped

  const session = buildHomeWorkoutSession(active, { now: startedAt + 20 * 60 * 1000, loggedByUid: 'u1', loggedByName: 'Sai', notes: '  good  ' })!;
  assert(session !== null, 'session built');
  assert(session.date === '2026-12-07', `date ${session.date}`);
  assert(session.duration === 1200, `duration ${session.duration}`);
  assert(session.exercises.length === 2, 'burpees dropped');
  assert(session.totalSets === 3, 'total sets');
  assert(session.totalSeconds === 75, `seconds ${session.totalSeconds}`);
  assert(session.totalReps === 12, 'reps');
  assert(session.routineId === 'r1' && session.loggedByUid === 'u1' && session.notes === 'good', 'meta');
});

test('buildHomeWorkoutSession returns null when nothing completed and omits empty optionals', () => {
  const squat = HOME_EXERCISE_LIBRARY.find((e) => e.id === 'home-squat')!;
  const active = createActiveHomeWorkout([squat], { id: 's2', title: '', now: 0 });
  assert(buildHomeWorkoutSession(active, { now: 1000 }) === null, 'null when nothing done');
  active.exercises[0].sets[0].done = true;
  const s = buildHomeWorkoutSession(active, { now: 60_000 })!;
  assert(s.title === 'Home Workout', 'default title');
  // Firestore rejects undefined fields: make sure none are present.
  assert(!('routineId' in s) && !('notes' in s) && !('loggedByUid' in s), 'no undefined optionals');
  assert(Object.values(s).every((v) => v !== undefined), 'no undefined values');
});

function mkSession(id: string, date: string, completedAt: number, duration = 600): HomeWorkoutSession {
  return { id, date, startedAt: completedAt - duration * 1000, completedAt, duration, title: id, exercises: [], totalSets: 0, totalReps: 0, totalSeconds: 0 };
}

test('computeHomeWorkoutStats: today, week, streak', () => {
  // 2026-12-07 is a Monday.
  const sessions = [
    mkSession('a', '2026-12-07', 3, 900),
    mkSession('b', '2026-12-07', 2, 300),
    mkSession('c', '2026-12-06', 1),
    mkSession('d', '2026-12-05', 0),
    mkSession('e', '2026-12-01', 0),
  ];
  const stats = computeHomeWorkoutStats(sessions, '2026-12-07');
  assert(stats.todaySessions === 2 && stats.todayMinutes === 20, `today ${JSON.stringify(stats)}`);
  assert(stats.weekSessions === 2, `week (Mon start) ${stats.weekSessions}`);
  assert(stats.streakDays === 3, `streak ${stats.streakDays}`);
  assert(stats.totalSessions === 5, 'total');
});

test('streak still counts when today is not trained yet', () => {
  const stats = computeHomeWorkoutStats([mkSession('a', '2026-12-06', 0), mkSession('b', '2026-12-05', 0)], '2026-12-07');
  assert(stats.streakDays === 2, `streak ${stats.streakDays}`);
  assert(computeHomeWorkoutStats([mkSession('a', '2026-12-04', 0)], '2026-12-07').streakDays === 0, 'broken streak');
});

test('groupHomeSessionsByDate newest first', () => {
  const groups = groupHomeSessionsByDate([
    mkSession('old', '2026-12-01', 1),
    mkSession('new1', '2026-12-07', 1),
    mkSession('new2', '2026-12-07', 5),
  ]);
  assert(groups[0].date === '2026-12-07' && groups[0].sessions[0].id === 'new2', 'order');
  assert(groups[1].date === '2026-12-01', 'second group');
});

test('formatting helpers', () => {
  assert(formatHomeTarget('reps', 1) === '1 rep', 'singular');
  assert(formatHomeTarget('reps', 12) === '12 reps', 'plural');
  assert(formatHomeTarget('time', 45) === '45s', 'seconds');
  assert(formatHomeTarget('time', 120) === '2 min', 'minutes');
  assert(formatHomeTarget('time', 90) === '1m 30s', 'mixed');
  const s = mkSession('x', '2026-12-07', 0, 600);
  s.exercises = [{ exerciseId: 'home-plank', name: 'Plank', focus: 'Core', muscles: ['Core'], measure: 'time', restSeconds: 30, sets: [{ target: 30, actual: 40, done: true }] }];
  assert(formatHomeSessionShareText(s).includes('1) Plank: 40s'), 'share text');
  assert(estimateHomeMinutes(resolveRoutine(HOME_ROUTINES[0], HOME_EXERCISE_LIBRARY)) > 5, 'estimate');
});

test('media validation keeps GIFs as GIFs', () => {
  assert(validateHomeMediaFile({ type: 'image/gif', size: 2_000_000, name: 'a.gif' }) === null, 'gif ok');
  assert(validateHomeMediaFile({ type: '', size: 100, name: 'a.GIF' }) === null, 'gif by extension');
  assert(validateHomeMediaFile({ type: 'video/mp4', size: 100, name: 'a.mp4' }) !== null, 'video rejected');
  assert(validateHomeMediaFile({ type: 'image/gif', size: 11 * 1024 * 1024, name: 'a.gif' }) !== null, 'too big');
  assert(homeMediaExtension({ type: 'image/gif', name: 'x' }) === 'gif', 'gif ext');
  assert(homeMediaExtension({ type: 'image/jpeg', name: 'x' }) === 'jpg', 'jpg ext');
  assert(homeMediaTypeFor('https://site/a.GIF?x=1') === 'gif', 'url gif');
  assert(homeMediaTypeFor('image/png') === 'image', 'png');
});

test('stripUndefined removes undefined but keeps falsy values', () => {
  const out: Record<string, unknown> = stripUndefined({ a: undefined, b: 0, c: '', d: false, e: null });
  assert(!('a' in out) && out.b === 0 && out.c === '' && out.d === false && out.e === null, 'strip');
});

console.log(`homeWorkout: ${passed} tests passed`);
