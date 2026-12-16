<p align="center">
  <img src="frontend/public/spatialbridge-logo.png" alt="SpatialBridge logo" width="96" />
</p>

<h1 align="center">SpatialBridge</h1>

<p align="center">
  <strong>Bridge sight and spectrum.</strong>
</p>

<p align="center">
  Plan Bruker MALDI acquisition from microscopy targets and generate flexImaging sequence drafts
</p>

<p align="center">
  <a href="https://github.com/SmartisanNaive/SpatialBridge/actions/workflows/ci.yml"><img src="https://github.com/SmartisanNaive/SpatialBridge/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT" /></a>
  <img src="https://img.shields.io/badge/python-3.11%2B-3776AB.svg" alt="Python 3.11+" />
  <img src="https://img.shields.io/badge/Bun-1.4.4-14151A.svg" alt="Bun 1.4.4" />
</p>

<p align="center">
  <a href="README.md">简体中文</a> | English
</p>

---

Choose **Acquisition script generator** or **Registration & analysis** on the home screen. Generate a flexImaging `.mis` draft and a coordinate CSV before acquisition, without an SBD or post-acquisition image.

## Acquisition script generator (experimental)

1. Choose **From scratch** to import the micrograph and working plate image. Pick targets, save, and preview matched positions in pixels. Attach the calibrated `.mis` or `.bak` once under **Match images** or **Generate files** before exporting. Alternatively use **With template** at import. Check the orientation, origin and scale against `ImageFile`. At least three non-collinear `TeachPoint` entries are required. Microscopy TIFFs use the default channel.
2. For multiple plate markers, click the two corresponding square centers and verify orientation. Match fiducials automatically or pair at least three distributed, non-collinear landmarks. Click targets or paste one `x,y` pair per line in native microscopy pixels, measured from the upper left. Name or group targets and toggle acquisition individually or by group. Only enabled targets are exported, with stable IDs. Undo edits with Ctrl/Cmd + Z and redo with Shift added. Enter the beam diameter to review estimated overlaps. Save the plan to resume later.
3. Verify the coordinate frame and stage units (assumed µm). Each target produces a polygon centered on the projected position, with nominal width and height equal to the X and Y raster steps. Enter missing steps or override the dimensions with a custom square side. Existing areas are replaced by default. Append to keep them.
4. Review the draft in flexImaging. Preserve relative image and method paths. The CSV contains continuous coordinates, while polygon vertices use integer plate pixels. Rounding, overlap and raster placement affect coverage. Instrument behavior, including `Enabled`, has not been verified. One area does not guarantee one acquisition point.

### Optional Python replay

Expand the Python option under **Generate files**. The script includes paired landmarks, image dimensions, enabled targets and settings. Use it only with the same calibration and microscopy coordinate frame. It verifies the original template by SHA-256 and requires a new output path.

```bash
uv run generate.py template.mis output.mis
uv run generate.py template.mis batch.mis --csv targets.csv
```

Substitute your own filenames. The script requires Python 3.11+ and NumPy 2+ (managed by uv). It accepts an exported coordinate CSV or a CSV with an `x,y` header in native microscopy pixels. It generates a draft without controlling the instrument.

## Post-acquisition analysis

Select **Registration & analysis**. SpatialBridge links laser sampling positions in microscopy images to SCiLS SBD spots. After registration, click a grid point to read its raw centroid spectrum, inspect saved mean spectra, or extract m/z windows and apply ion heat map overlays onto the canvas.

![SpatialBridge single-cell MALDI signal registration workflow](docs/images/workflow.png)

## Features

- **Image and fiducial registration**: fits a pre/post microscopy homography from eight square-hole corners inside two fiducials and checks the cross-modal chain with the SBD slide image, heat map texture, and `OriginalCoordinates`.
- **Burn-pit lattice detection**: recovers a regular lattice from clear regions, compares affine, degree-2, and degree-3 polynomial models on a spatial hold-out set, and reports regional errors and the valid domain.
- **Large-image viewing and spot spectra**: supports PNG as well as multi-channel OME-TIFF / LUT TIFF import with channel selection; OpenSeadragon tiles with pre/post and swipe views; and click-to-read centroid spectra with pagination, intensity sorting, and CSV export.
- **SBD extraction and ion heat maps**: inspect saved mean spectra or query spots by ID, extract 1–32 m/z targets (ppm/Da windows, sum/max aggregation, saved regions, normalization factors), export full CSVs, and apply an extracted channel onto the canvas as an ion heat map.
- **Heat map image overlay**: aligns existing heat map images (with rotation/mirror detection) onto spots.
- **Large uploads and desktop/container packaging**: preserves full SBDs via 16 MiB chunks, SHA-256 checks, and resumable transfers; ships as Windows / macOS desktop installers, a single-port local server, or a Docker Compose image.

![Workbench swipe comparison](docs/images/workbench-swipe.png)

## Typical workflow

1. Select the pre- and post-acquisition microscopy images (PNG or OME-TIFF / TIFF with channel selection), plus an optional full SBD and existing heat map image (the slide image is usually read directly from the SBD).
2. Wait for registration and tile generation, then inspect pre/post swipe alignment and lattice diagnostics. Image-only projects work independently; grid linking and spectrum queries use the full SBD and valid spatial mapping.
3. Zoom into the mapped area and click a grid point to load its full centroid spectrum in the inspector (an overview click zooms in first).
4. Open the spectral data panel to inspect mean spectra or extract ion windows, export CSV, or apply a selected channel to the canvas. When a full SBD is present, the path editor stays tucked away until you click “Change data file” (linking stores the path without copying the file).

## Quick start

### Desktop app (Windows / macOS)

Download an installer from [GitHub Releases](https://github.com/SmartisanNaive/SpatialBridge/releases) (bundles the frontend, Python backend, and scientific dependencies—no Python, Bun, or Docker needed):

| System | Download | Installation |
| --- | --- | --- |
| Windows x64 | `SpatialBridge-<version>-win-x64.exe` | Run the installer |
| macOS Apple Silicon | `SpatialBridge-<version>-mac-arm64.dmg` | Drag the app into Applications |
| macOS Intel | `SpatialBridge-<version>-mac-x64.dmg` | Drag the app into Applications |

Installers are unsigned. If blocked on first launch:

- **Windows**: click **More info → Run anyway** in SmartScreen.
- **macOS**: move the app into Applications, try opening it once, then allow it under **System Settings → Privacy & Security → Open Anyway**. If macOS still reports it is damaged or cannot be opened, run:

  ```bash
  sudo xattr -rd com.apple.quarantine /Applications/SpatialBridge.app
  open /Applications/SpatialBridge.app
  ```
- Use `SHA256SUMS` in the release to verify file checksums.

**Updates and data directory**: the app checks GitHub Releases on startup and every 24 hours, or via **Check for updates** in the menu. Windows supports restarting to install after download; macOS builds link to the new release DMG for manual replacement. Data is stored under `%APPDATA%/SpatialBridge/data` (Windows) or `~/Library/Application Support/SpatialBridge/data` (macOS), reachable from the app menu. Optional libvips and Tesseract are not bundled (install Tesseract separately for heat map m/z OCR); to migrate older web `workspace-data`, close the app and copy the folder contents over.

See [desktop builds and updates](docs/desktop.md) (Chinese) for development, packaging, and release instructions.

### Requirements

Published-image deployments only need Docker Engine and Docker Compose V2. Running from source requires:

- Python 3.11+ and [uv](https://docs.astral.sh/uv/)
- [Bun](https://bun.sh/) 1.4.4 (matching CI and Docker builds)
- Optional: [libvips](https://www.libvips.org/) (`--extra tiles` for faster tiling) and [Tesseract](https://github.com/tesseract-ocr/tesseract) (for reading m/z labels on heat maps)

### Run locally

Run from the repository root:

```bash
uv sync --locked --extra tiles --extra dev
bun install --cwd frontend --frozen-lockfile
bun run --cwd frontend build
uv run spatialbridge serve --data-dir ./workspace-data --frontend-dir frontend/dist --port 8000
```

Open `http://127.0.0.1:8000`; a single process serves the frontend, API, tiles, and downloads. Rebuild the frontend (`bun run --cwd frontend build`) and refresh after frontend edits, or restart the server after backend changes (see [updating code during development](docs/deployment.md#24-开发时更新代码)). If `参考数据/` is present at the repo root, click “载入内置示例” (load built-in demo) under “Registration & analysis”.

> [!NOTE]
> `uv`'s `.venv` stores absolute paths. After moving or renaming the repository directory, remove `.venv` and re-run `uv sync --locked --extra tiles --extra dev` (and re-run `bun install --cwd frontend --frozen-lockfile` if needed).

### Command line and tests

```bash
# Service options: --data-dir, --frontend-dir, --host, --port
uv run spatialbridge serve --help

# Run offline registration on a source directory and write a report
uv run spatialbridge register --source-dir ./参考数据 --output-dir ./workspace-data/manual-check

# Routine checks (real-SBD test is skipped by default)
uv run pytest -q
bun run --cwd frontend test
bun run --cwd frontend build
```

Databases, upload chunks, reports, and caches are written under `--data-dir`; imported directories and linked SBDs stay read-only in place.

### Container deployment (recommended for servers)

The **`ghcr.io/smartisannaive/spatialbridge:latest`** image supports anonymous pulls on Linux amd64/arm64 and packages the frontend, Python backend, and system dependencies. First-time setup:

```bash
git clone https://github.com/SmartisanNaive/SpatialBridge.git
cd SpatialBridge
cp .env.example .env
sudo install -d -o 10001 -g 10001 -m 0770 /srv/spatialbridge/data
# Edit image tag, bind address, port, and data directory in .env as needed
sudo docker compose pull
sudo docker compose up -d --no-build
sudo docker compose ps
curl -fsS http://127.0.0.1:8000/api/health
```

Open `http://SERVER_IP:8000`. Host `/srv/spatialbridge/data` mounts to `/data` inside the container (running as UID/GID `10001:10001`). To update a running deployment:

```bash
sudo docker compose pull
sudo docker compose up -d --no-build
```

To pin or roll back a release, set `SPATIALBRIDGE_IMAGE` in `.env` to `ghcr.io/smartisannaive/spatialbridge:sha-<full commit SHA>`. Check logs with `sudo docker compose logs --tail=100 -f spatialbridge`, and see the [deployment guide](docs/deployment.md#3-容器部署指南) (Chinese) for full configuration and backup instructions.

## Documentation

See [docs/README.md](docs/README.md) for the full index (detailed guides are in Chinese).

| Document | Contents |
| --- | --- |
| [SBD spectrum reading](docs/sbd-spectra-reader.md) | Usage, window semantics, independent decoder, API, and sample validation |
| [Technical architecture](docs/technical-architecture.md) | CV registration, lattice models, tiles, uploads, and on-demand spectrum reading |
| [Registration and outputs](docs/algorithm.md) | Coordinate conventions, output files, workbench interactions, and API |
| [Desktop builds and updates](docs/desktop.md) | Windows / macOS installers, updates, GitHub Actions, and Releases |
| [Deployment and operations](docs/deployment.md) | Local serving, containers, capacity planning, backup, and acceptance |
| [Development guide](docs/development-guide.md) | Module boundaries, memory limits, value semantics, and testing |
| [Contributing](CONTRIBUTING.md) | Setup, checks, and PR workflow |

## Project layout

```text
.
├── backend/spatialbridge/   FastAPI: registration, lattice, heat map, spectra, tiles, storage, CLI
├── frontend/               React + Vite frontend, Electron desktop entry, and Bun tests
├── tests/                  Backend pytest suite
├── docs/                   Documentation and images
├── Dockerfile.api          Combined frontend + backend image
├── compose.yaml            Docker Compose configuration
└── .env.example            Environment template
```

## Value semantics and limitations

- Per-spot spectra keep precise centroid m/z values, while ion windows filter inclusive bounds on **global mass-axis bin centers** without falling back to the nearest bin; narrow windows may differ slightly from filtering per-spot centroids.
- Missing sparse entries or unmatched windows yield `0`, indicating no recorded match rather than proven physical absence. Saved normalization computes `raw / Values[spot_id]` (0 for nonpositive factors) and has not been verified spot-by-spot against SCiLS exports.
- Normalization values in spot details are scaling factors, and PNG heat map RGBs are image colors—neither is raw ion intensity. Canvas ion heat map overlays render one selected extracted channel at a time.
- The SBD reader is primarily verified against SCiLS Lab 12.01 (Version 36) Peaks centroid files; non-Peaks encodings are rejected.
- Fiducial residuals only measure marker-corner fit; check project reports and local image alignment when assessing whole-image or single-cell accuracy. A slide-texture match alone does not establish common acquisition provenance.
- The web server runs in shared mode without user accounts, isolation, or built-in TLS. See the [deployment guide](docs/deployment.md#本地容器验证记录已通过) for container validation scope.

## Acknowledgements

- [SpaceM](https://github.com/alexandrovteam/SpaceM): approach to burn-pit lattice detection
- [napari-imsmicrolink](https://github.com/nhpatterson/napari-imsmicrolink): IMS coordinate matrix orientation conventions
- [OpenSeadragon](https://openseadragon.github.io/): large-image tile viewer
- [imzy](https://github.com/vandeplaslab/imzy) SCiLS reader: SBD format reference; no runtime dependency on imzy or the Bruker SDK

## License

[MIT](LICENSE)
