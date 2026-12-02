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
- 每个完成的独立改动及时提交，提交信息使用 Conventional Commits；推送、发布和历史重写按用户明确授权执行。
