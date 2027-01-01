import { useState } from 'react';
import {
  Star,
  Heart,
  ExternalLink,
  Copy,
  Check,
  Coffee,
  X,
  MessageSquare,
  Loader2,
  RefreshCw,
  AlertCircle,
  CheckCircle2,
} from 'lucide-react';
import {
  COMMUNITY_CONFIG,
  resolveGoogleFormConfig,
  buildPrefilledGoogleFormUrl,
  submitFeedbackToGoogleForm,
  isGitHubRepoConfigured,
  openExternalCommunityLink,
  copyCommunityText,
} from '../config/community';

const RATING_LABELS = ['', 'Needs work', 'Could be better', 'Good', 'Really good', 'Love it!'];

export default function FeedbackPromptModal({
  open,
  initialRating = 0,
  usageHours = 0,
  previousState = null,
  onClose,
  onSnooze,
  onDismissForever,
  onSubmitRating,
  onOpenSupport,
}) {
  const [rating, setRating] = useState(initialRating);
  const [hoverRating, setHoverRating] = useState(0);
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [deliveryStatus, setDeliveryStatus] = useState('none'); // 'sent' | 'sent-opaque' | 'failed' | 'local-only'
  const [deliveryError, setDeliveryError] = useState('');
  const [copied, setCopied] = useState(false);

  if (!open) return null;

  const activeStar = hoverRating || rating;
  const formCfg = resolveGoogleFormConfig();
  const hasGitHub = isGitHubRepoConfigured();
  const prefilledFormUrl = formCfg.viewUrl
    ? buildPrefilledGoogleFormUrl({ rating, note: note.trim() })
    : '';
  const previouslyRated = Boolean(previousState?.rated && previousState?.rating >= 1);

  const buildGitHubIssueUrl = () => {
    const title = encodeURIComponent(`[App Rating ${rating}/5] Feedback from NatureSide`);
    const safeNote = note.trim() || '(No additional comment provided)';
    const body = encodeURIComponent(
      `**Rating:** ${'★'.repeat(rating)}${'☆'.repeat(5 - rating)} (${rating}/5)\n\n**What I liked / suggestions:**\n${safeNote}`,
    );
    return `${COMMUNITY_CONFIG.githubRepoUrl.replace(/\/+$/, '')}/issues/new?title=${title}&body=${body}`;
  };

  const deliverFeedback = async (chosenRating, cleanNote) => {
    if (!formCfg.configured) {
      setDeliveryStatus('local-only');
      setDeliveryError('');
      onSubmitRating?.(chosenRating, cleanNote, { submittedRemote: false, status: 'local-only' });
      setSubmitted(true);
      return;
    }

    setSubmitting(true);
    setDeliveryError('');
    const result = await submitFeedbackToGoogleForm({ rating: chosenRating, note: cleanNote });
    setSubmitting(false);

    if (result?.ok) {
      const nextStatus = result.opaque ? 'sent-opaque' : 'sent';
      setDeliveryStatus(nextStatus);
      onSubmitRating?.(chosenRating, cleanNote, { submittedRemote: true, status: nextStatus });
    } else {
      setDeliveryStatus('failed');
      setDeliveryError(result?.error || 'Could not reach feedback form');
      onSubmitRating?.(chosenRating, cleanNote, { submittedRemote: false, status: 'failed' });
    }
    setSubmitted(true);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (rating < 1 || submitting) return;
    await deliverFeedback(rating, note.trim());
  };

  const handleRetry = async () => {
    if (rating < 1 || submitting) return;
    await deliverFeedback(rating, note.trim());
  };

  const handleCopyReview = async () => {
    const text = `NatureSide Rating: ${rating}/5\n${note.trim()}`;
    const ok = await copyCommunityText(text.trim());
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  };

  const isSent = deliveryStatus === 'sent' || deliveryStatus === 'sent-opaque';
  const isFailed = deliveryStatus === 'failed';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Rate NatureSide"
      className="fixed inset-0 z-[75] flex items-center justify-center p-4"
      style={{ background: 'var(--md-scrim)', backdropFilter: 'blur(10px)' }}
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) (submitted ? onClose : onSnooze)?.();
      }}
    >
      <div
        className="w-full max-w-md rounded-3xl border p-6 shadow-2xl space-y-5 relative"
        style={{
          background: 'var(--md-surface-container-high)',
          borderColor: 'var(--md-outline-variant)',
          color: 'var(--md-on-surface)',
        }}
      >
        <button
          type="button"
          disabled={submitting}
          onClick={submitted ? onClose : onSnooze}
          aria-label="Close rating prompt"
          className="absolute top-4 right-4 w-8 h-8 rounded-full flex items-center justify-center hover:bg-white/10 cursor-pointer m3-transition disabled:opacity-40"
          style={{ color: 'var(--md-on-surface-variant)' }}
        >
          <X size={16} />
        </button>

        {!submitted ? (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-1 pr-8">
              <div
                className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold"
                style={{
                  background: 'var(--md-primary-container)',
                  color: 'var(--md-on-primary-container)',
                }}
              >
                <Heart size={11} />
                {usageHours >= 1 ? `${usageHours.toFixed(1)}h listened` : 'Rate NatureSide'}
              </div>
              <h2 className="text-lg font-bold tracking-tight pt-1">
                How has NatureSide been so far?
              </h2>
              <p className="text-xs leading-relaxed" style={{ color: 'var(--md-on-surface-variant)' }}>
                {formCfg.configured
                  ? 'Tap a star to rate and send suggestions directly—no account or sign-in required.'
                  : 'Tap a star to rate your experience and let us know what to polish next.'}
              </p>
            </div>

            <div className="flex flex-col items-center gap-2 py-2">
              <div className="flex items-center gap-2">
                {[1, 2, 3, 4, 5].map((star) => {
                  const lit = star <= activeStar;
                  return (
                    <button
                      key={star}
                      type="button"
                      disabled={submitting}
                      aria-label={`Rate ${star} star${star > 1 ? 's' : ''}`}
                      onMouseEnter={() => setHoverRating(star)}
                      onMouseLeave={() => setHoverRating(0)}
                      onClick={() => setRating(star)}
                      className="w-11 h-11 rounded-2xl flex items-center justify-center cursor-pointer m3-transition hover:scale-110 active:scale-95 disabled:opacity-60"
                      style={{
                        background: lit ? 'var(--md-primary-container)' : 'var(--md-surface-container)',
                        color: lit ? '#facc15' : 'var(--md-on-surface-variant)',
                      }}
                    >
                      <Star size={22} fill={lit ? 'currentColor' : 'none'} />
                    </button>
                  );
                })}
              </div>
              <span className="text-xs font-semibold h-4" style={{ color: 'var(--md-primary)' }}>
                {activeStar > 0 ? RATING_LABELS[activeStar] : 'Select a rating'}
              </span>
            </div>

            <div className="space-y-1.5">
              <textarea
                rows={3}
                maxLength={500}
                disabled={submitting}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="How was playback, lyrics, or UI? Any suggestions..."
                aria-label="Feedback notes"
                className="w-full rounded-2xl p-3 text-xs outline-none resize-none border focus:border-[var(--md-primary)] disabled:opacity-60"
                style={{
                  background: 'var(--md-surface-container-low)',
                  borderColor: 'var(--md-outline-variant)',
                  color: 'var(--md-on-surface)',
                }}
              />
              {previouslyRated && (
                <p className="text-[11px] px-1" style={{ color: 'var(--md-on-surface-variant)' }}>
                  Previously rated {previousState.rating}/5 — submitting again sends a new note.
                </p>
              )}
            </div>

            <div className="flex items-center justify-between gap-2 pt-1">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={onSnooze}
                  className="px-3 py-2 rounded-full text-xs font-medium cursor-pointer hover:bg-white/[0.08] disabled:opacity-40"
                  style={{ color: 'var(--md-on-surface-variant)' }}
                >
                  Later
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={onDismissForever}
                  className="px-3 py-2 rounded-full text-xs font-medium cursor-pointer hover:bg-white/[0.08] disabled:opacity-40"
                  style={{ color: 'var(--md-on-surface-variant)' }}
                >
                  No thanks
                </button>
              </div>

              <button
                type="submit"
                disabled={rating < 1 || submitting}
                className="px-5 h-9 rounded-full text-xs font-bold cursor-pointer m3-transition disabled:opacity-40 disabled:cursor-not-allowed hover:brightness-110 inline-flex items-center gap-1.5"
                style={{
                  background: 'var(--md-primary)',
                  color: 'var(--md-on-primary)',
                }}
              >
                {submitting && <Loader2 size={13} className="animate-spin" />}
                {submitting ? 'Sending...' : 'Submit Rating'}
              </button>
            </div>
          </form>
        ) : (
          <div className="space-y-4 text-center py-2">
            <div
              className="w-12 h-12 mx-auto rounded-2xl flex items-center justify-center"
              style={{
                background: isFailed ? 'rgba(245, 158, 11, 0.16)' : 'var(--md-primary-container)',
                color: isFailed ? '#fbbf24' : '#facc15',
              }}
            >
              {isFailed ? <AlertCircle size={24} /> : <Star size={24} fill="currentColor" />}
            </div>

            <div className="space-y-1.5">
              {isSent && (
                <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/15 text-emerald-400">
                  <CheckCircle2 size={12} />
                  Delivered to developer
                </div>
              )}
              {isFailed && (
                <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500/15 text-amber-300">
                  <AlertCircle size={12} />
                  Saved locally · Delivery failed
                </div>
              )}
              <h3 className="text-lg font-bold">
                Thanks for rating NatureSide {rating}/5!
              </h3>
              <p className="text-xs leading-relaxed" style={{ color: 'var(--md-on-surface-variant)' }}>
                {isSent
                  ? rating >= 4
                    ? hasGitHub
                      ? 'Your rating and note were received! Dropping a Star on GitHub also helps others discover NatureSide.'
                      : 'Your rating and note were sent directly. Thank you for helping shape NatureSide!'
                    : hasGitHub
                      ? 'Your feedback was received! You can also open a tracked GitHub Issue if you want follow-up replies.'
                      : 'Your honest rating and note were received so we can improve playback and polish.'
                  : isFailed
                    ? `We saved your rating on this device, but couldn't submit it online (${deliveryError}). You can retry or send via browser.`
                    : hasGitHub
                      ? 'Saved on this device. Use the button below to share your rating on GitHub, or connect Google Form in community.js.'
                      : 'Saved locally on this device. Configure a Google Form link in player-app/src/config/community.js to receive ratings directly.'}
              </p>
            </div>

            <div className="space-y-2 pt-1">
              {isFailed && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={handleRetry}
                    className="flex-1 h-10 rounded-full flex items-center justify-center gap-2 text-xs font-bold cursor-pointer m3-transition hover:brightness-110 disabled:opacity-50"
                    style={{
                      background: 'var(--md-primary)',
                      color: 'var(--md-on-primary)',
                    }}
                  >
                    {submitting ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
                    {submitting ? 'Retrying...' : 'Retry Sending'}
                  </button>
                  {prefilledFormUrl && (
                    <button
                      type="button"
                      onClick={() => openExternalCommunityLink(prefilledFormUrl)}
                      className="flex-1 h-10 rounded-full flex items-center justify-center gap-1.5 text-xs font-semibold cursor-pointer m3-transition hover:bg-white/[0.08] border"
                      style={{
                        background: 'var(--md-surface-container)',
                        borderColor: 'var(--md-outline-variant)',
                      }}
                    >
                      Open Form
                      <ExternalLink size={13} />
                    </button>
                  )}
                </div>
              )}

              {hasGitHub && !isFailed && (
                rating >= 4 ? (
                  <button
                    type="button"
                    onClick={() => openExternalCommunityLink(COMMUNITY_CONFIG.githubRepoUrl)}
                    className="w-full h-10 rounded-full flex items-center justify-center gap-2 text-xs font-bold cursor-pointer m3-transition hover:brightness-110"
                    style={{
                      background: 'var(--md-primary)',
                      color: 'var(--md-on-primary)',
                    }}
                  >
                    <Star size={14} fill="currentColor" />
                    Star NatureSide on GitHub
                    <ExternalLink size={13} />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => openExternalCommunityLink(buildGitHubIssueUrl())}
                    className="w-full h-10 rounded-full flex items-center justify-center gap-2 text-xs font-bold cursor-pointer m3-transition hover:brightness-110"
                    style={{
                      background: 'var(--md-primary)',
                      color: 'var(--md-on-primary)',
                    }}
                  >
                    <MessageSquare size={14} />
                    Send Feedback on GitHub
                    <ExternalLink size={13} />
                  </button>
                )
              )}

              <div className="flex items-center gap-2">
                {note.trim() && (
                  <button
                    type="button"
                    onClick={handleCopyReview}
                    className="flex-1 h-9 rounded-full flex items-center justify-center gap-1.5 text-xs font-semibold cursor-pointer m3-transition hover:bg-white/[0.08] border"
                    style={{
                      background: 'var(--md-surface-container)',
                      borderColor: 'var(--md-outline-variant)',
                    }}
                  >
                    {copied ? <Check size={14} className="text-emerald-400" /> : <Copy size={14} />}
                    {copied ? 'Copied' : 'Copy Note'}
                  </button>
                )}

                {onOpenSupport && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose?.();
                      onOpenSupport();
                    }}
                    className="flex-1 h-9 rounded-full flex items-center justify-center gap-1.5 text-xs font-semibold cursor-pointer m3-transition hover:bg-white/[0.08] border"
                    style={{
                      background: 'var(--md-surface-container)',
                      borderColor: 'var(--md-outline-variant)',
                    }}
                  >
                    <Coffee size={14} />
                    Buy Me a Coffee
                  </button>
                )}

                <button
                  type="button"
                  onClick={onClose}
                  className="flex-1 h-9 rounded-full flex items-center justify-center text-xs font-semibold cursor-pointer hover:bg-white/[0.08]"
                  style={{ color: 'var(--md-on-surface-variant)' }}
                >
                  Done
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
