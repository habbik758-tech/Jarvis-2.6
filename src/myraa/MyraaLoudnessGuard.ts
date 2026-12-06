/**
 * MyraaLoudnessGuard — Mapped from Stonic `loudness_guard.py`
 *
 * Resilient ITU-R BS.1770 (LUFS) loudness measurement & fallback guard:
 *   - `install()` first attempts to load a native loudness binding/module.
 *   - If the native DLL/addon fails to load (e.g. Windows Smart App Control policy
 *     blocking unsigned C++ binaries), it installs a pure-TypeScript ITU-R BS.1770
 *     implementation (`K-weighting` shelf + high-pass filters, 400 ms gating blocks,
 *     75% overlap / 100 ms step, -70 LUFS absolute gate, -10 LU relative gate) and
 *     records `fallbackReason()`.
 *   - Ensures VAD/RTVI loudness measurement never crashes engine startup.
 */

export const BLOCK_SECS = 0.4; // BS.1770 gating block (400 ms)
export const STEP_SECS = 0.1; // 75% overlap (100 ms step)
export const ABSOLUTE_GATE_LUFS = -70.0;
export const RELATIVE_GATE_LU = -10.0;

// BS.1770 channel weights (L, R, C, Ls, Rs)
export const CHANNEL_WEIGHTS = [1.0, 1.0, 1.0, 1.41, 1.41] as const;

export type Loudness1DInput = ArrayLike<number>;
export type Loudness2DInput = ArrayLike<ArrayLike<number>>;
export type LoudnessAudioInput = Loudness1DInput | Loudness2DInput;

export interface BiquadFilterCoeffs {
  b: readonly [number, number, number];
  a: readonly [number, number, number];
}

export interface LoudnessModule {
  __doc__?: string;
  __stonic_fallback__?: boolean;
  integratedLoudness: (data: LoudnessAudioInput, rate: number) => number;
  integrated_loudness: (data: LoudnessAudioInput, rate: number) => number;
}

let _installedModule: LoudnessModule | null = null;
let _fallbackReason: string | null = null;

/**
 * Computes BS.1770 Stage 1 (high-shelf) and Stage 2 (high-pass) K-weighting biquad
 * filter coefficients for any positive sample rate (matching libebur128 analog prototype).
 */
export function kWeighting(rate: number): readonly [BiquadFilterCoeffs, BiquadFilterCoeffs] {
  // Stage 1: High-shelf filter
  const f0Shelf = 1681.974450955533;
  const gainDb = 3.999843853973347;
  const qShelf = 0.7071752369554196;
  const kShelf = Math.tan((Math.PI * f0Shelf) / rate);
  const vh = 10.0 ** (gainDb / 20.0);
  const vb = vh ** 0.4996667741545416;
  const a0Shelf = 1.0 + kShelf / qShelf + kShelf * kShelf;
  const shelf: BiquadFilterCoeffs = {
    b: [
      (vh + (vb * kShelf) / qShelf + kShelf * kShelf) / a0Shelf,
      (2.0 * (kShelf * kShelf - vh)) / a0Shelf,
      (vh - (vb * kShelf) / qShelf + kShelf * kShelf) / a0Shelf,
    ],
    a: [
      1.0,
      (2.0 * (kShelf * kShelf - 1.0)) / a0Shelf,
      (1.0 - kShelf / qShelf + kShelf * kShelf) / a0Shelf,
    ],
  };

  // Stage 2: High-pass filter (RLB weighting)
  const f0Hp = 38.13547087602444;
  const qHp = 0.5003270373238773;
  const kHp = Math.tan((Math.PI * f0Hp) / rate);
  const a0Hp = 1.0 + kHp / qHp + kHp * kHp;
  const highPass: BiquadFilterCoeffs = {
    b: [1.0, -2.0, 1.0],
    a: [
      1.0,
      (2.0 * (kHp * kHp - 1.0)) / a0Hp,
      (1.0 - kHp / qHp + kHp * kHp) / a0Hp,
    ],
  };

  return [shelf, highPass];
}

function is2DInput(data: LoudnessAudioInput): data is Loudness2DInput {
  if (!data || typeof data.length !== 'number') return false;
  if (data.length === 0) return false;
  const first = (data as ArrayLike<unknown>)[0];
  return typeof first !== 'number' && first !== null && typeof first === 'object' && typeof (first as ArrayLike<unknown>).length === 'number';
}

function applyBiquadInPlace(samples: Float64Array, filter: BiquadFilterCoeffs): void {
  const [b0, b1, b2] = filter.b;
  const [, a1, a2] = filter.a;
  let x1 = 0.0;
  let x2 = 0.0;
  let y1 = 0.0;
  let y2 = 0.0;
  for (let i = 0; i < samples.length; i += 1) {
    const x = samples[i];
    const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
    samples[i] = y;
  }
}

/**
 * Pure TypeScript ITU-R BS.1770 integrated loudness (LUFS).
 *
 * `data`: 1D mono array-like `(samples)` or 2D `(samples, channels)` float values in `[-1, 1]`.
 * Returns `-Infinity` when audio falls below the -70 LUFS absolute gate or -10 LU relative gate.
 * Throws `Error` when sample rate is non-positive, shape/channel count is invalid, or audio < 400 ms.
 */
export function integratedLoudness(data: LoudnessAudioInput, rate: number): number {
  const sr = Math.trunc(rate);
  if (!Number.isFinite(rate) || sr <= 0) {
    throw new Error(`Sample rate must be positive, got ${rate}.`);
  }
  if (!data || typeof data.length !== 'number') {
    throw new Error('Audio must be shaped (samples,) or (samples, channels).');
  }

  const length = data.length;
  let channels = 1;
  let channelBuffers: Float64Array[];

  if (is2DInput(data)) {
    channels = data[0].length;
    if (channels < 1) {
      throw new Error('Audio must be shaped (samples,) or (samples, channels).');
    }
    if (channels > CHANNEL_WEIGHTS.length) {
      throw new Error(`At most ${CHANNEL_WEIGHTS.length} channels are supported, got ${channels}.`);
    }
    channelBuffers = Array.from({ length: channels }, () => new Float64Array(length));
    for (let i = 0; i < length; i += 1) {
      const row = data[i];
      if (!row || row.length !== channels) {
        throw new Error('Audio must have consistent channel dimensions across all samples.');
      }
      for (let c = 0; c < channels; c += 1) {
        channelBuffers[c][i] = Number(row[c]);
      }
    }
  } else {
    const mono = new Float64Array(length);
    for (let i = 0; i < length; i += 1) {
      mono[i] = Number((data as Loudness1DInput)[i]);
    }
    channelBuffers = [mono];
  }

  const block = Math.round(BLOCK_SECS * sr);
  const step = Math.max(1, Math.round(STEP_SECS * sr));
  if (length < block) {
    throw new Error('Audio must be at least one gating block (400 ms) long.');
  }

  const [shelf, highPass] = kWeighting(sr);

  // Filter each channel through K-weighting and build cumulative energy prefix sums
  const energy = channelBuffers.map((buf) => {
    applyBiquadInPlace(buf, shelf);
    applyBiquadInPlace(buf, highPass);
    const prefix = new Float64Array(length + 1);
    let acc = 0.0;
    for (let i = 0; i < length; i += 1) {
      acc += buf[i] * buf[i];
      prefix[i + 1] = acc;
    }
    return prefix;
  });

  const blockCount = Math.floor((length - block) / step) + 1;
  const powers = new Float64Array(blockCount);
  const blockLufs = new Float64Array(blockCount);

  let absKeepCount = 0;
  let absPowerSum = 0.0;

  for (let b = 0; b < blockCount; b += 1) {
    const start = b * step;
    const end = start + block;
    let power = 0.0;
    for (let c = 0; c < channels; c += 1) {
      const meanSq = (energy[c][end] - energy[c][start]) / block;
      power += meanSq * CHANNEL_WEIGHTS[c];
    }
    powers[b] = power;
    const lufs = power > 0 ? -0.691 + 10.0 * Math.log10(power) : Number.NEGATIVE_INFINITY;
    blockLufs[b] = lufs;
    if (lufs > ABSOLUTE_GATE_LUFS) {
      absKeepCount += 1;
      absPowerSum += power;
    }
  }

  if (absKeepCount === 0) {
    return Number.NEGATIVE_INFINITY;
  }

  const relativeGate = -0.691 + 10.0 * Math.log10(absPowerSum / absKeepCount) + RELATIVE_GATE_LU;
  let relKeepCount = 0;
  let relPowerSum = 0.0;

  for (let b = 0; b < blockCount; b += 1) {
    if (blockLufs[b] > ABSOLUTE_GATE_LUFS && blockLufs[b] > relativeGate) {
      relKeepCount += 1;
      relPowerSum += powers[b];
    }
  }

  if (relKeepCount === 0) {
    return Number.NEGATIVE_INFINITY;
  }

  return -0.691 + 10.0 * Math.log10(relPowerSum / relKeepCount);
}

export const integrated_loudness = integratedLoudness;

/**
 * Helper converting little-endian signed PCM16 mono bytes to normalized float64 `[-1, 1]`.
 */
export function pcm16ToLoudnessFloat(pcm: Uint8Array): Float64Array {
  const sampleCount = Math.floor(pcm.byteLength / 2);
  const out = new Float64Array(sampleCount);
  for (let i = 0; i < sampleCount; i += 1) {
    const lo = pcm[i * 2];
    const hi = pcm[i * 2 + 1];
    const raw = lo | (hi << 8);
    const signed = raw >= 0x8000 ? raw - 0x10000 : raw;
    out[i] = signed / 32768.0;
  }
  return out;
}

/**
 * Installs loudness support into the module registry before audio pipelines start.
 * Returns `true` if a native loudness module loaded cleanly, or `false` if the
 * pure-TS BS.1770 fallback had to be installed instead. Subsequent calls are idempotent.
 */
export function install(nativeLoader?: () => Partial<LoudnessModule> | null): boolean {
  if (_installedModule !== null) {
    return !_installedModule.__stonic_fallback__;
  }

  try {
    if (!nativeLoader) {
      throw new Error('Native loudness binary unavailable in JS runtime.');
    }
    const loaded = nativeLoader();
    const fn = loaded?.integratedLoudness ?? loaded?.integrated_loudness;
    if (!loaded || typeof fn !== 'function') {
      throw new Error('Native loudness module did not export integratedLoudness.');
    }
    _installedModule = {
      ...loaded,
      __stonic_fallback__: false,
      integratedLoudness: fn.bind(loaded),
      integrated_loudness: fn.bind(loaded),
    };
    _fallbackReason = null;
    return true;
  } catch (err) {
    _installedModule = {
      __doc__: 'Stonic: pure BS.1770 fallback (the native loudness DLL could not load).',
      __stonic_fallback__: true,
      integratedLoudness,
      integrated_loudness: integratedLoudness,
    };
    _fallbackReason = err instanceof Error ? err.message : String(err);
    return false;
  }
}

export function fallbackReason(): string | null {
  return _fallbackReason;
}

export function getLoudnessModule(): LoudnessModule {
  if (_installedModule === null) {
    install();
  }
  return _installedModule!;
}

export function resetLoudnessGuard(): void {
  _installedModule = null;
  _fallbackReason = null;
}
