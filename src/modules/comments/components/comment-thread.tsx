'use client';

import { useActionState, useEffect, useRef, useState } from 'react';
import { useFormStatus } from 'react-dom';
import { MessageCircle, Send, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { formatRelative } from '@/shared/dates';
import { Button, Card, CardContent, Textarea, cn, useActionOutcome } from '@/shared/ui';
import { addCommentAction, deleteCommentAction, toggleReactionAction } from '../actions';
import { REACTION_EMOJIS } from '../emojis';
import type { CommentItem, ReactionSummary } from '../queries';

function SendButton() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" size="sm" disabled={pending}>
      <Send aria-hidden />
      {pending ? 'Enviando…' : 'Comentar'}
    </Button>
  );
}

export function CommentThread({
  versionId,
  periodId,
  comments,
  reactions,
  currentUserId,
  canModerate = false,
  returnPath,
}: {
  versionId: string;
  periodId: string;
  comments: CommentItem[];
  reactions: ReactionSummary[];
  currentUserId: string;
  canModerate?: boolean;
  returnPath?: string;
}) {
  const path = returnPath ?? `/semanas/${periodId}`;
  const [addState, add] = useActionState(addCommentAction, { status: 'idle' as const });
  const [, react] = useActionState(toggleReactionAction, { status: 'idle' as const });
  const [, remove] = useActionState(deleteCommentAction, { status: 'idle' as const });
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);

  useActionOutcome(addState, (result) => {
    if (result.status === 'success') setReplyTo(null);
  });

  useEffect(() => {
    if (addState.status === 'success') formRef.current?.reset();
    if (addState.status === 'error') toast.error(addState.message);
  }, [addState]);

  const roots = comments.filter((comment) => !comment.parent_comment_id);
  const repliesOf = (id: string) => comments.filter((comment) => comment.parent_comment_id === id);

  return (
    <Card>
      <CardContent className="space-y-4">
        {/* Reactions: one tap, and tapping again removes it (§66). */}
        <div className="flex flex-wrap gap-1.5">
          {REACTION_EMOJIS.map((emoji) => {
            const summary = reactions.find((reaction) => reaction.emoji === emoji);
            return (
              <form key={emoji} action={react}>
                <input type="hidden" name="versionId" value={versionId} />
                <input type="hidden" name="emoji" value={emoji} />
                <input type="hidden" name="returnPath" value={path} />
                <button
                  type="submit"
                  aria-pressed={summary?.reacted ?? false}
                  aria-label={`Reaccionar con ${emoji}`}
                  className={cn(
                    'flex items-center gap-1 rounded-full border px-2.5 py-1 text-sm transition-colors',
                    summary?.reacted
                      ? 'border-accent bg-accent-soft text-accent'
                      : 'border-border text-muted hover:bg-surface-muted',
                  )}
                >
                  <span aria-hidden>{emoji}</span>
                  {summary?.count ? <span className="tabular">{summary.count}</span> : null}
                </button>
              </form>
            );
          })}
        </div>

        {comments.length === 0 ? (
          <p className="flex items-center gap-2 text-sm text-muted">
            <MessageCircle aria-hidden className="size-4" />
            Todavía no hay comentarios.
          </p>
        ) : (
          <ul className="space-y-3 border-t border-border pt-3">
            {roots.map((comment) => (
              <li key={comment.id} className="space-y-2">
                <CommentBody
                  comment={comment}
                  canDelete={canModerate || comment.author_id === currentUserId}
                  onReply={() => setReplyTo(comment.id)}
                  removeAction={remove}
                  path={path}
                />
                {repliesOf(comment.id).length > 0 ? (
                  <ul className="space-y-2 border-l-2 border-border pl-3">
                    {repliesOf(comment.id).map((reply) => (
                      <li key={reply.id}>
                        <CommentBody
                          comment={reply}
                          canDelete={canModerate || reply.author_id === currentUserId}
                          removeAction={remove}
                          path={path}
                        />
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            ))}
          </ul>
        )}

        <form ref={formRef} action={add} className="space-y-2 border-t border-border pt-3">
          <input type="hidden" name="versionId" value={versionId} />
          <input type="hidden" name="periodId" value={periodId} />
          <input type="hidden" name="returnPath" value={path} />
          {replyTo ? <input type="hidden" name="parentCommentId" value={replyTo} /> : null}

          {replyTo ? (
            <p className="text-xs text-muted">
              Respondiendo a un comentario.{' '}
              <button type="button" className="text-accent" onClick={() => setReplyTo(null)}>
                Cancelar
              </button>
            </p>
          ) : null}

          <Textarea name="body" rows={3} placeholder="Escribe un comentario…" aria-label="Comentario" required />
          <div className="flex justify-end">
            <SendButton />
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

function CommentBody({
  comment,
  canDelete,
  onReply,
  removeAction,
  path,
}: {
  comment: CommentItem;
  canDelete: boolean;
  onReply?: () => void;
  removeAction: (formData: FormData) => void;
  path: string;
}) {
  return (
    <div className="space-y-1">
      <div className="flex items-baseline gap-2">
        <span className="text-sm font-medium">{comment.author_name}</span>
        <time dateTime={comment.created_at} suppressHydrationWarning className="text-xs text-faint">
          {formatRelative(comment.created_at)}
        </time>
      </div>
      <p className="whitespace-pre-wrap text-sm leading-relaxed">{comment.body}</p>
      <div className="flex items-center gap-2">
        {onReply ? (
          <button type="button" onClick={onReply} className="text-xs text-accent">
            Responder
          </button>
        ) : null}
        {canDelete ? (
          <form action={removeAction}>
            <input type="hidden" name="commentId" value={comment.id} />
            <input type="hidden" name="returnPath" value={path} />
            <button type="submit" className="flex items-center gap-1 text-xs text-muted hover:text-danger">
              <Trash2 aria-hidden className="size-3" />
              Eliminar
            </button>
          </form>
        ) : null}
      </div>
    </div>
  );
}
