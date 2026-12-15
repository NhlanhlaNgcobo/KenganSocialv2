import subprocess
import tempfile
import unittest
from pathlib import Path

from style_analysis import classify_transitions, is_fit_frame, probe_video

import numpy as np

A = "testsrc2=size=640x360:rate=30"
B = "smptehdbars=size=640x360:rate=30"


def make(out: Path, transition: str) -> float:
    """Two 2-second shots joined at 2.0 s by an xfade transition (or a hard cut); returns the cut time."""
    if transition == "cut":
        graph = "[0:v][1:v]concat=n=2:v=1:a=0,format=yuv420p[v]"
        cut = 2.0
    else:
        graph = f"[0:v][1:v]xfade=transition={transition}:duration=0.5:offset=1.75,format=yuv420p[v]"
        cut = 2.0
    subprocess.run(
        # xfade needs shot A to run to the end of the transition (offset + duration = 2.25 s).
        ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-t", "2" if transition == "cut" else "2.25", "-i", A, "-f", "lavfi", "-t", "2", "-i", B,
         "-filter_complex", graph, "-map", "[v]", "-c:v", "libx264", "-preset", "ultrafast", str(out)],
        check=True,
    )
    return cut


class TransitionTests(unittest.TestCase):
    def check(self, transition: str, expected: str):
        with tempfile.TemporaryDirectory() as d:
            video = Path(d) / "v.mp4"
            cut = make(video, transition)
            result = classify_transitions(video, [cut], probe_video(video))
            self.assertEqual(result["checked"], 1, result)
            found = [k for k, n in result["counts"].items() if n]
            self.assertEqual(found, [expected], result)

    def test_hard_cut(self):
        self.check("cut", "cut")

    def test_dissolve(self):
        self.check("fade", "dissolve")

    def test_dip_to_black(self):
        self.check("fadeblack", "black")

    def test_dip_to_white(self):
        self.check("fadewhite", "white")

    def test_blurred_swipe_is_a_whip(self):
        self.check("hblur", "whip")


class LayoutTests(unittest.TestCase):
    def test_fit_frame_has_flat_bands(self):
        rng = np.random.default_rng(1)
        frame = np.full((640, 360), 90, dtype=np.uint8)
        frame[200:440] = rng.integers(0, 255, (240, 360), dtype=np.uint8)
        self.assertTrue(is_fit_frame(frame))
        self.assertFalse(is_fit_frame(rng.integers(0, 255, (640, 360), dtype=np.uint8)))


if __name__ == "__main__":
    unittest.main()
