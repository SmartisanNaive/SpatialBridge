# 项目代理开发规范

本文件适用于整个仓库。修改前先阅读 [开发规范](docs/development-guide.md)，涉及具体功能时再查阅对应文档；环境与部署说明见 [README.md](README.md) 和 [贡献指南](CONTRIBUTING.md)。

## Python 与 uv

- 使用 Python 3.11+，统一通过 uv 管理依赖和项目根目录的 `.venv`，不要使用系统 Python 或全局 pip 安装项目依赖。
- 初始化环境：`uv sync --locked --extra dev`。需要 libvips 瓦片加速时使用 `uv sync --locked --extra tiles --extra dev`。
- 运行命令使用 `uv run ...`，或显式调用 `.venv/bin/python` / `.venv/bin/spatialbridge`；不要求手动激活虚拟环境。
- 增删依赖使用 `uv add` / `uv remove`，开发依赖保持现有 `dev` extra 组织方式（例如 `uv add --optional dev <package>`），同时提交 `pyproject.toml` 和 `uv.lock`。

## 前端与 Bun

- 统一使用 Bun，版本以 `frontend/package.json` 的 `packageManager` 为准，并与 CI、Docker 保持一致（当前为 Bun 1.4.4）。
- 从仓库根目录安装依赖：`bun install --cwd frontend --frozen-lockfile`。
- 增删前端依赖时在 `frontend/` 中运行 `bun add` / `bun remove`，同时提交 `frontend/package.json` 和 `frontend/bun.lock`。
- 使用 Bun 执行测试与构建，不使用 npm、pnpm、Yarn 或额外生成其他包管理器的锁文件。
- 从根目录运行脚本时使用 `bun run --cwd frontend <script>`，例如 `bun run --cwd frontend build`。

## 开发与验证

常用命令均从仓库根目录执行：

```bash
uv run pytest -q
bun run --cwd frontend test
bun run --cwd frontend build
uv run spatialbridge serve --data-dir ./workspace-data --frontend-dir frontend/dist --port 8000
```

- 提交代码前按开发规范运行后端测试、前端测试和生产构建；仅修改文档时检查文档链接、命令与差异即可。
- 开发和验收统一访问 `http://127.0.0.1:8000`，由一个应用进程提供页面、API、瓦片和下载。前端修改后重新构建并刷新，后端修改后重启服务。
- 默认测试使用临时目录和合成数据；真实 SBD 测试仅在显式配置 `SPATIALBRIDGE_TEST_SBD` 时运行。

## 实现与数据约束

- 核心后端算法保持独立于 FastAPI；前端纯逻辑保持独立于 React 和 DOM。遵守现有 TypeScript 严格类型与 `.editorconfig`。
- 显微图与原始 SBD 只读；分析产物、缓存和数据库写入指定的数据目录。不要提交 `.venv/`、`frontend/node_modules/`、运行数据、个人参考数据或凭据。
- 大图处理遵循开发规范中的灰度、降采样和单任务队列要求，避免全分辨率图像引起内存膨胀。
- 界面文案保持中英文一致；修改共享数据结构时同步后端、前端类型和相关测试。

## Git 开发流程

1. **开始任务**：先用 `git status -sb` 检查分支和工作区。新任务从已同步的 `main` 创建短期分支（如 `feat/...`、`fix/...`、`docs/...`）；继续同一任务时复用原分支。不要直接在 `main` 开发，也不要覆盖或夹带用户的改动。
2. **验证与提交**：按上方「开发与验证」执行检查。每个独立改动完成后，在开始下一项任务前用 Conventional Commits 提交，仅暂存本次相关文件。
3. **合并与推送**：用户要求合并时，先执行 `git fetch origin main`，核对待合并提交与文件。工作区干净且验证通过后，切换到 `main`，依次用 `git merge --ff-only origin/main` 和 `git merge --ff-only <任务分支>` 快进合并。遇到分叉、冲突或无关提交时暂停并说明。仅在用户明确授权推送时执行 `git push origin main`；发布和历史重写需另行明确授权。
4. **清理分支**：推送后用 `git ls-remote origin refs/heads/main` 核对远端与本地 `main` 的提交哈希。两者一致且 `git merge-base --is-ancestor <任务分支> main` 成功时，自动用 `git branch -d <任务分支>` 删除本次已合并的本地任务分支，留在 `main` 并报告结果。尚未推送、核验失败或安全删除失败时保留分支，不强删。不顺带清理其他分支；删除远程分支需用户明确授权。
