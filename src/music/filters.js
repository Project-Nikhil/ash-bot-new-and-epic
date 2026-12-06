/**
 * FFmpeg Audio DSP Filters for Professional Sound Effects
 * Note: Track.js automatically appends alimiter=limit=0.95:attack=5:release=50
 * whenever an active filter is applied to prevent digital clipping.
 */
const AUDIO_FILTERS = {
  off: {
    name: 'Normal (Direct)',
    emoji: '🎵',
    description: 'Clean, original stream',
    ffmpeg: null,
    speedFactor: 1.0,
    cpuLoad: 'Very Low'
  },
  bassboost: {
    name: 'Bass Boost (+10dB)',
    emoji: '🔊',
    description: 'Punchy low-end boost with clean midrange',
    ffmpeg: 'equalizer=f=60:width_type=h:width=60:g=10,equalizer=f=120:width_type=h:width=80:g=6',
    speedFactor: 1.0,
    cpuLoad: 'Low'
  },
  subbass: {
    name: 'Deep Sub-Bass (Car Audio)',
    emoji: '🚗',
    description: 'Heavy 50–90Hz sub-woofer rumble',
    ffmpeg: 'lowshelf=f=90:g=12,equalizer=f=50:width_type=h:width=40:g=6',
    speedFactor: 1.0,
    cpuLoad: 'Low'
  },
  crystal: {
    name: 'Crystal Hi-Fi Clarity',
    emoji: '💎',
    description: 'Crisp studio highs, tight lows, enhanced presence',
    ffmpeg: 'highshelf=f=6000:g=5,equalizer=f=3000:width_type=h:width=1000:g=3,lowshelf=f=100:g=3',
    speedFactor: 1.0,
    cpuLoad: 'Low'
  },
  vocal: {
    name: 'Studio Vocal Boost',
    emoji: '🎤',
    description: 'Brings lead vocals forward and cleans mud',
    ffmpeg: 'highpass=f=100,equalizer=f=1000:width_type=q:width=1.0:g=4,equalizer=f=3000:width_type=q:width=1.2:g=5',
    speedFactor: 1.0,
    cpuLoad: 'Low'
  },
  karaoke: {
    name: 'Karaoke / Instrumental',
    emoji: '🎶',
    description: 'Attenuates center-panned lead vocals',
    ffmpeg: 'stereotools=mlev=0.05',
    speedFactor: 1.0,
    cpuLoad: 'Low'
  },
  '8d': {
    name: '8D Spatial Surround',
    emoji: '🎧',
    description: '360-degree rotating binaural pan',
    ffmpeg: 'apulsator=hz=0.125',
    speedFactor: 1.0,
    cpuLoad: 'Medium'
  },
  stereo: {
    name: 'Wide Stereo Stage',
    emoji: '🌌',
    description: 'Expands stereo width for an immersive soundstage',
    ffmpeg: 'extrastereo=m=2.2',
    speedFactor: 1.0,
    cpuLoad: 'Low'
  },
  concert: {
    name: 'Concert Hall / Stadium',
    emoji: '🏟️',
    description: 'Live acoustic hall reflections and depth',
    ffmpeg: 'aecho=0.8:0.85:45|90:0.35|0.25,highshelf=f=8000:g=-2',
    speedFactor: 1.0,
    cpuLoad: 'Medium'
  },
  slowed_reverb: {
    name: 'Slowed + Reverb',
    emoji: '🌙',
    description: '0.88x slowed tempo with atmospheric reverb',
    ffmpeg: 'asetrate=48000*0.88,aresample=48000,aecho=0.8:0.88:60|90:0.42|0.3',
    speedFactor: 0.88,
    cpuLoad: 'Medium'
  },
  vaporwave: {
    name: 'Vaporwave (0.85x)',
    emoji: '🌆',
    description: 'Slowed, pitched down nostalgic retro aesthetic',
    ffmpeg: 'asetrate=48000*0.85,aresample=48000,aecho=0.8:0.88:60:0.4',
    speedFactor: 0.85,
    cpuLoad: 'Medium'
  },
  nightcore: {
    name: 'Nightcore (1.25x)',
    emoji: '⚡',
    description: 'Higher pitch, faster BPM tempo',
    ffmpeg: 'asetrate=48000*1.25,aresample=48000',
    speedFactor: 1.25,
    cpuLoad: 'Low'
  },
  daycore: {
    name: 'Daycore (0.90x Deep)',
    emoji: '🌊',
    description: 'Slightly slowed and deeper pitch without heavy echo',
    ffmpeg: 'asetrate=48000*0.90,aresample=48000',
    speedFactor: 0.90,
    cpuLoad: 'Low'
  },
  lofi: {
    name: 'Lo-Fi Chill & Warmth',
    emoji: '☕',
    description: 'Cozy analog tape warmth with high/low roll-off',
    ffmpeg: 'lowpass=f=3200,highpass=f=200',
    speedFactor: 1.0,
    cpuLoad: 'Low'
  },
  soft: {
    name: 'Soft / Late Night',
    emoji: '🕯️',
    description: 'Gentle dynamic compression & warm highs for chill listening',
    ffmpeg: 'lowpass=f=4500,compand=attacks=0.3:decays=0.8:points=-80/-80|-20/-12|0/-3',
    speedFactor: 1.0,
    cpuLoad: 'Low'
  },
  vibrato: {
    name: 'Dreamy Vibrato',
    emoji: '✨',
    description: 'Smooth pitch modulation wave effect',
    ffmpeg: 'vibrato=f=5.0:d=0.4',
    speedFactor: 1.0,
    cpuLoad: 'Low'
  }
};

module.exports = { AUDIO_FILTERS };
