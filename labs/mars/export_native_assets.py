"""Export the original 2021 Mars Yard and wheel meshes for the browser viewer."""

from __future__ import annotations

import argparse
from pathlib import Path
import struct

import numpy as np

from spherical_wheel.gazebo.mars import MarsYard, feature_triangles
from spherical_wheel.gazebo.worlds import LEO_WORLDS
from spherical_wheel.model import REPO_ROOT


WHEEL_MESHES = {
    "carrier": "assets/cad/visuals/carrier.obj",
    "shell-positive": "assets/cad/visuals/shell_positive.obj",
    "shell-negative": "assets/cad/visuals/shell_negative.obj",
    "belt-A": "generated/meshes/belt_A.obj",
    "belt-B": "generated/meshes/belt_B.obj",
}


def read_obj(path):
    vertices, faces = [], []
    with path.open(encoding="utf-8") as source:
        for line in source:
            columns = line.split()
            if not columns:
                continue
            if columns[0] == "v":
                vertices.append(tuple(map(float, columns[1:4])))
            elif columns[0] == "f":
                indices = [int(token.split("/")[0]) for token in columns[1:]]
                face = [index - 1 if index > 0 else len(vertices) + index for index in indices]
                faces.extend((face[0], face[i], face[i + 1]) for i in range(1, len(face) - 1))
    return np.asarray(vertices, dtype=np.float64), np.asarray(faces, dtype=np.int64)


def write_mesh(path, vertices, faces):
    if vertices.ndim != 2 or vertices.shape[1] != 3 or not np.isfinite(vertices).all():
        raise ValueError(f"Invalid positions in {path.name}")
    if faces.ndim != 2 or faces.shape[1] != 3 or not faces.size:
        raise ValueError(f"Invalid triangle indices in {path.name}")
    if faces.min() < 0 or faces.max() >= len(vertices):
        raise ValueError(f"Out-of-range triangle index in {path.name}")
    unique_vertices, remap = np.unique(vertices, axis=0, return_inverse=True)
    indices = remap.reshape(-1)[faces].astype("<u4")
    positions = unique_vertices.astype("<f4")
    with path.open("wb") as output:
        output.write(struct.pack("<II", len(positions), indices.size))
        positions.tofile(output)
        indices.tofile(output)
    print(f"{path.name}: {len(positions):,} vertices, {len(faces):,} faces, {path.stat().st_size:,} bytes")


def export(destination):
    destination.mkdir(parents=True, exist_ok=True)
    yard = MarsYard()
    if yard.heights.shape != (500, 500) or yard.size != 47.0:
        raise ValueError("Expected the native 500-by-500, 47 m MarsYard2021 DEM")
    heights = yard.heights.astype("<f4")
    heights.tofile(destination / "yard-height.bin")
    print(f"yard-height.bin: {heights.shape[0]}×{heights.shape[1]}, {heights.nbytes:,} bytes")

    for name, triangles in feature_triangles().items():
        vertices = triangles.reshape(-1, 3)
        faces = np.arange(len(vertices)).reshape(-1, 3)
        write_mesh(destination / f"{name}.bin", vertices, faces)

    for name, source in WHEEL_MESHES.items():
        write_mesh(destination / f"{name}.bin", *read_obj(REPO_ROOT / source))

    license_path = LEO_WORLDS.parent / "LICENSE"
    if not license_path.is_file():
        license_path = (Path(__file__).resolve().parents[2] / "assets"
                        / "mars-drive" / "vendor" / "marsyard-LICENSE.txt")
    (destination / "MARSYARD-LICENSE.txt").write_bytes(license_path.read_bytes())
    (destination / "ASSETS.txt").write_text(
        "Terrain and rock/lava features are from the ERC 2021 Mars Yard model by Mars Society Polska, "
        "distributed by Leo Rover and Fictionlab with the included MIT license.\n"
        "Original terrain source: https://github.com/LeoRover/leo_simulator-ros2/tree/"
        "a8a134a339af32bc96d422b218809bb3a39832f4/leo_gz_worlds/models/marsyard2021_terrain\n"
        "Wheel geometry comes from the Active Spherical Wheel project. The two shells and carrier are "
        "the original CAD display meshes. The belt surfaces are the original simulator's analytic caps.\n"
        "Exported with export_native_assets.py. Coordinates are in meters, in the native Z-up frame.\n"
        "Terrain uses 500-by-500 little-endian float32 elevations, north-up, over 47 m square. "
        "Grid cells use the northwest-to-southeast diagonal in the native Gazebo collision mesh.\n"
        "Each mesh binary is little-endian: uint32 vertex count, uint32 index count, float32 xyz "
        "coordinates, then uint32 triangle indices. Welding merges identical source vertices only.\n",
        encoding="utf-8",
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=Path(__file__).resolve().parent / "web-assets")
    export(parser.parse_args().output)
