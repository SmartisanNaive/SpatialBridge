# SpatialBridge 开发规范

[← 返回文档索引](README.md) | [返回 README](../README.md) | [贡献指南](../CONTRIBUTING.md)

本文件说明代码分层、内存控制、数值语义与测试验收约定；环境初始化和提交流程见[贡献指南](../CONTRIBUTING.md)。

前端统一使用 Bun 1.4.4（与 `frontend/package.json`、CI 和 Docker 一致）。安装依赖使用 `bun install --cwd frontend --frozen-lockfile`，增删依赖在 `frontend/` 下运行 `bun add` / `bun remove` 并同步提交 `frontend/package.json` 和 `frontend/bun.lock`。`build` 和 `dev` 脚本会显式执行 `scripts/copy-osd-images.mjs` 复制 OpenSeadragon 资源，不走 npm 的 `prebuild` / `predev` 钩子。

## 1. 模块边界与数据约定

### 1.1 纯逻辑与框架解耦
- **后端**：算法与读取模块（`registration.py`、`lattice.py`、`heatmap.py`、`cropped.py`、`estimation.py`、`ome_tiff.py`、`sbd.py`、`tiles.py`、`integration.py`、`spectra.py`）保持纯 Python / NumPy / `Path` 接口，返回字典或数据类，与 FastAPI 的 `Request`、`Response` 和 `HTTPException` 解耦，以便 CLI（`spatialbridge register`）和单元测试直接调用。
- **前端**：纯逻辑模块（如 `flow.ts`、`hash.ts`、`compress.ts`、`png-core.ts`、`sbd-package.ts`、`tiff.ts`、`ionHeatmap.ts`、`spectrumUtils.ts`、`registrationAdjustment.ts`、`gridDetail.ts`、`gridGroups.ts`）与 React Hook 和 DOM API 解耦，可在 `bun test` 下独立运行。

### 1.2 只读输入与大图内存控制
- **来源只读**：原始显微图和 SBD 文件只读访问；分析产物、临时分片、瓦片缓存和数据库统一写入 `--data-dir` 指定的目录。
- **灰度与降采样**：显微原图可能超过 6 亿像素。读取和生成瓦片金字塔时使用单通道灰度（`L` 模式）而非 `RGBA`；特征匹配与配准阶段先通过 `load_gray(path, max_width=8000)` 降采样后再计算。
- **单队列处理**：耗时的图像处理任务统一提交到 `app.py` 的单线程队列 `processing_pool = ThreadPoolExecutor(max_workers=1)` 顺序执行，控制并发内存占用。

### 1.3 路径协议与外部来源
- 数据目录内管理的上传文件与生成产物使用相对路径协议：
  - `data://<relative_path>`：相对于数据目录。
  - `project://<relative_path>`：相对于具体项目目录。
- 目录导入来源和 `spectra-source.json` 中关联的外部 SBD 可记录绝对路径；关联仅记录路径而不复制文件，迁移数据目录时保留原路径或重新关联即可（容器部署时挂载对应目录）。
- 路径通过参数或配置传入，常规测试使用合成数据。

## 2. 代码风格与前端约定

### 2.1 Python 后端
- Python 3.11+，使用原生类型注解（`X | None`、`list[dict]`）。
- 遵循 PEP 8，UTF-8 编码，LF 换行。
- 算法模块抛出 `RegistrationError`、`ValueError`、`SpectraUnavailable` 等领域异常，由 `app.py` 映射为对应 HTTP 状态码。
- 文件句柄、HDF5 文件（`h5py.File`）和 Pillow 图像通过 `with` 或 `finally` 及时关闭。

### 2.2 TypeScript 前端
- 开启 `strict: true`，跨模块数据结构在 `types.ts` 中定义。
- 主要组件分工：
  - `ProjectHome` / `HistoryProjects`：文件校验、通道选择、上传进度、项目创建与历史管理。
  - `Workbench`：双视口、卷帘对比、图层混合、标尺与手动强度编辑。
  - `CanvasViewer`：OpenSeadragon 视口同步与点位 Canvas 渲染。
  - `SpectraPanel` / `SpectrumDock`：自动使用项目完整 SBD，提供平均光谱、按点查询、多目标离子提取与 CSV 导出；来源缺失或点击更换时显示路径编辑器。
  - `SpotSpectrum`：选中映射网格点后读取对应 SBD spot ID 的完整质心谱，支持分页、强度排序与 CSV 下载；切换点位时取消未完成的旧请求。
- **数值语义**：点位详情中的 normalization 为归一化因子，PNG 热图为叠加图片颜色，原始离子强度由 SBD 质谱读取接口提供；离子窗口提取按全局质量轴分箱中心的闭区间筛选（区别于单点精确质心和 PNG 图片叠加）。
- **代码分割**：OpenSeadragon 与工作台采用动态 `import()` 懒加载，保持首页首屏轻量。

### 2.3 EditorConfig
仓库根目录的 [.editorconfig](../.editorconfig) 约定：
- 所有文件：`charset = utf-8`、`end_of_line = lf`、`insert_final_newline = true`；除 Markdown 外启用 `trim_trailing_whitespace = true`。
- Python：4 空格缩进；TypeScript / JS / JSON / CSS / HTML / YAML / TOML：2 空格缩进。

## 3. 测试与本地验证

提交或发 PR 前从仓库根目录运行以下检查（与 CI 一致）：

```bash
uv run pytest -q
bun run --cwd frontend test
bun run --cwd frontend build
```

修改桌面端代码（`frontend/electron/`、`backend/spatialbridge/desktop.py` 或打包脚本）时，额外运行：

```bash
bun run --cwd frontend desktop:test
bun run --cwd frontend desktop:typecheck
```

### 测试说明
- **后端（`uv run pytest -q`）**：使用临时目录中的合成图像和合成 SBD。其中 `tests/test_spectra.py` 覆盖压缩索引、质量参数尾部、末段偏移、闭区间、ppm/Da、sum/max、区域筛选、归一化、来源关联与接口错误。真实 SBD 测试默认跳过，设置 `SPATIALBRIDGE_TEST_SBD` 时执行：
  ```bash
  SPATIALBRIDGE_TEST_SBD='/absolute/path/OD2-OD0.005-2608252148.sbd' \
    uv run pytest tests/test_spectra.py -q
  ```
  该测试针对特定样本的已知峰做断言；样本边界与 SCiLS 对比说明见 [SBD 验证](sbd-spectra-reader.md#验证)。
- **前端（`bun run --cwd frontend test` / `build`）**：单元测试基于 `bun test`（使用 `node:test` 与 `node:assert` API），覆盖上传流转、压缩、SHA-256 回退、PNG 无损检查、TIFF 解析、SBD 精简包、指针手势、网格详情、离子热图与国际化等纯逻辑；`build` 执行 `tsc -p tsconfig.json --noEmit` 类型检查与 `vite build` 打包。
- **本地一体化验收**：修改前端流程或选点/光谱交互时，可启动单进程服务并在 `http://127.0.0.1:8000` 实测：
  ```bash
  uv run spatialbridge serve --data-dir ./workspace-data --frontend-dir frontend/dist --port 8000
  ```
  主要检查处理预览、配准图层、点位详情、切点取消、分页排序、CSV 导出以及缺少/更换完整 SBD 时的界面状态。开发过程中改完前端重新 `build` 并刷新页面，改完后端重启服务，详见[部署文档](deployment.md#24-开发时更新代码)。

## 4. 分支与提交

- `main` 为主干分支，开发或修复一般新建分支（如 `feat/...`、`fix/...`、`docs/...`）。
- 提交信息采用 [Conventional Commits](https://www.conventionalcommits.org/zh-hans/)，格式为 `<type>(<scope>): <subject>`，常用类型有 `feat`、`fix`、`docs`、`perf`、`refactor`、`test`、`chore`：
  ```text
  feat(registration): support explicit row assumptions and bounded edge completion
  fix(ui): prevent processing screen and pixelated canvas flicker
  ```

## 5. 上传校验

- 上传文件名经过路径分隔符剥离与安全映射后落盘。
- 分片上传校验块大小与 SHA-256；图像文件装配后通过 Pillow 的 `image.verify()` 检查格式完整性。
