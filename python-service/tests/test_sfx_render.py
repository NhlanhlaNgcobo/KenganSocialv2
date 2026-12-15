import io
import os
import tempfile
import unittest

import numpy as np
import soundfile as sf

import sfx_render


def peak_at(audio, rate):
    return sfx_render._peak_index(audio, rate) / rate


class AlignTests(unittest.TestCase):
    rate = 44100

    def click(self, at):
        audio = np.zeros(self.rate, dtype=np.float32)
        audio[int(at * self.rate)] = 1.0
        return audio

    def test_early_peak_is_padded_to_anchor(self):
        out = sfx_render.align_to_anchor(self.click(0.05), self.rate, 0.27)
        self.assertAlmostEqual(peak_at(out, self.rate), 0.27, delta=0.002)

    def test_late_peak_is_trimmed_to_anchor(self):
        out = sfx_render.align_to_anchor(self.click(0.4), self.rate, 0.06)
        self.assertAlmostEqual(peak_at(out, self.rate), 0.06, delta=0.002)

    def test_build_keeps_shape_and_drops_leading_silence(self):
        audio = np.zeros(self.rate, dtype=np.float32)
        audio[int(0.3 * self.rate):] = 0.5
        out = sfx_render.align_to_anchor(audio, self.rate, None)
        self.assertLess(len(out), len(audio))
        self.assertGreater(len(out), int(0.69 * self.rate))


@unittest.skipUnless(sfx_render.earshot_available(), "earshot is not installed")
class RenderTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        os.environ["SFX_CACHE_DIR"] = cls.tmp.name

    @classmethod
    def tearDownClass(cls):
        os.environ.pop("SFX_CACHE_DIR", None)
        cls.tmp.cleanup()

    def test_every_kind_renders_a_short_mono_wav_with_its_peak_at_the_anchor(self):
        for kind, design in sfx_render.SFX_DESIGNS.items():
            with self.subTest(kind=kind):
                audio, rate = sf.read(io.BytesIO(sfx_render.render_sfx(kind)), dtype="float32")
                self.assertEqual(audio.ndim, 1)
                length = len(audio) / rate
                self.assertTrue(0.1 < length < 3.0, length)
                self.assertLessEqual(float(np.max(np.abs(audio))), 0.99)
                if design["anchor"] is not None:
                    self.assertAlmostEqual(peak_at(audio, rate), design["anchor"], delta=0.02)

    def test_second_call_is_served_from_the_cache_unchanged(self):
        first = sfx_render.render_sfx("pop")
        self.assertEqual(sfx_render.render_sfx("pop"), first)

    def test_unknown_kind_is_rejected(self):
        with self.assertRaises(KeyError):
            sfx_render.render_sfx("laser")


if __name__ == "__main__":
    unittest.main()
