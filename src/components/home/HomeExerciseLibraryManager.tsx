'use client';

import { useMemo, useState } from 'react';
import { ChevronDown, Eye, ImageOff, Link2, Pencil, Plus, RotateCcw, Trash2, Upload } from 'lucide-react';
import { useHomeWorkouts, type HomeExerciseInput } from '@/hooks/useHomeWorkouts';
import { HomeExerciseFormDialog } from './HomeExerciseFormDialog';
import { HomeExerciseMedia, HomeMediaPreview } from './HomeExerciseMedia';
import {
  HOME_FOCUS_COLORS,
  HOME_MEDIA_ACCEPT,
  describeHomePrescription,
  filterHomeExercises,
  groupHomeExercisesByFocus,
  hasNonMediaOverride,
  type HomeExercise,
} from '@/workout/homeWorkout';
import { MUSCLE_COLORS } from '@/workout/constants';
import type { BodyPartFilter, ImageUploadFilter, MuscleGroup } from '@/workout/types';
import { cn } from '@/lib/utils';

interface HomeExerciseLibraryManagerProps {
  search: string;
  bodyPart: BodyPartFilter;
  imageFilter: ImageUploadFilter;
}

export function HomeExerciseLibraryManager({ search, bodyPart, imageFilter }: HomeExerciseLibraryManagerProps) {
  const {
    exercises,
    loading,
    overrideFor,
    addExercise,
    updateExercise,
    deleteExercise,
    resetBuiltIn,
    uploadMedia,
    setMediaUrl,
    removeMedia,
  } = useHomeWorkouts();

  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [urlEditId, setUrlEditId] = useState<string | null>(null);
  const [urlInput, setUrlInput] = useState('');
  const [uploadingId, setUploadingId] = useState<string | null>(null);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [preview, setPreview] = useState<HomeExercise | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<HomeExercise | null>(null);

  const filtered = useMemo(
    () =>
      filterHomeExercises(exercises, {
        search,
        muscle: bodyPart as MuscleGroup | 'All',
        missingMediaOnly: imageFilter === 'missing',
      }),
    [exercises, search, bodyPart, imageFilter]
  );
  const grouped = useMemo(() => groupHomeExercisesByFocus(filtered), [filtered]);
  const missingCount = useMemo(() => exercises.filter((e) => !e.mediaUrl).length, [exercises]);
  const customCount = useMemo(() => exercises.filter((e) => !e.builtIn).length, [exercises]);

  const doUpload = async (ex: HomeExercise, file: File) => {
    setUploadingId(ex.id);
    setUploadProgress(0);
    const ok = await uploadMedia(ex, file, setUploadProgress);
    setUploadingId(null);
    if (ok) setUrlEditId(null);
  };

  const handleSubmit = async (input: HomeExerciseInput, mediaFile: File | null) => {
    if (editing) {
      await updateExercise(editing, input);
      return;
    }
    const created = await addExercise(input);
    if (created && mediaFile) await doUpload(created, mediaFile);
  };

  const toggleGroup = (focus: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(focus)) next.delete(focus);
      else next.add(focus);
      return next;
    });

  const renderRow = (ex: HomeExercise, index: number) => {
    const urlOpen = urlEditId === ex.id;
    const uploading = uploadingId === ex.id;
    const modified = ex.builtIn && hasNonMediaOverride(overrideFor(ex.id));

    return (
      <div key={ex.id} className="ft-sequence-exercise-block ft-library-exercise-block">
        <div className="ft-sequence-row ft-sequence-row--exercise gap-2 min-[400px]:gap-3">
          <span className="ft-sequence-index max-[399px]:!hidden">{index + 1}</span>
          <HomeExerciseMedia
            exercise={ex}
            className="h-10 w-10 min-[400px]:h-12 min-[400px]:w-12 shrink-0"
            showBadge
            onClick={() => setPreview(ex)}
          />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold flex items-center gap-1.5 min-w-0">
              <span className="truncate">{ex.name}</span>
              {!ex.builtIn && (
                <span className="text-[9px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded bg-primary/10 text-primary">
                  Custom
                </span>
              )}
              {modified && (
                <span className="text-[9px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-600 dark:text-amber-400">
                  Edited
                </span>
              )}
            </p>
            <p className="text-[11px] text-muted-foreground truncate">
              {describeHomePrescription(ex)} · rest {ex.restSeconds}s · {ex.level}
            </p>
            <div className="flex flex-wrap gap-1 mt-1">
              {ex.muscles.map((m) => (
                <span
                  key={m}
                  className="text-[9px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded"
                  style={{ backgroundColor: `${MUSCLE_COLORS[m] ?? '#888'}20`, color: MUSCLE_COLORS[m] }}
                >
                  {m}
                </span>
              ))}
              {!ex.mediaUrl && (
                <span className="text-[9px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-600 dark:text-amber-400 inline-flex items-center gap-1">
                  <ImageOff className="h-2.5 w-2.5" /> No GIF
                </span>
              )}
            </div>
          </div>
          <div className="flex items-center gap-0.5 shrink-0">
            <button type="button" className="ft-library-icon-btn" onClick={() => setPreview(ex)} title="Preview" aria-label={`Preview ${ex.name}`}>
              <Eye className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              className={cn('ft-library-icon-btn', urlOpen && 'ft-library-icon-btn--active')}
              onClick={() => {
                setUrlEditId(urlOpen ? null : ex.id);
                setUrlInput(ex.mediaUrl && !ex.mediaPath ? ex.mediaUrl : '');
              }}
              title="Upload GIF / image or paste a link"
              aria-label={`Set media for ${ex.name}`}
            >
              <Link2 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              className="ft-library-icon-btn"
              onClick={() => {
                setEditing(ex);
                setFormOpen(true);
              }}
              title="Edit"
              aria-label={`Edit ${ex.name}`}
            >
              <Pencil className="h-3.5 w-3.5" />
            </button>
            {modified && (
              <button
                type="button"
                className="ft-library-icon-btn"
                onClick={() => {
                  if (window.confirm(`Restore the default name, sets and reps for ${ex.name}? Your GIF stays.`)) {
                    void resetBuiltIn(ex);
                  }
                }}
                title="Restore defaults"
                aria-label={`Restore defaults for ${ex.name}`}
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </button>
            )}
            {!ex.builtIn && (
              <button
                type="button"
                className="ft-library-icon-btn ft-library-icon-btn--danger"
                onClick={() => {
                  if (window.confirm(`Delete ${ex.name}? Past workouts that used it are kept.`)) {
                    void deleteExercise(ex);
                  }
                }}
                title="Delete exercise"
                aria-label={`Delete ${ex.name}`}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {urlOpen && (
          <div className="ft-library-url-panel">
            <div className="flex gap-2 min-w-0">
              <input
                type="url"
                className="ft-input !h-8 text-xs flex-1 min-w-0"
                placeholder="https://…/push-up.gif"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void setMediaUrl(ex, urlInput).then((ok) => ok && setUrlEditId(null));
                  }
                }}
              />
              <button
                type="button"
                className="ft-btn ft-btn--secondary ft-btn--sm shrink-0"
                onClick={() => void setMediaUrl(ex, urlInput).then((ok) => ok && setUrlEditId(null))}
              >
                Save
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <label className={cn('ft-library-file-upload inline-flex items-center gap-1.5', uploading && 'opacity-60 pointer-events-none')}>
                <input
                  type="file"
                  className="hidden"
                  accept={HOME_MEDIA_ACCEPT}
                  disabled={uploading}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void doUpload(ex, file);
                    e.target.value = '';
                  }}
                />
                <Upload className="h-3.5 w-3.5" />
                {uploading ? `Uploading… ${Math.round(uploadProgress * 100)}%` : 'Upload GIF / image from device'}
              </label>
              {ex.mediaUrl && !uploading && (
                <button
                  type="button"
                  className="text-xs font-semibold text-red-500 hover:underline"
                  onClick={() => {
                    if (window.confirm(`Remove the GIF/image for ${ex.name}?`)) {
                      void removeMedia(ex).then(() => setUrlEditId(null));
                    }
                  }}
                >
                  Remove current media
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    );
  };

  if (loading && exercises.length === 0) {
    return <div className="text-sm text-muted-foreground">Loading home exercises…</div>;
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          <span className="font-semibold text-foreground tabular-nums">{filtered.length}</span> no-equipment moves
          {customCount > 0 && <> · {customCount} custom</>}
          {imageFilter === 'all' && missingCount > 0 && (
            <span className="text-amber-600 dark:text-amber-400 font-semibold"> · {missingCount} without a GIF</span>
          )}
        </p>
        <button
          type="button"
          className="ft-btn ft-btn--primary ft-btn--sm inline-flex items-center gap-1.5"
          onClick={() => {
            setEditing(null);
            setFormOpen(true);
          }}
        >
          <Plus className="h-4 w-4" />
          Add home exercise
        </button>
      </div>

      {grouped.length === 0 ? (
        <div className="ft-card ft-card-padded text-center text-muted-foreground text-sm">
          {imageFilter === 'missing'
            ? 'Every home exercise has a GIF or image — nothing left to add.'
            : 'No home exercises match your filters.'}
        </div>
      ) : (
        <div className="space-y-5">
          {grouped.map(({ focus, exercises: list }) => {
            const isCollapsed = collapsed.has(focus);
            return (
              <section key={focus} className="space-y-2">
                <button type="button" onClick={() => toggleGroup(focus)} className="ft-library-muscle-header">
                  <div className="w-1 h-5 rounded-full shrink-0" style={{ backgroundColor: HOME_FOCUS_COLORS[focus] }} />
                  <h2 className="text-sm font-black uppercase tracking-widest text-muted-foreground flex-1 text-left">
                    {focus}
                  </h2>
                  <span className="text-xs font-semibold text-muted-foreground tabular-nums">{list.length}</span>
                  <ChevronDown className={cn('h-4 w-4 text-muted-foreground transition-transform', isCollapsed && '-rotate-90')} />
                </button>
                {!isCollapsed && <div className="ft-library-exercise-list space-y-2">{list.map(renderRow)}</div>}
              </section>
            );
          })}
        </div>
      )}

      <HomeExerciseFormDialog open={formOpen} onOpenChange={setFormOpen} exercise={editing} onSubmit={handleSubmit} />
      <HomeMediaPreview exercise={preview} onClose={() => setPreview(null)} />
    </div>
  );
}
