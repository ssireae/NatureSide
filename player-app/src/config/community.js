import { isElectron } from '../utils/platform.js';

export const COMMUNITY_CONFIG = {
  appName: 'NatureSide',
  githubRepoUrl: 'https://github.com/ssireae/NatureSide',
  buyMeACoffeeUrl: 'https://buymeacoffee.com/pandafantazp',
  qrImagePath: './support-qr.png', // Stored at player-app/public/support-qr.png
  googleForm: {
    // Fastest setup (1 paste): In Google Forms click (⋮) -> "Get pre-filled link",
    // fill dummy values for:
    //   1) Rating (Linear scale 1–5 or Short answer)
    //   2) Feedback / Suggestions (Paragraph)
    //   3) Optional App Version / OS (Short answer)
    // then paste that copied link right here:
    prefilledSampleUrl: 'https://docs.google.com/forms/d/e/1FAIpQLSf2GzMEGrsEwiZdrjXTN4H4f2uk4WtVx3sW8JeM8tzv4TSzmg/viewform?usp=pp_url&entry.708346425=5&entry.931317639=test',
    // Or configure the action URL & entry IDs directly:
    actionUrl: 'https://docs.google.com/forms/d/e/1FAIpQLSf2GzMEGrsEwiZdrjXTN4H4f2uk4WtVx3sW8JeM8tzv4TSzmg/formResponse',
    ratingEntry: 'entry.708346425', // "How would you rate your overall experience with the app?" (1–5)
    noteEntry: 'entry.931317639', // "What do you like most about the app?"
    appInfoEntry: '', // optional
  },
  ratingTriggerSeconds: 3.5 * 3600, // Prompt once after ~3.5 hours (3–4h) of active use
  snoozeSeconds: 4 * 3600,
  storageKey: 'natureside_feedback_prompt_v1',
};

function hasPlaceholderToken(raw) {
  const s = String(raw || '').trim();
  return !s || /YOUR_[A-Z0-9_]+/i.test(s);
}

export function normalizeEntryKey(raw) {
  const s = String(raw || '').trim();
  if (hasPlaceholderToken(s)) return '';
  if (/^\d+$/.test(s)) return `entry.${s}`;
  if (/^entry\.\d+$/.test(s)) return s;
  return '';
}

export function normalizeGoogleFormUrls(rawUrl) {
  if (hasPlaceholderToken(rawUrl)) return { actionUrl: '', viewUrl: '' };
  try {
    const parsed = new URL(String(rawUrl).trim());
    if (
      parsed.protocol !== 'https:' ||
      parsed.hostname !== 'docs.google.com' ||
      !parsed.pathname.startsWith('/forms/')
    ) {
      return { actionUrl: '', viewUrl: '' };
    }

    let basePath = parsed.pathname.replace(/\/+$/, '');
    if (basePath.endsWith('/formResponse') || basePath.endsWith('/viewform') || basePath.endsWith('/prefill') || basePath.endsWith('/edit')) {
      basePath = basePath.replace(/\/(formResponse|viewform|prefill|edit)$/, '');
    } else if (!/^\/forms\/d\/(?:e\/)?[A-Za-z0-9_-]+$/.test(basePath)) {
      return { actionUrl: '', viewUrl: '' };
    }

    const origin = parsed.origin;
    return {
      actionUrl: `${origin}${basePath}/formResponse`,
      viewUrl: `${origin}${basePath}/viewform`,
    };
  } catch {
    return { actionUrl: '', viewUrl: '' };
  }
}

export function resolveGoogleFormConfig(rawForm = COMMUNITY_CONFIG.googleForm) {
  const cfg = rawForm || {};
  let urls = normalizeGoogleFormUrls(cfg.actionUrl);
  let extractedEntries = [];

  if (!hasPlaceholderToken(cfg.prefilledSampleUrl)) {
    const sampleUrls = normalizeGoogleFormUrls(cfg.prefilledSampleUrl);
    if (!urls.actionUrl && sampleUrls.actionUrl) {
      urls = sampleUrls;
    }
    try {
      const sampleParsed = new URL(String(cfg.prefilledSampleUrl).trim());
      for (const [key] of sampleParsed.searchParams.entries()) {
        const normalized = normalizeEntryKey(key);
        if (normalized && !extractedEntries.includes(normalized)) {
          extractedEntries.push(normalized);
        }
      }
    } catch { /* ignore invalid prefilledSampleUrl */ }
  }

  const ratingEntry = normalizeEntryKey(cfg.ratingEntry) || extractedEntries[0] || '';
  const noteEntry = normalizeEntryKey(cfg.noteEntry) || (extractedEntries[1] && extractedEntries[1] !== ratingEntry ? extractedEntries[1] : '');
  const appInfoEntry = normalizeEntryKey(cfg.appInfoEntry) || (extractedEntries[2] && extractedEntries[2] !== ratingEntry && extractedEntries[2] !== noteEntry ? extractedEntries[2] : '');

  return {
    configured: Boolean(urls.actionUrl && ratingEntry),
    actionUrl: urls.actionUrl,
    viewUrl: urls.viewUrl,
    ratingEntry,
    noteEntry,
    appInfoEntry,
  };
}

export function buildPrefilledGoogleFormUrl({ rating, note, appInfo } = {}, rawForm = COMMUNITY_CONFIG.googleForm) {
  const resolved = resolveGoogleFormConfig(rawForm);
  if (!resolved.viewUrl) return '';
  try {
    const url = new URL(resolved.viewUrl);
    url.searchParams.set('usp', 'pp_url');
    if (resolved.ratingEntry && rating >= 1) {
      url.searchParams.set(resolved.ratingEntry, String(rating));
    }
    const cleanNote = String(note || '').trim();
    if (resolved.noteEntry && cleanNote) {
      url.searchParams.set(resolved.noteEntry, cleanNote.slice(0, 2000));
    }
    const cleanAppInfo = String(appInfo || '').trim();
    if (resolved.appInfoEntry && cleanAppInfo) {
      url.searchParams.set(resolved.appInfoEntry, cleanAppInfo);
    }
    return url.toString();
  } catch {
    return '';
  }
}

export async function submitFeedbackToGoogleForm({ rating, note } = {}, rawForm = COMMUNITY_CONFIG.googleForm) {
  const resolved = resolveGoogleFormConfig(rawForm);
  if (!resolved.configured) {
    return { ok: false, notConfigured: true, error: 'Google Form is not configured yet' };
  }

  const fields = {
    [resolved.ratingEntry]: String(rating),
  };
  const cleanNote = String(note || '').trim().slice(0, 2000);
  if (resolved.noteEntry && cleanNote) {
    fields[resolved.noteEntry] = cleanNote;
  }

  if (isElectron && window.api?.community?.submitFeedback) {
    return window.api.community.submitFeedback({
      actionUrl: resolved.actionUrl,
      fields,
      appInfoEntry: resolved.appInfoEntry,
    });
  }

  try {
    const body = new URLSearchParams(fields);
    if (resolved.appInfoEntry && typeof navigator !== 'undefined') {
      body.set(resolved.appInfoEntry, `${COMMUNITY_CONFIG.appName} (Web)`);
    }
    await fetch(resolved.actionUrl, {
      method: 'POST',
      mode: 'no-cors',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body: body.toString(),
    });
    return { ok: true, opaque: true };
  } catch (err) {
    return { ok: false, error: err?.message || 'Network request failed' };
  }
}

export function isGitHubRepoConfigured(url = COMMUNITY_CONFIG.githubRepoUrl) {
  if (hasPlaceholderToken(url)) return false;
  try {
    const parsed = new URL(String(url).trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function openExternalCommunityLink(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return;
    if (isElectron && window.api?.openExternalUrl) {
      window.api.openExternalUrl(parsed.toString());
    } else {
      window.open(parsed.toString(), '_blank', 'noopener,noreferrer');
    }
  } catch { /* ignore invalid urls */ }
}

export function copyCommunityText(text) {
  try {
    if (isElectron && window.api?.copyText) {
      window.api.copyText(text);
      return Promise.resolve(true);
    }
    if (navigator.clipboard?.writeText) {
      return navigator.clipboard.writeText(text).then(() => true).catch(() => false);
    }
  } catch { /* ignore */ }
  return Promise.resolve(false);
}

const DEFAULT_FEEDBACK_STATE = {
  accumulatedSec: 0,
  rated: false,
  rating: null,
  note: '',
  submittedRemote: false,
  lastDeliveryStatus: 'none',
  dismissedForever: false,
  snoozeUntilSec: 0,
  updatedAt: 0,
};

export function loadFeedbackState() {
  try {
    const raw = localStorage.getItem(COMMUNITY_CONFIG.storageKey);
    if (!raw) return { ...DEFAULT_FEEDBACK_STATE };
    const parsed = JSON.parse(raw);
    return {
      ...DEFAULT_FEEDBACK_STATE,
      ...parsed,
      accumulatedSec: Math.max(0, Number(parsed?.accumulatedSec) || 0),
      snoozeUntilSec: Math.max(0, Number(parsed?.snoozeUntilSec) || 0),
    };
  } catch {
    return { ...DEFAULT_FEEDBACK_STATE };
  }
}

export function saveFeedbackState(next) {
  try {
    localStorage.setItem(COMMUNITY_CONFIG.storageKey, JSON.stringify({
      ...DEFAULT_FEEDBACK_STATE,
      ...next,
      updatedAt: Date.now(),
    }));
  } catch { /* ignore storage quota errors */ }
}
