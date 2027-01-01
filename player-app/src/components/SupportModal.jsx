import { useState } from 'react';
import { Coffee, Copy, Check, ExternalLink, QrCode, Star, X } from 'lucide-react';
import { COMMUNITY_CONFIG, openExternalCommunityLink, copyCommunityText } from '../config/community';

export default function SupportModal({ open, onClose, onOpenFeedback }) {
  const [qrFailed, setQrFailed] = useState(false);
  const [copied, setCopied] = useState(false);

  if (!open) return null;

  const handleCopy = async () => {
    const ok = await copyCommunityText(COMMUNITY_CONFIG.buyMeACoffeeUrl);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Buy Me a Coffee"
      className="fixed inset-0 z-[75] flex items-center justify-center p-4"
      style={{ background: 'var(--md-scrim)', backdropFilter: 'blur(10px)' }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <div
        className="w-full max-w-sm rounded-3xl border p-6 shadow-2xl space-y-5 relative"
        style={{
          background: 'var(--md-surface-container-high)',
          borderColor: 'var(--md-outline-variant)',
          color: 'var(--md-on-surface)',
        }}
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Close support dialog"
          className="absolute top-4 right-4 w-8 h-8 rounded-full flex items-center justify-center hover:bg-white/10 cursor-pointer m3-transition"
          style={{ color: 'var(--md-on-surface-variant)' }}
        >
          <X size={16} />
        </button>

        <div className="flex items-center gap-3 pr-8">
          <div
            className="w-11 h-11 rounded-2xl flex items-center justify-center shrink-0"
            style={{
              background: 'var(--md-primary-container)',
              color: 'var(--md-on-primary-container)',
            }}
          >
            <Coffee size={22} />
          </div>
          <div>
            <h2 className="text-lg font-bold tracking-tight">Buy Me a Coffee</h2>
            <p className="text-xs" style={{ color: 'var(--md-on-surface-variant)' }}>
              Support open-source NatureSide updates
            </p>
          </div>
        </div>

        <div
          className="rounded-2xl p-4 flex flex-col items-center justify-center gap-2.5 border"
          style={{
            background: 'var(--md-surface-container-low)',
            borderColor: 'var(--md-outline-variant)',
          }}
        >
          {!qrFailed ? (
            <div className="bg-[#0b0b0f] p-2.5 rounded-2xl shadow-sm border border-white/10">
              <img
                src={COMMUNITY_CONFIG.qrImagePath}
                alt="Buy Me a Coffee QR Code"
                onError={() => setQrFailed(true)}
                className="w-44 h-44 object-contain block rounded-xl"
              />
            </div>
          ) : (
            <div
              className="w-44 h-44 rounded-2xl border border-dashed flex flex-col items-center justify-center text-center px-4 gap-2"
              style={{
                borderColor: 'var(--md-outline-variant)',
                color: 'var(--md-on-surface-variant)',
              }}
            >
              <QrCode size={38} className="opacity-70" />
              <p className="text-[11px] leading-snug">
                Drop your QR PNG at <code className="font-mono text-[10px]">player-app/public/support-qr.png</code>
              </p>
            </div>
          )}

          <p className="text-[11px] text-center leading-relaxed" style={{ color: 'var(--md-on-surface-variant)' }}>
            Scan to tip locally via QR, or use Buy Me a Coffee below for cards, Apple Pay &amp; global support.
          </p>
        </div>

        <div className="space-y-2">
          <button
            type="button"
            onClick={() => openExternalCommunityLink(COMMUNITY_CONFIG.buyMeACoffeeUrl)}
            className="w-full h-10 rounded-full flex items-center justify-center gap-2 text-xs font-bold cursor-pointer m3-transition hover:brightness-110 shadow-sm"
            style={{
              background: 'var(--md-primary)',
              color: 'var(--md-on-primary)',
            }}
          >
            <Coffee size={15} />
            Open Buy Me a Coffee
            <ExternalLink size={13} />
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleCopy}
              className="flex-1 h-9 rounded-full flex items-center justify-center gap-1.5 text-xs font-semibold cursor-pointer m3-transition hover:bg-white/[0.08] border"
              style={{
                background: 'var(--md-surface-container)',
                borderColor: 'var(--md-outline-variant)',
                color: 'var(--md-on-surface)',
              }}
            >
              {copied ? <Check size={14} className="text-emerald-400" /> : <Copy size={14} />}
              {copied ? 'Link Copied' : 'Copy Link'}
            </button>

            {onOpenFeedback && (
              <button
                type="button"
                onClick={() => {
                  onClose?.();
                  onOpenFeedback();
                }}
                className="flex-1 h-9 rounded-full flex items-center justify-center gap-1.5 text-xs font-semibold cursor-pointer m3-transition hover:bg-white/[0.08] border"
                style={{
                  background: 'var(--md-surface-container)',
                  borderColor: 'var(--md-outline-variant)',
                  color: 'var(--md-on-surface)',
                }}
              >
                <Star size={14} />
                Rate App
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
