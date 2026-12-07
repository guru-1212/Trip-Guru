'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { useAuth } from '@/hooks/useAuth';
import { getFitTrackOwnerId } from '@/firebase/fittrackPartners.firestore';
import {
  deleteHomeExerciseDoc,
  deleteHomeWorkoutSession,
  saveHomeExerciseDoc,
  saveHomeWorkoutSession,
  subscribeHomeExerciseDocs,
  subscribeHomeWorkouts,
} from '@/firebase/homeWorkout.firestore';
import { deleteFileAtPath, uploadFitTrackHomeExerciseMedia } from '@/firebase/storage';
import {
  HOME_EXERCISE_LIBRARY,
  HOME_MEDIA_FIELDS,
  homeMediaExtension,
  homeMediaTypeFor,
  mergeHomeExercises,
  validateHomeMediaFile,
  type ActiveHomeWorkout,
  type HomeExercise,
  type HomeExerciseDoc,
  type HomeWorkoutSession,
} from '@/workout/homeWorkout';
import { compressImageFile, dataUrlToBlob, generateId, validateImageHttpUrl } from '@/workout/utils';

/** Editable fields of an exercise (everything except identity + media). */
export type HomeExerciseInput = Pick<
  HomeExercise,
  'name' | 'focus' | 'muscles' | 'measure' | 'defaultSets' | 'defaultReps' | 'defaultSeconds' | 'restSeconds' | 'level' | 'tips'
>;

const COMPRESS_OVER_BYTES = 1.5 * 1024 * 1024;

async function cleanupStorage(path?: string) {
  if (!path) return;
  try {
    await deleteFileAtPath(path);
  } catch (err) {
    console.warn('[HomeWorkout] old media cleanup failed:', err);
  }
}

/**
 * Home-workout data for the current FitTrack account. Training partners read
 * and write the owner's data, exactly like the gym features.
 */
export function useHomeWorkouts() {
  const { uid, user } = useAuth();
  const ownerUid = uid ? getFitTrackOwnerId(uid, user) : null;
  const isPartner = !!(uid && user?.fittrackLinkedOwnerId && user.fittrackLinkedOwnerId !== uid);

  const [docs, setDocs] = useState<HomeExerciseDoc[]>([]);
  const [sessions, setSessions] = useState<HomeWorkoutSession[]>([]);
  const [loadingExercises, setLoadingExercises] = useState(true);
  const [loadingSessions, setLoadingSessions] = useState(true);
  const docsRef = useRef(docs);
  docsRef.current = docs;

  useEffect(() => {
    if (!ownerUid) return;
    setLoadingExercises(true);
    setLoadingSessions(true);
    const unsubExercises = subscribeHomeExerciseDocs(
      ownerUid,
      (d) => {
        setDocs(d);
        setLoadingExercises(false);
      },
      (err) => {
        console.error('[HomeWorkout] exercises listener:', err);
        setLoadingExercises(false);
      }
    );
    const unsubSessions = subscribeHomeWorkouts(
      ownerUid,
      (s) => {
        setSessions(s);
        setLoadingSessions(false);
      },
      (err) => {
        console.error('[HomeWorkout] sessions listener:', err);
        setLoadingSessions(false);
      }
    );
    return () => {
      unsubExercises();
      unsubSessions();
    };
  }, [ownerUid]);

  const exercises = useMemo(() => mergeHomeExercises(HOME_EXERCISE_LIBRARY, docs), [docs]);

  const overrideFor = useCallback((id: string) => docsRef.current.find((d) => d.id === id), []);

  /** Write a patch for an exercise: full doc for custom, override doc for built-in. */
  const writeExercise = useCallback(
    async (ex: HomeExercise, patch: Partial<HomeExerciseDoc>, removeFields: string[] = []) => {
      if (!ownerUid) throw new Error('Not signed in');
      let next: HomeExerciseDoc;
      if (ex.builtIn) {
        next = { ...(overrideFor(ex.id) ?? { id: ex.id, builtIn: true }), ...patch, id: ex.id, builtIn: true };
      } else {
        const { builtIn: _b, ...rest } = ex;
        next = { ...rest, ...patch, id: ex.id, builtIn: false };
      }
      for (const f of removeFields) delete (next as Record<string, unknown>)[f];
      if (uid) next.updatedBy = uid;
      await saveHomeExerciseDoc(ownerUid, next);
    },
    [ownerUid, uid, overrideFor]
  );

  const addExercise = useCallback(
    async (input: HomeExerciseInput): Promise<HomeExercise | null> => {
      if (!ownerUid) return null;
      const id = `home-custom-${generateId()}`;
      const ex: HomeExercise = { ...input, id, builtIn: false, createdBy: uid ?? undefined };
      try {
        const { builtIn: _b, ...rest } = ex;
        await saveHomeExerciseDoc(ownerUid, { ...rest, id, builtIn: false, updatedBy: uid ?? undefined });
        toast.success(`${input.name} added`);
        return ex;
      } catch (err) {
        console.error('[HomeWorkout] add exercise failed:', err);
        toast.error('Could not save the exercise');
        return null;
      }
    },
    [ownerUid, uid]
  );

  const updateExercise = useCallback(
    async (ex: HomeExercise, input: HomeExerciseInput) => {
      try {
        await writeExercise(ex, input);
        toast.success('Exercise updated');
      } catch (err) {
        console.error('[HomeWorkout] update exercise failed:', err);
        toast.error('Could not update the exercise');
      }
    },
    [writeExercise]
  );

  const deleteExercise = useCallback(
    async (ex: HomeExercise) => {
      if (!ownerUid || ex.builtIn) return;
      try {
        await deleteHomeExerciseDoc(ownerUid, ex.id);
        await cleanupStorage(ex.mediaPath);
        toast.success(`${ex.name} deleted`);
      } catch (err) {
        console.error('[HomeWorkout] delete exercise failed:', err);
        toast.error('Could not delete the exercise');
      }
    },
    [ownerUid]
  );

  /** Restore a built-in's default name/sets/reps, keeping its uploaded media. */
  const resetBuiltIn = useCallback(
    async (ex: HomeExercise) => {
      if (!ownerUid || !ex.builtIn) return;
      const current = overrideFor(ex.id);
      if (!current) return;
      const mediaOnly: HomeExerciseDoc = { id: ex.id, builtIn: true };
      for (const f of HOME_MEDIA_FIELDS) {
        if (current[f] !== undefined) (mediaOnly as Record<string, unknown>)[f] = current[f];
      }
      try {
        if (mediaOnly.mediaUrl) await saveHomeExerciseDoc(ownerUid, mediaOnly);
        else await deleteHomeExerciseDoc(ownerUid, ex.id);
        toast.success('Restored default settings');
      } catch (err) {
        console.error('[HomeWorkout] reset failed:', err);
        toast.error('Could not reset the exercise');
      }
    },
    [ownerUid, overrideFor]
  );

  const uploadMedia = useCallback(
    async (ex: HomeExercise, file: File, onProgress?: (fraction: number) => void): Promise<boolean> => {
      if (!ownerUid) return false;
      const error = validateHomeMediaFile(file);
      if (error) {
        toast.error(error);
        return false;
      }
      const isAnimated = file.type === 'image/gif' || file.type === 'image/webp';
      const toastId = toast.loading(isAnimated ? 'Uploading GIF…' : 'Uploading image…');
      try {
        // Large stills get shrunk; GIF/WebP are uploaded as-is so animation survives.
        let body: Blob = file;
        let ext = homeMediaExtension(file);
        if (!isAnimated && file.size > COMPRESS_OVER_BYTES) {
          body = dataUrlToBlob(await compressImageFile(file, 960, 0.8));
          ext = 'jpg';
        }
        const { url, path } = await uploadFitTrackHomeExerciseMedia(ownerUid, ex.id, ext, body, onProgress);
        const previousPath = ex.mediaPath;
        await writeExercise(ex, { mediaUrl: url, mediaPath: path, mediaType: homeMediaTypeFor(file.type || ext) });
        await cleanupStorage(previousPath);
        toast.success(isAnimated ? 'GIF uploaded and synced' : 'Image uploaded and synced', { id: toastId });
        return true;
      } catch (err) {
        console.error('[HomeWorkout] media upload failed:', err);
        toast.error('Upload failed. Check your connection and try again.', { id: toastId });
        return false;
      }
    },
    [ownerUid, writeExercise]
  );

  const setMediaUrl = useCallback(
    async (ex: HomeExercise, url: string): Promise<boolean> => {
      const trimmed = url.trim();
      const error = validateImageHttpUrl(trimmed);
      if (error) {
        toast.error(error);
        return false;
      }
      try {
        const previousPath = ex.mediaPath;
        await writeExercise(ex, { mediaUrl: trimmed, mediaType: homeMediaTypeFor(trimmed) }, ['mediaPath']);
        await cleanupStorage(previousPath);
        toast.success('Image link saved');
        return true;
      } catch (err) {
        console.error('[HomeWorkout] set media url failed:', err);
        toast.error('Could not save the link');
        return false;
      }
    },
    [writeExercise]
  );

  const removeMedia = useCallback(
    async (ex: HomeExercise) => {
      if (!ownerUid || !ex.mediaUrl) return;
      try {
        const override = overrideFor(ex.id);
        const onlyMedia =
          ex.builtIn &&
          !!override &&
          Object.keys(override).every((k) =>
            ['id', 'builtIn', 'updatedAt', 'updatedBy', ...HOME_MEDIA_FIELDS].includes(k)
          );
        if (onlyMedia) await deleteHomeExerciseDoc(ownerUid, ex.id);
        else await writeExercise(ex, {}, [...HOME_MEDIA_FIELDS]);
        await cleanupStorage(ex.mediaPath);
        toast.success('Media removed');
      } catch (err) {
        console.error('[HomeWorkout] remove media failed:', err);
        toast.error('Could not remove the media');
      }
    },
    [ownerUid, overrideFor, writeExercise]
  );

  const saveSession = useCallback(
    async (session: HomeWorkoutSession): Promise<boolean> => {
      if (!ownerUid) return false;
      // Optimistic: show it in history straight away (also covers offline).
      setSessions((prev) => [session, ...prev.filter((s) => s.id !== session.id)]);
      try {
        await saveHomeWorkoutSession(ownerUid, session);
        return true;
      } catch (err) {
        console.error('[HomeWorkout] save session failed:', err);
        toast.error('Could not sync the workout to the cloud');
        return false;
      }
    },
    [ownerUid]
  );

  const deleteSession = useCallback(
    async (id: string) => {
      if (!ownerUid) return;
      try {
        await deleteHomeWorkoutSession(ownerUid, id);
        toast.success('Workout deleted');
      } catch (err) {
        console.error('[HomeWorkout] delete session failed:', err);
        toast.error('Could not delete the workout');
      }
    },
    [ownerUid]
  );

  return {
    ownerUid,
    uid,
    userName: user?.name ?? '',
    isPartner,
    exercises,
    overrideFor,
    sessions,
    loading: loadingExercises || loadingSessions,
    addExercise,
    updateExercise,
    deleteExercise,
    resetBuiltIn,
    uploadMedia,
    setMediaUrl,
    removeMedia,
    saveSession,
    deleteSession,
  };
}

const ACTIVE_KEY_PREFIX = 'ft_home_active_v1_';

/**
 * The in-progress home session, persisted on this device so a reload or
 * navigating away does not lose it.
 */
export function useActiveHomeWorkout(ownerUid: string | null) {
  const key = ownerUid ? `${ACTIVE_KEY_PREFIX}${ownerUid}` : null;
  const [active, setActiveState] = useState<ActiveHomeWorkout | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!key) return;
    try {
      const raw = window.localStorage.getItem(key);
      setActiveState(raw ? (JSON.parse(raw) as ActiveHomeWorkout) : null);
    } catch {
      setActiveState(null);
    }
    setReady(true);
  }, [key]);

  const setActive = useCallback(
    (next: ActiveHomeWorkout | null | ((prev: ActiveHomeWorkout | null) => ActiveHomeWorkout | null)) => {
      setActiveState((prev) => {
        const value = typeof next === 'function' ? next(prev) : next;
        if (key) {
          try {
            if (value) window.localStorage.setItem(key, JSON.stringify(value));
            else window.localStorage.removeItem(key);
          } catch (err) {
            console.warn('[HomeWorkout] could not persist active session:', err);
          }
        }
        return value;
      });
    },
    [key]
  );

  return { active, setActive, ready };
}
