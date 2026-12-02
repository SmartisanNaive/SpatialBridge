<p align="center">
  <img src="frontend/public/spatialbridge-logo.png" alt="SpatialBridge logo" width="96" />
</p>

<h1 align="center">SpatialBridge</h1>

<p align="center">
  <strong>Bridge sight and spectrum.</strong>
</p>

<p align="center">
  Automatic registration, spot lookup and spectrum reading for pre/post-acquisition microscopy and MALDI spatial data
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

SpatialBridge links laser sampling positions in microscopy images to SCiLS SBD spots. After registration, click a mapped grid point to read its raw centroid spectrum, inspect saved mean spectra, or extract per-spot intensities for multiple m/z windows. Source files are read-only; project caches and manual annotations are stored separately.

![SpatialBridge single-cell MALDI signal registration workflow](docs/images/workflow.png)

## Features

- **Automatic registration**: fits a pre/post microscopy homography from eight square-hole corners inside two fiducials; uses the SBD slide image, heat map texture and `OriginalCoordinates` to check the cross-modal coordinate chain.
- **Burn-pit lattice detection**: recovers a regular lattice from clear regions, compares affine, degree-2 and degree-3 models using a spatial hold-out set, and records regional errors and the valid mapping domain.
- **Large-image viewing and spot lookup**: OpenSeadragon tiles, pre/post and swipe views, and grid-point selection. Spot details include coordinates, raster, normalization factors and an automatically loaded full spot spectrum with pagination, intensity sorting and CSV download.
- **SBD spectrum reading**: the spectral data panel automatically uses the project's full SBD. It reads saved mean spectra and spots by ID, and extracts 1–32 targets with ppm/Da windows, sum/max aggregation, saved regions and normalization factors. Results include numeric previews and complete CSV exports.
- **PNG heat map overlay and annotation**: registers existing heat map images, detects rotation/mirroring, and maps image colors onto spots. Manual points can be exported as CSV. This image overlay is a separate feature from SBD numeric extraction.
- **Full-file uploads and project management**: preserves the full SBD through 16 MiB chunks, SHA-256 verification, adaptive gzip and resumable transfers; PNGs can be losslessly optimized locally. Includes processing previews, project history and project-record deletion.
- **Integrated serving**: one application process serves the frontend, API and tiles on port 8000; Docker Compose deployment is also available.

![Workbench swipe comparison](docs/images/workbench-swipe.png)

## Typical workflow

1. Select the pre-acquisition PNG, post-acquisition PNG, and optionally a full SBD and existing heat map PNG. The slide image normally comes from the SBD and needs no separate upload.
2. Wait for registration and tile generation, then inspect pre/post alignment and lattice diagnostics. Two-PNG projects support image viewing independently; SBD queries require the corresponding data, and linked grid selection requires a valid spatial mapping.
3. Zoom into the mapped area and click an individual grid point. Its full SBD spectrum loads automatically in the inspector. At overview scale, the first click zooms in.
4. Open the spectral data panel to read mean spectra or extract multiple ion windows; download CSV for further analysis. Extracted channels are not yet rendered directly as multi-ion heat maps or microscopy overlays.

When a full SBD is available, the file-path editor stays hidden. Legacy compact-package projects or missing sources can be linked to a full SBD accessible to the backend machine; use “Change data file” to change a working source. Linking does not copy the file, so its path must remain accessible.

## Quick start

### Desktop app (Windows / macOS)

Download an installer from [GitHub Releases](https://github.com/SmartisanNaive/SpatialBridge/releases). The first release becomes available after a maintainer pushes a version tag and the [Desktop workflow](https://github.com/SmartisanNaive/SpatialBridge/actions/workflows/desktop.yml) succeeds. Installers include the frontend, Python backend and scientific libraries; Python, Bun and Docker are not required.

| System | Download | Installation |
| --- | --- | --- |
| Windows x64 | `SpatialBridge-<version>-win-x64.exe` | Run the installer |
| macOS Apple Silicon | `SpatialBridge-<version>-mac-arm64.dmg` | Drag the app into Applications |
| macOS Intel | `SpatialBridge-<version>-mac-x64.dmg` | Drag the app into Applications |

This research project distributes desktop packages without paid code-signing certificates or Apple notarization. Your operating system may show a security warning on first use:

- **Windows SmartScreen**: after confirming that the installer came from this repository's Releases, choose **More info → Run anyway**. Managed-device policies may hide this option; contact your administrator if needed.
- **macOS “developer cannot be verified”**: move the app into Applications and attempt to open it once. Then go to **System Settings → Privacy & Security → Open Anyway** and confirm. Managed devices may require administrator approval. There is no need to disable system-wide security protections.
- Use the release's `SHA256SUMS` to check download integrity. Checksums do not authenticate a developer like a code signature does.

**Updates**: the app checks GitHub Releases after startup and every 24 hours; you can also choose **Check for updates** from the application menu. On Windows, approve the download and choose when to restart and install. Wait for analysis to finish before restarting. Unsigned macOS builds open the new release page; download the DMG and replace the app manually. Updates retain your data, and uninstallation does not delete it by default.

Projects, caches and the database live in the system user application directory under `SpatialBridge/data` (usually `%APPDATA%/SpatialBridge/data` on Windows and `~/Library/Application Support/SpatialBridge/data` on macOS). The app menu opens data and log folders. Existing browser-based `workspace-data` is not migrated automatically: close both applications, back up the data, then copy its contents into the desktop data directory. Keep or relink externally referenced SBD paths. Optional libvips and Tesseract are not bundled; tile generation uses the existing fallback, and heat-map label OCR requires a separate Tesseract installation.

See [desktop builds and updates](docs/desktop.md) (Chinese) for development, packaging and release instructions.

### Requirements

Published-image deployments only need Docker Engine and Docker Compose V2; see [container deployment](#container-deployment-recommended-for-servers). The following dependencies are for running from source:

- Python 3.11+ and [uv](https://docs.astral.sh/uv/)
- [Bun](https://bun.sh/) 1.4.4 (matching CI and Docker builds; no separate Node.js installation needed)
- Optional: [libvips](https://www.libvips.org/) (faster large-image processing with `--extra tiles`) and [Tesseract](https://github.com/tesseract-ocr/tesseract) (reads m/z labels on heat maps)

### Run locally

Run from the repository root:

```bash
uv sync --extra tiles --extra dev
bun install --cwd frontend --frozen-lockfile
bun run --cwd frontend build
.venv/bin/spatialbridge serve --data-dir ./workspace-data --frontend-dir frontend/dist --port 8000
```

Use `http://127.0.0.1:8000` for development, everyday use and deployment. One process serves the frontend, API, tiles and downloads. `serve` defaults to `frontend/dist`; the command above specifies that directory explicitly. After frontend changes, rebuild and refresh the browser; after backend changes, restart the service. See [updating code during development](docs/deployment.md#24-开发时更新代码) (Chinese).

If a `参考数据/` sample directory exists in the repository root, click “载入内置示例” (load built-in demo) to try the full workflow. Sample data is not distributed with the repository.

> [!NOTE]
> uv's `.venv` records absolute paths. After moving or renaming the project directory, delete `.venv` and run `uv sync --extra tiles --extra dev` again. Rebuild `frontend/node_modules` with `bun install --cwd frontend --frozen-lockfile` as needed.

### Command line and tests

```bash
# Service options: --data-dir, --frontend-dir, --host, --port
.venv/bin/spatialbridge serve --help

# Register a source directory and write a report
.venv/bin/spatialbridge register --source-dir ./参考数据 --output-dir ./workspace-data/manual-check

# Routine checks; real-SBD testing is skipped by default
.venv/bin/python -m pytest -q
bun run --cwd frontend test
bun run --cwd frontend build
```

The database, upload chunks, reports and caches live under `--data-dir`. Directory imports and locally linked SBDs still depend on external source paths; preserve or relink those files when migrating.

### Container deployment (recommended for servers)

The published image **`ghcr.io/smartisannaive/spatialbridge:latest`** supports anonymous pulls and Linux amd64/arm64; Docker selects the matching architecture automatically. It includes the frontend, Python backend and required system dependencies. Servers do not need Python, Bun or a source build.

After installing Docker Engine and Compose V2, deploy for the first time with:

```bash
git clone https://github.com/SmartisanNaive/SpatialBridge.git
cd SpatialBridge
cp .env.example .env
sudo install -d -o 10001 -g 10001 -m 0770 /srv/spatialbridge/data
# Adjust the image, bind address, port and data directory in .env as needed
sudo docker compose pull
sudo docker compose up -d --no-build
sudo docker compose ps
curl -fsS http://127.0.0.1:8000/api/health
```

Open `http://SERVER_IP:8000`. The Compose project and container are both named `spatialbridge`; one port serves the frontend, API, tiles and downloads. Runtime data lives at `/srv/spatialbridge/data` on the host, mounted at `/data`. Custom data directories must also allow UID/GID `10001:10001` to read and write. Allow space for full SBD files, temporary upload assembly and image caches.

After frontend and backend tests pass on updates to `main`, GitHub Actions publishes an image. **It does not automatically update running servers.** Wait for `Container image` to succeed in [CI](https://github.com/SmartisanNaive/SpatialBridge/actions/workflows/ci.yml), then run from the deployment directory:

```bash
sudo docker compose pull
sudo docker compose up -d --no-build
```

The default `latest` tag tracks the latest successful publication. To pin or roll back a version, set `SPATIALBRIDGE_IMAGE` in `.env` to a published `ghcr.io/smartisannaive/spatialbridge:sha-<full commit SHA>` tag and run the same commands. View logs with `sudo docker compose logs --tail=100 -f spatialbridge`.

See the [deployment guide](docs/deployment.md#3-容器部署指南) (Chinese) for configuration, health checks, troubleshooting, rollback, local source builds and backup/restore.

## Documentation

See [docs/README.md](docs/README.md) for the full index. Detailed guides are in Chinese.

| Document | Contents |
| --- | --- |
| [SBD spectrum reading](docs/sbd-spectra-reader.md) | Usage, window semantics, independent decoder, API and known-sample validation |
| [Technical architecture](docs/technical-architecture.md) | CV registration, lattice models, tiles, uploads and on-demand spectrum reading |
| [Registration and outputs](docs/algorithm.md) | Coordinate conventions, output files, workbench interactions and API |
| [Desktop builds and updates](docs/desktop.md) | Windows / macOS installers, updates, GitHub Actions and Releases (Chinese) |
| [Deployment and operations](docs/deployment.md) | Local single-process serving, containers, capacity planning, backup and acceptance |
| [Development guide](docs/development-guide.md) | Module responsibilities, testing, memory and source-file constraints |
| [Contributing](CONTRIBUTING.md) | Contribution workflow |

## Project layout

```text
.
├── backend/spatialbridge/   FastAPI: registration, lattice, heat map, spectra, tiles, storage, CLI
├── frontend/               React + Vite + OpenSeadragon frontend and Bun tests
├── tests/                  Backend pytest suite
├── docs/                   Documentation and images
├── Dockerfile.api          Combined frontend + backend image
├── compose.yaml            Docker Compose service
└── .env.example            Deployment configuration template
```

## Value semantics and limitations

- Spot spectra retain more precise centroid m/z values; ion windows select **global mass-axis bin centers** within inclusive bounds, without choosing a nearest bin. Narrow windows can differ from filtering precise spot centroids.
- Sparse entries and windows without matching bins are filled with zero, which does not establish physical absence. Saved normalization uses `raw / Values[spot_id]`; nonpositive factors produce zero. Equivalence to SCiLS exports has not been verified spot by spot.
- Normalization values in spot details are factors, and PNG heat map RGB values are image colors. Neither is that spot's raw ion intensity.
- The reader has mainly been verified against a SCiLS Lab 12.01, Version 36 Peaks centroid SBD. It does not provide full SCiLS parity or support every version/encoding; non-Peaks types are explicitly rejected. Numeric results and CSV are available; native multi-ion heat map rendering is not yet implemented.
- Review project reports and local image alignment when assessing registration. Fiducial residuals do not establish independent whole-image or single-cell accuracy. A slide-texture match alone cannot prove common acquisition provenance.
- The server runs in shared mode, with no accounts, permissions, per-user isolation or built-in TLS. See the [deployment guide](docs/deployment.md#本地容器验证记录已通过) for the scope of existing container checks and pending Linux deployment acceptance.

## Acknowledgements

- [SpaceM](https://github.com/alexandrovteam/SpaceM): approach to burn-pit lattice detection
- [napari-imsmicrolink](https://github.com/nhpatterson/napari-imsmicrolink): IMS coordinate matrix orientation conventions
- [OpenSeadragon](https://openseadragon.github.io/): large-image tile viewer
- imzy SCiLS reader: SBD format reference; no runtime dependency on imzy or the Bruker SDK

## License

[MIT](LICENSE)
