"""Joystick reference and read-only telemetry for the native Gazebo Mars plant."""

from pathlib import Path

import numpy as np

from spherical_wheel.control import jsonable
from spherical_wheel.gazebo.experiments import GazeboWorkspace
from spherical_wheel.gazebo.mars import MarsYard, build_route, route_samples
from spherical_wheel.gazebo.parity import SEED_CACHE
from spherical_wheel.offroad_control import OffroadController, OffroadParams
from spherical_wheel.offroad_experiments import measure_for, place_on_ground


DRIVE_PROFILES = {0.50: 0.25, 0.80: 0.28}


class NativeSession:
    """One native plant and controller. Call tick once per 5 ms simulation interval."""

    DRIVE_SPEED_M_S = 0.50
    REFERENCE_ACCELERATION_M_S2 = DRIVE_PROFILES[DRIVE_SPEED_M_S]
    START_PHASE_RAD = -1.0
    FALL_ANGLE_RAD = np.deg2rad(70)

    def __init__(self, directory):
        self.yard = MarsYard()
        self.path, self.start_yaw_deg = build_route('plain_traverse')
        x, y = self.path.origin
        self.bounds = (float(x - 4), float(x + 4), float(y - 4), float(y + 4))
        self.workspace = GazeboWorkspace(
            directory=Path(directory),
            seed_cache=SEED_CACHE,
            plant_options={
                'ground': 'marsyard2021_dem',
                'visual_bounds': self.bounds,
                'ground_check_points': route_samples(self.path, 9),
            },
        )
        self.plant = self.workspace.plant(self.yard)
        self.config = self.workspace.config
        self.dt = float(self.plant.dt)
        self._closed = False
        try:
            # I-114 designed the original gains with 0.30 m/s belt limits, then used 0.60
            # m/s operating limits on both the driven plant and the controller mirror.
            self.mirror = self.workspace.mirror()
            self.plant.bounds[3:] = 0.60
            self.mirror.bounds[3:] = 0.60
            params = OffroadParams(
                mode='hardware', rolling_allocation='least_squares', track_contact_point=False,
            )
            self.controller = OffroadController(
                self.mirror, self.workspace.design, params, phase=self.START_PHASE_RAD,
            )
            self.reset()
        except BaseException:
            self.close()
            raise

    def set_drive_speed(self, target_mps):
        self.REFERENCE_ACCELERATION_M_S2 = DRIVE_PROFILES[target_mps]
        self.DRIVE_SPEED_M_S = target_mps

    def reset(self):
        place_on_ground(
            self.plant, self.controller, self.path.origin, self.START_PHASE_RAD,
            yaw_deg=self.start_yaw_deg,
        )
        self._reference_xy = self.plant.data.qpos[:2].copy()
        self._reference_velocity = np.zeros(2)
        self._estimated = None
        self._estimated_time = None
        self._preview = []
        self._fallen = False

    def tick(self, x, y):
        """Take a joystick vector in native world XY. Zero input ramps into a hold."""
        if self._closed or self._fallen:
            return

        direction = np.array([x, y], dtype=float)
        if not np.all(np.isfinite(direction)):
            direction[:] = 0.0
        speed = self.DRIVE_SPEED_M_S * direction / max(1.0, float(np.linalg.norm(direction)))
        previous_velocity = self._reference_velocity.copy()
        remaining = speed - previous_velocity
        max_delta = self.REFERENCE_ACCELERATION_M_S2 * self.dt
        self._reference_velocity += remaining * max_delta / max(max_delta, float(np.linalg.norm(remaining)))
        acceleration = (self._reference_velocity - previous_velocity) / self.dt

        measure_for(self.controller, self.plant)
        command, diagnostics = self.controller.command(
            self._reference_xy, self._reference_velocity, acceleration,
        )
        self._capture_estimates(diagnostics)
        state = self.plant.step(command)
        self.controller.after_step()
        self._reference_xy += 0.5 * (previous_velocity + self._reference_velocity) * self.dt
        self._fallen = bool(
            state['balance_failed'] or state['tilt_rad'] > self.FALL_ANGLE_RAD
            or not np.all(np.isfinite(self.plant.data.qpos))
        )

    def _capture_estimates(self, diagnostics):
        data = self.mirror.data
        measurement = diagnostics['measurement']
        self._estimated = (
            np.asarray(measurement['point_m']).tolist()
            if measurement['normal_force_N'] > 0.05 else None
        )
        self._estimated_time = float(data.time)
        # The unchanged native preview uses constant world velocity and a local
        # plane. All four drive link origins share the free body's center.
        # Reconstruct the actual geometric sample for the chosen lookahead.
        _, normal = self.controller._plane
        self._preview = []
        for target in self.controller._sync['targets']:
            if target['blend_weight'] > 0:
                point = data.qpos[:3] + target['lookahead_s'] * data.qvel[:3] - self.plant.radius * normal
                self._preview.append({
                    'position_m': point.tolist(),
                    'tag': target['name'],
                    'lookahead_s': float(target['lookahead_s']),
                    'predicted_exposed': bool(target['predicted_exposed']),
                })

    def snapshot(self):
        data = self.plant.data
        state = self.plant.snapshot()
        contacts = [
            {
                'tag': record['tag'],
                'position_m': record['pos'],
                'normal': record['normal'],
                'force_N': record['force'],
                'normal_force_N': record['normal_force'],
            }
            for record in self.plant.contact_records()
        ]
        return jsonable({
            'qpos': data.qpos.copy(),
            'time_s': float(data.time),
            'fallen': self._fallen,
            'speed_mps': float(np.linalg.norm(data.qvel[:2])),
            'drive_target_mps': self.DRIVE_SPEED_M_S,
            'tilt_deg': float(np.degrees(state['tilt_rad'])),
            'position_m': data.qpos[:3].copy(),
            'contacts': contacts,
            'estimated': self._estimated,
            'estimated_time_s': self._estimated_time,
            'preview': [point['position_m'] for point in self._preview],
            'preview_details': self._preview,
        })

    def close(self):
        if not self._closed:
            self._closed = True
            self.plant.close()
