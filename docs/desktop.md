# 桌面版构建与更新

[返回 README](../README.md) | [English README](../README.en.md) | [文档索引](README.md)

## 运行结构

桌面版使用 electron-vite 构建 Electron 主进程，electron-builder 生成安装包。React 前端由 Vite 构建，PyInstaller 将 FastAPI、NumPy、OpenCV、Pillow、TIFF 编解码和 HDF5 依赖打包为平台独立可执行文件。

Electron 启动内置后端并等待带实例标识的健康检查后打开页面，前端、API、瓦片、Worker、WASM 与下载共用同一 HTTP origin。后端默认尝试绑定 `127.0.0.1:8000`，端口被占用时由系统分配空闲端口。Electron 窗口关闭 Node 集成，启用 sandbox 与 context isolation，并限制导航到当前 origin。

应用为单实例模式。关闭窗口时通过 stdin 管道通知后端退出（主进程异常退出时管道 EOF 也会触发退出，超时后强制结束）。桌面版沿用本地服务 API，不设账号体系；退出或更新前等待正在运行的分析任务完成。

数据保存在 Electron `userData/data`（应用名 `SpatialBridge`）：

- Windows：`%APPDATA%/SpatialBridge/data`
- macOS：`~/Library/Application Support/SpatialBridge/data`

可通过环境变量 `SPATIALBRIDGE_USER_DATA_DIR` 覆盖数据根目录（数据写入其 `data/` 子目录），菜单中可直接打开数据和日志目录。运行日志为 `desktop.log`，启动时超过 5 MiB 会轮换为 `desktop.log.old`。安装与更新将数据保存在应用包外（Windows 卸载默认保留数据目录），原始显微图与外部关联 SBD 保持只读。可选外部工具 libvips 与 Tesseract 未内置在安装包中。

## 本地开发与打包

桌面端需在对应目标平台原生打包（macOS arm64 / x64、Windows x64），因为 Python 科学计算依赖包含本机动态库。Intel Mac 安装包需在 Intel Mac 上构建，不能只在 Apple Silicon 上修改 Electron 的目标架构。

环境依赖：Python 3.11+、uv、Bun 1.4.4；electron-builder 打包需 Node.js 22.12+（推荐 22 LTS）。在仓库根目录执行：

```bash
uv sync --locked --extra dev --extra desktop
bun install --cwd frontend --frozen-lockfile
uv run pytest -q
bun run --cwd frontend test
bun run --cwd frontend desktop:test
bun run --cwd frontend desktop:dev
```

`desktop:build` 会先执行 `desktop:prepare` 下载并校验当前平台的 Electron 运行时。`desktop:dev` 构建前端和 Electron 主进程后启动桌面窗口，并通过根目录 `.venv` 拉起 Python 后端（修改代码后重启即可，开发模式不触发更新检查）。

构建内置后端并做冒烟检查：

```bash
uv run python scripts/build-desktop-backend.py
uv run python scripts/smoke-desktop-backend.py
```

`smoke-desktop-backend.py` 在临时目录中运行独立后端，使用合成数据验证页面、API、数据库、父进程管道退出以及 OpenCV、PNG、TIFF（deflate / LZW / Zstd / JPEG）和 HDF5 读写。

后端构建脚本同时从仓库 Logo 生成 macOS / Windows 图标到 `frontend/build/`。之后在对应平台执行打包：

```bash
# macOS Apple Silicon
bun run --cwd frontend desktop:pack --mac --arm64
# macOS Intel（在 Intel Mac 上运行）
bun run --cwd frontend desktop:pack --mac --x64
# Windows x64
bun run --cwd frontend desktop:pack --win --x64
```

打包完成后可用 `node frontend/scripts/smoke-desktop.mjs <应用可执行文件路径>` 验证窗口启动、语言切换、API 与退出清理，截图输出到 `frontend/release/desktop-smoke.png`（GitHub Actions 也会执行此检查并上传截图）。

安装包输出在 `frontend/release/`，后端中间产物在 `frontend/backend-dist/`。`desktop:pack` 只生成本地产物：macOS 生成 DMG 与 ZIP，Windows 生成当前用户 NSIS 安装向导（支持自定义安装路径）。ZIP、`latest*.yml` 与 `.blockmap` 用于更新分发，发布 Release 时一并保留。

## GitHub Actions 与发布

[Desktop workflow](../.github/workflows/desktop.yml) 在 PR、`v*` 标签推送和手动触发时运行打包（`main` 分支合入由常规 CI 负责测试和容器发布，以免合入后打标签重复构建）。构建矩阵包含 macOS Apple Silicon（`macos-15`）、macOS Intel（`macos-15-intel`）和 Windows x64（`windows-latest`），每项均原生构建 Python 后端并执行打包应用冒烟检查。打包产物作为 Actions artifacts 保存 14 天，推送 `v*` 标签且三项构建与冒烟检查均通过后才会创建或更新 GitHub Release。

发版流程：

1. 同步更新 `pyproject.toml` 和 `frontend/package.json` 的版本号，并运行 `uv lock` 更新 Python 锁文件。
2. 运行后端、前端、桌面测试与生产构建，提交并合入 `main`。
3. 打上一致的版本标签（如 `0.1.3` 对应 `v0.1.3`）并推送触发发布：

   ```bash
   git tag v0.1.3
   git push origin main
   git push origin v0.1.3
   ```

4. 发布任务汇总三项构建的安装包与更新元数据，将两种 Mac 架构的文件列表合并到 `latest-mac.yml`，校验 SHA-512 并生成 `SHA256SUMS`，随后创建对应标签的 GitHub Release（重新运行同标签工作流会覆盖同名资产）。

发布任务仅向工作流授予 `contents: write`，使用仓库自动提供的 `GITHUB_TOKEN`。更新源在 `frontend/electron-builder.config.cjs` 中指向本仓库 GitHub Releases；如果 Fork 后自行发布，需同步修改该配置与 README 中的仓库链接。

## 更新行为与未签名安装

- 启动 15 秒后及每 24 小时检查一次更新，也可在菜单手动检查；网络异常记入日志，手动检查失败时弹窗提示。
- **Windows**：`electron-updater` 从 Release 读取 `latest.yml`，经用户确认后下载并校验 SHA-512，随后可选择重启安装或稍后再装。安装前会先退出内置后端，数据目录保持独立。
- **macOS**：安装包未签名，检测到新版后会打开对应 Release 页面由用户手动下载 DMG 替换。

安装包未做代码签名和 Apple 公证，Windows SmartScreen 与 macOS 的首次拦截放行方法见 [README 桌面版](../README.md#桌面版windows--macos) 和 [English README](../README.en.md#desktop-app-windows--macos)；`SHA256SUMS` 用于核对下载文件完整性。
