"""Render a native Gazebo Mars state with the project's original replay scene."""

from __future__ import annotations

from collections.abc import Mapping
from io import BytesIO
import os

os.environ.setdefault("MUJOCO_GL", "egl")

import mujoco
import numpy as np
from PIL import Image, ImageDraw

from spherical_wheel.gazebo.mars_compare import replay_plant


_WIDTH = 900
_HEIGHT = 540
_MINT = "#86edaf"
_MAGENTA = "#fa7be8"
_GOLD = "#ffc56c"
_OUTLINE = "#162120"


def _position(record):
    if isinstance(record, Mapping):
        for name in ("position_m", "point_m", "pos", "mapped_point_m", "preview_point_m"):
            if name in record:
                record = record[name]
                break
        else:
            return None
    if record is None:
        return None
    point = np.asarray(record, dtype=float)
    if point.shape == (3,) and np.isfinite(point).all():
        return point
    return None


class _ImageProjection:
    def __init__(self, scene, size):
        left_eye, right_eye = scene.camera[0], scene.camera[1]
        camera = mujoco.mjv_averageCamera(left_eye, right_eye)
        self.width, self.height = size
        self.position = np.asarray(camera.pos, dtype=float)
        self.forward = np.asarray(camera.forward, dtype=float)
        self.up = np.asarray(camera.up, dtype=float)
        self.right = np.cross(self.forward, self.up)
        self.near = float(camera.frustum_near)
        self.far = float(camera.frustum_far)
        self.top = float(camera.frustum_top)
        self.frustum_height = self.top - float(camera.frustum_bottom)
        self.frustum_width = self.frustum_height * self.width / self.height
        self.left = float(camera.frustum_center) - self.frustum_width / 2
        self.orthographic = bool(camera.orthographic)

    def pixel(self, record):
        point = _position(record)
        if point is None:
            return None
        local = point - self.position
        depth = self.forward @ local
        if not self.near < depth < self.far:
            return None
        scale = 1.0 if self.orthographic else self.near / depth
        x = (scale * (self.right @ local) - self.left) * self.width / self.frustum_width
        y = (self.top - scale * (self.up @ local)) * self.height / self.frustum_height
        if 0 <= x < self.width and 0 <= y < self.height:
            return float(x), float(y)
        return None


class NativeView:
    """A render-only replay scene. Create, use and close on the same thread."""

    def __init__(self, config, yard, bounds, directory):
        replay = replay_plant(config, yard, bounds, directory)
        self.model, self.data = replay.model, replay.data
        self.model.vis.global_.offwidth = max(_WIDTH, self.model.vis.global_.offwidth)
        self.model.vis.global_.offheight = max(_HEIGHT, self.model.vis.global_.offheight)
        self.renderer = mujoco.Renderer(self.model, width=_WIDTH, height=_HEIGHT)
        self.option = mujoco.MjvOption()
        self.option.geomgroup[3:] = 0
        self.option.sitegroup[3:] = 0
        self.camera = mujoco.MjvCamera()
        self.camera.type = mujoco.mjtCamera.mjCAMERA_FREE
        self.camera.azimuth = 112.0
        self.camera.elevation = -24.0
        self.camera.distance = 1.7

    def render(self, qpos, contacts, estimated=None, preview=()):
        """Encode the supplied physics state and world-frame contact overlays."""
        if self.renderer is None:
            raise RuntimeError("The Mars renderer is closed")
        pose = np.asarray(qpos, dtype=float)
        if pose.shape != self.data.qpos.shape or not np.isfinite(pose).all():
            raise ValueError(f"Expected a finite Gazebo pose with {self.model.nq} coordinates")
        self.data.qpos[:] = pose
        self.data.qvel[:] = 0.0
        mujoco.mj_forward(self.model, self.data)
        self.camera.lookat[:] = pose[:3] + np.array([0.0, 0.0, 0.06])
        self.renderer.update_scene(self.data, camera=self.camera, scene_option=self.option)
        scene = self.renderer.scene
        scene.flags[mujoco.mjtRndFlag.mjRND_SHADOW] = False
        image = Image.fromarray(self.renderer.render())

        # X-ray screen glyphs keep the actual support points visible beneath the wheel.
        projection = _ImageProjection(scene, image.size)
        overlay = ImageDraw.Draw(image)
        for record in (() if preview is None else preview):
            marker = projection.pixel(record)
            if marker is None:
                continue
            x, y = marker
            outline = ((x, y - 10), (x + 10, y), (x, y + 10), (x - 10, y), (x, y - 10))
            if isinstance(record, Mapping) and not record.get("predicted_exposed", True):
                segments = []
                for start, end in zip(outline[:-1], outline[1:]):
                    a, b = np.asarray(start), np.asarray(end)
                    segments.append((tuple(a + .15 * (b - a)), tuple(a + .65 * (b - a))))
            else:
                segments = [outline]
            for segment in segments:
                overlay.line(segment, fill=_OUTLINE, width=4)
                overlay.line(segment, fill=_GOLD, width=2)
        for record in (() if contacts is None else contacts):
            if isinstance(record, Mapping) and "normal_force_N" in record:
                if not float(record["normal_force_N"]) > .05:
                    continue
            marker = projection.pixel(record)
            if marker is None:
                continue
            x, y = marker
            overlay.ellipse((x - 5, y - 5, x + 5, y + 5), fill=_MINT, outline=_OUTLINE, width=2)
        estimate = projection.pixel(estimated)
        if estimate is not None:
            x, y = estimate
            overlay.ellipse((x - 7, y - 7, x + 7, y + 7), outline=_OUTLINE, width=4)
            overlay.ellipse((x - 7, y - 7, x + 7, y + 7), outline=_MAGENTA, width=2)
        with BytesIO() as output:
            image.save(output, format="JPEG", quality=86)
            return output.getvalue()

    def close(self):
        renderer, self.renderer = self.renderer, None
        if renderer is not None:
            renderer.close()
