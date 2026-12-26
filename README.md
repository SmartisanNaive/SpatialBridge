<p align="center">
  <img src="frontend/public/spatialbridge-logo.png" alt="SpatialBridge logo" width="96" />
</p>

<h1 align="center">SpatialBridge</h1>

<p align="center">
  <strong>见微，知质。</strong> · <em>Bridge sight and spectrum.</em>
</p>

<p align="center">
  在显微图上选定目标，为 Bruker MALDI 生成 flexImaging 采集文件草稿
</p>

<p align="center">
  <a href="https://github.com/SmartisanNaive/SpatialBridge/actions/workflows/ci.yml"><img src="https://github.com/SmartisanNaive/SpatialBridge/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT" /></a>
  <img src="https://img.shields.io/badge/python-3.11%2B-3776AB.svg" alt="Python 3.11+" />
  <img src="https://img.shields.io/badge/Bun-1.4.4-14151A.svg" alt="Bun 1.4.4" />
</p>

<p align="center">
  简体中文 | <a href="README.en.md">English</a>
</p>

---

SpatialBridge 从采集前显微图上的目标位置生成 Bruker flexImaging `.mis` 草稿和坐标表。在首页选择「生成采集脚本」，无需采集后数据。

采集完成后，选择「配准与分析」可将显微图中的激光采样位置与 SCiLS SBD 点位对应起来。配准后，点击显微图网格即可查看该点的原始质心光谱，也可以读取保存的平均光谱，或按 m/z 窗口提取离子强度并叠加到画布上。

## 采集脚本生成器（实验性）

首页提供「生成采集脚本」和「配准与分析」两个入口。此流程独立保存到数据目录的 `plans/` 下，无需 SBD、热图或采集后显微图。

1. 先在 flexImaging 中完成仪器标定。新建任务时必须同时导入采集前显微图、模板引用的工作板图和同一块板的 `.mis` 或 `.bak` 标定模板。仅旧版未标定任务可在重新打开后补入模板。模板须包含 `ImageFile` 和至少三个不共线的 `TeachPoint`。显微 TIFF 使用默认通道。选取模板后可查看 `ImageFile` 引用的板图文件名。文件名不同只提示、不阻止导入，标定点越界则无法导入。请核对工作图与 `ImageFile` 的方向、原点和缩放，原始扫描图和多分辨率图可能使用不同坐标系。
2. 先点击「自动配准」。显微图检测到两个圆环方孔标记、板图有多组候选时，软件按方孔几何关系和两端圆环纹理筛选位置与方向，支持旋转、镜像和明暗反转。若无法唯一匹配，选择「在板图上指定两个标记」，依次点击对应的两个方孔中心。请结合样品方向检查对应关系，残差小也可能选错标记。也可在「配对」模式依次点击显微图和板图，添加至少三对分散的同名点。选择 A 编号可以居中检查，自动匹配的点也能重新配对或删除。
3. 在「选择目标」中选择「选目标」连续点选，或每行粘贴一对原始显微图 `x,y` 像素坐标。两图以左上角为原点，向右为 X 正方向，向下为 Y 正方向。可展开工作板对照，也可用 Ctrl/Cmd + Z 撤销目标编辑，加 Shift 重做。目标可命名、分组、单独或按组停用。仅启用的目标进入 CSV 或 .mis，编号在删除或停用后保留。填写光斑直径后，在「生成文件」查看预计光斑重叠的目标，逐个定位复核。点击「保存任务」后可在「继续已有任务」中重新打开。
4. 在「选择目标」中设置采样策略。新建的已标定任务默认普通九宫格；未记录策略的旧任务保留单点模式。九宫格以细胞为 P05，按载物台 Y 递增分行、X 递增分列生成 P01–P09，图像上可能旋转或翻转。普通模式步长为光斑直径，重叠模式为直径的一半。以 20 µm 光斑为例，两者的步长为 20、10 µm，名义覆盖为 60 × 60、40 × 40 µm。覆盖框不是 MIS 区域。可独立切换计划点、光斑和覆盖框，跨细胞光斑重叠只提示复核，光斑超出显微图或板图则阻止网格导出。
5. 九宫格在「生成文件」分别下载目标坐标 CSV 和采样点明细 `*-sampling_points.csv`，通过 `target` 对应细胞，`point_id` 标识组内位置。两表均为计划坐标，不是实测结果。
6. **九宫格实验性 MIS**：每个启用细胞生成一个 Area，Raster 为计划步长（当前仅导出整数 µm，非整数步长仍可导出 CSV）。默认区域宽高均为步长的三倍，即上述示例中普通模式为 60 × 60 µm、重叠模式为 30 × 30 µm。可自定义宽高，不改变计划点或 Raster；切换采样策略会恢复自动尺寸。青色虚线表示名义光斑覆盖，白色实线和橙色虚线分别表示理想和取整后的 MIS 区域。

   在「生成文件」选择目标，查看取整后两组对边的平均长度、四顶点均值相对目标的偏移、面积误差和按面积估算的点数（物理面积 ÷ 步长²）。计划点触边或超出取整区域时可定位复核；退化、重复、越界或未包围中心的区域阻止 MIS 和脚本导出。**估算不保证九点**，请在 flexImaging 中检查实际点数、位置和步长后再采集。
7. **单点模式**：核对标定与单位后可导出坐标 CSV。生成 `.mis` 草稿时，默认按模板 X/Y 采集步长为每个目标生成一个矩形区域，宽和高分别等于 X 和 Y 步长。模板没有步长时需手动填写。也可指定正方形边长覆盖默认尺寸。默认替换原测量区域，勾选追加会保留原区域。「选择目标」默认显示白色实线理想区域，「生成文件」默认显示橙色虚线导出区域，两步均可单独开关或叠加对比。理想区域使用未取整的物理尺寸，导出区域按 `.mis` 的整数板图顶点绘制，大小和中心可能变化。切换图层不影响导出。紫色点线表示模板原区域。新区域沿用第一个包含方法和步长的区域配置，无区域时使用根节点方法。模板中的图像和方法路径保持原样，另存时请保持相对路径可解析。

规划采用显微图到板图、板图到载物台的两次仿射拟合，假定 `TeachPoint` 的载物台坐标单位为 µm。CSV 记录连续目标坐标，`.mis` 将每个目标周围的物理矩形转成整数板图顶点的 `Area Type="3"`。整数取整、采集栅格、区域重叠和光斑大小均可能影响实际覆盖。模板属性（包括 `Enabled`）的仪器端含义和空模板生成结果尚未实机确认。请在 flexImaging 中复核区域、方法、步长和实际测量点。此功能不直接控制仪器，也不保证每个区域仅采集一个点或命中指定细胞。

### 可选的 Python 脚本

在「生成文件」展开「Python 复现与批量生成」。下载的脚本包含图像尺寸、配对点、启用目标和生成参数。仅在同一标定、同一图像坐标系上复用。原模板的 SHA-256 必须匹配。将下列文件名替换为实际名称，输出文件必须尚不存在。

```bash
uv run generate.py template.mis output.mis
uv run generate.py template.mis batch.mis --csv targets.csv
```

脚本需要 Python 3.11+ 和 NumPy 2+，可由 uv 管理，无需安装 SpatialBridge。CSV 可以是本应用导出的目标坐标表（不可使用采样点明细；采样参数以脚本为准），或带 `x,y` 表头的显微图像素坐标表。脚本只写出草稿，不控制仪器。

实现参考 PRISM-MS 的标定与多边形表达，以及 QCL_MIR_guided_MSI 的局部选区、空模板生成和区域追加方式。配准直接使用工作板图像素，保留本项目的坐标约定。

![SpatialBridge 单细胞 MALDI 信号配准流程](docs/images/workflow.png)

## 功能

- **图像与标志物配准**：用两个标志物内的八个方孔角点拟合采集前/后显微图单应变换，结合 SBD 板图、热图纹理与 `OriginalCoordinates` 检查跨模态坐标链。
- **灼烧坑晶格检测**：从清晰区域恢复规则晶格，用空间留出集比较仿射、二阶与三阶多项式模型，输出分区误差与有效映射范围。
- **大图浏览与单点光谱**：支持 PNG 与多通道 OME-TIFF / LUT TIFF 导入及通道选择；OpenSeadragon 瓦片浏览、采集前/后与卷帘对比；点击网格点读取该点的完整质心光谱，支持分页、强度排序与 CSV 导出。
- **SBD 质谱提取与离子热图**：在「光谱数据」中查看保存的平均光谱或按点 ID 查询，支持 1–32 个 m/z 窗口（ppm/Da、sum/max 聚合、区域与归一化因子选择），导出完整 CSV 或将选定通道作为离子热图叠加到画布。
- **热图图片配准与叠加**：支持配准已有的热图图片（含旋转与镜像判定）并将颜色映射到点位。
- **大文件上传与桌面/容器运行**：完整 SBD 采用 16 MiB 分片、SHA-256 校验与断点续传；提供 Windows / macOS 桌面安装包、本地单端口服务及 Docker Compose 镜像。

![工作台前后卷帘对比](docs/images/workbench-swipe.png)

## 采集后分析流程

1. 选择采集前与采集后显微图（PNG 或 OME-TIFF / TIFF，TIFF 可选通道），以及可选的完整 SBD 和已有热图（板图通常直接读取 SBD 内嵌图像）。
2. 等待配准与瓦片生成，在工作台查看前后卷帘对比与晶格诊断。双图项目可独立浏览，网格联动与质谱读取依赖完整 SBD 和有效映射。
3. 放大到映射区域并点击单个网格点，右侧会读取并展示该 SBD 点位的完整质心光谱（缩略视图下首次点击会先放大）。
4. 打开「光谱数据」读取平均光谱或提取离子窗口，下载 CSV 或将选定离子通道直接应用到画布；已有完整 SBD 时路径编辑器默认收起，需要更换源文件时可点击「更换数据文件」（关联仅记录路径，不复制文件）。

## 快速开始

### 桌面版（Windows / macOS）

从 [GitHub Releases](https://github.com/SmartisanNaive/SpatialBridge/releases) 下载对应平台安装包（已内置前端、Python 后端与科学计算依赖，无需安装 Python、Bun 或 Docker）：

| 系统 | 下载文件 | 安装方式 |
| --- | --- | --- |
| Windows x64 | `SpatialBridge-<版本>-win-x64.exe` | 运行安装向导 |
| macOS Apple Silicon | `SpatialBridge-<版本>-mac-arm64.dmg` | 拖入「应用程序」 |
| macOS Intel | `SpatialBridge-<版本>-mac-x64.dmg` | 拖入「应用程序」 |

安装包未签名，首次打开如果被系统拦截：

- **Windows**：在 SmartScreen 弹窗中点击「更多信息 → 仍要运行」。
- **macOS**：将应用拖入「应用程序」并先尝试打开一次，再到「系统设置 → 隐私与安全性 → 仍要打开」放行；若提示损坏或无法打开，可在终端运行：

  ```bash
  sudo xattr -rd com.apple.quarantine /Applications/SpatialBridge.app
  open /Applications/SpatialBridge.app
  ```
- Release 中的 `SHA256SUMS` 可用于核对文件完整性。

**更新与数据目录**：应用启动后及每 24 小时检查 GitHub Releases，也可在菜单中手动「检查更新」。Windows 确认下载后可重启安装；macOS 需打开新版 Release 页面下载 DMG 手动替换。项目、缓存和数据库保存在 `%APPDATA%/SpatialBridge/data`（Windows）或 `~/Library/Application Support/SpatialBridge/data`（macOS），可通过应用菜单直接打开。桌面版未打包可选的 libvips 和 Tesseract（热图标签 OCR 需本机另装 Tesseract）；旧 Web 版的 `workspace-data` 如需迁移，关闭应用后手动复制过去即可。

桌面端开发、打包与发版说明见[桌面版构建与更新](docs/desktop.md)。

### 环境要求

使用容器镜像只需 Docker Engine 与 Docker Compose V2；本地源码运行需要：

- Python 3.11+ 和 [uv](https://docs.astral.sh/uv/)
- [Bun](https://bun.sh/) 1.4.4（与 CI、Docker 构建一致）
- 可选：[libvips](https://www.libvips.org/)（配合 `--extra tiles` 加速瓦片生成）、[Tesseract](https://github.com/tesseract-ocr/tesseract)（识别热图上的 m/z 标签）

### 本地运行

在项目根目录执行：

```bash
uv sync --locked --extra tiles --extra dev
bun install --cwd frontend --frozen-lockfile
bun run --cwd frontend build
uv run spatialbridge serve --data-dir ./workspace-data --frontend-dir frontend/dist --port 8000
```

启动后访问 `http://127.0.0.1:8000`，由同一个进程提供前端、API、瓦片和下载。修改前端后重新执行 `bun run --cwd frontend build` 并刷新页面，修改后端代码后重启服务，详见[开发时更新代码](docs/deployment.md#24-开发时更新代码)。若根目录下存在 `参考数据/` 示例目录，可在「配准与分析」中点击「载入内置示例」。

> [!NOTE]
> `uv` 创建的 `.venv` 记录了绝对路径；移动或重命名项目目录后，删除 `.venv` 并重新运行 `uv sync --locked --extra tiles --extra dev`（前端同理重新 `bun install`）。

### 命令行与测试

```bash
# 查看服务参数：--data-dir、--frontend-dir、--host、--port
uv run spatialbridge serve --help

# 对来源目录执行离线配准并输出报告
uv run spatialbridge register --source-dir ./参考数据 --output-dir ./workspace-data/manual-check

# 常规检查（真实 SBD 测试默认跳过）
uv run pytest -q
bun run --cwd frontend test
bun run --cwd frontend build
```

数据库、上传分片、报告和缓存均写入 `--data-dir`；目录导入和本地关联的 SBD 保持只读引用。

### 容器部署（推荐用于服务器）

镜像 **`ghcr.io/smartisannaive/spatialbridge:latest`** 支持匿名拉取（Linux amd64/arm64），内置完整前后端与系统依赖。首次部署：

```bash
git clone https://github.com/SmartisanNaive/SpatialBridge.git
cd SpatialBridge
cp .env.example .env
sudo install -d -o 10001 -g 10001 -m 0770 /srv/spatialbridge/data
# 按需修改 .env 中的镜像标签、监听地址、端口和数据目录
sudo docker compose pull
sudo docker compose up -d --no-build
sudo docker compose ps
curl -fsS http://127.0.0.1:8000/api/health
```

启动后访问 `http://服务器IP:8000`。宿主机 `/srv/spatialbridge/data` 挂载到容器 `/data`（容器内运行用户为 UID/GID `10001:10001`）。升级镜像时在部署目录执行：

```bash
sudo docker compose pull
sudo docker compose up -d --no-build
```

如需固定或回退版本，在 `.env` 中将 `SPATIALBRIDGE_IMAGE` 改为 `ghcr.io/smartisannaive/spatialbridge:sha-<完整提交 SHA>`。查看日志可用 `sudo docker compose logs --tail=100 -f spatialbridge`，更多配置与备份说明见[部署文档](docs/deployment.md#3-容器部署指南)。

## 文档

完整目录见 [docs/README.md](docs/README.md)。

| 文档 | 内容 |
| --- | --- |
| [SBD 质谱读取](docs/sbd-spectra-reader.md) | 使用方式、质量窗口语义、独立解码器、API 与样本验证 |
| [技术架构](docs/technical-architecture.md) | CV 配准、晶格模型、瓦片、上传与按需质谱读取数据流 |
| [配准方法与输出](docs/algorithm.md) | 坐标约定、输出文件、工作台交互与 API |
| [桌面版构建与更新](docs/desktop.md) | Windows / macOS 安装包、更新机制、GitHub Actions 与 Release 发布 |
| [部署与运维](docs/deployment.md) | 本地运行、容器部署、容量规划、备份与验收 |
| [开发规范](docs/development-guide.md) | 模块边界、内存控制、数值语义与测试约定 |
| [贡献指南](CONTRIBUTING.md) | 开发环境、测试检查与 PR 流程 |

## 项目结构

```text
.
├── backend/spatialbridge/   FastAPI：配准、晶格、热图、质谱、瓦片、存储、CLI
├── frontend/               React + Vite 前端、Electron 桌面端与 Bun 测试
├── tests/                  后端 pytest
├── docs/                   文档与配图
├── Dockerfile.api          前后端一体化镜像
├── compose.yaml            Docker Compose 配置
└── .env.example            环境变量模板
```

## 数值含义与使用边界

- 单点光谱保留更精确的质心 m/z；离子窗口提取按**全局质量轴分箱中心**筛选闭区间（不回退到最近质量点），窄窗口结果可能与按单点质心筛选略有差异。
- 稀疏数据缺失项或未命中窗口返回 `0`，仅代表未记录或未命中，不等同于物理信号不存在。保存的归一化按 `raw / Values[spot_id]` 计算（非正因子输出 `0`），尚未与 SCiLS 导出逐点核对一致。
- 点位详情中的 normalization 是归一化因子，热图图片 RGB 是渲染颜色，两者都不是原始离子强度；离子热图叠加目前每次在画布渲染一个选定的提取通道。
- SBD 读取器主要在 SCiLS Lab 12.01（Version 36）Peaks 质心数据上验证过，非 Peaks 编码会直接拒绝。
- 标志物残差只反映标志物角点拟合质量，评估全图和单细胞尺度精度需结合项目报告与局部图像复核；板图纹理匹配也不能单独证明同次采集。
- Web 服务端为共享模式，无账号鉴权与用户隔离，无内置 TLS。容器验证与验收范围见[部署文档](docs/deployment.md#本地容器验证记录已通过)。

## 致谢

- [SpaceM](https://github.com/alexandrovteam/SpaceM)：灼烧坑晶格检测思路
- [napari-imsmicrolink](https://github.com/nhpatterson/napari-imsmicrolink)：IMS 坐标矩阵方向约定
- [OpenSeadragon](https://openseadragon.github.io/)：大图瓦片浏览
- [imzy](https://github.com/vandeplaslab/imzy) SCiLS reader：SBD 格式结构参考；运行时不依赖 imzy 或 Bruker SDK

## 许可证

[MIT](LICENSE)
