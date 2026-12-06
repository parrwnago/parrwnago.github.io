"""Local HTTP bridge for the project’s full Gazebo/DART Mars simulator."""
from __future__ import annotations

import argparse
import json
import math
import os
import signal
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

HERE = Path(__file__).resolve().parent
LAB = HERE.parent
PORTFOLIO = LAB.parent.parent
LAB_ROUTE = "/labs/mars"
INDEX = LAB / "index.html"
INDEX_MARKER = b'<meta name="native-gazebo-mode" content="recorded">'
LIVE_MARKER = b'<meta name="native-gazebo-mode" content="live">'
JAVASCRIPT = "application/javascript; charset=utf-8"
PLAIN_TEXT = "text/plain; charset=utf-8"
WEB_ASSETS = (
    "yard-height.bin", "carrier.bin", "shell-positive.bin", "shell-negative.bin",
    "belt-A.bin", "belt-B.bin", "rocks_big.bin", "rocks_medium.bin", "lava.bin",
)
STATIC = {
    f"{LAB_ROUTE}/": (INDEX, "text/html; charset=utf-8"),
    f"{LAB_ROUTE}/index.html": (INDEX, "text/html; charset=utf-8"),
    f"{LAB_ROUTE}/viewer.css": (LAB / "viewer.css", "text/css; charset=utf-8"),
    f"{LAB_ROUTE}/viewer.mjs": (LAB / "viewer.mjs", JAVASCRIPT),
    f"{LAB_ROUTE}/browser-view.mjs": (LAB / "browser-view.mjs", JAVASCRIPT),
    "/assets/favicon.svg": (PORTFOLIO / "assets/favicon.svg", "image/svg+xml"),
    "/favicon.svg": (PORTFOLIO / "assets/favicon.svg", "image/svg+xml"),
    "/assets/mars-drive/joystick.mjs": (PORTFOLIO / "assets/mars-drive/joystick.mjs", JAVASCRIPT),
    "/assets/mars-drive/vendor/three.mjs": (PORTFOLIO / "assets/mars-drive/vendor/three.mjs", JAVASCRIPT),
    "/assets/mars-drive/vendor/three-LICENSE.txt": (PORTFOLIO / "assets/mars-drive/vendor/three-LICENSE.txt", PLAIN_TEXT),
    f"{LAB_ROUTE}/web-assets/MARSYARD-LICENSE.txt": (LAB / "web-assets/MARSYARD-LICENSE.txt", PLAIN_TEXT),
    f"{LAB_ROUTE}/web-assets/ASSETS.txt": (LAB / "web-assets/ASSETS.txt", PLAIN_TEXT),
    f"{LAB_ROUTE}/web-assets/native-run.json": (LAB / "web-assets/native-run.json", "application/json; charset=utf-8"),
    **{f"{LAB_ROUTE}/web-assets/{name}": (LAB / "web-assets" / name, "application/octet-stream") for name in WEB_ASSETS},
}
ENGINE = "Gazebo Harmonic / DART"
INPUT_TIMEOUT = 0.45
STATE_HZ = 24
JPEG_HZ = 12
SNAPSHOT_RENDER_LEASE = 4
VIEW_MARGIN = 1.1


def display_window(bounds, xy, yard_size):
    """Pan the render crop without changing the full Gazebo collision world."""
    x0, x1, y0, y1 = bounds
    x, y = xy
    half = yard_size / 2
    near_x = (x0 > -half and x - x0 < VIEW_MARGIN) or (x1 < half and x1 - x < VIEW_MARGIN)
    near_y = (y0 > -half and y - y0 < VIEW_MARGIN) or (y1 < half and y1 - y < VIEW_MARGIN)
    if not (near_x or near_y):
        return bounds
    width, height = x1 - x0, y1 - y0
    left = max(-half, min(x - width / 2, half - width))
    bottom = max(-half, min(y - height / 2, half - height))
    return left, left + width, bottom, bottom + height


def lab_subpath(path):
    return path.removeprefix(LAB_ROUTE) if path.startswith(f"{LAB_ROUTE}/") else None


class Broker:
    def __init__(self, directory, drive_profiles):
        self.directory = directory
        self.drive_profiles = tuple(drive_profiles)
        self.condition = threading.Condition()
        self.stop = threading.Event()
        self.command = (0.0, 0.0, 0.0)
        self.wants_reset = False
        self.requested_speed = None
        self.state = None
        self.state_sequence = 0
        self.clock_origin_ns = time.monotonic_ns()
        self.state_time_ms = 0.0
        self.reset_epoch = 0
        self.image = None
        self.image_sequence = 0
        self.image_state_sequence = 0
        self.image_clients = 0
        self.image_requested_until = 0.0
        self.error = None
        self.render_error = None

    def set_command(self, x, y):
        with self.condition:
            self.command = (x, y, time.monotonic())

    def set_speed(self, target_mps):
        with self.condition:
            self.requested_speed = target_mps
            self.command = (0.0, 0.0, 0.0)

    def reset(self):
        with self.condition:
            self.wants_reset = True
            self.command = (0.0, 0.0, 0.0)

    def fail(self, error):
        print(f"Native preview: {error}", flush=True)
        with self.condition:
            self.error = str(error)
            self.condition.notify_all()

    def state_packet(self):
        """Return one consistent state and its timing while holding condition."""
        return {
            "engine": ENGINE,
            "ready": self.state is not None and self.error is None,
            "error": self.error,
            "state": self.state,
            "sequence": self.state_sequence,
            "server_time_ms": self.state_time_ms,
            "reset_epoch": self.reset_epoch,
        }

    def render_requested(self):
        return self.image_clients > 0 or time.monotonic() < self.image_requested_until

    def run(self):
        session = None
        render = None
        reset_epoch = 0
        try:
            from native_session import NativeSession

            session = NativeSession(self.directory / "physics")
            render = threading.Thread(target=self.run_view, args=(session,), daemon=True)
            render.start()
            deadline = time.monotonic()
            next_snapshot = deadline
            while not self.stop.is_set():
                now = time.monotonic()
                with self.condition:
                    x, y, received = self.command
                    reset = self.wants_reset
                    self.wants_reset = False
                    requested_speed = self.requested_speed
                    self.requested_speed = None
                if requested_speed is not None:
                    session.set_drive_speed(requested_speed)
                    next_snapshot = now
                if reset:
                    session.reset()
                    reset_epoch += 1
                    x = y = 0.0
                    next_snapshot = now
                if now - received > INPUT_TIMEOUT:
                    x = y = 0.0
                session.tick(x, y)
                if now >= next_snapshot:
                    snapshot = session.snapshot()
                    captured_ns = time.monotonic_ns()
                    with self.condition:
                        self.state = snapshot
                        self.state_sequence += 1
                        self.state_time_ms = (captured_ns - self.clock_origin_ns) / 1_000_000
                        self.reset_epoch = reset_epoch
                        self.condition.notify_all()
                    next_snapshot += 1 / STATE_HZ
                    if next_snapshot <= now:
                        next_snapshot = now + 1 / STATE_HZ
                deadline += session.dt
                now = time.monotonic()
                if now - deadline > .05:
                    deadline = now
                self.stop.wait(max(0.0, deadline - now))
        except Exception as error:
            self.fail(error)
        finally:
            self.stop.set()
            with self.condition:
                self.condition.notify_all()
            if render is not None:
                render.join(timeout=8)
            if session is not None:
                session.close()

    def run_view(self, session):
        view = None
        previous_sequence = 0
        bounds = session.bounds
        try:
            while not self.stop.is_set():
                with self.condition:
                    self.condition.wait_for(lambda: self.stop.is_set() or (
                        self.render_requested() and self.state_sequence > previous_sequence
                    ))
                    if self.stop.is_set():
                        break
                    state, sequence = self.state, self.state_sequence
                started = time.monotonic()
                next_bounds = display_window(bounds, state["qpos"][:2], session.yard.size)
                if view is None or next_bounds != bounds:
                    from native_view import NativeView

                    if view is not None:
                        view.close()
                    view = NativeView(session.config, session.yard, next_bounds, self.directory / "display")
                    bounds = next_bounds
                with self.condition:
                    active = self.render_requested()
                if not active:
                    continue
                frame = view.render(state["qpos"], state["contacts"], state.get("estimated"),
                                    state.get("preview_details") or state.get("preview") or ())
                with self.condition:
                    self.image = frame
                    self.image_sequence += 1
                    self.image_state_sequence = sequence
                    self.condition.notify_all()
                previous_sequence = sequence
                self.stop.wait(max(0.0, 1 / JPEG_HZ - (time.monotonic() - started)))
        except Exception as error:
            print(f"Native JPEG fallback: {error}", flush=True)
            with self.condition:
                self.render_error = str(error)
                self.condition.notify_all()
        finally:
            if view is not None:
                view.close()


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def allowed(self):
        port = self.server.server_port
        hosts = {f"localhost:{port}", f"127.0.0.1:{port}"}
        origins = {f"http://{host}" for host in hosts}
        return self.headers.get("Host") in hosts and self.headers.get("Origin") in origins | {None}

    def path_only(self):
        return urlsplit(self.path).path

    def send_bytes(self, payload, kind, status=200):
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.end_headers()
        if self.command != "HEAD":
            try:
                self.wfile.write(payload)
            except ConnectionError:
                pass

    def send_json(self, value, status=200):
        self.send_bytes(json.dumps(value, allow_nan=False).encode(), "application/json", status)

    def do_GET(self):
        if not self.allowed():
            return self.send_json({"error": "Open this preview on localhost."}, 403)
        path = self.path_only()
        route = lab_subpath(path)
        broker = self.server.broker
        if path in {"/", LAB_ROUTE}:
            self.send_response(308)
            self.send_header("Location", f"{LAB_ROUTE}/")
            self.send_header("Content-Length", "0")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
        elif path in STATIC:
            source, kind = STATIC[path]
            try:
                payload = source.read_bytes()
            except OSError:
                return self.send_json({"error": "Preview file unavailable."}, 404)
            if source == INDEX:
                payload = payload.replace(INDEX_MARKER, LIVE_MARKER, 1)
            self.send_bytes(payload, kind)
        elif route == "/api/state":
            with broker.condition:
                packet = broker.state_packet()
            self.send_json(packet)
        elif route == "/api/events":
            self.events(broker)
        elif route == "/frame.jpg":
            with broker.condition:
                requested_sequence = 0
                if self.command == "GET":
                    broker.image_requested_until = time.monotonic() + SNAPSHOT_RENDER_LEASE
                    broker.condition.notify_all()
                    requested_sequence = broker.state_sequence
                    broker.condition.wait_for(lambda: broker.stop.is_set() or broker.render_error or (
                        broker.image is not None and broker.image_state_sequence >= requested_sequence
                    ), timeout=SNAPSHOT_RENDER_LEASE)
                image = (
                    broker.image if broker.render_error is None and broker.image_state_sequence >= requested_sequence
                    else None
                )
            if image is None:
                return self.send_json({"error": "Waiting for native render."}, 503)
            self.send_bytes(image, "image/jpeg")
        elif route == "/stream.mjpg" and self.command == "GET":
            self.stream(broker)
        else:
            self.send_json({"error": "Unknown route."}, 404)

    def do_HEAD(self):
        self.do_GET()

    def events(self, broker):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Accel-Buffering", "no")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True
        if self.command == "HEAD":
            return

        sequence = -1
        self.connection.settimeout(5)
        try:
            while True:
                with broker.condition:
                    changed = broker.condition.wait_for(lambda: broker.stop.is_set() or broker.error is not None or
                                                        broker.state_sequence != sequence, timeout=2)
                    packet = broker.state_packet() if changed else None
                    stopped = broker.stop.is_set() or broker.error is not None
                if packet is None:
                    self.wfile.write(b": keep-alive\n\n")
                else:
                    sequence = packet["sequence"]
                    payload = json.dumps(packet, allow_nan=False, separators=(",", ":"))
                    self.wfile.write(f"id: {sequence}\ndata: {payload}\n\n".encode())
                if stopped:
                    break
        except (ConnectionError, TimeoutError):
            pass

    def stream(self, broker):
        self.send_response(200)
        self.send_header("Content-Type", "multipart/x-mixed-replace; boundary=frame")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True
        with broker.condition:
            sequence = broker.image_sequence
            broker.image_clients += 1
            broker.condition.notify_all()
        self.connection.settimeout(5)
        try:
            while not broker.stop.is_set():
                with broker.condition:
                    broker.condition.wait_for(lambda: broker.stop.is_set() or broker.error or broker.render_error or
                                              broker.image_sequence != sequence, timeout=2)
                    if broker.stop.is_set() or broker.error or broker.render_error:
                        break
                    if broker.image_sequence == sequence:
                        continue
                    frame, sequence = broker.image, broker.image_sequence
                header = f"--frame\r\nContent-Type: image/jpeg\r\nContent-Length: {len(frame)}\r\n\r\n".encode()
                self.wfile.write(header + frame + b"\r\n")
        except (ConnectionError, TimeoutError):
            pass
        finally:
            with broker.condition:
                broker.image_clients -= 1
                broker.condition.notify_all()

    def do_POST(self):
        if not self.allowed():
            self.close_connection = True
            return self.send_json({"error": "Open this preview on localhost."}, 403)
        path = lab_subpath(self.path_only())
        if path not in {"/api/drive", "/api/reset", "/api/speed"}:
            self.close_connection = True
            return self.send_json({"error": "Unknown route."}, 404)
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if self.headers.get_content_type() != "application/json" or not 0 < length <= 256:
                raise ValueError
            data = json.loads(self.rfile.read(length))
            if not isinstance(data, dict):
                raise ValueError
            if path == "/api/drive":
                x, y = data["x"], data["y"]
                if any(isinstance(v, bool) or not isinstance(v, (int, float)) or
                       not math.isfinite(v) or abs(v) > 1 for v in (x, y)):
                    raise ValueError
                self.server.broker.set_command(float(x), float(y))
            elif path == "/api/speed":
                target = data["target_mps"]
                if target not in self.server.broker.drive_profiles:
                    raise ValueError
                self.server.broker.set_speed(float(target))
            else:
                self.server.broker.reset()
        except (ValueError, KeyError, OverflowError, UnicodeError, RecursionError):
            self.close_connection = True
            return self.send_json({"error": "Invalid simulator command."}, 400)
        self.send_json({"ok": True})

    def log_message(self, message, *args):
        if lab_subpath(self.path_only()) not in {"/api/state", "/api/drive", "/frame.jpg"}:
            super().log_message(message, *args)


def request_shutdown(_signum, _frame):
    raise KeyboardInterrupt


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8769)
    parser.add_argument("--work-dir", type=Path)
    args = parser.parse_args()
    directory = args.work_dir or Path(tempfile.mkdtemp(prefix="asw-native-mars-"))
    directory.mkdir(parents=True, exist_ok=True)
    os.environ.setdefault("MUJOCO_GL", "egl")
    from native_session import DRIVE_PROFILES

    broker = Broker(directory, DRIVE_PROFILES)
    server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    server.broker = broker
    worker = threading.Thread(target=broker.run, daemon=True)
    signal.signal(signal.SIGTERM, request_shutdown)
    worker.start()
    print(f"Native Gazebo / DART preview: http://127.0.0.1:{args.port}{LAB_ROUTE}/", flush=True)
    print(f"Runtime data: {directory}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        broker.stop.set()
        with broker.condition:
            broker.condition.notify_all()
        server.server_close()
        worker.join(timeout=12)


if __name__ == "__main__":
    main()
