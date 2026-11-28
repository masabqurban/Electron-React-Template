import { useSuspenseQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Pin, PinOff, Trash2 } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { registerCloseFlush } from '@/lib/close-flush';
import { formatUpdated } from '@/lib/utils';

import { noteQuery, useDeleteNote, useUpdateNote } from './queries';

const SAVE_DELAY_MS = 400;

/**
 * Edits one note. Changes save automatically shortly after typing stops,
 * and any pending change is flushed when switching notes or closing.
 */
export function NoteEditor({ noteId }: { noteId: string }) {
  const { data: note } = useSuspenseQuery(noteQuery(noteId));
  const update = useUpdateNote();
  const remove = useDeleteNote();
  const navigate = useNavigate();

  const [title, setTitle] = useState(note.title);
  const [body, setBody] = useState(note.body);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const pending = useRef<{ title?: string; body?: string }>({});
  const inFlight = useRef<Promise<unknown> | null>(null);
  const deletedRef = useRef(false);
  const isDeleted = (): boolean => deletedRef.current;
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const titleRef = useRef<HTMLInputElement>(null);
  const initiallyEmpty = useRef(!note.title && !note.body);
  const headingId = useId();

  const flushAsync = async (): Promise<void> => {
    clearTimeout(timer.current);
    if (isDeleted()) return;
    const hadPendingBeforeWait = Object.keys(pending.current).length > 0;
    if (inFlight.current) {
      try {
        await inFlight.current;
      } catch (error) {
        if (isDeleted()) return;
        if (!hadPendingBeforeWait) {
          throw error;
        }
      }
    }
    if (isDeleted()) return;
    const changes = pending.current;
    if (Object.keys(changes).length === 0) {
      return;
    }
    pending.current = {};
    setSaveError(false);
    const promise = update.mutateAsync({ id: noteId, ...changes });
    inFlight.current = promise;
    try {
      await promise;
      if (!isDeleted() && Object.keys(pending.current).length === 0) {
        setDirty(false);
        setSaveError(false);
      }
    } catch (error) {
      if (isDeleted()) return;
      pending.current = { ...changes, ...pending.current };
      setDirty(true);
      setSaveError(true);
      throw error;
    } finally {
      if (inFlight.current === promise) inFlight.current = null;
    }
  };

  const flush = (): void => {
    void flushAsync().catch(() => undefined);
  };

  const queue = (changes: { title?: string; body?: string }) => {
    if (deletedRef.current) return;
    pending.current = { ...pending.current, ...changes };
    setDirty(true);
    setSaveError(false);
    if (update.isError) update.reset();
    clearTimeout(timer.current);
    timer.current = setTimeout(flush, SAVE_DELAY_MS);
  };

  // Save before leaving this note or closing the window.
  useEffect(() => {
    const unregister = registerCloseFlush(flushAsync);
    window.addEventListener('beforeunload', flush);
    return () => {
      unregister();
      window.removeEventListener('beforeunload', flush);
      flush();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- flush reads refs only
  }, [noteId]);

  // A brand-new note starts with the cursor in the title.
  useEffect(() => {
    if (initiallyEmpty.current) titleRef.current?.focus();
  }, []);

  const hasError = !update.isPending && (saveError || update.isError);
  const saving = update.isPending || (dirty && !hasError);

  return (
    <article className="flex h-full flex-col" aria-labelledby={headingId}>
      <h2 id={headingId} className="sr-only">
        Note editor
      </h2>
      <header className="flex items-center justify-between gap-4 border-b px-6 py-2 text-xs text-muted-foreground">
        <span role="status" aria-live="polite" className="flex items-center gap-2">
          {saving ? (
            'Saving…'
          ) : hasError ? (
            <>
              <span className="text-destructive">Error saving</span>
              {dirty ? (
                <button type="button" onClick={flush} className="underline underline-offset-2 hover:text-foreground">
                  Retry
                </button>
              ) : null}
            </>
          ) : (
            `Saved · edited ${formatUpdated(note.updatedAt)}`
          )}
        </span>
        <div className="flex gap-1">
          <Button
            variant="ghost"
            size="icon"
            aria-label={note.pinned ? 'Unpin note' : 'Pin note'}
            aria-pressed={note.pinned}
            onClick={() => update.mutate({ id: noteId, pinned: !note.pinned })}
          >
            {note.pinned ? <PinOff /> : <Pin />}
          </Button>
          <Button variant="ghost" size="icon" aria-label="Delete note" onClick={() => setConfirmDelete(true)}>
            <Trash2 />
          </Button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col gap-2 px-6 py-5">
        <input
          ref={titleRef}
          value={title}
          onChange={(event) => {
            setTitle(event.target.value);
            queue({ title: event.target.value });
          }}
          maxLength={200}
          placeholder="Title"
          aria-label="Title"
          className="bg-transparent text-2xl font-semibold outline-none placeholder:text-muted-foreground/60"
        />
        <textarea
          value={body}
          onChange={(event) => {
            setBody(event.target.value);
            queue({ body: event.target.value });
          }}
          maxLength={100_000}
          placeholder="Start writing…"
          aria-label="Note"
          className="min-h-0 flex-1 resize-none bg-transparent text-[15px] leading-relaxed outline-none placeholder:text-muted-foreground/60"
        />
      </div>

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title="Delete this note?"
        description={`“${note.title || 'Untitled'}” will be deleted permanently.`}
        confirmLabel="Delete"
        onConfirm={() => {
          deletedRef.current = true;
          pending.current = {};
          setDirty(false);
          setSaveError(false);
          clearTimeout(timer.current);
          remove.mutate(noteId, {
            onSuccess: () => {
              toast.success('Note deleted');
              void navigate({ to: '/' });
            },
            onError: () => {
              deletedRef.current = false;
            },
          });
        }}
      />
    </article>
  );
}
