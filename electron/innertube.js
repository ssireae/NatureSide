const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const YTM_ORIGIN = 'https://music.youtube.com';
const YTM_BASE = `${YTM_ORIGIN}/youtubei/v1`;

const CLIENTS = {
  WEB_REMIX: {
    clientName: 'WEB_REMIX',
    clientVersion: '1.20260401.01.00',
    clientId: '67',
    hl: 'en',
    gl: 'US',
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
  },
  ANDROID_VR: {
    clientName: 'ANDROID_VR',
    clientVersion: '1.60.19',
    clientId: '28',
    androidSdkVersion: 32,
    osName: 'Android',
    osVersion: '12L',
    deviceMake: 'Oculus',
    deviceModel: 'Quest 3',
    hl: 'en',
    gl: 'US',
    userAgent: 'com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip',
  },
  IOS: {
    clientName: 'IOS',
    clientVersion: '20.10.4',
    clientId: '5',
    deviceMake: 'Apple',
    deviceModel: 'iPhone16,2',
    osName: 'iPhone',
    osVersion: '18.3.1.22D72',
    hl: 'en',
    gl: 'US',
    userAgent: 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_1 like Mac OS X;)',
  },
  VISIONOS: {
    clientName: 'VISIONOS',
    clientVersion: '0.1',
    clientId: '101',
    osName: 'visionOS',
    osVersion: '2.0',
    hl: 'en',
    gl: 'US',
    userAgent: 'com.apple.visionos.youtube/0.1 (Apple Vision Pro; U; CPU OS 2_0 like Mac OS X)',
  },
};

const SEARCH_FILTER_PARAMS = {
  all: null,
  songs: 'EgWKAQIIAWoKEAkQBRAKEAMQBA%3D%3D',
  videos: 'EgWKAQIQAWoKEAkQChAFEAMQBA%3D%3D',
  albums: 'EgWKAQIYAWoKEAkQChAFEAMQBA%3D%3D',
  artists: 'EgWKAQIgAWoKEAkQChAFEAMQBA%3D%3D',
  playlists: 'EgeKAQQoADgBagwQDhAKEAMQBRAJEAQ%3D',
  featured_playlists: 'EgeKAQQoADgBagwQDhAKEAMQBRAJEAQ%3D',
  community_playlists: 'EgeKAQQoAEABagoQAxAEEAoQCRAF',
  podcasts: 'EgWKAQJQAWoKEAkQChAFEAMQBA%3D%3D',
  episodes: 'EgWKAQJIAWoKEAkQChAFEAMQBA%3D%3D',
};

let cachedVisitorData = null;

function parseNetscapeCookies(text) {
  const cookies = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split('\t');
    if (parts.length >= 7) {
      cookies.push({ domain: parts[0], name: parts[5], value: parts[6] });
    }
  }
  return cookies;
}

function parseCookieHeader(cookieHeader) {
  const map = new Map();
  if (!cookieHeader) return map;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const name = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (name) map.set(name, val);
  }
  return map;
}

function computeSapisidHash(sapisid, origin = YTM_ORIGIN) {
  if (!sapisid) return null;
  const ts = Math.floor(Date.now() / 1000);
  const digest = crypto.createHash('sha1').update(`${ts} ${sapisid} ${origin}`).digest('hex');
  return `SAPISIDHASH ${ts}_${digest}`;
}

function loadAuthContext({ userDataPath, resourcesPath } = {}) {
  const dirs = [userDataPath, resourcesPath, path.join(__dirname, '..')].filter(Boolean);
  let cookieHeader = '';
  let authUser = '0';

  for (const dir of dirs) {
    const browserJsonPath = path.join(dir, 'browser.json');
    if (fs.existsSync(browserJsonPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(browserJsonPath, 'utf8'));
        if (parsed && parsed.cookie) {
          cookieHeader = parsed.cookie;
          authUser = parsed['x-goog-authuser'] || '0';
          break;
        }
      } catch (_) {}
    }
  }

  if (!cookieHeader) {
    for (const dir of dirs) {
      const cookiesPath = path.join(dir, 'cookies.txt');
      if (fs.existsSync(cookiesPath)) {
        try {
          const parsed = parseNetscapeCookies(fs.readFileSync(cookiesPath, 'utf8'));
          const yt = parsed.filter((c) => c.domain.includes('youtube.com') || c.domain.includes('google.com'));
          if (yt.length) {
            cookieHeader = yt.map((c) => `${c.name}=${c.value}`).join('; ');
            break;
          }
        } catch (_) {}
      }
    }
  }

  const cookieMap = parseCookieHeader(cookieHeader);
  const sapisid = cookieMap.get('__Secure-3PAPISID') || cookieMap.get('SAPISID') || '';
  const hasAuth = Boolean(sapisid && cookieHeader);
  return {
    hasAuth,
    cookieHeader,
    sapisid,
    authUser,
  };
}

function withThumbSize(url, size = 'w240-h240-l90-rj') {
  if (!url) return '';
  if (url.includes('googleusercontent.com') || url.includes('ggpht.com')) {
    return url.replace(/=w\d+-h\d+[^?#]*$/, `=${size}`).replace(/=s\d+[^?#]*$/, `=${size}`);
  }
  return url;
}

function pickThumbnail(obj, size = 'w240-h240-l90-rj') {
  const thumbs =
    obj?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails ||
    obj?.thumbnail?.thumbnails ||
    obj?.thumbnails ||
    obj?.thumbnailRenderer?.musicThumbnailRenderer?.thumbnail?.thumbnails ||
    [];
  if (!Array.isArray(thumbs) || thumbs.length === 0) return '';
  const best = thumbs[thumbs.length - 1]?.url || '';
  return withThumbSize(best, size);
}

function runsToText(obj) {
  if (!obj) return '';
  if (typeof obj === 'string') return obj;
  if (obj.simpleText) return obj.simpleText;
  if (Array.isArray(obj.runs)) return obj.runs.map((r) => r.text || '').join('');
  return obj.text || '';
}

function parseDurationSeconds(text) {
  if (!text || typeof text !== 'string') return 0;
  const trimmed = text.trim();
  if (!/^\d{1,2}(:\d{2}){1,2}$/.test(trimmed)) return 0;
  const parts = trimmed.split(':').map(Number);
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

function hasExplicitBadge(obj) {
  const badges = [...(obj?.badges || []), ...(obj?.subtitleBadges || [])];
  return badges.some(
    (b) => b?.musicInlineBadgeRenderer?.icon?.iconType === 'MUSIC_EXPLICIT_BADGE'
  );
}

function extractMenuRadioEndpoints(menuObj) {
  let shufflePlaylistId = null;
  let shuffleParams = null;
  let mixPlaylistId = null;
  let mixParams = null;
  const items = menuObj?.menuRenderer?.items || [];
  for (const entry of items) {
    const nav = entry?.menuNavigationItemRenderer;
    if (!nav) continue;
    const iconType = nav.icon?.iconType || '';
    const wpe = nav.navigationEndpoint?.watchPlaylistEndpoint;
    if (!wpe?.playlistId) continue;
    if (iconType === 'MUSIC_SHUFFLE' && !shufflePlaylistId) {
      shufflePlaylistId = wpe.playlistId;
      shuffleParams = wpe.params || null;
    } else if (iconType === 'MIX' && !mixPlaylistId) {
      mixPlaylistId = wpe.playlistId;
      mixParams = wpe.params || null;
    }
  }
  return { shufflePlaylistId, shuffleParams, mixPlaylistId, mixParams };
}

function splitMetadataRuns(runs = []) {
  const artistsList = [];
  let album = '';
  let albumId = null;
  let duration = 0;
  let playCountText = '';
  let audienceText = '';
  let year = '';
  let typeLabel = '';
  const subtitleParts = [];

  for (const r of runs) {
    const t = (r.text || '').trim();
    if (!t || t === '•' || t === '·' || t === ',' || t === '&') continue;
    const dur = parseDurationSeconds(t);
    if (dur > 0) {
      duration = dur;
      continue;
    }
    const browseEp = r?.navigationEndpoint?.browseEndpoint;
    const pageType =
      browseEp?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType || '';
    if (pageType.includes('ARTIST')) {
      artistsList.push({ name: t, browseId: browseEp?.browseId || null });
      continue;
    }
    if (pageType.includes('ALBUM')) {
      album = t;
      albumId = browseEp?.browseId || null;
      continue;
    }
    if (/^(song|video|single|ep|album|playlist|artist|podcast|episode|profile)$/i.test(t) && !typeLabel) {
      typeLabel = t;
      continue;
    }
    if (/^\d[\d.,]*[KMB]?\s+(plays|views|listens)$/i.test(t)) {
      playCountText = t;
      continue;
    }
    if (/^\d[\d.,]*[KMB]?\s+(monthly audience|subscribers|listeners)$/i.test(t)) {
      audienceText = t;
      continue;
    }
    if (/^\d{4}$/.test(t)) {
      year = t;
      continue;
    }
    subtitleParts.push({
      text: t,
      browseId: browseEp?.browseId || null,
      pageType,
    });
  }

  return {
    artistsList,
    artists: artistsList.map((a) => a.name),
    album,
    albumId,
    duration,
    playCountText,
    audienceText,
    year,
    typeLabel,
    subtitleParts: subtitleParts.map((p) => p.text),
    subtitleMeta: subtitleParts,
  };
}

function parseResponsiveItem(r, fallbackArtist = '') {
  if (!r) return null;
  const flexCols = r.flexColumns || [];
  const fixedCols = r.fixedColumns || [];
  const titleObj = flexCols[0]?.musicResponsiveListItemFlexColumnRenderer?.text;
  const title = runsToText(titleObj);
  if (!title) return null;

  const titleNav = titleObj?.runs?.[0]?.navigationEndpoint;
  const overlayNav =
    r.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playNavigationEndpoint;
  const watchEndpoint =
    r.navigationEndpoint?.watchEndpoint ||
    titleNav?.watchEndpoint ||
    overlayNav?.watchEndpoint;
  const browseEndpoint = r.navigationEndpoint?.browseEndpoint || titleNav?.browseEndpoint;

  const videoId = r.playlistItemData?.videoId || watchEndpoint?.videoId || null;
  const browseId = browseEndpoint?.browseId || null;
  const pageType =
    browseEndpoint?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType || '';
  const musicVideoType =
    watchEndpoint?.watchEndpointMusicSupportedConfigs?.watchEndpointMusicConfig?.musicVideoType || '';

  const col1Runs = flexCols[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || [];
  const col2Runs = flexCols[2]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || [];
  const fixedDurText = runsToText(fixedCols[0]?.musicResponsiveListItemFixedColumnRenderer?.text);

  const meta1 = splitMetadataRuns(col1Runs);
  const meta2 = splitMetadataRuns(col2Runs);
  const duration = parseDurationSeconds(fixedDurText) || meta1.duration || meta2.duration || 0;
  const playCountText = meta1.playCountText || meta2.playCountText || '';
  const audienceText = meta1.audienceText || meta2.audienceText || '';
  const year = meta1.year || meta2.year || '';
  const typeLabel = meta1.typeLabel || meta2.typeLabel || '';
  const explicit = hasExplicitBadge(r);

  let artistsList = meta1.artistsList.length ? meta1.artistsList : meta2.artistsList;
  if (artistsList.length === 0) {
    const cleaned = meta1.subtitleMeta.filter(
      (p) => !/^(song|video|single|ep|album|playlist|artist|podcast|episode|profile|\d+\s*(views|plays|songs|tracks|episodes)|\d{4})$/i.test(p.text)
    );
    if (cleaned.length > 0) {
      artistsList = [{ name: cleaned[0].text, browseId: cleaned[0].browseId || null }];
    } else if (fallbackArtist) {
      artistsList = [{ name: fallbackArtist, browseId: null }];
    }
  }
  const artist = artistsList.map((a) => a.name).join(', ');
  const artistId = artistsList[0]?.browseId || null;

  const album = meta1.album || meta2.album || '';
  const albumId = meta1.albumId || meta2.albumId || null;

  const isEpisode = typeLabel.toLowerCase() === 'episode' || musicVideoType.includes('PODCAST_EPISODE');
  const isVideo =
    !isEpisode &&
    (typeLabel.toLowerCase() === 'video' ||
      musicVideoType === 'MUSIC_VIDEO_TYPE_OMV' ||
      musicVideoType === 'MUSIC_VIDEO_TYPE_UGC' ||
      musicVideoType === 'MUSIC_VIDEO_TYPE_OFFICIAL_SOURCE_MUSIC');

  const thumbnail = pickThumbnail(r, isVideo ? 'w320-h180-l90-rj' : 'w200-h200-l90-rj');
  const thumbnailLarge = pickThumbnail(r, isVideo ? 'w480-h270-l90-rj' : 'w400-h400-l90-rj');

  if (videoId) {
    return {
      type: isEpisode ? 'episode' : isVideo ? 'video' : 'song',
      isVideo,
      aspectRatio: isVideo ? 'video' : 'square',
      id: videoId,
      videoId,
      title,
      artist: artist || 'YouTube Music',
      artistId,
      artistsList,
      album,
      albumId,
      duration,
      playCountText,
      explicit,
      thumbnail,
      thumbnailLarge,
      playlistId: watchEndpoint?.playlistId || null,
    };
  }

  if (browseId) {
    let type = 'playlist';
    if (pageType.includes('PODCAST')) type = 'podcast';
    else if (pageType.includes('ALBUM') || /^(album|single|ep)$/i.test(typeLabel)) type = 'album';
    else if (pageType.includes('ARTIST') || typeLabel.toLowerCase() === 'artist') type = 'artist';
    else if (pageType.includes('USER_CHANNEL') || typeLabel.toLowerCase() === 'profile') type = 'profile';

    const menuRadios = extractMenuRadioEndpoints(r.menu);
    const fullSubtitle = runsToText(flexCols[1]?.musicResponsiveListItemFlexColumnRenderer?.text);
    return {
      type,
      subType: typeLabel || '',
      id: browseId,
      browseId,
      params: browseEndpoint?.params || null,
      title,
      subtitle: fullSubtitle || artist || audienceText,
      artist: artist || '',
      artistId,
      artistsList,
      year,
      audienceText,
      explicit,
      ...menuRadios,
      thumbnail,
      thumbnailLarge,
    };
  }

  return null;
}

function parseTwoRowItem(r) {
  if (!r) return null;
  const title = runsToText(r.title);
  if (!title) return null;
  const subtitle = runsToText(r.subtitle);
  const nav = r.navigationEndpoint || r.thumbnailOverlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playNavigationEndpoint;
  const watchEndpoint = nav?.watchEndpoint;
  const browseEndpoint = nav?.browseEndpoint;
  const videoId = watchEndpoint?.videoId || null;
  const browseId = browseEndpoint?.browseId || null;
  const pageType =
    browseEndpoint?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType || '';

  const thumbnail = pickThumbnail(r, 'w200-h200-l90-rj');
  const thumbnailLarge = pickThumbnail(r, 'w400-h400-l90-rj');

  if (videoId) {
    const subParts = subtitle.split('•').map((s) => s.trim()).filter(Boolean);
    const artist = subParts.find((p) => !/^(song|video)$/i.test(p)) || subtitle || 'YouTube Music';
    return {
      type: 'song',
      id: videoId,
      videoId,
      title,
      artist,
      duration: 0,
      thumbnail,
      thumbnailLarge,
      playlistId: watchEndpoint?.playlistId || null,
    };
  }

  if (browseId) {
    let type = 'playlist';
    if (pageType.includes('ALBUM')) type = 'album';
    else if (pageType.includes('ARTIST')) type = 'artist';
    return {
      type,
      id: browseId,
      browseId,
      params: browseEndpoint?.params || null,
      title,
      subtitle,
      thumbnail,
      thumbnailLarge,
    };
  }

  return null;
}

function parseNavButtonItem(r) {
  if (!r) return null;
  const title = runsToText(r.buttonText);
  const browseEndpoint = r.clickCommand?.browseEndpoint;
  if (!title || !browseEndpoint?.browseId) return null;
  const rawColor = r.solid?.leftStripeColor;
  const stripeHex =
    typeof rawColor === 'number'
      ? `#${(rawColor & 0x00ffffff).toString(16).padStart(6, '0')}`
      : null;
  return {
    type: 'mood',
    id: `${browseEndpoint.browseId}:${browseEndpoint.params || title}`,
    browseId: browseEndpoint.browseId,
    params: browseEndpoint.params || null,
    title,
    color: stripeHex,
  };
}

function parseItem(wrapper, fallbackArtist = '') {
  if (!wrapper) return null;
  if (wrapper.musicResponsiveListItemRenderer) {
    return parseResponsiveItem(wrapper.musicResponsiveListItemRenderer, fallbackArtist);
  }
  if (wrapper.musicTwoRowItemRenderer) {
    return parseTwoRowItem(wrapper.musicTwoRowItemRenderer);
  }
  if (wrapper.musicNavigationButtonRenderer) {
    return parseNavButtonItem(wrapper.musicNavigationButtonRenderer);
  }
  return null;
}

async function innertubeRequest(endpoint, body, { client = CLIENTS.WEB_REMIX, useAuth = true, auth = null, timeoutMs = 10000 } = {}) {
  const headers = {
    'Content-Type': 'application/json',
    'User-Agent': client.userAgent,
    'X-YouTube-Client-Name': client.clientId,
    'X-YouTube-Client-Version': client.clientVersion,
    Origin: YTM_ORIGIN,
    Referer: `${YTM_ORIGIN}/`,
  };

  if (cachedVisitorData) {
    headers['X-Goog-Visitor-Id'] = cachedVisitorData;
  }

  if (useAuth && auth?.hasAuth) {
    const authHeader = computeSapisidHash(auth.sapisid);
    if (authHeader) {
      headers.Authorization = authHeader;
      headers.Cookie = auth.cookieHeader;
      headers['X-Origin'] = YTM_ORIGIN;
      headers['X-Goog-AuthUser'] = auth.authUser || '0';
    }
  }

  const contextClient = {
    clientName: client.clientName,
    clientVersion: client.clientVersion,
    hl: client.hl,
    gl: client.gl,
  };
  if (client.androidSdkVersion) contextClient.androidSdkVersion = client.androidSdkVersion;
  if (client.osName) contextClient.osName = client.osName;
  if (client.osVersion) contextClient.osVersion = client.osVersion;
  if (client.deviceMake) contextClient.deviceMake = client.deviceMake;
  if (client.deviceModel) contextClient.deviceModel = client.deviceModel;
  if (cachedVisitorData && (!useAuth || !auth?.hasAuth)) {
    contextClient.visitorData = cachedVisitorData;
  }

  const payload = {
    context: { client: contextClient },
    ...body,
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${YTM_BASE}/${endpoint}?prettyPrint=false`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (!res.ok) {
      const err = new Error(`InnerTube ${endpoint} HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    const json = await res.json();
    const vd = json?.responseContext?.visitorData;
    if (vd && typeof vd === 'string') cachedVisitorData = vd;
    return json;
  } finally {
    clearTimeout(timer);
  }
}

function findSectionList(data) {
  return (
    data?.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer ||
    data?.contents?.twoColumnBrowseResultsRenderer?.secondaryContents?.sectionListRenderer ||
    data?.contents?.twoColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer ||
    data?.continuationContents?.sectionListContinuation ||
    null
  );
}

function parseShelves(contents = []) {
  const sections = [];
  for (const entry of contents) {
    const carousel = entry.musicCarouselShelfRenderer;
    if (carousel) {
      const header = carousel.header?.musicCarouselShelfBasicHeaderRenderer;
      const title = runsToText(header?.title) || 'Featured';
      const moreNav = header?.moreContentButton?.buttonRenderer?.navigationEndpoint?.browseEndpoint;
      const items = (carousel.contents || []).map((c) => parseItem(c)).filter(Boolean);
      if (items.length) {
        sections.push({
          title,
          browseId: moreNav?.browseId || null,
          params: moreNav?.params || null,
          items,
        });
      }
      continue;
    }
    const shelf = entry.musicShelfRenderer;
    if (shelf) {
      const title = runsToText(shelf.title) || 'Songs';
      const moreNav = shelf.bottomEndpoint?.browseEndpoint;
      const items = (shelf.contents || []).map((c) => parseItem(c)).filter(Boolean);
      if (items.length) {
        sections.push({
          title,
          browseId: moreNav?.browseId || null,
          params: moreNav?.params || null,
          items,
        });
      }
      continue;
    }
    const grid = entry.gridRenderer;
    if (grid) {
      const title = runsToText(grid.header?.gridHeaderRenderer?.title) || 'Browse';
      const items = (grid.items || []).map((c) => parseItem(c)).filter(Boolean);
      if (items.length) sections.push({ title, items });
    }
  }
  return sections;
}

async function getHome({ browseId = 'FEmusic_home', params = null, continuation = null, authOpts = {} } = {}) {
  const auth = loadAuthContext(authOpts);
  const body = continuation ? { continuation } : { browseId, ...(params ? { params } : {}) };
  let data;
  try {
    data = await innertubeRequest('browse', body, { auth, useAuth: auth.hasAuth });
  } catch (err) {
    // Retry unauthenticated if cookies rejected
    if (auth.hasAuth && (err.status === 401 || err.status === 403)) {
      data = await innertubeRequest('browse', body, { useAuth: false });
    } else {
      throw err;
    }
  }

  const sectionList = findSectionList(data);
  const chips = (sectionList?.header?.chipCloudRenderer?.chips || [])
    .map((c) => {
      const cr = c.chipCloudChipRenderer;
      const label = runsToText(cr?.text);
      const nav = cr?.navigationEndpoint?.browseEndpoint;
      if (!label) return null;
      return {
        label,
        browseId: nav?.browseId || 'FEmusic_home',
        params: nav?.params || null,
        selected: Boolean(cr?.isSelected),
      };
    })
    .filter(Boolean);

  const sections = parseShelves(sectionList?.contents || []);
  const nextContinuation = sectionList?.continuations?.[0]?.nextContinuationData?.continuation || null;
  return { chips, sections, continuation: nextContinuation };
}

async function getExplore({ authOpts = {} } = {}) {
  return getHome({ browseId: 'FEmusic_explore', authOpts });
}

function parseCardShelf(card) {
  if (!card) return null;
  const title = runsToText(card.title);
  if (!title) return null;

  const nav = card.onTap || card.title?.runs?.[0]?.navigationEndpoint;
  const watchEndpoint = nav?.watchEndpoint;
  const browseEndpoint = nav?.browseEndpoint;
  const videoId = watchEndpoint?.videoId || null;
  const browseId = browseEndpoint?.browseId || null;
  const pageType =
    browseEndpoint?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType || '';
  const musicVideoType =
    watchEndpoint?.watchEndpointMusicSupportedConfigs?.watchEndpointMusicConfig?.musicVideoType || '';

  const subtitleRuns = card.subtitle?.runs || [];
  const meta = splitMetadataRuns(subtitleRuns);
  const fullSubtitle = runsToText(card.subtitle);
  const explicit = hasExplicitBadge(card);

  let artistsList = meta.artistsList;
  if (artistsList.length === 0 && meta.subtitleParts.length > 0 && browseId?.startsWith('UC') === false) {
    artistsList = [{ name: meta.subtitleParts[0], browseId: meta.subtitleMeta[0]?.browseId || null }];
  }
  const artist = artistsList.map((a) => a.name).join(', ');
  const artistId = artistsList[0]?.browseId || null;

  let shufflePlaylistId = null;
  let shuffleParams = null;
  let mixPlaylistId = null;
  let mixParams = null;
  for (const btn of card.buttons || []) {
    const br = btn?.buttonRenderer;
    const wpe = br?.command?.watchPlaylistEndpoint || br?.navigationEndpoint?.watchPlaylistEndpoint;
    if (!wpe?.playlistId) continue;
    const iconType = br.icon?.iconType || '';
    const label = (runsToText(br.text) || '').toLowerCase();
    if (iconType === 'MUSIC_SHUFFLE' || label.includes('shuffle')) {
      shufflePlaylistId = wpe.playlistId;
      shuffleParams = wpe.params || null;
    } else if (iconType === 'MIX' || label.includes('mix')) {
      mixPlaylistId = wpe.playlistId;
      mixParams = wpe.params || null;
    }
  }
  if (!shufflePlaylistId || !mixPlaylistId) {
    const menuRadios = extractMenuRadioEndpoints(card.menu);
    shufflePlaylistId = shufflePlaylistId || menuRadios.shufflePlaylistId;
    shuffleParams = shuffleParams || menuRadios.shuffleParams;
    mixPlaylistId = mixPlaylistId || menuRadios.mixPlaylistId;
    mixParams = mixParams || menuRadios.mixParams;
  }

  let mainItem = null;
  if (videoId) {
    const isVideo =
      meta.typeLabel.toLowerCase() === 'video' ||
      (musicVideoType && musicVideoType !== 'MUSIC_VIDEO_TYPE_ATV');
    mainItem = {
      type: isVideo ? 'video' : 'song',
      isVideo,
      aspectRatio: isVideo ? 'video' : 'square',
      id: videoId,
      videoId,
      title,
      artist: artist || 'YouTube Music',
      artistId,
      artistsList,
      album: meta.album || '',
      albumId: meta.albumId || null,
      duration: meta.duration || 0,
      playCountText: meta.playCountText || '',
      explicit,
      thumbnail: pickThumbnail(card, isVideo ? 'w320-h180-l90-rj' : 'w200-h200-l90-rj'),
      thumbnailLarge: pickThumbnail(card, isVideo ? 'w480-h270-l90-rj' : 'w400-h400-l90-rj'),
      playlistId: watchEndpoint?.playlistId || null,
    };
  } else if (browseId) {
    let type = 'playlist';
    if (pageType.includes('PODCAST')) type = 'podcast';
    else if (pageType.includes('ALBUM') || /^(album|single|ep)$/i.test(meta.typeLabel)) type = 'album';
    else if (pageType.includes('ARTIST') || browseId.startsWith('UC') || meta.typeLabel.toLowerCase() === 'artist') type = 'artist';

    mainItem = {
      type,
      subType: meta.typeLabel || '',
      id: browseId,
      browseId,
      params: browseEndpoint?.params || null,
      title,
      subtitle: fullSubtitle || artist || meta.audienceText,
      artist,
      artistId,
      artistsList,
      year: meta.year,
      audienceText: meta.audienceText,
      explicit,
      shufflePlaylistId,
      shuffleParams,
      mixPlaylistId,
      mixParams,
      thumbnail: pickThumbnail(card, 'w200-h200-l90-rj'),
      thumbnailLarge: pickThumbnail(card, 'w400-h400-l90-rj'),
    };
  }

  const relatedItems = [];
  const fallbackName = mainItem?.type === 'artist' ? mainItem.title : '';
  for (const c of card.contents || []) {
    const parsed = parseItem(c, fallbackName);
    if (!parsed) continue;
    if (mainItem?.type === 'artist' && parsed.type === 'song' && (!parsed.artist || parsed.artist === 'YouTube Music')) {
      parsed.artist = mainItem.title;
      parsed.artistId = mainItem.browseId;
      parsed.artistsList = [{ name: mainItem.title, browseId: mainItem.browseId }];
    }
    relatedItems.push(parsed);
  }

  if (!mainItem) return null;
  return { mainItem, relatedItems };
}

function groupSearchSections(items) {
  const buckets = {
    Songs: [],
    Videos: [],
    Albums: [],
    Artists: [],
    Playlists: [],
    Podcasts: [],
    Episodes: [],
  };
  const seen = new Set();

  for (const item of items) {
    if (!item || item.type === 'profile') continue;
    const dedupeKey = `${item.type}:${item.id || item.videoId || item.browseId || item.title}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    if (item.type === 'video' || item.isVideo) buckets.Videos.push(item);
    else if (item.type === 'song') buckets.Songs.push(item);
    else if (item.type === 'album') buckets.Albums.push(item);
    else if (item.type === 'artist') buckets.Artists.push(item);
    else if (item.type === 'podcast') buckets.Podcasts.push(item);
    else if (item.type === 'episode') buckets.Episodes.push(item);
    else if (item.type === 'playlist') buckets.Playlists.push(item);
  }

  return Object.entries(buckets)
    .filter(([, list]) => list.length > 0)
    .map(([title, list]) => ({ title, items: list }));
}

async function search({ query, filter = 'all', continuation = null, visitorData = null, authOpts = {} } = {}) {
  const auth = loadAuthContext(authOpts);
  const filterKey = String(filter || 'all').toLowerCase();
  const filterParam = SEARCH_FILTER_PARAMS[filterKey] || null;
  const contToken = typeof continuation === 'object' ? continuation?.token : continuation;
  const contVisitor = typeof continuation === 'object' ? continuation?.visitorData : visitorData;
  const contAuth = typeof continuation === 'object' ? Boolean(continuation?.authenticated) : false;

  // Match Metrolist YouTubeSearchOperations: use guest catalog for All/Songs so personalization never drops original tracks
  const needsAuth =
    (filterKey !== 'all' && filterKey !== 'songs' && auth.hasAuth) ||
    contAuth;

  const prevVisitor = cachedVisitorData;
  if (contVisitor && !needsAuth) cachedVisitorData = contVisitor;

  let data;
  try {
    const body = contToken
      ? { continuation: contToken }
      : { query, ...(filterParam ? { params: decodeURIComponent(filterParam) } : {}) };
    data = await innertubeRequest('search', body, {
      auth,
      useAuth: needsAuth,
    });
  } finally {
    if (contVisitor && !needsAuth && prevVisitor && cachedVisitorData === contVisitor) {
      cachedVisitorData = prevVisitor;
    }
  }

  const nextVisitor = data?.responseContext?.visitorData || contVisitor || null;
  const sectionList =
    data?.contents?.tabbedSearchResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer ||
    data?.continuationContents?.sectionListContinuation ||
    null;

  let topResult = null;
  const namedShelves = new Map();
  const flatItems = [];
  let nextContinuationToken = null;

  const pushNamedShelf = (title, shelfItems) => {
    if (!shelfItems.length) return;
    if (/^profiles?$/i.test(title)) return;
    const normalizedTitle =
      /^singles?(\s*&\s*eps?)?$/i.test(title) ? 'Albums' : title;
    const bucket = namedShelves.get(normalizedTitle) || [];
    const seenIds = new Set(bucket.map((x) => `${x.type}:${x.id}`));
    for (const it of shelfItems) {
      if (!it || it.type === 'profile') continue;
      const k = `${it.type}:${it.id}`;
      if (!seenIds.has(k)) {
        seenIds.add(k);
        bucket.push(it);
      }
    }
    namedShelves.set(normalizedTitle, bucket);
  };

  for (const entry of sectionList?.contents || []) {
    const card = entry.musicCardShelfRenderer;
    if (card) {
      const parsedCard = parseCardShelf(card);
      if (parsedCard) {
        topResult = parsedCard;
      }
      continue;
    }

    const itemSec = entry.itemSectionRenderer;
    if (itemSec) {
      for (const sub of itemSec.contents || []) {
        const innerShelf = sub.musicShelfRenderer || sub.musicShelfContinuation;
        if (innerShelf) {
          const title = runsToText(innerShelf.title) || '';
          const shelfItems = (innerShelf.contents || []).map((c) => parseItem(c)).filter(Boolean);
          if (title && filterKey === 'all') {
            pushNamedShelf(title, shelfItems);
          } else {
            flatItems.push(...shelfItems);
          }
          if (!nextContinuationToken) {
            nextContinuationToken = innerShelf.continuations?.[0]?.nextContinuationData?.continuation || null;
          }
          continue;
        }
        const parsed = parseItem(sub);
        if (parsed && parsed.type !== 'profile') {
          flatItems.push(parsed);
        }
      }
      continue;
    }

    const shelf = entry.musicShelfRenderer || entry.musicShelfContinuation;
    if (shelf) {
      const title = runsToText(shelf.title) || '';
      const shelfItems = (shelf.contents || []).map((c) => parseItem(c)).filter(Boolean);
      if (title && filterKey === 'all') {
        pushNamedShelf(title, shelfItems);
      } else {
        flatItems.push(...shelfItems);
      }
      if (!nextContinuationToken) {
        nextContinuationToken = shelf.continuations?.[0]?.nextContinuationData?.continuation || null;
      }
    }
  }

  const contShelf = data?.continuationContents?.musicShelfContinuation;
  if (contShelf) {
    for (const c of contShelf.contents || []) {
      const parsed = parseItem(c);
      if (parsed && parsed.type !== 'profile') flatItems.push(parsed);
    }
    nextContinuationToken = contShelf.continuations?.[0]?.nextContinuationData?.continuation || null;
  }

  // Merge grouped unlabeled items + named shelves for structured All view
  const sections = [];
  if (filterKey === 'all' && !contToken) {
    const mergedMap = new Map();
    for (const [t, list] of namedShelves.entries()) {
      mergedMap.set(t, list);
    }
    for (const sec of groupSearchSections(flatItems)) {
      const existing = mergedMap.get(sec.title) || [];
      const seenIds = new Set(existing.map((x) => `${x.type}:${x.id}`));
      for (const it of sec.items) {
        const k = `${it.type}:${it.id}`;
        if (!seenIds.has(k)) {
          seenIds.add(k);
          existing.push(it);
        }
      }
      mergedMap.set(sec.title, existing);
    }
    const order = ['Songs', 'Videos', 'Albums', 'Artists', 'Playlists', 'Podcasts', 'Episodes'];
    for (const title of order) {
      if (mergedMap.has(title) && mergedMap.get(title).length) {
        sections.push({ title, items: mergedMap.get(title) });
        mergedMap.delete(title);
      }
    }
    for (const [title, list] of mergedMap.entries()) {
      if (list.length) sections.push({ title, items: list });
    }
  }

  // Keep flat items complete and deduplicated for filtered views and legacy consumers
  const orderedItems = [];
  const seenFlat = new Set();
  const pushFlat = (it) => {
    if (!it || it.type === 'profile') return;
    if (filterKey === 'episodes' && it.type !== 'episode') return;
    const k = `${it.type}:${it.id || it.videoId || it.browseId || it.title}`;
    if (seenFlat.has(k)) return;
    seenFlat.add(k);
    orderedItems.push(it);
  };
  if (topResult) {
    pushFlat(topResult.mainItem);
    topResult.relatedItems.forEach(pushFlat);
  }
  if (sections.length) {
    sections.forEach((sec) => sec.items.forEach(pushFlat));
  } else {
    flatItems.forEach(pushFlat);
  }

  const nextContinuation = nextContinuationToken
    ? { token: nextContinuationToken, visitorData: needsAuth ? null : nextVisitor, authenticated: needsAuth }
    : null;

  return {
    topResult,
    sections,
    items: orderedItems,
    continuation: nextContinuation,
  };
}

async function getSearchSuggestions(input, authOpts = {}) {
  if (!input || !input.trim()) return { queries: [], recommended: [] };
  const auth = loadAuthContext(authOpts);
  const data = await innertubeRequest(
    'music/get_search_suggestions',
    { input: input.trim() },
    { auth, useAuth: false, timeoutMs: 4000 }
  );
  const sectionRenderers = data?.contents || [];
  const queries = [];
  const seenQueries = new Set();
  const recommended = [];
  const seenRecIds = new Set();

  for (const sec of sectionRenderers) {
    const items = sec?.searchSuggestionsSectionRenderer?.contents || [];
    for (const c of items) {
      const sr = c.searchSuggestionRenderer;
      if (sr) {
        const text = (runsToText(sr.suggestion) || sr.navigationEndpoint?.searchEndpoint?.query || '').trim();
        if (text && !seenQueries.has(text.toLowerCase())) {
          seenQueries.add(text.toLowerCase());
          queries.push(text);
        }
        continue;
      }
      const parsed = parseItem(c);
      if (parsed && parsed.type !== 'profile') {
        const k = `${parsed.type}:${parsed.id}`;
        if (!seenRecIds.has(k)) {
          seenRecIds.add(k);
          recommended.push(parsed);
        }
      }
    }
  }

  return { queries, recommended };
}

async function getBrowse({ browseId, params = null, continuation = null, authOpts = {} } = {}) {
  const auth = loadAuthContext(authOpts);
  const body = continuation ? { continuation } : { browseId, ...(params ? { params } : {}) };
  const data = await innertubeRequest('browse', body, { auth, useAuth: auth.hasAuth });

  const headerObj =
    data?.header?.musicDetailHeaderRenderer ||
    data?.header?.musicResponsiveHeaderRenderer ||
    data?.header?.musicImmersiveHeaderRenderer ||
    data?.contents?.twoColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents?.[0]?.musicResponsiveHeaderRenderer ||
    null;

  const title = runsToText(headerObj?.title) || '';
  const subtitle = runsToText(headerObj?.subtitle) || runsToText(headerObj?.straplineTextOne) || '';
  const description = runsToText(headerObj?.description?.musicDescriptionShelfRenderer?.description) || '';
  const thumbnail = pickThumbnail(headerObj, 'w400-h400-l90-rj');

  const sectionList = findSectionList(data);
  const tracks = [];
  const sections = [];
  let nextContinuation = null;

  const fallbackArtist = browseId?.startsWith('UC') ? title : subtitle.split('•')[0]?.trim() || '';

  for (const entry of sectionList?.contents || []) {
    const playlistShelf = entry.musicPlaylistShelfRenderer || entry.musicShelfRenderer;
    if (playlistShelf) {
      const shelfTitle = runsToText(playlistShelf.title) || 'Tracks';
      const shelfItems = (playlistShelf.contents || []).map((c) => parseItem(c, fallbackArtist)).filter(Boolean);
      shelfItems.forEach((it) => {
        if (it.type === 'song') tracks.push(it);
      });
      if (shelfItems.length) sections.push({ title: shelfTitle, items: shelfItems });
      if (!nextContinuation) {
        nextContinuation = playlistShelf.continuations?.[0]?.nextContinuationData?.continuation || null;
      }
      continue;
    }
    const carousel = entry.musicCarouselShelfRenderer;
    if (carousel) {
      const ch = carousel.header?.musicCarouselShelfBasicHeaderRenderer;
      const shelfTitle = runsToText(ch?.title) || 'More';
      const moreNav = ch?.moreContentButton?.buttonRenderer?.navigationEndpoint?.browseEndpoint;
      const shelfItems = (carousel.contents || []).map((c) => parseItem(c, fallbackArtist)).filter(Boolean);
      if (shelfItems.length) {
        sections.push({
          title: shelfTitle,
          browseId: moreNav?.browseId || null,
          params: moreNav?.params || null,
          items: shelfItems,
        });
      }
      continue;
    }
    const grid = entry.gridRenderer;
    if (grid) {
      const shelfTitle = runsToText(grid.header?.gridHeaderRenderer?.title) || 'Browse';
      const shelfItems = (grid.items || []).map((c) => parseItem(c, fallbackArtist)).filter(Boolean);
      if (shelfItems.length) sections.push({ title: shelfTitle, items: shelfItems });
    }
  }

  const cont = data?.continuationContents?.musicPlaylistShelfContinuation || data?.continuationContents?.musicShelfContinuation;
  if (cont) {
    for (const c of cont.contents || []) {
      const parsed = parseItem(c, fallbackArtist);
      if (parsed) tracks.push(parsed);
    }
    nextContinuation = cont.continuations?.[0]?.nextContinuationData?.continuation || null;
  }

  return {
    browseId,
    title,
    subtitle,
    description,
    thumbnail,
    tracks,
    sections,
    continuation: nextContinuation,
  };
}

async function getNext({ videoId = null, playlistId = null, params = null, authOpts = {} } = {}) {
  const auth = loadAuthContext(authOpts);
  const body = {
    ...(videoId ? { videoId } : {}),
    playlistId: playlistId || `RDAMVM${videoId}`,
    ...(params ? { params: decodeURIComponent(params) } : {}),
    isAudioOnly: true,
  };
  const data = await innertubeRequest('next', body, { auth, useAuth: auth.hasAuth });
  const contents =
    data?.contents?.singleColumnMusicWatchNextResultsRenderer?.tabbedRenderer?.watchNextTabbedResultsRenderer?.tabs?.[0]
      ?.tabRenderer?.content?.musicQueueRenderer?.content?.playlistPanelRenderer?.contents || [];

  const tracks = [];
  for (const item of contents) {
    const r = item.playlistPanelVideoRenderer;
    if (!r || !r.videoId) continue;
    const title = runsToText(r.title);
    const meta = splitMetadataRuns(r.longBylineText?.runs || r.shortBylineText?.runs || []);
    const artist = meta.artists.join(', ') || meta.subtitleParts[0] || 'YouTube Music';
    const duration = parseDurationSeconds(runsToText(r.lengthText)) || meta.duration || 0;
    tracks.push({
      type: 'song',
      id: r.videoId,
      videoId: r.videoId,
      title,
      artist,
      album: meta.album || '',
      duration,
      thumbnail: pickThumbnail(r, 'w200-h200-l90-rj'),
      thumbnailLarge: pickThumbnail(r, 'w400-h400-l90-rj'),
    });
  }
  return tracks;
}

async function getLikedAndHistory(authOpts = {}) {
  const auth = loadAuthContext(authOpts);
  if (!auth.hasAuth) {
    const err = new Error('No authentication cookies found. Please refresh your YouTube Music login session.');
    err.isAuthError = true;
    throw err;
  }

  // 1. Liked songs (FEmusic_liked_videos, paginated up to 250 tracks)
  const likedSongs = [];
  const seenLiked = new Set();
  let likedData = await innertubeRequest('browse', { browseId: 'FEmusic_liked_videos' }, { auth, useAuth: true });
  let likedCont = null;

  const collectFromPlaylistContents = (contents = [], targetArr, seenSet, source) => {
    for (const c of contents) {
      const parsed = parseItem(c);
      if (parsed && parsed.videoId && !seenSet.has(parsed.videoId)) {
        seenSet.add(parsed.videoId);
        targetArr.push({
          id: parsed.videoId,
          title: parsed.title,
          artist: parsed.artist || 'Unknown',
          album: parsed.album || '',
          duration: parsed.duration || 0,
          thumbnail: parsed.thumbnailLarge || parsed.thumbnail,
          source,
        });
      }
    }
  };

  const firstLikedSection = findSectionList(likedData);
  const firstLikedShelf = firstLikedSection?.contents?.find((c) => c.musicPlaylistShelfRenderer || c.musicShelfRenderer);
  const shelfObj = firstLikedShelf?.musicPlaylistShelfRenderer || firstLikedShelf?.musicShelfRenderer;
  if (shelfObj) {
    collectFromPlaylistContents(shelfObj.contents, likedSongs, seenLiked, 'liked');
    likedCont = shelfObj.continuations?.[0]?.nextContinuationData?.continuation || null;
  }

  let pages = 0;
  while (likedCont && likedSongs.length < 250 && pages < 5) {
    pages++;
    const contRes = await innertubeRequest('browse', { continuation: likedCont }, { auth, useAuth: true });
    const contShelf = contRes?.continuationContents?.musicPlaylistShelfContinuation || contRes?.continuationContents?.musicShelfContinuation;
    if (!contShelf) break;
    collectFromPlaylistContents(contShelf.contents, likedSongs, seenLiked, 'liked');
    likedCont = contShelf.continuations?.[0]?.nextContinuationData?.continuation || null;
  }

  // 2. History (FEmusic_history)
  const historySongs = [];
  const seenHistory = new Set();
  try {
    const histData = await innertubeRequest('browse', { browseId: 'FEmusic_history' }, { auth, useAuth: true });
    const histSec = findSectionList(histData);
    for (const entry of histSec?.contents || []) {
      const shelf = entry.musicShelfRenderer;
      if (shelf?.contents) {
        collectFromPlaylistContents(shelf.contents, historySongs, seenHistory, 'recent');
      }
    }
  } catch (e) {
    console.warn('[InnerTube] History fetch failed:', e.message);
  }

  if (likedSongs.length === 0 && historySongs.length === 0) {
    // Verify we didn't get an unauthenticated empty response
    const headerTitle = runsToText(likedData?.header?.musicDetailHeaderRenderer?.title);
    if (!headerTitle) {
      const err = new Error('Authentication failed or expired. Please refresh your YouTube Music login session.');
      err.isAuthError = true;
      throw err;
    }
  }

  return {
    liked_songs: likedSongs,
    history_songs: historySongs,
  };
}

async function setSongLikeStatus(videoId, liked = true, authOpts = {}) {
  const cleanId = String(videoId || '').trim();
  if (!cleanId || !/^[A-Za-z0-9_-]{11}$/.test(cleanId)) return { ok: false, skipped: true };
  const auth = authOpts?.cookieHeader ? authOpts : loadAuthContext(authOpts?.cookiesPath || '');
  if (!auth?.cookieHeader || !computeSapisidHash(auth.cookieHeader)) {
    return { ok: false, skipped: true };
  }
  const endpoint = liked ? 'like/like' : 'like/removelike';
  await innertubeRequest(endpoint, { target: { videoId: cleanId } }, { auth, useAuth: true });
  return { ok: true };
}

async function verifyAuthSession(auth = {}) {
  if (!auth?.hasAuth || !auth?.cookieHeader || !auth?.sapisid) {
    return {
      ok: false,
      error: 'Missing required YouTube login cookies (__Secure-3PAPISID / SAPISID).',
    };
  }
  try {
    const menuData = await innertubeRequest('account/account_menu', {}, { auth, useAuth: true, timeoutMs: 9000 });
    const header = menuData?.actions?.[0]?.openPopupAction?.popup?.multiPageMenuRenderer?.header?.activeAccountHeaderRenderer;
    if (header) {
      const accountName = runsToText(header.accountName) || 'YouTube Music';
      const rawHandle = runsToText(header.channelHandle) || '';
      const channelHandle = rawHandle && !rawHandle.includes('@gmail.') && !rawHandle.includes('.')
        ? rawHandle
        : (rawHandle.startsWith('@') ? rawHandle : '');
      return { ok: true, accountName, channelHandle };
    }
  } catch (err) {
    if (err?.status === 401 || err?.status === 403) {
      return {
        ok: false,
        error: 'Session was rejected by YouTube (401/403). Sign in again at music.youtube.com and re-import.',
      };
    }
  }

  try {
    const likedData = await innertubeRequest('browse', { browseId: 'FEmusic_liked_videos' }, { auth, useAuth: true, timeoutMs: 9000 });
    const headerTitle = runsToText(likedData?.header?.musicDetailHeaderRenderer?.title);
    if (headerTitle) {
      return { ok: true, accountName: 'YouTube Music', channelHandle: '' };
    }
  } catch (_) {}

  return {
    ok: false,
    error: 'Could not verify an active YouTube Music session. Make sure you are signed in at music.youtube.com first.',
  };
}

module.exports = {
  CLIENTS,
  loadAuthContext,
  computeSapisidHash,
  withThumbSize,
  innertubeRequest,
  getHome,
  getExplore,
  search,
  getSearchSuggestions,
  getBrowse,
  getNext,
  getLikedAndHistory,
  setSongLikeStatus,
  verifyAuthSession,
  parseDurationSeconds,
  hasVisitorData: () => Boolean(cachedVisitorData),
};
