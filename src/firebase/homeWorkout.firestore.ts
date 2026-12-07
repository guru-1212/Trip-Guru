import {
  collection,
  deleteDoc,
  doc,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
} from 'firebase/firestore';
import { db } from '@/firebase/db';
import type { HomeExerciseDoc, HomeWorkoutSession } from '@/workout/homeWorkout';
import { stripUndefined } from '@/workout/homeWorkout';

/**
 * Home workouts live under the FitTrack owner's account, next to the gym data:
 *   users/{uid}/fittrackHomeExercises/{exerciseId}  custom exercises + built-in overrides (media)
 *   users/{uid}/fittrackHomeWorkouts/{sessionId}    completed home sessions
 * Both are covered by the existing `users/{uid}/{document=**}` rule (owner +
 * accepted training partners), and the single-field orderBy needs no
 * composite index, so no Firebase deploy is required.
 */
function homeExercisesCol(uid: string) {
  return collection(db(), 'users', uid, 'fittrackHomeExercises');
}

function homeWorkoutsCol(uid: string) {
  return collection(db(), 'users', uid, 'fittrackHomeWorkouts');
}

export function subscribeHomeExerciseDocs(
  uid: string,
  onData: (docs: HomeExerciseDoc[]) => void,
  onError?: (err: unknown) => void
): () => void {
  return onSnapshot(
    homeExercisesCol(uid),
    (snap) => {
      onData(
        snap.docs.map((d) => {
          const data = d.data() as Omit<HomeExerciseDoc, 'id'>;
          return { ...data, id: d.id, builtIn: !!data.builtIn };
        })
      );
    },
    (err) => onError?.(err)
  );
}

export function subscribeHomeWorkouts(
  uid: string,
  onData: (sessions: HomeWorkoutSession[]) => void,
  onError?: (err: unknown) => void
): () => void {
  return onSnapshot(
    query(homeWorkoutsCol(uid), orderBy('completedAt', 'desc')),
    (snap) => {
      onData(snap.docs.map((d) => ({ ...(d.data() as Omit<HomeWorkoutSession, 'id'>), id: d.id })));
    },
    (err) => onError?.(err)
  );
}

/** Overwrites the whole doc (so removed fields really disappear). */
export async function saveHomeExerciseDoc(uid: string, data: HomeExerciseDoc): Promise<void> {
  const { updatedAt: _ignored, ...rest } = data;
  await setDoc(doc(homeExercisesCol(uid), data.id), {
    ...stripUndefined(rest),
    updatedAt: serverTimestamp(),
  });
}

export async function deleteHomeExerciseDoc(uid: string, id: string): Promise<void> {
  await deleteDoc(doc(homeExercisesCol(uid), id));
}

export async function saveHomeWorkoutSession(uid: string, session: HomeWorkoutSession): Promise<void> {
  await setDoc(doc(homeWorkoutsCol(uid), session.id), {
    ...stripUndefined(session),
    updatedAt: serverTimestamp(),
  });
}

export async function deleteHomeWorkoutSession(uid: string, id: string): Promise<void> {
  await deleteDoc(doc(homeWorkoutsCol(uid), id));
}
