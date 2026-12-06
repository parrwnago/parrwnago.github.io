# Live Mars Yard viewer

The portfolio page plays a recorded Gazebo run on GitHub Pages. The local service runs the full Active Spherical Wheel assembly in Gazebo Harmonic with DART on the ERC 2021 Mars Yard and enables joystick control. It uses the research controller and gain schedule from revision `6a77e738`. [Research source](https://github.com/parrwnago/active-spherical-wheel/tree/6a77e73836cc18e11b989b1f14ef311fe43c138e)

## Linux or WSL with conda

Set `portfolio_dir` and `wheel_dir` to the locations of the two checkouts. For a fresh simulator installation, clone the research repository and run its setup script.

```bash
portfolio_dir="$HOME/parrwnago.github.io"
wheel_dir="$HOME/active-spherical-wheel"
git clone --filter=blob:none https://github.com/parrwnago/active-spherical-wheel.git "$wheel_dir"
cd "$wheel_dir"
git checkout --detach 6a77e73836cc18e11b989b1f14ef311fe43c138e
conda env create -f environment/gazebo.yml
conda activate asw-gz
bash scripts/setup-gazebo.sh
```

From the native research checkout with `asw-gz` active, start the service.

```bash
OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 \
  python -B -u "$portfolio_dir/labs/mars/service/server.py" --port 8769
```

## Existing WSL micromamba environment

Use the existing `build/gazebo-env` environment if it was set up in the research checkout. Set `portfolio_dir` to the WSL path of your portfolio clone, such as `/mnt/c/Users/your-name/parrwnago.github.io`.

```bash
wheel_dir="$HOME/active-spherical-wheel"
portfolio_dir="/mnt/c/Users/your-name/parrwnago.github.io"
cd "$wheel_dir"
OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 \
  build/tools/bin/micromamba run -p build/gazebo-env python -B -u \
  "$portfolio_dir/labs/mars/service/server.py" --port 8769
```

Open the local viewer from the browser on the same computer. The controls become available after the model loads. Use Reset to return to the starting pose. The service listens on `127.0.0.1` and shares one native simulator session across local tabs. [Live viewer](http://127.0.0.1:8769/labs/mars/)
