const crypto = require('crypto');

const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

let cachedSoundCloudClientId = null;
let clientIdFetchedAt = 0;

/**
 * Decodes HTML entities commonly returned by JioSaavn API
 * @param {string} str
 * @returns {string}
 */
function decodeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

/**
 * Decrypts JioSaavn encrypted_media_url using DES-ECB (key: 38346591)
 * Requires --openssl-legacy-provider on Node 17+
 * @param {string} encryptedUrl
 * @param {boolean} [prefer320=true]
 * @returns {string|null}
 */
function decryptJioSaavnUrl(encryptedUrl, prefer320 = true) {
  if (!encryptedUrl) return null;
  try {
    const key = Buffer.from('38346591', 'utf8');
    const decipher = crypto.createDecipheriv('des-ecb', key, null);
    decipher.setAutoPadding(true);
    let decrypted = decipher.update(encryptedUrl, 'base64', 'utf8');
    decrypted += decipher.final('utf8');

    if (prefer320) {
      return decrypted.replace('_96.mp4', '_320.mp4');
    }
    return decrypted.replace('_96.mp4', '_160.mp4');
  } catch (err) {
    console.warn('[JioSaavn] DES decrypt error:', err.message);
    return null;
  }
}

/**
 * Searches JioSaavn public API for tracks
 * @param {string} query
 * @param {number} [limit=5]
 * @returns {Promise<Array>}
 */
async function searchJioSaavn(query, limit = 5) {
  const url = `https://www.jiosaavn.com/api.php?__call=search.getResults&_format=json&_marker=0&cc=in&includeMetaTags=1&n=${limit}&p=1&q=${encodeURIComponent(query)}`;

  const res = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT, 'Accept': 'application/json' },
    signal: AbortSignal.timeout(8000)
  });

  if (!res.ok) {
    throw new Error(`JioSaavn HTTP ${res.status}`);
  }

  const data = await res.json();
  const list = Array.isArray(data?.results) ? data.results : [];
  const tracks = [];

  for (const item of list) {
    const info = item.more_info || {};
    const encUrl = info.encrypted_media_url || item.encrypted_media_url;
    const is320 = info['320kbps'] === 'true' || info['320kbps'] === true;
    const streamUrl = decryptJioSaavnUrl(encUrl, is320);
    if (!streamUrl) continue;

    const primaryArtists = Array.isArray(info.artistMap?.primary_artists)
      ? info.artistMap.primary_artists.map(a => a.name).join(', ')
      : '';
    const uploader = decodeHtml(primaryArtists || item.subtitle || 'Unknown Artist');
    const duration = parseInt(info.duration || item.duration || '0', 10) || 0;
    const thumbnail = item.image ? item.image.replace('150x150', '500x500') : null;

    tracks.push({
      title: decodeHtml(item.title || item.song || 'Unknown Title'),
      uploader: uploader.slice(0, 80),
      duration,
      thumbnail,
      displayUrl: item.perma_url || 'https://www.jiosaavn.com',
      streamUrl,
      source: 'jiosaavn'
    });
  }

  return tracks;
}

/**
 * Dynamically extracts SoundCloud public client_id from web JS bundles
 * @param {boolean} [forceRefresh=false]
 * @returns {Promise<string>}
 */
async function getSoundCloudClientId(forceRefresh = false) {
  if (!forceRefresh && cachedSoundCloudClientId && (Date.now() - clientIdFetchedAt) < 6 * 60 * 60 * 1000) {
    return cachedSoundCloudClientId;
  }

  const homeRes = await fetch('https://soundcloud.com', {
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(8000)
  });
  if (!homeRes.ok) throw new Error(`SoundCloud homepage HTTP ${homeRes.status}`);

  const html = await homeRes.text();
  const scriptMatches = [...html.matchAll(/<script[^>]+src="([^"]+\.js)"/g)];

  for (let i = scriptMatches.length - 1; i >= 0; i--) {
    const scriptUrl = scriptMatches[i][1];
    if (!scriptUrl.startsWith('http')) continue;

    const jsRes = await fetch(scriptUrl, {
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(8000)
    });
    if (!jsRes.ok) continue;

    const js = await jsRes.text();
    const match = js.match(/client_id\s*:\s*["']([a-zA-Z0-9]{32})["']/);
    if (match) {
      cachedSoundCloudClientId = match[1];
      clientIdFetchedAt = Date.now();
      return cachedSoundCloudClientId;
    }
  }

  throw new Error('Could not extract SoundCloud client_id');
}

/**
 * Resolves a SoundCloud transcoding object into a playable HTTP stream URL
 * @param {object} trackObj
 * @param {string} clientId
 * @returns {Promise<string|null>}
 */
async function resolveSoundCloudStream(trackObj, clientId) {
  const transcodings = trackObj?.media?.transcodings;
  if (!Array.isArray(transcodings) || transcodings.length === 0) return null;

  // Prefer progressive HTTP MP3, fallback to HLS
  const chosen =
    transcodings.find(t => t.format?.protocol === 'progressive') ||
    transcodings.find(t => t.format?.protocol === 'hls') ||
    transcodings[0];

  if (!chosen?.url) return null;

  const sep = chosen.url.includes('?') ? '&' : '?';
  const res = await fetch(`${chosen.url}${sep}client_id=${clientId}`, {
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(8000)
  });

  if (!res.ok) return null;
  const data = await res.json();
  return data?.url || null;
}

/**
 * Searches SoundCloud public API v2
 * @param {string} query
 * @param {number} [limit=5]
 * @returns {Promise<Array>}
 */
async function searchSoundCloud(query, limit = 5) {
  let clientId = await getSoundCloudClientId();
  let url = `https://api-v2.soundcloud.com/search/tracks?q=${encodeURIComponent(query)}&client_id=${clientId}&limit=${limit}`;

  let res = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(8000)
  });

  if (res.status === 401 || res.status === 403) {
    clientId = await getSoundCloudClientId(true);
    url = `https://api-v2.soundcloud.com/search/tracks?q=${encodeURIComponent(query)}&client_id=${clientId}&limit=${limit}`;
    res = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(8000)
    });
  }

  if (!res.ok) {
    throw new Error(`SoundCloud search HTTP ${res.status}`);
  }

  const data = await res.json();
  const collection = Array.isArray(data?.collection) ? data.collection : [];
  const tracks = [];

  for (const item of collection) {
    if (!item || item.policy === 'BLOCK' || item.policy === 'SNIP') continue;
    const streamUrl = await resolveSoundCloudStream(item, clientId).catch(() => null);
    if (!streamUrl) continue;

    const duration = Math.floor((item.duration || 0) / 1000);
    const thumb = item.artwork_url ? item.artwork_url.replace('-large.', '-t500x500.') : item.user?.avatar_url || null;

    tracks.push({
      title: item.title || 'Unknown Title',
      uploader: item.user?.username || 'Unknown Artist',
      duration,
      thumbnail: thumb,
      displayUrl: item.permalink_url || 'https://soundcloud.com',
      streamUrl,
      source: 'soundcloud'
    });
  }

  return tracks;
}

/**
 * Resolves a direct SoundCloud track or playlist URL
 * @param {string} scUrl
 * @returns {Promise<Array>}
 */
async function resolveSoundCloudUrl(scUrl) {
  let clientId = await getSoundCloudClientId();
  let url = `https://api-v2.soundcloud.com/resolve?url=${encodeURIComponent(scUrl)}&client_id=${clientId}`;

  let res = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(8000)
  });

  if (res.status === 401 || res.status === 403) {
    clientId = await getSoundCloudClientId(true);
    url = `https://api-v2.soundcloud.com/resolve?url=${encodeURIComponent(scUrl)}&client_id=${clientId}`;
    res = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(8000)
    });
  }

  if (!res.ok) {
    throw new Error(`SoundCloud URL resolve failed (HTTP ${res.status})`);
  }

  const data = await res.json();
  const items = data.kind === 'playlist' && Array.isArray(data.tracks) ? data.tracks : [data];
  const tracks = [];

  for (const item of items.slice(0, 100)) {
    if (!item || !item.media) continue;
    const streamUrl = await resolveSoundCloudStream(item, clientId).catch(() => null);
    if (!streamUrl) continue;

    const duration = Math.floor((item.duration || 0) / 1000);
    const thumb = item.artwork_url ? item.artwork_url.replace('-large.', '-t500x500.') : item.user?.avatar_url || null;

    tracks.push({
      title: item.title || 'Unknown Title',
      uploader: item.user?.username || 'Unknown Artist',
      duration,
      thumbnail: thumb,
      displayUrl: item.permalink_url || scUrl,
      streamUrl,
      source: 'soundcloud'
    });
  }

  return tracks;
}

/**
 * Extracts title/author from a YouTube URL via free oEmbed (no yt-dlp, no cookies)
 * @param {string} youtubeUrl
 * @returns {Promise<string|null>}
 */
async function getYouTubeTitleViaOEmbed(youtubeUrl) {
  try {
    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(youtubeUrl)}&format=json`;
    const res = await fetch(oembedUrl, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data?.title) return null;
    // Strip common clutter like "(Official Video)" for cleaner audio search
    return data.title.replace(/\(official.*?\)|\[official.*?\]/gi, '').trim();
  } catch {
    return null;
  }
}

/**
 * Searches JioSaavn first, then falls back to SoundCloud
 * @param {string} query
 * @param {number} [limit=5]
 * @returns {Promise<Array>}
 */
async function searchFreeStreams(query, limit = 5) {
  try {
    const saavnResults = await searchJioSaavn(query, limit);
    if (saavnResults.length > 0) return saavnResults;
  } catch (err) {
    console.warn('[FreeStream] JioSaavn search failed, falling back to SoundCloud:', err.message);
  }

  try {
    const scResults = await searchSoundCloud(query, limit);
    if (scResults.length > 0) return scResults;
  } catch (err) {
    console.warn('[FreeStream] SoundCloud search failed:', err.message);
  }

  return [];
}

module.exports = {
  searchJioSaavn,
  searchSoundCloud,
  resolveSoundCloudUrl,
  getYouTubeTitleViaOEmbed,
  searchFreeStreams
};
