#!/usr/bin/env python3
"""「放个屁」 sticker: synthesize the "噗" sound (no recording exists; nothing is downloaded).

  assets/sounds/v7/fart_02.m4a   「噗～」    longer, squeaky tail that rises then drops   <- the owner's pick, shipped
  (--all also writes the two candidates that were not picked: fart_01 「噗」 one short puff sliding down,
   fart_03 「噗噗」 two quick puffs; they are not in the repo)

Method (a cartoon "raspberry"): a train of pulses whose rate is the pitch (60–260 Hz, slightly jittered), each
pulse ringing a short damped resonance (a soft "p" body, 250–520 Hz), plus a little low-passed breath noise that
follows the pulses, under a fast-attack / slow-decay envelope. Everything is low-passed so it stays round, not harsh.
Mono 44.1 kHz, peak <= -1 dBFS, level matched (RMS of the loud part) to the shipped short effects poke_05 /
bubble_04 / bubble_01. Deterministic (fixed seeds).

usage: python3 tools/make_fart_sounds.py [--all] [--wav-dir DIR]     (needs numpy + scipy and macOS afconvert)
The owner picked fart_02 from a listening page (design/v022-fart/sounds.html); it still has to be heard in the app
(tasks/lessons.md: sounds must be heard).
"""
import argparse, os, subprocess, tempfile, wave
import numpy as np
from scipy.signal import butter, sosfilt

SR = 44100
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'assets/sounds/v7')
REFS = ['poke_05.m4a', 'bubble_04.m4a', 'bubble_01.m4a']
PICKED = 'fart_02'   # sounds.json "fart"


def lowpass(x, hz, order=4):
    return sosfilt(butter(order, hz, btype='low', fs=SR, output='sos'), x)


def puff(seconds, pitch, formant, seed, flutter=0.0, breath=0.25, decay=3.0):
    """One puff. `pitch` / `formant`: lists of (time fraction, Hz) breakpoints."""
    rng = np.random.default_rng(seed)
    n = int(seconds * SR)
    t = np.arange(n) / SR
    frac = t / seconds
    f0 = np.interp(frac, *zip(*pitch))
    fm = np.interp(frac, *zip(*formant))
    # pulse positions: integrate the (jittered) pitch
    pulses = np.zeros(n)
    pos = 0.0
    while pos < n - 1:
        i = int(pos)
        pulses[i] = 1.0 + 0.25 * rng.standard_normal()
        pos += SR / f0[i] * (1 + 0.06 * rng.standard_normal())
    # each pulse rings a damped resonance at the formant frequency
    k = int(0.03 * SR)
    kt = np.arange(k) / SR
    out = np.zeros(n + k)
    for i in np.flatnonzero(pulses):
        out[i:i + k] += pulses[i] * np.sin(2 * np.pi * fm[i] * kt) * np.exp(-kt / 0.006)
    out = out[:n]
    # breath noise gated by the pulses (so it flaps with them instead of hissing)
    gate = lowpass(np.abs(pulses) * 30, 90, 2)
    out += breath * lowpass(rng.standard_normal(n), 1400) * np.clip(gate, 0, 1.5)
    if flutter:
        out *= 1 - 0.35 * (0.5 + 0.5 * np.sin(2 * np.pi * flutter * t))
    env = np.minimum(t / 0.012, 1.0) * np.exp(-decay * frac) * np.minimum((seconds - t) / 0.04, 1.0)
    return lowpass(out * env, 1800)


def candidates():
    a = puff(0.36, [(0, 150), (0.25, 120), (1, 62)], [(0, 420), (1, 260)], seed=1)
    b = puff(0.56, [(0, 120), (0.35, 170), (0.7, 260), (1, 150)], [(0, 380), (0.7, 520), (1, 360)], seed=2,
             flutter=26, breath=0.2, decay=2.0)
    c1 = puff(0.15, [(0, 165), (1, 120)], [(0, 440), (1, 330)], seed=3, decay=2.2)
    c2 = puff(0.24, [(0, 135), (1, 70)], [(0, 400), (1, 250)], seed=4, decay=2.8)
    c = np.concatenate([c1, np.zeros(int(0.07 * SR)), c2])
    return [('fart_01', '噗', a), ('fart_02', '噗～', b), ('fart_03', '噗噗', c)]


def loud_rms(x):
    """RMS of the loudest 50 % of 20 ms frames (a short effect has no stable programme loudness to measure)."""
    w = int(0.02 * SR)
    frames = [x[i:i + w] for i in range(0, max(1, len(x) - w + 1), w)]
    e = sorted((float(np.sqrt(np.mean(f ** 2))) for f in frames), reverse=True)
    top = e[:max(1, len(e) // 2)]
    return float(np.sqrt(np.mean(np.square(top))))


def read_m4a(path):
    with tempfile.TemporaryDirectory() as d:
        wav = os.path.join(d, 'x.wav')
        subprocess.run(['afconvert', '-f', 'WAVE', '-d', 'LEI16@44100', '-c', '1', path, wav], check=True)
        with wave.open(wav) as w:
            return np.frombuffer(w.readframes(w.getnframes()), dtype='<i2').astype(float) / 32768


def write_wav(path, x):
    with wave.open(path, 'wb') as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR)
        w.writeframes((np.clip(x, -1, 1) * 32767).astype('<i2').tobytes())


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--wav-dir', help='also keep the WAV versions here (listening page)')
    ap.add_argument('--all', action='store_true', help='also write the candidates that were not picked')
    args = ap.parse_args()
    target = float(np.median([loud_rms(read_m4a(os.path.join(ROOT, 'assets/sounds', r))) for r in REFS]))
    os.makedirs(OUT, exist_ok=True)
    for name, label, x in candidates():
        if not args.all and name != PICKED:
            continue
        x = x / np.max(np.abs(x))
        x *= min(target / loud_rms(x), 10 ** (-1 / 20))   # level like the short effects, peak <= -1 dBFS
        tmp = os.path.join(args.wav_dir or tempfile.mkdtemp(), name + '.wav')
        if args.wav_dir:
            os.makedirs(args.wav_dir, exist_ok=True)
        write_wav(tmp, x)
        dst = os.path.join(OUT, name + '.m4a')
        subprocess.run(['afconvert', '-f', 'm4af', '-d', 'aac', '-b', '128000', tmp, dst], check=True)
        y = read_m4a(dst)
        print(f'{name} 「{label}」 {len(x) / SR:.2f} s  peak {20 * np.log10(np.max(np.abs(y))):.1f} dBFS  '
              f'loud-part RMS {20 * np.log10(loud_rms(y)):.1f} dBFS (target {20 * np.log10(target):.1f})')


if __name__ == '__main__':
    main()
