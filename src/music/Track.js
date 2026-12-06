const { spawn } = require('child_process');
const { PassThrough } = require('stream');
const { createAudioResource, StreamType } = require('@discordjs/voice');
const { isSpotifyUrl, getSpotifyTracks } = require('./spotify');
const { AUDIO_FILTERS } = require('./filters');
const { CrossfadeStream } = require('./CrossfadeStream');
const config = require('../config');
const {
  resolveSoundCloudUrl,
  getYouTubeTitleViaOEmbed,
  searchFreeStreams
} = require('./freeStream');

/**
 * Validates whether an input URL is allowed
 * @param {string} input
 * @returns {boolean}
 */
function isAllowedUrl(input) {
  try {
    const parsed = new URL(input);
    const host = parsed.hostname.toLowerCase();
    const allowed = [
      'youtube.com',
      'www.youtube.com',
      'm.youtube.com',
      'music.youtube.com',
      'youtu.be',
      'open.spotify.com',
      'soundcloud.com',
      'www.soundcloud.com',
      'm.soundcloud.com',
      'on.soundcloud.com'
    ];
    return allowed.some(h => host === h || host.endsWith('.' + h));
  } catch {
    return false;
  }
}

/**
 * Format seconds into HH:MM:SS or MM:SS
 * @param {number} seconds
 * @returns {string}
 */
function formatDuration(seconds) {
  if (seconds === null || seconds === undefined || isNaN(seconds) || seconds <= 0) {
    return '🔴 LIVE';
  }
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);

  if (hrs > 0) {
    return `${hrs}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  }
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

class Track {
  constructor({ title, url, displayUrl, duration, durationFormatted, thumbnail, uploader, requestedBy, isLive = false, streamUrl = null, searchQuery = null }) {
    this.title = title || 'Unknown Title';
    this.url = url;
    this.displayUrl = displayUrl || url;
    this.duration = duration || 0;
    this.durationFormatted = durationFormatted || formatDuration(duration);
    this.thumbnail = thumbnail || null;
    this.uploader = uploader || 'Unknown Artist';
    this.requestedBy = requestedBy || null;
    this.isLive = Boolean(isLive || duration === 0);
    this.streamUrl = streamUrl || null;
    this.searchQuery = searchQuery || null;
    this.playbackError = null;

    // Reference to active ffmpeg process & crossfade wrapper
    this.activeFfmpeg = null;
    this.activeCrossfadeStream = null;
    this.activeBufferStream = null;
  }

  /**
   * Resolves a query or URL into Track object(s) using free JioSaavn / SoundCloud streams (zero yt-dlp)
   * @param {string} query
   * @param {object} requestedBy - Discord user
   * @returns {Promise<Track[]>}
   */
  static async resolve(query, requestedBy) {
    const trimmed = query.trim();
    const isUrl = /^https?:\/\//i.test(trimmed);

    if (isUrl && !isAllowedUrl(trimmed)) {
      throw new Error('Unsupported URL. Only Spotify, SoundCloud, and YouTube links (or search text) are supported.');
    }

    // 1. Spotify URLs -> extract metadata via Spotify API, stream via JioSaavn/SoundCloud at play time
    if (isSpotifyUrl(trimmed)) {
      const spotifyTracks = await getSpotifyTracks(trimmed);
      if (!spotifyTracks || spotifyTracks.length === 0) {
        throw new Error('No tracks found for this Spotify link.');
      }

      return spotifyTracks.map(st => new Track({
        title: st.title,
        url: trimmed,
        displayUrl: trimmed,
        duration: st.duration,
        durationFormatted: formatDuration(st.duration),
        thumbnail: st.thumbnail,
        uploader: st.artist,
        requestedBy,
        searchQuery: st.query
      }));
    }

    // 2. Direct SoundCloud URLs
    if (isUrl && trimmed.toLowerCase().includes('soundcloud.com')) {
      const scItems = await resolveSoundCloudUrl(trimmed);
      if (!scItems || scItems.length === 0) {
        throw new Error('Could not find playable audio for that SoundCloud link.');
      }

      return scItems.map(item => new Track({
        title: item.title,
        url: item.displayUrl,
        displayUrl: item.displayUrl,
        duration: item.duration,
        durationFormatted: formatDuration(item.duration),
        thumbnail: item.thumbnail,
        uploader: item.uploader,
        requestedBy,
        streamUrl: item.streamUrl
      }));
    }

    // 3. YouTube URLs -> extract clean song title via free oEmbed, then stream via JioSaavn/SoundCloud
    let searchTerm = trimmed;
    if (isUrl) {
      const ytTitle = await getYouTubeTitleViaOEmbed(trimmed);
      if (!ytTitle) {
        throw new Error('Could not read that YouTube link title. Try typing the song name instead.');
      }
      searchTerm = ytTitle;
    }

    // 4. Search JioSaavn -> SoundCloud
    const results = await searchFreeStreams(searchTerm, 1);
    if (!results || results.length === 0) {
      throw new Error(`No free audio stream found for "${searchTerm.slice(0, 60)}".`);
    }

    const best = results[0];
    if (best.duration > config.maxTrackDurationSeconds) {
      throw new Error(`Track duration (${formatDuration(best.duration)}) exceeds the 3-hour limit.`);
    }

    return [new Track({
      title: best.title,
      url: best.displayUrl,
      displayUrl: isUrl ? trimmed : best.displayUrl,
      duration: best.duration,
      durationFormatted: formatDuration(best.duration),
      thumbnail: best.thumbnail,
      uploader: best.uploader,
      requestedBy,
      streamUrl: best.streamUrl,
      searchQuery: searchTerm
    })];
  }

  /**
   * Search multiple results (used by Auto-DJ)
   * @param {string} query
   * @param {object} requestedBy
   * @param {number} [limit=5]
   * @returns {Promise<Track[]>}
   */
  static async search(query, requestedBy, limit = 5) {
    const results = await searchFreeStreams(query, limit);
    if (!results || results.length === 0) {
      throw new Error('No results found.');
    }

    return results.slice(0, limit).map(item => new Track({
      title: item.title,
      url: item.displayUrl,
      displayUrl: item.displayUrl,
      duration: item.duration,
      durationFormatted: formatDuration(item.duration),
      thumbnail: item.thumbnail,
      uploader: item.uploader,
      requestedBy,
      streamUrl: item.streamUrl,
      searchQuery: query
    }));
  }

  /**
   * Auto-DJ Track Discovery based on Related Music Search
   * @param {string} currentTitle
   * @param {string} currentArtist
   * @param {string[]} recentTitles
   * @param {object} requestedBy
   * @returns {Promise<Track|null>}
   */
  static async getRecommendation(currentTitle, currentArtist, recentTitles = [], requestedBy = null) {
    try {
      const cleanTitle = (currentTitle || '').replace(/[^\w\s]/gi, ' ').trim().slice(0, 30);
      const cleanArtist = (currentArtist || '').replace(/[^\w\s]/gi, ' ').trim().slice(0, 30);
      const searchQuery = cleanArtist ? `${cleanArtist}` : `${cleanTitle}`;

      const results = await Track.search(searchQuery, requestedBy, 6);
      const normalizedRecent = recentTitles.map(t => (t || '').toLowerCase().trim());

      const freshPick = results.find(r => {
        const titleLower = r.title.toLowerCase().trim();
        const isRecent = normalizedRecent.some(recent => titleLower.includes(recent) || recent.includes(titleLower));
        const isCurrent = cleanTitle && titleLower.includes(cleanTitle.toLowerCase());
        return !isRecent && !isCurrent;
      });

      return freshPick || null;
    } catch {
      return null;
    }
  }

  /**
   * Resolves streamUrl lazily if needed (e.g. Spotify playlist tracks or restored 24/7 queue)
   * @returns {Promise<string>}
   */
  async ensureStreamUrl() {
    if (this.streamUrl) return this.streamUrl;

    const query = this.searchQuery || `${this.title} ${this.uploader !== 'Unknown Artist' ? this.uploader : ''}`.trim();
    const results = await searchFreeStreams(query, 1);
    if (!results || results.length === 0 || !results[0].streamUrl) {
      throw new Error(`No playable stream found for "${this.title}".`);
    }

    this.streamUrl = results[0].streamUrl;
    if (!this.thumbnail && results[0].thumbnail) this.thumbnail = results[0].thumbnail;
    if (!this.duration && results[0].duration) {
      this.duration = results[0].duration;
      this.durationFormatted = formatDuration(results[0].duration);
      this.isLive = false;
    }
    return this.streamUrl;
  }

  /**
   * Spawns FFmpeg directly on the HTTP stream URL and returns the ChildProcess
   * @param {object} options
   * @returns {Promise<import('child_process').ChildProcess>}
   */
  async spawnPcmProcess({ filterName = 'off', seekSeconds = 0 } = {}) {
    const streamUrl = await this.ensureStreamUrl();

    const activeFilter = AUDIO_FILTERS[filterName];
    const filterChain = [];

    if (activeFilter && activeFilter.ffmpeg) {
      filterChain.push(activeFilter.ffmpeg);
      filterChain.push('alimiter=limit=0.95:attack=5:release=50');
    }

    const ffmpegArgs = [
      '-user_agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      '-reconnect', '1',
      '-reconnect_streamed', '1',
      '-reconnect_at_eof', '1',
      '-reconnect_on_network_error', '1',
      '-reconnect_delay_max', '5',
      '-rw_timeout', '15000000'
    ];

    if (seekSeconds > 0) {
      ffmpegArgs.push('-ss', Math.floor(seekSeconds).toString());
    }

    ffmpegArgs.push(
      '-i', streamUrl,
      '-vn',
      '-loglevel', 'error'
    );

    if (filterChain.length > 0) {
      ffmpegArgs.push('-af', filterChain.join(','));
    }

    ffmpegArgs.push(
      '-f', 's16le',
      '-ar', '48000',
      '-ac', '2',
      'pipe:1'
    );

    const ffmpegProc = spawn('ffmpeg', ffmpegArgs, {
      stdio: ['ignore', 'pipe', 'pipe']
    });

    let ffmpegStderr = '';
    ffmpegProc.stderr.on('data', (d) => {
      if (ffmpegStderr.length < 50000) ffmpegStderr += d.toString();
    });

    ffmpegProc.on('error', (err) => {
      console.error('[FFmpeg Spawn Error]:', err.message);
    });
    ffmpegProc.stdout.on('error', () => {});

    ffmpegProc.on('close', (code) => {
      if (code !== 0 && code !== null) {
        const msg = ffmpegStderr.trim() || `FFmpeg exited with code ${code}`;
        console.error(`[FFmpeg Error Code ${code}]:`, msg);
        this.playbackError = msg;
        if (this.activeBufferStream && !this.activeBufferStream.destroyed) {
          this.activeBufferStream.destroy(new Error(msg));
        }
      }
      if (this.activeFfmpeg === ffmpegProc) {
        this.activeFfmpeg = null;
      }
    });

    this.activeFfmpeg = ffmpegProc;
    return ffmpegProc;
  }

  /**
   * Spawns FFmpeg directly on the HTTP stream URL (no yt-dlp!)
   * @param {object} options
   * @returns {Promise<AudioResource>}
   */
  async createAudioResource({ initialVolume = 80, filterName = 'off', seekSeconds = 0, useCrossfade = false } = {}) {
    this.cleanup();
    this.playbackError = null;

    const ffmpegProc = await this.spawnPcmProcess({ filterName, seekSeconds });

    let stream;
    if (useCrossfade) {
      const cfStream = new CrossfadeStream(ffmpegProc);
      this.activeCrossfadeStream = cfStream;
      stream = cfStream;
    } else {
      // 2MB PCM buffer (~10.6s at 48kHz stereo) prevents CDN micro-stalls from dropping AudioPlayer to Idle
      const bufferStream = new PassThrough({ highWaterMark: 2 * 1024 * 1024 });
      this.activeBufferStream = bufferStream;
      ffmpegProc.stdout.pipe(bufferStream);
      stream = bufferStream;
    }

    const resource = createAudioResource(stream, {
      inputType: StreamType.Raw,
      inlineVolume: true
    });

    if (resource.volume) {
      resource.volume.setVolume(initialVolume / 100);
    }

    return resource;
  }

  /**
   * Cleanly terminates active FFmpeg child process and crossfade stream
   */
  cleanup() {
    if (this.activeBufferStream) {
      const buf = this.activeBufferStream;
      this.activeBufferStream = null;
      try {
        buf.destroy();
      } catch (_) {}
    }
    if (this.activeCrossfadeStream) {
      const cf = this.activeCrossfadeStream;
      this.activeCrossfadeStream = null;
      try {
        cf.destroy();
      } catch (_) {}
    }
    if (this.activeFfmpeg) {
      const proc = this.activeFfmpeg;
      this.activeFfmpeg = null;
      try {
        proc.stdout?.destroy();
        proc.stderr?.destroy();
        proc.kill('SIGKILL');
      } catch (_) {}
    }
  }
}

module.exports = {
  Track,
  formatDuration,
  isAllowedUrl
};
