const fs = require('fs');
const path = require('path');

const VALID_MODES = new Set(['software', 'gpu']);

function getConfigPath(userDataPath) {
  return path.join(userDataPath, 'runtime-config.json');
}

function readRuntimeConfig(userDataPath) {
  const filePath = getConfigPath(userDataPath);
  const base = {
    graphicsMode: 'software', // 'software' (universal low-RAM, works without GPU) | 'gpu' (original hardware GPU)
    autoFallbackFromGpu: false,
    customMusicDir: null,
    lastUpdatedAt: 0,
  };
  try {
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (parsed && VALID_MODES.has(parsed.graphicsMode)) {
        base.graphicsMode = parsed.graphicsMode;
      }
      if (typeof parsed?.autoFallbackFromGpu === 'boolean') {
        base.autoFallbackFromGpu = parsed.autoFallbackFromGpu;
      }
      if (typeof parsed?.customMusicDir === 'string' && parsed.customMusicDir.trim()) {
        base.customMusicDir = path.resolve(parsed.customMusicDir.trim());
      }
      if (Number.isFinite(parsed?.lastUpdatedAt)) {
        base.lastUpdatedAt = parsed.lastUpdatedAt;
      }
    }
  } catch (_) {}
  return base;
}

function resolveMusicDir(userDataPath, defaultDir) {
  const saved = readRuntimeConfig(userDataPath);
  if (typeof saved.customMusicDir === 'string' && saved.customMusicDir.trim()) {
    return path.resolve(saved.customMusicDir.trim());
  }
  return path.resolve(defaultDir);
}

function writeRuntimeConfig(userDataPath, next) {
  const filePath = getConfigPath(userDataPath);
  const current = readRuntimeConfig(userDataPath);
  const merged = {
    ...current,
    ...next,
    lastUpdatedAt: Date.now(),
  };
  if (merged.customMusicDir !== null && merged.customMusicDir !== undefined) {
    const trimmed = String(merged.customMusicDir).trim();
    merged.customMusicDir = trimmed ? path.resolve(trimmed) : null;
  } else {
    merged.customMusicDir = null;
  }
  if (!VALID_MODES.has(merged.graphicsMode)) {
    merged.graphicsMode = 'software';
  }
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(merged, null, 2), 'utf8');
  } catch (_) {}
  return merged;
}

function resolveEffectiveGraphicsMode(userDataPath) {
  const envRaw = String(process.env.NATURESIDE_GPU || '').trim().toLowerCase();
  const saved = readRuntimeConfig(userDataPath);

  let effectiveMode = saved.graphicsMode;
  let envOverride = null;
  if (envRaw === '1' || envRaw === 'on' || envRaw === 'gpu' || envRaw === 'true') {
    effectiveMode = 'gpu';
    envOverride = 'gpu';
  } else if (envRaw === '0' || envRaw === 'off' || envRaw === 'cpu' || envRaw === 'lowram' || envRaw === 'software') {
    effectiveMode = 'software';
    envOverride = 'software';
  }

  return {
    graphicsMode: saved.graphicsMode,
    effectiveMode,
    envOverride,
    autoFallbackFromGpu: saved.autoFallbackFromGpu,
  };
}

function applyStartupChromiumFlags(app, userDataPath) {
  const state = resolveEffectiveGraphicsMode(userDataPath);

  try {
    require('v8').setFlagsFromString('--optimize-for-size');
  } catch (_) {}

  // Common lean caps safe on all PCs
  app.commandLine.appendSwitch('renderer-process-limit', '1');
  app.commandLine.appendSwitch('disk-cache-size', '2097152');
  app.commandLine.appendSwitch('media-cache-size', '2097152');
  app.commandLine.appendSwitch(
    'disable-features',
    'BackForwardCache,SpareRendererForSitePerProcess,Translate,OptimizationHints,MediaRouter'
  );

  if (state.effectiveMode === 'software') {
    app.disableHardwareAcceleration();
    app.commandLine.appendSwitch('enable-low-end-device-mode');
    app.commandLine.appendSwitch('disable-gpu');
    app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
    app.commandLine.appendSwitch('js-flags', '--optimize-for-size --max-old-space-size=64');
  } else {
    app.commandLine.appendSwitch('js-flags', '--optimize-for-size --max-old-space-size=88');
  }

  return state;
}

module.exports = {
  readRuntimeConfig,
  writeRuntimeConfig,
  resolveMusicDir,
  resolveEffectiveGraphicsMode,
  applyStartupChromiumFlags,
};
