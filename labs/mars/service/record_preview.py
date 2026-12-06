"""Record a deterministic browser replay from the native Mars controller."""

from __future__ import annotations

import argparse
import json
import math
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

os.environ.setdefault("GZ_PARTITION", "asw-portfolio-replay")

from native_session import NativeSession
from spherical_wheel.model import REPO_ROOT


SOURCE_REVISION = "6a77e73836cc18e11b989b1f14ef311fe43c138e"
FRAME_RATE = 24
DRIVE_SECONDS = 4.5
RELEASE_SECONDS = 4.5


def record():
    revision = subprocess.check_output(
        ["git", "-C", str(REPO_ROOT), "rev-parse", "HEAD"], text=True,
    ).strip()
    if revision != SOURCE_REVISION:
        raise RuntimeError(f"Expected native revision {SOURCE_REVISION}, found {revision}")

    with TemporaryDirectory(prefix="asw-portfolio-replay-") as workspace:
        session = NativeSession(workspace)
        try:
            session.set_drive_speed(0.50)
            yaw = math.radians(session.start_yaw_deg)
            direction = (math.cos(yaw), math.sin(yaw))
            drive_ticks = round(DRIVE_SECONDS / session.dt)
            total_ticks = drive_ticks + round(RELEASE_SECONDS / session.dt)
            frames = [session.snapshot()]
            start_time = frames[0]["time_s"]
            next_index = 1
            for tick in range(1, total_ticks + 1):
                session.tick(*(direction if tick <= drive_ticks else (0.0, 0.0)))
                if tick * session.dt + 1e-9 >= next_index / FRAME_RATE or tick == total_ticks:
                    frame = session.snapshot()
                    if frame["fallen"]:
                        raise RuntimeError(f"The native wheel fell at {frame['time_s']:.3f} s")
                    frames.append(frame)
                    next_index += 1
        finally:
            session.close()

    support_sets = sorted({
        tuple(sorted({
            contact["tag"] for contact in frame["contacts"] if contact["normal_force_N"] > 0.05
        }))
        for frame in frames
    } - {()})
    displacement = math.dist(frames[0]["position_m"][:2], frames[-1]["position_m"][:2])
    if displacement < 0.15 or not support_sets or not any(frame["estimated"] for frame in frames):
        raise RuntimeError("The recording lacks native travel, loaded contacts, or a contact estimate")

    metadata = {
        "source_revision": revision,
        "engine": "Gazebo Harmonic / DART",
        "scenario": "plain_traverse",
        "joystick_release_s": start_time + DRIVE_SECONDS,
        "target_speed_mps": 0.50,
        "frames": frames,
    }
    print(json.dumps({
        "frames": len(frames),
        "duration_s": frames[-1]["time_s"] - start_time,
        "displacement_m": displacement,
        "peak_speed_mps": max(frame["speed_mps"] for frame in frames),
        "final_speed_mps": frames[-1]["speed_mps"],
        "max_tilt_deg": max(frame["tilt_deg"] for frame in frames),
        "loaded_support_sets": support_sets,
    }))
    return metadata


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--output", type=Path,
        default=Path(__file__).resolve().parents[1] / "web-assets" / "native-run.json",
    )
    args = parser.parse_args()
    data = json.dumps(record(), separators=(",", ":"), allow_nan=False) + "\n"
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(data, encoding="utf-8")
