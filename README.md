# Yufeng (Parra) Wang — Robotics Portfolio

Personal academic portfolio for Yufeng Wang. Static HTML, CSS, and JavaScript, hosted on GitHub Pages.

## Local preview

From this repository, run `python -m http.server 8000` and open `http://localhost:8000`. No build step or package installation is required.

## Contents

- `index.html`: homepage
- `research/`: HAMR support-caster research and active spherical caster
- `projects/`: senior design, mechatronics, quadrotor autonomy, manipulation, and MEMS
- `assets/`: selected project photographs, original CAD screenshots, trajectory figures, eight recorded videos, public CV, and kinematics excerpt
- `styles.css`, `theme-init.js`, `script.js`: dark/light appearance, accessible optional motion, media interactions

The quadrotor project currently has no video; no illustrative reconstruction is included. The experimental trajectory figures are archived measurements and are not synchronized to the adjacent videos.

## Native Mars Yard lab

The public viewer in [labs/mars/](labs/mars/) plays back recorded Gazebo/DART states on the original wheel and Mars Yard meshes. The same page accepts live joystick input when served by the native simulator. [Native service setup](labs/mars/service/README.md)

## Standalone browser driving demo

Open `research/mars-drive.html` over HTTP. A WebGL 2 browser runs the demo locally without a backend.
The renderer and controls are in `assets/mars-drive/`. The terrain asset is a 241 × 241 grid of little-endian int16 heights in millimeters, smoothed and sampled from the ERC 2021 Mars Yard TIFF distributed by [Leo Rover](https://github.com/LeoRover/leo_simulator-ros2/tree/ros2/leo_gz_worlds/models/marsyard2021_terrain). The shell binaries use the two SolidWorks shell meshes from the [wheel project](https://github.com/parrwnago/active-spherical-wheel/tree/41b8e2f/assets/cad/visuals), with a Y-up axis conversion.
The demo uses a simplified driving model. The project page links to the Gazebo and MuJoCo research tools.

## Editing and publishing

Edit the corresponding HTML file, test links locally, then commit and push to `main`. Keep `.nojekyll` and the existing GitHub Pages settings. Preserve image captions and the distinction between completed results and ongoing work.
