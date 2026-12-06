import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ABSOLUTE_GATE_LUFS,
  BLOCK_SECS,
  CHANNEL_WEIGHTS,
  RELATIVE_GATE_LU,
  STEP_SECS,
  fallbackReason,
  getLoudnessModule,
  install,
  integratedLoudness,
  kWeighting,
  pcm16ToLoudnessFloat,
  resetLoudnessGuard,
} from '../src/myraa/MyraaLoudnessGuard.ts';

function sineWave(seconds: number, freqHz: number, amplitude: number, rate: number): Float64Array {
  const count = Math.round(seconds * rate);
  const out = new Float64Array(count);
  for (let i = 0; i < count; i += 1) {
    out[i] = amplitude * Math.sin((2 * Math.PI * freqHz * i) / rate);
  }
  return out;
}

test('ITU-R BS.1770 K-weighting and integratedLoudness match reference calibration and gating rules', () => {
  assert.equal(BLOCK_SECS, 0.4);
  assert.equal(STEP_SECS, 0.1);
  assert.equal(ABSOLUTE_GATE_LUFS, -70.0);
  assert.equal(RELATIVE_GATE_LU, -10.0);
  assert.deepEqual(CHANNEL_WEIGHTS, [1.0, 1.0, 1.0, 1.41, 1.41]);

  // Verify 48 kHz K-weighting coefficients stay finite and properly normalized (a0 = 1.0)
  const [shelf, hp] = kWeighting(48_000);
  assert.equal(shelf.a[0], 1.0);
  assert.equal(hp.a[0], 1.0);

  // Full-scale (1.0) 997 Hz mono sine wave at 48 kHz measures right near -3.01 LUFS
  const refMono = sineWave(1.0, 997, 1.0, 48_000);
  const lufsMono = integratedLoudness(refMono, 48_000);
  assert.ok(Math.abs(lufsMono - -3.01) < 0.05, `Expected ~ -3.01 LUFS, got ${lufsMono}`);

  // 16 kHz sine (half amplitude = -6.02 dB quieter -> ~ -9.03 LUFS)
  const half16k = sineWave(1.0, 997, 0.5, 16_000);
  const lufsHalf = integratedLoudness(half16k, 16_000);
  assert.ok(Math.abs(lufsHalf - -9.03) < 0.15, `Expected ~ -9.03 LUFS, got ${lufsHalf}`);

  // Stereo (L+R equal power -> +3.01 dB higher total power weight than single mono channel)
  const stereo = Array.from({ length: refMono.length }, (_, i) => [refMono[i], refMono[i]]);
  const lufsStereo = integratedLoudness(stereo, 48_000);
  assert.ok(Math.abs(lufsStereo - 0.0) < 0.05, `Expected ~ 0.0 LUFS for dual full-scale stereo, got ${lufsStereo}`);

  // Relative gate drops quiet background blocks (< -10 LU below ungated mean) so loud + quiet stays near loud LUFS
  const loud = sineWave(1.0, 997, 1.0, 16_000);
  const quiet = sineWave(1.0, 997, 0.02, 16_000); // ~34 dB quieter -> well below -10 LU relative gate
  const combined = new Float64Array(loud.length + quiet.length);
  combined.set(loud, 0);
  combined.set(quiet, loud.length);
  const lufsGated = integratedLoudness(combined, 16_000);
  // Ungated 50%-duty signal would measure ~ -6.0 LUFS; dropping the quiet blocks via -10 LU keeps it near -3.7 LUFS
  assert.ok(lufsGated > -4.2 && lufsGated < -3.0, `Expected relative gate to drop quiet blocks, got ${lufsGated}`);

  // Silence or sub-gate signal returns -Infinity
  assert.equal(integratedLoudness(new Float64Array(16_000), 16_000), Number.NEGATIVE_INFINITY);
  assert.equal(integratedLoudness(sineWave(0.6, 997, 1e-5, 16_000), 16_000), Number.NEGATIVE_INFINITY);

  // Validation errors match pyloudnorm / native loudness checks
  assert.throws(() => integratedLoudness(refMono, 0), /Sample rate must be positive/);
  assert.throws(() => integratedLoudness(new Float64Array(100), 16_000), /400 ms/);
  assert.throws(
    () => integratedLoudness(Array.from({ length: 16_000 }, () => [0, 0, 0, 0, 0, 0]), 16_000),
    /At most 5 channels/
  );

  // PCM16 conversion helper
  const pcm = new Uint8Array([0x00, 0x40, 0x00, 0xc0]); // +0.5, -0.5
  const floats = pcm16ToLoudnessFloat(pcm);
  assert.equal(floats[0], 0.5);
  assert.equal(floats[1], -0.5);
});

test('install() falls back cleanly on Smart App Control / DLL load errors and preserves idempotency', () => {
  resetLoudnessGuard();

  // Simulating Windows Smart App Control policy error
  const usedNative = install(() => {
    throw new Error('OSError: [WinError 4551] An Application Control policy has blocked this file');
  });
  assert.equal(usedNative, false);
  assert.ok(fallbackReason()?.includes('Application Control policy'));
  assert.equal(getLoudnessModule().__stonic_fallback__, true);

  // Repeated install() does not overwrite and still returns false (fallback active)
  const second = install(() => ({ integratedLoudness: () => -12.0 }));
  assert.equal(second, false);
  assert.equal(getLoudnessModule().__stonic_fallback__, true);

  // Resetting and installing a healthy native module returns true with null fallbackReason
  resetLoudnessGuard();
  const nativeOk = install(() => ({ integratedLoudness: () => -14.0 }));
  assert.equal(nativeOk, true);
  assert.equal(fallbackReason(), null);
  assert.equal(getLoudnessModule().__stonic_fallback__, false);
  assert.equal(getLoudnessModule().integrated_loudness(new Float64Array(8_000), 16_000), -14.0);

  resetLoudnessGuard();
});
