const { PassThrough } = require('stream');

const BYTES_PER_SECOND = 48000 * 2 * 2; // 48kHz, 2 channels, 16-bit (s16le) = 192,000 B/s
const FRAME_BYTES = 4; // 2 channels * 2 bytes

/**
 * Equal-power stereo PCM (s16le 48kHz) crossfader between two FFmpeg streams.
 * Zero-overhead passthrough during normal playback; blends overlapping frames
 * smoothly using cos/sin equal-power curves when crossfading.
 */
class CrossfadeStream extends PassThrough {
  constructor(initialProc) {
    super();
    this.procA = initialProc;
    this.procB = null;
    this.bufA = Buffer.alloc(0);
    this.bufB = Buffer.alloc(0);
    this.endedA = false;
    this.endedB = false;
    this.crossfading = false;
    this.fadeTotalBytes = 0;
    this.fadeDoneBytes = 0;
    this.onComplete = null;
    this.isClosed = false;

    this._bindStreamA(initialProc.stdout);
  }

  _bindStreamA(streamA) {
    streamA.on('data', (chunk) => {
      if (this.isClosed) return;
      if (!this.crossfading) {
        this.write(chunk);
        return;
      }
      this.bufA = Buffer.concat([this.bufA, chunk]);
      this._mixAvailable();
    });

    streamA.on('end', () => {
      this.endedA = true;
      if (this.isClosed) return;
      if (this.crossfading) {
        this._finishCrossfade();
      } else {
        this.end();
      }
    });

    streamA.on('error', () => {
      this.endedA = true;
      if (!this.isClosed && this.crossfading) {
        this._finishCrossfade();
      }
    });
  }

  /**
   * Begins blending incoming FFmpeg process B into the active stream A
   * @param {import('child_process').ChildProcess} nextProc
   * @param {number} seconds
   * @param {Function} onComplete
   */
  startCrossfade(nextProc, seconds, onComplete) {
    if (this.isClosed || this.crossfading) return;

    this.procB = nextProc;
    this.crossfading = true;
    this.fadeTotalBytes = Math.max(FRAME_BYTES, Math.floor(seconds * BYTES_PER_SECOND));
    this.fadeTotalBytes -= this.fadeTotalBytes % FRAME_BYTES;
    this.fadeDoneBytes = 0;
    this.onComplete = onComplete;

    const streamB = nextProc.stdout;

    streamB.on('data', (chunk) => {
      if (this.isClosed) return;
      if (!this.crossfading) {
        // Already switched over to B as primary stream
        this.write(chunk);
        return;
      }
      this.bufB = Buffer.concat([this.bufB, chunk]);
      this._mixAvailable();
    });

    streamB.on('end', () => {
      this.endedB = true;
      if (!this.isClosed && !this.crossfading) {
        this.end();
      }
    });

    streamB.on('error', () => {
      this.endedB = true;
    });
  }

  _mixAvailable() {
    if (!this.crossfading || this.isClosed) return;

    const availA = this.bufA.length - (this.bufA.length % FRAME_BYTES);
    const availB = this.bufB.length - (this.bufB.length % FRAME_BYTES);
    const remainingFade = this.fadeTotalBytes - this.fadeDoneBytes;

    const toMix = Math.min(availA, availB, remainingFade);
    if (toMix < FRAME_BYTES) {
      if (this.endedA || this.fadeDoneBytes >= this.fadeTotalBytes) {
        this._finishCrossfade();
      }
      return;
    }

    const out = Buffer.allocUnsafe(toMix);
    for (let offset = 0; offset < toMix; offset += 2) {
      const progress = (this.fadeDoneBytes + offset) / this.fadeTotalBytes;
      const gainA = Math.cos(progress * Math.PI * 0.5);
      const gainB = Math.sin(progress * Math.PI * 0.5);

      const sampleA = this.bufA.readInt16LE(offset);
      const sampleB = this.bufB.readInt16LE(offset);
      const mixed = Math.round(sampleA * gainA + sampleB * gainB);
      const clamped = mixed > 32767 ? 32767 : mixed < -32768 ? -32768 : mixed;
      out.writeInt16LE(clamped, offset);
    }

    this.bufA = this.bufA.subarray(toMix);
    this.bufB = this.bufB.subarray(toMix);
    this.fadeDoneBytes += toMix;

    this.write(out);

    if (this.fadeDoneBytes >= this.fadeTotalBytes || this.endedA) {
      this._finishCrossfade();
    }
  }

  _finishCrossfade() {
    if (!this.crossfading || this.isClosed) return;
    this.crossfading = false;

    // Flush any remaining buffered audio from B
    if (this.bufB.length > 0) {
      this.write(this.bufB);
      this.bufB = Buffer.alloc(0);
    }
    this.bufA = Buffer.alloc(0);

    // Promote B to primary stream
    const oldProcA = this.procA;
    this.procA = this.procB;
    this.procB = null;
    this.endedA = this.endedB;
    this.endedB = false;

    if (oldProcA) {
      try {
        oldProcA.stdout?.destroy();
        oldProcA.stderr?.destroy();
        oldProcA.kill('SIGKILL');
      } catch (_) {}
    }

    if (typeof this.onComplete === 'function') {
      const cb = this.onComplete;
      this.onComplete = null;
      cb();
    }

    if (this.endedA) {
      this.end();
    }
  }

  destroy(err) {
    this.isClosed = true;
    this.crossfading = false;
    this.bufA = Buffer.alloc(0);
    this.bufB = Buffer.alloc(0);
    this.onComplete = null;
    return super.destroy(err);
  }
}

module.exports = { CrossfadeStream };
