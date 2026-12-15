"""
AI Edit sound effects rendered with Earshot (MIT, https://github.com/Leonxlnx/earshot), pinned in
requirements.txt. Earshot rebuilds recorded sounds in code: no model, no network, no audio files.

Each kind the planner cues (server/src/services/ai-edit/enhance.js SFX_KINDS) maps to one catalogue
design and seed, so a kind always sounds the same. The render is shifted so its loudest moment lands
where the planner's cue timing expects it (the same place as the editor's built-in synth), then
cached on disk, so each kind renders once per container.

Turn it off with SFX_ENGINE=builtin: the endpoint then answers 503 and the editor uses its own synth.
"""
from __future__ import annotations

import hashlib
import io
import os
import subprocess
import sys
import tempfile
import threading
from pathlib import Path

import numpy as np
import soundfile as sf

# anchor: seconds from the start where the sound's peak should sit (None: keep the start, for builds).
SFX_DESIGNS = {
    'impact': {'sound': 'slam/title', 'seed': 7, 'anchor': 0.06},
    'whoosh': {'sound': 'whoosh/airy', 'seed': 7, 'anchor': 0.27},
    'pop': {'sound': 'pop/soft', 'seed': 7, 'anchor': 0.01},
    'riser': {'sound': 'rise/air', 'seed': 7, 'dur': 1.6, 'anchor': None},
}

RENDER_TIMEOUT_S = 120
_lock = threading.Lock()


def engine_enabled() -> bool:
    return os.getenv('SFX_ENGINE', 'earshot').strip().lower() == 'earshot'


def earshot_available() -> bool:
    try:
        import earshot  # noqa: F401
    except Exception:
        return False
    return True


def earshot_version() -> str:
    try:
        from importlib.metadata import version

        return version('earshot')
    except Exception:
        return 'unknown'


def cache_dir() -> Path:
    path = Path(os.getenv('SFX_CACHE_DIR') or Path(tempfile.gettempdir()) / 'kengan-sfx')
    path.mkdir(parents=True, exist_ok=True)
    return path


def _cache_key(kind: str) -> str:
    design = SFX_DESIGNS[kind]
    raw = f"{kind}|{design}|{earshot_version()}|v1"
    return hashlib.sha256(raw.encode()).hexdigest()[:16]


def _peak_index(mono: np.ndarray, rate: int) -> int:
    """Loudest moment by a 10 ms RMS envelope (a single spike sample doesn't count)."""
    win = max(1, int(rate * 0.01))
    energy = np.convolve(mono.astype(np.float64) ** 2, np.ones(win) / win, mode='same')
    return int(np.argmax(energy))


def align_to_anchor(audio: np.ndarray, rate: int, anchor: float | None) -> np.ndarray:
    """Pads with silence or trims the start so the peak sits `anchor` seconds in.
    A trimmed start gets a short fade-in so it doesn't click."""
    mono = audio if audio.ndim == 1 else audio.mean(axis=1)
    if anchor is None:
        # Drop leading silence only.
        loud = np.flatnonzero(np.abs(mono) > 10 ** (-50 / 20))
        start = max(0, int(loud[0]) - int(rate * 0.005)) if loud.size else 0
        return audio[start:]
    shift = int(round(anchor * rate)) - _peak_index(mono, rate)
    if shift >= 0:
        pad = np.zeros((shift,) + audio.shape[1:], dtype=audio.dtype)
        return np.concatenate([pad, audio])
    out = audio[-shift:].copy()
    fade = min(len(out), int(rate * 0.012))
    if fade:
        ramp = np.linspace(0.0, 1.0, fade, dtype=out.dtype)
        out[:fade] = out[:fade] * (ramp if out.ndim == 1 else ramp[:, None])
    return out


def _render(kind: str, target: Path) -> None:
    design = SFX_DESIGNS[kind]
    with tempfile.TemporaryDirectory() as tmp:
        raw = Path(tmp) / 'raw.wav'
        cmd = [sys.executable, '-m', 'earshot', 'make', '--sound', design['sound'], '--seed', str(design['seed']), '--mono', '-o', str(raw)]
        if design.get('dur'):
            cmd += ['--dur', str(design['dur'])]
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=RENDER_TIMEOUT_S)
        if proc.returncode != 0 or not raw.is_file():
            raise RuntimeError(f"earshot failed for {kind}: {(proc.stderr or proc.stdout)[-300:]}")
        audio, rate = sf.read(str(raw), dtype='float32', always_2d=False)
    audio = align_to_anchor(audio, rate, design['anchor'])
    peak = float(np.max(np.abs(audio))) if audio.size else 0.0
    if peak > 0.98:
        audio = audio * (0.98 / peak)
    buf = io.BytesIO()
    sf.write(buf, audio, rate, format='WAV', subtype='PCM_16')
    tmp_target = target.with_suffix('.part')
    tmp_target.write_bytes(buf.getvalue())
    tmp_target.replace(target)


def render_sfx(kind: str) -> bytes:
    """WAV bytes for one kind, rendered once and then served from the cache."""
    if kind not in SFX_DESIGNS:
        raise KeyError(kind)
    target = cache_dir() / f"{kind}-{_cache_key(kind)}.wav"
    if not target.is_file():
        with _lock:
            if not target.is_file():
                _render(kind, target)
    return target.read_bytes()
