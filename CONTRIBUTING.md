# 贡献指南

欢迎参与 SpatialBridge 开发，Issue 和 Pull Request 使用中文或英文均可。涉及较大改动时建议先提 Issue 讨论方向，代码分层、内存控制与接口约定见[开发规范](docs/development-guide.md)。

## 开发环境

在项目根目录执行：

```bash
uv sync --locked --extra tiles --extra dev
bun install --cwd frontend --frozen-lockfile
bun run --cwd frontend build
uv run spatialbridge serve --data-dir ./workspace-data --port 8000
```

涉及 Electron 桌面端时，额外带上 `--extra desktop`（`uv sync --locked --extra tiles --extra dev --extra desktop`）。

启动后访问 `http://127.0.0.1:8000`，由单个进程提供页面、API、瓦片和下载。`serve` 默认读取 `frontend/dist`，也可以用 `--frontend-dir` 指定目录。改完前端后重新运行 `bun run --cwd frontend build` 并刷新页面；改完后端后重启服务，完整流程见[部署文档](docs/deployment.md#24-开发时更新代码)。

## 提交前检查

以下检查与 GitHub Actions CI 一致，均在根目录执行：

```bash
uv run pytest -q                # 后端单元测试
bun run --cwd frontend test     # 前端单元测试
bun run --cwd frontend build    # TypeScript 类型检查 + Vite 打包
```

修改 `frontend/electron/` 或桌面打包脚本时，额外运行：

```bash
bun run --cwd frontend desktop:test
bun run --cwd frontend desktop:typecheck
```

## 代码结构

### 后端 `backend/spatialbridge/`

| 模块 | 职责 |
| --- | --- |
| `app.py` | FastAPI 应用、HTTP 接口、分片上传与处理队列 |
| `cli.py` | `spatialbridge serve` / `register` 命令行入口 |
| `desktop.py` | Electron 桌面端启动入口与父进程退出监听 |
| `registration.py` | 来源识别、SBD 读取、采集前后显微图配准 |
| `lattice.py` | 灼烧坑晶格拟合与多项式模型选择 |
| `cropped.py` / `estimation.py` | 裁剪区域拼接配准、行号假设与边界补全 |
| `ome_tiff.py` | 多通道 OME-TIFF / LUT TIFF 校验、通道提取与转码 |
| `heatmap.py` | 热图图片配准、方向判定与颜色采样 |
| `integration.py` | SBD 坐标链、空间映射（`spatial_mapping`）与一致性诊断 |
| `sbd.py` / `spectra.py` | 精简 SBD 包解包与完整 SBD 质谱按需读取 |
| `tiles.py` | 图像瓦片金字塔 |
| `storage.py` | SQLite 存储与项目目录管理 |
| `models.py` | 来源与配准结果数据类 |

### 前端 `frontend/`

- `src/main.tsx`：入口与路由，工作台和 OpenSeadragon 在打开项目时懒加载。
- `src/components/`：`ProjectHome`（新建/导入项目）、`HistoryProjects`（历史项目）、`StatusScreens`（处理与失败状态）、`Workbench`（工作台）、`CanvasViewer`（大图瓦片与叠加层）、`SpectraPanel` / `SpectrumDock` / `SpotSpectrum`（光谱查看与离子提取）。
- `src/types.ts`、`src/api.ts`、`src/utils.ts`：共享类型、接口请求与坐标换算。
- `src/flow.ts`、`src/hash.ts`、`src/pointerGesture.ts`、`src/compress.ts`、`src/tiff.ts`、`src/ionHeatmap.ts`、`src/spectrumUtils.ts` 等：纯逻辑模块，测试在 `frontend/tests/`。
- `electron/`：Electron 主进程、内置后端拉起与自动更新逻辑，测试在 `frontend/electron/tests/`。

## 本地目录与测试数据

以下本地目录已列入 `.gitignore`：

- `workspace-data/`：运行期数据库、项目缓存与日志。
- `参考数据/`：本机示例数据，「载入内置示例」会读取该目录。
- `参考项目/`、`参考资料/`：本地参考资料，不参与构建。

单元测试使用 `tmp_path` 动态生成合成样例，独立于本地样本目录。

## 提交与 Pull Request

提交信息采用 [Conventional Commits](https://www.conventionalcommits.org/zh-hans/)，常用类型包括 `feat`、`fix`、`docs`、`refactor`、`test`、`chore`：

```text
feat(registration): match identifiable partial SBD acquisition grids
fix(frontend): retry dropped tile requests
docs: update desktop build checklist
```

提 PR 时：

1. 从 `main` 切出分支。
2. 补充或更新对应测试，确认本地检查通过。
3. 说明改动内容、原因与验证方式；界面改动附截图。

提 Bug Issue 时附上复现步骤、输入文件格式与大致尺寸、运行环境以及日志或截图即可（公开仓库注意脱敏，避免上传未公开的原始实验数据）。
