import { getCachedElectronServerUrl, isElectron, resolveElectronServerUrl } from './platform';

const seedHueCache = new Map();
const MAX_CACHE = 80;

// Metrolist CommonTheme.kt DefaultThemeColor (#6750A4 -> hue ~256, sat ~34)
export const DEFAULT_SEED_RGB = [103, 80, 164];

export const EQ_FREQUENCIES = [60, 230, 910, 3600, 14000];

export const EQ_PRESETS = {
  off: { label: 'Off', bands: [0, 0, 0, 0, 0] },
  flat: { label: 'Flat', bands: [0, 0, 0, 0, 0] },
  bass_boost: { label: 'Bass Boost', bands: [6, 4, 0, 0, 1] },
  vocal: { label: 'Vocal', bands: [-2, 1, 4, 3, 1] },
  acoustic: { label: 'Acoustic', bands: [3, 2, 1, 2, 3] },
  pop: { label: 'Pop', bands: [-1, 2, 4, 2, -1] },
  rock: { label: 'Rock', bands: [5, 2, -1, 3, 4] },
  electronic: { label: 'Electronic', bands: [5, 3, 0, 2, 5] },
  late_night: { label: 'Late Night', bands: [-4, 1, 3, 2, -2] },
  custom: { label: 'Custom', bands: [0, 0, 0, 0, 0] },
};

export const LOUDNESS_LEVELS = {
  aggressive: { label: 'Aggressive (-7 LUFS)', targetLufs: -7 },
  loud: { label: 'Loud (-11 LUFS)', targetLufs: -11 },
  balanced: { label: 'Balanced (-14 LUFS)', targetLufs: -14 },
  quiet: { label: 'Quiet (-19 LUFS)', targetLufs: -19 },
};

export function computeNormalizationGain(loudnessDb, enabled = true, level = 'balanced') {
  if (!enabled || !Number.isFinite(Number(loudnessDb))) return 1;
  const target = LOUDNESS_LEVELS[level]?.targetLufs ?? -14;
  // YouTube audioConfig.loudnessDb is referenced relative to -7 LUFS
  const measuredLufs = Number(loudnessDb) - 7;
  const gainDb = Math.max(-15, Math.min(3, target - measuredLufs));
  return Math.pow(10, gainDb / 20);
}

export const DEFAULT_PREFS = {
  themeMode: 'dark', // 'dark' | 'light'
  pureBlack: false,
  dynamicColors: true,
  playerBackgroundStyle: 'gradient', // 'gradient' | 'animated_gradient' | 'blurred_artwork' | 'liquid' | 'solid'
  railExpanded: false,
  roundedPlayButton: false,
  showSpeedDialSurprise: true,
  lyricsAnimationStyle: 'apple', // 'apple' | 'glow' | 'simple'
  lyricsTextAlign: 'center', // 'left' | 'center'
  lyricsTextSize: 'md', // 'sm' | 'md' | 'lg' | 'xl'
  lyricsDuetAlign: true,
  lyricsShowGapDots: true,
  lyricsBlurInactive: false,
  lyricsShowMiniCaption: true,
  lyricsAutoTranslate: false,
  lyricsTranslateLang: 'en',
  lyricsStyleV2: true,
  audioNormalization: true,
  loudnessLevel: 'balanced',
  eqPreset: 'off',
  eqBands: [0, 0, 0, 0, 0],
  crossfadeSec: 0,
  seekStepSec: 10,
  audioOutputDeviceId: '',
  minimizeToTray: false,
};

export function loadMetrolistPrefs() {
  try {
    const raw = localStorage.getItem('metrolist.prefs.v1');
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw);
    if (!parsed.lyricsStyleV2) {
      return {
        ...DEFAULT_PREFS,
        ...parsed,
        lyricsTextAlign: 'center',
        lyricsBlurInactive: false,
        lyricsStyleV2: true,
      };
    }
    return { ...DEFAULT_PREFS, ...parsed };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function saveMetrolistPrefs(prefs) {
  try {
    localStorage.setItem('metrolist.prefs.v1', JSON.stringify(prefs));
  } catch {
    /* ignore */
  }
}

function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0, s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r: h = (g - b) / d + (g < b ? 6 : 0); break;
      case g: h = (b - r) / d + 2; break;
      case b: h = (r - g) / d + 4; break;
    }
    h /= 6;
  }
  return [h * 360, s * 100, l * 100];
}

function hslToHex(h, s, l) {
  const hue = ((h % 360) + 360) % 360 / 360;
  const sat = Math.max(0, Math.min(100, s)) / 100;
  const lig = Math.max(0, Math.min(100, l)) / 100;
  const hue2rgb = (p, q, t) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  let r, g, b;
  if (sat === 0) {
    r = g = b = lig;
  } else {
    const q = lig < 0.5 ? lig * (1 + sat) : lig + sat - lig * sat;
    const p = 2 * lig - q;
    r = hue2rgb(p, q, hue + 1 / 3);
    g = hue2rgb(p, q, hue);
    b = hue2rgb(p, q, hue - 1 / 3);
  }
  return `#${[r, g, b].map((x) => Math.round(x * 255).toString(16).padStart(2, '0')).join('')}`;
}

function hexToRgbTuple(hex) {
  const clean = hex.replace('#', '');
  const n = parseInt(clean, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/**
 * Generates an authentic Material 3 Expressive token map from an RGB seed + theme mode.
 */
export function buildMaterial3Theme(seedRgb = DEFAULT_SEED_RGB, { dark = true, pureBlack = false } = {}) {
  const [r, g, b] = seedRgb || DEFAULT_SEED_RGB;
  const [h, s] = rgbToHsl(r, g, b);
  const sat = Math.min(82, Math.max(36, s));
  const neutralSat = Math.min(16, Math.max(6, sat * 0.14));
  const variantSat = Math.min(24, Math.max(10, sat * 0.24));
  const secHue = (h + 24) % 360;
  const tertHue = (h + 58) % 360;

  if (dark) {
    const primary = hslToHex(h, Math.min(84, sat + 10), 80);
    const primaryRgb = hexToRgbTuple(primary).join(', ');
    const isBlack = Boolean(pureBlack);
    return {
      dark: true,
      seedRgb,
      primary,
      primaryRgb,
      onPrimary: hslToHex(h, Math.min(72, sat), 20),
      primaryContainer: hslToHex(h, Math.min(70, sat), 30),
      onPrimaryContainer: hslToHex(h, Math.min(88, sat + 12), 90),
      secondary: hslToHex(secHue, Math.max(22, sat * 0.45), 78),
      secondaryContainer: hslToHex(secHue, Math.max(26, sat * 0.48), 28),
      onSecondaryContainer: hslToHex(secHue, Math.max(38, sat * 0.6), 90),
      tertiary: hslToHex(tertHue, Math.max(32, sat * 0.55), 80),
      tertiaryContainer: hslToHex(tertHue, Math.max(34, sat * 0.52), 30),
      surfaceContainerLowest: isBlack ? '#000000' : hslToHex(h, neutralSat, 4),
      surface: isBlack ? '#000000' : hslToHex(h, neutralSat, 6.5),
      surfaceContainerLow: isBlack ? '#070709' : hslToHex(h, neutralSat, 9.5),
      surfaceContainer: isBlack ? '#0b0b0f' : hslToHex(h, neutralSat, 11.8),
      surfaceContainerHigh: isBlack ? '#131318' : hslToHex(h, neutralSat, 15.2),
      surfaceContainerHighest: isBlack ? '#1c1c23' : hslToHex(h, neutralSat, 19.5),
      onSurface: hslToHex(h, 12, 92),
      onSurfaceVariant: hslToHex(h, variantSat, 72),
      outlineVariant: hslToHex(h, variantSat, 25),
      scrim: 'rgba(0, 0, 0, 0.62)',
      gradientColors: [
        hslToHex(h, Math.min(75, sat + 6), 24),
        hslToHex(secHue, Math.min(68, sat), 17),
        hslToHex(tertHue, Math.min(62, sat), 12),
      ],
    };
  }

  const primary = hslToHex(h, Math.min(76, sat + 6), 40);
  const primaryRgb = hexToRgbTuple(primary).join(', ');
  return {
    dark: false,
    seedRgb,
    primary,
    primaryRgb,
    onPrimary: '#ffffff',
    primaryContainer: hslToHex(h, Math.min(82, sat + 10), 90),
    onPrimaryContainer: hslToHex(h, Math.min(74, sat), 18),
    secondary: hslToHex(secHue, Math.max(24, sat * 0.45), 40),
    secondaryContainer: hslToHex(secHue, Math.max(36, sat * 0.55), 88),
    onSecondaryContainer: hslToHex(secHue, Math.max(38, sat * 0.55), 16),
    tertiary: hslToHex(tertHue, Math.max(32, sat * 0.55), 42),
    tertiaryContainer: hslToHex(tertHue, Math.max(40, sat * 0.58), 88),
    surfaceContainerLowest: '#ffffff',
    surface: hslToHex(h, neutralSat, 98),
    surfaceContainerLow: hslToHex(h, neutralSat, 95.5),
    surfaceContainer: hslToHex(h, neutralSat, 93.2),
    surfaceContainerHigh: hslToHex(h, neutralSat, 90.2),
    surfaceContainerHighest: hslToHex(h, neutralSat, 86.8),
    onSurface: hslToHex(h, 14, 12),
    onSurfaceVariant: hslToHex(h, variantSat, 34),
    outlineVariant: hslToHex(h, variantSat, 79),
    scrim: 'rgba(0, 0, 0, 0.36)',
    gradientColors: [
      hslToHex(h, Math.min(74, sat + 6), 28),
      hslToHex(secHue, Math.min(68, sat), 20),
      hslToHex(tertHue, Math.min(60, sat), 13),
    ],
  };
}

export const DEFAULT_THEME = buildMaterial3Theme(DEFAULT_SEED_RGB, { dark: true, pureBlack: false });

export function extractSeedFromImage(imageUrl) {
  if (!imageUrl) return Promise.resolve(DEFAULT_SEED_RGB);
  if (seedHueCache.has(imageUrl)) return Promise.resolve(seedHueCache.get(imageUrl));

  return new Promise((resolve) => {
    let objectUrl = null;
    const img = new Image();
    img.onload = () => {
      try {
        const size = 40;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          if (objectUrl) URL.revokeObjectURL(objectUrl);
          return resolve(DEFAULT_SEED_RGB);
        }

        ctx.drawImage(img, 0, 0, size, size);
        const data = ctx.getImageData(0, 0, size, size).data;

        const buckets = Array.from({ length: 24 }, () => ({ count: 0, weight: 0, r: 0, g: 0, b: 0 }));
        for (let i = 0; i < data.length; i += 4) {
          const r = data[i], g = data[i + 1], b = data[i + 2], a = data[i + 3];
          if (a < 128) continue;
          const [h, s, l] = rgbToHsl(r, g, b);
          if (l < 10 || l > 90 || s < 14) continue;
          const idx = Math.min(23, Math.floor((h / 360) * 24));
          const weight = (s / 100) * (1 - Math.abs(l - 50) / 58);
          buckets[idx].count += 1;
          buckets[idx].weight += weight;
          buckets[idx].r += r * weight;
          buckets[idx].g += g * weight;
          buckets[idx].b += b * weight;
        }

        let best = null;
        for (const b of buckets) {
          if (b.weight > 0 && (!best || b.weight > best.weight)) best = b;
        }

        const result = best
          ? [Math.round(best.r / best.weight), Math.round(best.g / best.weight), Math.round(best.b / best.weight)]
          : DEFAULT_SEED_RGB;

        if (seedHueCache.size >= MAX_CACHE) {
          seedHueCache.delete(seedHueCache.keys().next().value);
        }
        seedHueCache.set(imageUrl, result);
        if (objectUrl) URL.revokeObjectURL(objectUrl);
        resolve(result);
      } catch {
        if (objectUrl) URL.revokeObjectURL(objectUrl);
        resolve(DEFAULT_SEED_RGB);
      }
    };
    img.onerror = () => {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      resolve(DEFAULT_SEED_RGB);
    };

    if (imageUrl.startsWith('media://')) {
      fetch(imageUrl)
        .then((r) => (r.ok ? r.blob() : Promise.reject(new Error('not ok'))))
        .then((blob) => {
          objectUrl = URL.createObjectURL(blob);
          img.src = objectUrl;
        })
        .catch(() => resolve(DEFAULT_SEED_RGB));
    } else if (isElectron && imageUrl.startsWith('https://')) {
      const cachedBase = getCachedElectronServerUrl();
      const loadViaProxy = (base) => {
        img.crossOrigin = 'anonymous';
        img.src = base ? `${base}/api/art-proxy?u=${encodeURIComponent(imageUrl)}` : imageUrl;
      };
      if (cachedBase) loadViaProxy(cachedBase);
      else resolveElectronServerUrl().then(loadViaProxy).catch(() => loadViaProxy(''));
    } else {
      img.crossOrigin = 'anonymous';
      img.src = imageUrl;
    }
  });
}

export function applyCssTheme(theme = DEFAULT_THEME) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.dataset.theme = theme.dark ? 'dark' : 'light';

  root.style.setProperty('--md-primary', theme.primary);
  root.style.setProperty('--md-primary-rgb', theme.primaryRgb);
  root.style.setProperty('--md-on-primary', theme.onPrimary);
  root.style.setProperty('--md-primary-container', theme.primaryContainer);
  root.style.setProperty('--md-on-primary-container', theme.onPrimaryContainer);
  root.style.setProperty('--md-secondary', theme.secondary);
  root.style.setProperty('--md-secondary-container', theme.secondaryContainer);
  root.style.setProperty('--md-on-secondary-container', theme.onSecondaryContainer);
  root.style.setProperty('--md-tertiary', theme.tertiary);
  root.style.setProperty('--md-tertiary-container', theme.tertiaryContainer);
  root.style.setProperty('--md-surface-container-lowest', theme.surfaceContainerLowest);
  root.style.setProperty('--md-surface', theme.surface);
  root.style.setProperty('--md-surface-container-low', theme.surfaceContainerLow);
  root.style.setProperty('--md-surface-container', theme.surfaceContainer);
  root.style.setProperty('--md-surface-container-high', theme.surfaceContainerHigh);
  root.style.setProperty('--md-surface-container-highest', theme.surfaceContainerHighest);
  root.style.setProperty('--md-on-surface', theme.onSurface);
  root.style.setProperty('--md-on-surface-variant', theme.onSurfaceVariant);
  root.style.setProperty('--md-outline-variant', theme.outlineVariant);
  root.style.setProperty('--md-scrim', theme.scrim);
  root.style.setProperty('--md-grad-1', theme.gradientColors[0]);
  root.style.setProperty('--md-grad-2', theme.gradientColors[1]);
  root.style.setProperty('--md-grad-3', theme.gradientColors[2]);

  // Legacy CSS vars compatibility for Jam/Stats/Web shell
  root.style.setProperty('--ns-accent', theme.primary);
  root.style.setProperty('--ns-accent-rgb', theme.primaryRgb);
  root.style.setProperty('--ns-accent-soft', `rgba(${theme.primaryRgb}, 0.16)`);
  root.style.setProperty('--ns-accent-glow', `rgba(${theme.primaryRgb}, 0.34)`);
  root.style.setProperty('--ns-tint', `rgba(${theme.primaryRgb}, 0.08)`);
}
