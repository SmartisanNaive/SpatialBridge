# 桌面版构建与更新

[返回 README](../README.md) | [English README](../README.en.md) | [文档索引](README.md)

## 运行结构

桌面版使用 electron-vite 构建 Electron 主进程，electron-builder 生成安装包。React 前端仍由现有 Vite 构建，PyInstaller 将 FastAPI、NumPy、OpenCV、Pillow、TIFF 编解码和 HDF5 依赖打包为本平台独立程序。用户无需安装 Python 或 Bun。

Electron 启动后端并等待带实例标识的健康检查，再打开由该后端提供的页面。前端、API、瓦片、Worker、WASM 与下载使用同一 HTTP origin。默认绑定 `127.0.0.1:8000`，端口被占用时保留一个由系统分配的空闲监听 socket，避免影响已有 Web 服务。Electron 页面关闭 Node 集成，启用 sandbox 与 context isolation，禁止导航到其他 origin。

应用限制为单实例。关闭应用会通过 stdin 管道通知后端退出；Electron 异常终止时管道 EOF 也会触发退出，超时后强制停止，避免后台残留。退出及更新前请等待分析完成，正在运行的计算可能被中断。桌面版沿用本地服务 API，没有额外增加账号体系。

数据位于 Electron `userData/data`，应用名固定为 `SpatialBridge`：

- Windows：通常为 `%APPDATA%/SpatialBridge/data`。
- macOS：`~/Library/Application Support/SpatialBridge/data`。

可用环境变量 `SPATIALBRIDGE_USER_DATA_DIR` 覆盖用户应用目录（数据写入其 `data/` 子目录），适合隔离验收或指定存储盘。菜单可打开数据和日志目录。运行日志为 `desktop.log`，启动时超过 5 MiB 会轮换为 `desktop.log.old`。安装和更新不将数据写入应用包，Windows 卸载默认保留应用数据。原始显微图和外部关联 SBD 仍遵循只读约束。libvips、Tesseract 是可选外部工具，不随桌面安装包分发。

## 本地开发与打包

使用对应目标平台和架构的机器构建：macOS arm64、Windows x64。Python 依赖包含本机动态库，不能把 macOS 后端放进 Windows 安装包，或只在 electron-builder 中切换架构。

需要 Python 3.11+、uv、Bun 1.4.4；electron-builder 打包另需 Node.js 22.12+（建议使用最新的 22 LTS），通过 Bun 脚本调用 Node 入口。从仓库根目录执行：

```bash
uv sync --locked --extra dev --extra desktop
bun install --cwd frontend --frozen-lockfile
uv run pytest -q
bun run --cwd frontend test
bun run --cwd frontend desktop:test
bun run --cwd frontend desktop:dev
```

`desktop:build` 显式执行 `desktop:prepare`，通过 Node 下载并校验当前平台的 Electron 运行时，不依赖 Bun 的安装生命周期脚本是否执行。`desktop:dev` 先构建前端和 Electron 主进程，再启动 Electron，通过仓库根目录的 `.venv` 运行 Python 后端；修改代码后重新启动。它不启用独立的 Vite 开发服务器，仍保持前后端一个本地入口。开发模式不检查更新。

构建内置后端并验证：

```bash
uv run python scripts/build-desktop-backend.py
uv run python scripts/smoke-desktop-backend.py
```

smoke 检查在临时目录中运行独立后端，验证页面、API、数据库、父进程管道退出，以及独立程序中的 OpenCV、PNG、TIFF deflate/LZW/Zstd/JPEG 和 HDF5 读写。它只使用合成数据，不访问真实科研数据。

后端构建步骤同时从仓库 Logo 生成 macOS / Windows 图标到 `frontend/build/`。再在对应平台执行一条打包命令：

```bash
# macOS Apple Silicon
bun run --cwd frontend desktop:pack --mac --arm64
# Windows x64
bun run --cwd frontend desktop:pack --win --x64
```

打包后可运行 `node frontend/scripts/smoke-desktop.mjs <应用可执行文件路径>` 验证真实窗口、页面语言切换、API 与退出后端清理；截图保存在 `frontend/release/desktop-smoke.png`。该检查使用临时用户目录，不访问既有项目，Actions 会在这两个目标构建后执行并保留截图。

输出位于 `frontend/release/`，后端中间产物位于 `frontend/backend-dist/`。这些目录均不提交。`desktop:pack` 只生成文件，不直接发布。macOS 生成 DMG 和 ZIP，Windows 生成可选择安装位置的当前用户 NSIS 安装程序；文件名包含版本、系统和架构。macOS ZIP 及 `latest*.yml`、blockmap 为更新元数据与分发文件，发布时需一并保留。

## GitHub Actions 与发布

[Desktop workflow](../.github/workflows/desktop.yml) 在 PR、版本标签推送和手动触发时执行构建；main 更新仍运行常规测试与容器 CI，避免合入 main 后推送标签导致重复打包，安装包作为 Actions artifacts 保存 14 天；只有推送 `v*` 标签才会上传 GitHub Releases。macOS arm64 与 Windows x64 分别在原生 runner 上构建。任一平台测试或构建失败，都不会进入发布任务。

首次及后续发版步骤：

1. 更新 `pyproject.toml` 和 `frontend/package.json` 中的版本号，使其一致，再运行 `uv lock` 同步 Python 锁文件。常规依赖安装必须使用冻结的锁文件。
2. 运行后端、前端、桌面测试及生产构建，提交改动，将提交合入 main。
3. 创建与版本严格一致的标签，例如两个文件均为 `0.1.0` 时使用 `v0.1.0`，并推送标签。以下命令会触发公开发布，请仅在准备发版时执行：

   ```bash
   git tag v0.1.0
   git push origin main
   git push origin v0.1.0
   ```

4. 等待 Desktop 两个目标构建和 smoke 检查通过。发布任务汇总安装包与两端更新元数据，验证 SHA-512 并生成 `SHA256SUMS`，然后创建该标签的 GitHub Release；重新运行已有版本会替换其同名资产。平时请通过新版本标签发布更新。

工作流仅在发布任务授予 `contents: write`，使用仓库自动提供的 `GITHUB_TOKEN`，无需 PAT、Apple 开发者账号或付费签名证书。仓库需允许 Actions 使用写权限发布 Release。默认面向正式版本；使用如 `0.2.0` / `v0.2.0` 的递增版本。预发布渠道未单独配置。

更新源在 `frontend/electron-builder.config.cjs` 中配置为本仓库公开 GitHub Releases；应用内手动下载链接也指向此仓库。Fork 发布时需同步修改这些位置与 README 链接，不要把私有 token 放入应用。

## 更新行为与未签名安装

- 启动 15 秒后检查新版，每 24 小时再次检查，菜单也可手动检查。不会自动后台下载安装；网络异常写入日志，手动检查时显示错误。
- Windows：electron-updater 从 Release 获取 `latest.yml`，经用户确认下载并校验 SHA-512。下载完成后可选择重启安装，或稍后从菜单再次进入安装提示；退出时不会擅自安装。安装前关闭后端，再由 NSIS 更新应用并重新启动。完整项目数据保存在独立目录。
- macOS：未签名且未公证，检测到新版后只打开对应 Release，下载正确架构的 DMG 并替换应用。暂不调用需要签名的 macOS 自动安装流程。
- 已有旧版本更新至新版本后，请先用合成数据或项目副本验收。备份和恢复时关闭应用，并保留外部 SBD 来源文件。

本科研项目不购买代码签名证书。首次运行可能出现 Windows SmartScreen 或 macOS 开发者验证提示，具体放行步骤见 [README 桌面版](../README.md#桌面版windows--macos) 和 [English README](../README.en.md#desktop-app-windows--macos)。受组织管理的设备可能由管理员禁止放行；无需关闭系统整体防护。SHA256SUMS 用于文件完整性校验，不替代身份签名。
