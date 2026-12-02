# SpatialBridge 部署与运维

[← 返回文档索引](README.md) | [返回 README](../README.md)

SpatialBridge 默认在单个进程、8000 端口同时提供前端与 API：

- **本地运行**：构建前端后启动带 `--frontend-dir frontend/dist` 的后端服务。
- **容器部署**：Docker Compose 或 Apple Container 运行前后端一体化镜像。
- **本地开发**：同样访问 8000 端口；改完前端重新构建并刷新，改完后端重启服务。

FastAPI 在同一端口提供静态页面、`/api` 接口、动态图像瓦片、验证叠加图与 CSV 下载。

## 1. 运行模式与结构

- **共享单机模式**：面向实验室或课题组内访问，不设账号、权限隔离或协同编辑锁；人工标注保存在项目级数据中，视野与图层状态在浏览器标签页会话内延续。
- **通信加密**：内置服务为 HTTP；需要公网或域名访问时放在 Nginx / Caddy 等反向代理后面配置 HTTPS。
- **分片上传与续传**：按 **16 MiB** 分片上传并校验 SHA-256（浏览器端对未充分压缩的数据启用 gzip）；支持幂等重试、暂停恢复及后台合并，服务重启后已上传分片仍保留。
- **单队列处理**：后端通过 `max_workers=1` 串行处理大图任务，控制多项目并发时的内存峰值。
- **数据目录**：数据库、上传分片、报告与瓦片缓存均写入挂载或指定的数据目录（容器内 `/data`，本地默认 `./workspace-data`）。

## 2. 本地原生运行

以下步骤从项目根目录执行，开发、日常使用与本地验收均使用同一单进程、单端口方式。

### 2.1 环境准备

#### 1. 基础运行时
- **Python**: 3.11 或更高版本，推荐安装 [uv](https://docs.astral.sh/uv/) 作为包管理工具。
- **Bun**: [Bun](https://bun.sh/) 1.4.4，与 CI 和 Docker 构建版本一致，无需单独安装 Node.js。

#### 2. 系统科学计算与 OCR 依赖（可选但推荐）
- **macOS (Homebrew)**：
  ```bash
  brew install libvips tesseract
  ```
- **Ubuntu / Debian**：
  ```bash
  sudo apt-get update && sudo apt-get install -y \
    libgl1 libglib2.0-0 libgomp1 libvips42 tesseract-ocr tesseract-ocr-eng
  ```

### 2.2 安装依赖

```bash
uv sync --locked --extra tiles --extra dev
bun install --cwd frontend --frozen-lockfile
```

> [!NOTE]
> `uv` 创建的 `.venv` 记录了绝对路径；移动或重命名项目目录后，删除 `.venv` 并重新运行 `uv sync`（前端同理重新 `bun install`）。

### 2.3 启动一体化服务

```bash
bun run --cwd frontend build
uv run spatialbridge serve --data-dir ./workspace-data --frontend-dir frontend/dist --port 8000
```

访问 `http://127.0.0.1:8000`（局域网访问可加 `--host 0.0.0.0`），`serve --help` 可查看全部参数。

### 2.4 开发时更新代码

修改前端后，在项目根目录重新构建并刷新 `http://127.0.0.1:8000`（无需重启 Python 服务）：

```bash
bun run --cwd frontend build
```

修改后端 Python 代码后，按 `Ctrl+C` 重启服务：

```bash
uv run spatialbridge serve --data-dir ./workspace-data --frontend-dir frontend/dist --port 8000
```

容器部署更新流程见[服务升级与版本回退](#61-服务升级与版本回退)。

### 2.5 离线批处理 CLI

直接在命令行对包含显微图和 SBD 的目录运行配准并导出报告：

```bash
uv run spatialbridge register --source-dir ./参考数据 --output-dir ./workspace-data/manual-check
```

## 3. 容器部署指南

[Dockerfile.api](../Dockerfile.api) 将前后端及 libvips、OpenCV、Tesseract 一体化打包，Compose 项目名和容器名均为 `spatialbridge`。[CI 工作流](../.github/workflows/ci.yml) 在 `main` 更新并通过测试后自动发布 Linux amd64/arm64 镜像到 GHCR（支持匿名拉取，PR 仅构建 amd64 验证）。

| 名称 | 用途 |
| --- | --- |
| `ghcr.io/smartisannaive/spatialbridge:latest` | 最近一次成功发布的默认版本 |
| `ghcr.io/smartisannaive/spatialbridge:sha-<完整提交 SHA>` | 对应提交的固定版本，用于锁版本和回退 |
| `spatialbridge:local` | 本机源码构建镜像名 |
| `spatialbridge` | Compose 项目名、服务名及容器名 |

GitHub Actions 发布新镜像后，服务器侧通过拉取并重建容器完成更新，见[服务升级与版本回退](#61-服务升级与版本回退)。

### 3.1 方案一：Linux 服务器生产部署（Docker Compose）

宿主机需要 [Docker Engine](https://docs.docker.com/engine/install/)、[Docker Compose V2](https://docs.docker.com/compose/install/) 和 Git；使用 `docker compose` 命令。可以先执行 `docker --version` 和 `docker compose version` 检查安装。以下首次部署步骤从服务器终端执行，后续 Compose 命令均在含 `compose.yaml` 和 `.env` 的部署目录中运行。

#### 1. 准备配置与目录
```bash
git clone https://github.com/SmartisanNaive/SpatialBridge.git
cd SpatialBridge

# 仅首次部署时复制模板；更新时保留已配置的 .env
cp .env.example .env

# 创建数据持久化目录，并将属主设为镜像内的运行用户 (UID 10001:10001)
sudo install -d -o 10001 -g 10001 -m 0770 /srv/spatialbridge/data
```

#### 2. 检查 `.env` 配置
编辑 `.env` 文件，确认或修改以下关键配置：
```bash
# GitHub Actions 发布的镜像；也可改为已发布的 sha-<完整提交 SHA> 标签以固定版本
SPATIALBRIDGE_IMAGE=ghcr.io/smartisannaive/spatialbridge:latest

# 发布绑定的宿主机网卡（0.0.0.0 表示所有网卡，127.0.0.1 表示仅允许本机或反向代理访问）
SPATIALBRIDGE_BIND_ADDRESS=0.0.0.0

# 宿主机对外映射的端口
SPATIALBRIDGE_PORT=8000

# 数据持久化目录（与上面创建的目录一致）
SPATIALBRIDGE_DATA_DIR=/srv/spatialbridge/data
```

下表对应仓库的 `.env.example`；修改宿主机数据目录后，应创建该目录并赋予 UID/GID `10001:10001` 读写权限。

| 配置项 | 默认值 | 含义 |
| --- | --- | --- |
| `SPATIALBRIDGE_IMAGE` | `ghcr.io/smartisannaive/spatialbridge:latest` | 拉取的发布镜像，也可固定到已发布的 SHA 标签 |
| `SPATIALBRIDGE_BIND_ADDRESS` | `0.0.0.0` | 发布到宿主机所有网络接口；仅本机或同机反向代理使用时设为 `127.0.0.1` |
| `SPATIALBRIDGE_PORT` | `8000` | 宿主机访问端口，容器内仍监听 8000 |
| `SPATIALBRIDGE_DATA_DIR` | `/srv/spatialbridge/data` | 宿主机持久化目录，挂载至容器 `/data` |

#### 3. 启动容器与验收
```bash
# 检查配置，再拉取 Actions 发布的完整应用镜像并后台启动
sudo docker compose config --quiet
sudo docker compose pull
sudo docker compose up -d --no-build

# 查看运行状态、近期日志和健康接口
sudo docker compose ps
sudo docker compose logs --tail=100 spatialbridge
curl -fsS http://127.0.0.1:8000/api/health
```

健康接口应返回 `{"status":"ok"}`。Compose 配置会周期性检查此接口，启动后稍等再查看 `ps` 中的健康状态。浏览器访问 `http://<服务器IP>:8000`，检查首页和项目列表是否正常；自定义端口或监听地址时，相应替换以上访问地址。

前端、API、瓦片和 CSV 下载共用此端口。`/data` 保存数据库、完整上传文件、项目报告和缓存；停止或重建容器不会删除绑定挂载的宿主机数据。外部关联的 SBD 不包含在镜像或此目录内，需另外挂载，见[备份策略](#62-备份策略)。

#### 4. 日常操作与故障排查

```bash
sudo docker compose logs --tail=100 -f spatialbridge  # 持续查看日志；Ctrl+C 仅退出日志跟踪
sudo docker compose stop                           # 停止服务，保留容器和数据
sudo docker compose start                          # 启动已存在的容器
sudo docker compose down                           # 移除服务容器和网络，保留宿主机数据目录
```

| 现象 | 排查点 |
| --- | --- |
| 拉取报 `manifest unknown` | 确认对应提交的 `Container image` 已发布，且 SHA 为完整 40 位哈希 |
| GHCR 拉取超时或失败 | 检查服务器到 `ghcr.io` 的网络及 Docker 代理配置 |
| `/data` 写入报 `Permission denied` | 确认绑定目录允许 UID/GID `10001:10001` 读写 |
| 端口被占用 | 修改 `.env` 的 `SPATIALBRIDGE_PORT` 后重新执行 `up -d --no-build` |
| 远端无法访问 | 检查 `SPATIALBRIDGE_BIND_ADDRESS`、宿主机防火墙及安全组（`127.0.0.1` 仅本机可访问） |
| 容器退出或不健康 | 查看 `ps`、日志、磁盘空间与可用内存 |

#### 5. 可选：从源码构建

将 `.env` 中的 `SPATIALBRIDGE_IMAGE` 改为 `spatialbridge:local` 后执行：

```bash
sudo docker compose up -d --build --pull never
```

切回发布镜像时恢复 `.env` 中的 GHCR 地址，再执行 `docker compose pull` 与 `docker compose up -d --no-build`。

### 3.2 方案二：macOS 容器化运行（Apple Container）

在支持的 macOS 26+ 系统上安装并启动 Apple `container` 运行时后，可直接拉取发布的 ARM64 镜像。这里映射到 `18000` 端口，避免与本机 8000 服务冲突：

```bash
# 1. 拉取发布镜像
container image pull ghcr.io/smartisannaive/spatialbridge:latest

# 2. 首次部署：创建持久化命名卷并授权，容量按数据规模调整
container volume create -s 100G spatialbridge-data
container run --rm --user 0:0 --entrypoint /bin/chown \
  -v spatialbridge-data:/data ghcr.io/smartisannaive/spatialbridge:latest 10001:10001 /data

# 3. 启动长期容器服务
container run -d --name spatialbridge --cpus 4 --memory 6G \
  -p 127.0.0.1:18000:8000 -v spatialbridge-data:/data ghcr.io/smartisannaive/spatialbridge:latest

# 4. 验证服务健康状态
curl -fsS http://127.0.0.1:18000/api/health
```

需要从源码构建时，在仓库根目录运行 `container build -f Dockerfile.api -t spatialbridge:local --cpus 4 --memory 4G .`，再将上述运行命令中的镜像名改为 `spatialbridge:local`。命名卷独立保存数据；更新发布镜像后，需要停止并移除旧服务容器，再使用同一卷重新创建服务，单独 `container start` 不会切换到新镜像。

访问入口：`http://127.0.0.1:18000`。
容器启停与维护命令：
```bash
container logs spatialbridge                 # 查看日志
container stop --time 60 spatialbridge       # 优雅停止（等待当前瓦片或文件保存）
container start spatialbridge                # 启动已有容器
container delete spatialbridge               # 删除容器（不会删除 spatialbridge-data 命名卷）
```

## 4. 性能与容量参考

基于真实显微图（单图 $73953 \times 8538 \approx 6.3$ 亿像素）与约 5.4 GiB 完整 SBD（5,809,336,884 字节）测算：

| 资源 | 测试/小图 | 标准大图 | 多项目高并发 | 说明 |
| :--- | :--- | :--- | :--- | :--- |
| **CPU** | 2 vCPU | 4–8 vCPU | 8–16 vCPU | 金字塔切片使用多线程编码（`TILE_WRITERS=8`） |
| **内存 (RAM)** | 4 GiB | 6–8 GiB | 16 GiB | 全幅双图解码与下采样峰值约 2.8–3.5 GB；容器建议 `--memory 6G` 以上 |
| **磁盘** | SATA SSD | NVMe SSD（100–200 GB 起） | NVMe SSD（500 GB+） | 需容纳完整 SBD、原始图像、数万个瓦片文件与渲染缓存，合并时分片与成品并存 |
| **网络上行** | 10 Mbps | 50–100 Mbps | 1 Gbps | 影响大图上传与十万级点位拉取流畅度 |

光谱读取按需解压块数据；多目标提取单次上限为 1–32 个目标、合计 4,096 个分箱。

## 5. Nginx 反向代理与 SSL/TLS 终止

在公网或机构内网生产环境中，推荐使用 Nginx 作为前端反向代理并配置 HTTPS：

```nginx
server {
    listen 80;
    server_name spatialbridge.example.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl http2;
    server_name spatialbridge.example.com;

    ssl_certificate     /etc/ssl/certs/spatialbridge.crt;
    ssl_certificate_key /etc/ssl/private/spatialbridge.key;
    ssl_protocols       TLSv1.2 TLSv1.3;
    ssl_ciphers         HIGH:!aNULL:!MD5;

    # 分片上传支持：允许单片 16 MiB 传输（设置略高于 16M 以容纳协议头）
    client_max_body_size 24M;

    # 超大瓦片生成与密集查询的长连接超时
    proxy_read_timeout 300s;
    proxy_send_timeout 300s;

    location / {
        proxy_pass http://127.0.0.1:8000;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # 启用 HTTP/1.1 支持
        proxy_http_version 1.1;
        proxy_set_header Connection "";
    }
}
```

## 6. 升级、回退与备份

### 6.1 服务升级与版本回退

升级前先按[备份策略](#62-备份策略)备份数据目录和 `.env`，可先查看当前运行的镜像源码版本：

```bash
sudo docker inspect --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}' spatialbridge
```

确认新版本镜像已在 GitHub Actions 发布后，在部署目录执行：

```bash
git pull --ff-only origin main
sudo docker compose config --quiet
sudo docker compose pull
sudo docker compose up -d --no-build
sudo docker compose ps
sudo docker compose logs --tail=100 spatialbridge
curl -fsS http://127.0.0.1:8000/api/health
```

`up -d --no-build` 才会用新镜像重建容器（`restart` / `start` 不会切换镜像），数据目录会保留。

回退或固定版本时，将 `.env` 中的 `SPATIALBRIDGE_IMAGE` 改为已发布的完整 40 位提交标签：

```dotenv
SPATIALBRIDGE_IMAGE=ghcr.io/smartisannaive/spatialbridge:sha-<40位提交SHA>
```

再执行 `sudo docker compose pull && sudo docker compose up -d --no-build`（若跨版本有数据结构变更，结合更新前备份恢复数据）。本地源码构建用户保持 `spatialbridge:local`，更新代码后按[源码构建](#5-可选从源码构建)重新编译。

### 6.2 备份策略

为保证 SQLite 与文件状态一致，备份前先停掉容器，并一并保留 `.env` 与 `compose.yaml`。如果使用了目录导入或 `spectra-source.json` 外部 SBD，需额外备份对应源文件（容器内通过只读挂载访问，例如在 `volumes` 中添加 `- /srv/scils:/sources/scils:ro`，在光谱面板填写 `/sources/scils/file.sbd`）。

```bash
sudo docker compose stop
BACKUP_FILE="/srv/backups/spatialbridge-$(date +%Y%m%d-%H%M%S).tar.gz"
sudo tar --numeric-owner -czf "$BACKUP_FILE" -C /srv/spatialbridge data
sudo docker compose start
```

`--numeric-owner` 用于保留 `10001` 用户属主。

### 6.3 恢复数据

在新环境准备好 Docker、仓库配置和备份的 `.env` 后：

```bash
sudo docker compose down
sudo tar --numeric-owner -xzf /path/to/spatialbridge-backup.tar.gz -C /srv/spatialbridge
sudo chown -R 10001:10001 /srv/spatialbridge/data
sudo chmod -R 770 /srv/spatialbridge/data
sudo docker compose pull
sudo docker compose up -d --no-build
curl -fsS http://127.0.0.1:8000/api/health
```

### 6.4 数据目录内部结构说明
数据目录（如 `/srv/spatialbridge/data`）的布局如下：
```text
data/
├── spatialbridge.sqlite        # SQLite 元数据库（项目、上传、人工标注等）
├── uploads/                    # 上传分片临时目录及装配后的原始文件
│   └── <upload_id>/
│       ├── chunks/             # 未合并时的 16 MiB 临时分片
│       └── files/              # 合并完成后的原始图像与完整 .sbd
└── projects/                   # 项目计算产物与图像缓存
    └── <project_id>/
        ├── report.json         # 综合配准与晶格报告
        ├── sbd-spots.npz       # SBD 坐标与 normalization 数组缓存
        ├── spectra-source.json # 可选：外部完整 SBD 关联路径
        ├── pyramids/           # 多分辨率瓦片金字塔（pre 与 after）
        ├── rendered-tiles-v3/  # 动态渲染的卷帘对比/透视切片缓存
        └── validation/         # 叠加校验图与晶格诊断图
```
目录内使用 `data://` 和 `project://` 相对引用，可整包迁移；外部关联路径需同步保留或重新关联。

## 7. 容器验证记录与验收清单

### GitHub Actions 与 GHCR 发布验证

首次发布对应提交 `ee27ef1da28196f0c70c0474b0ff0a1b4fc7aa5e`（[流水线记录](https://github.com/SmartisanNaive/SpatialBridge/actions/runs/44766639658)）：

- 前后端测试及 `Container image` 任务通过，镜像包含 Linux amd64 / arm64 且支持匿名拉取。
- `latest` 与 `sha-ee27ef1da28196f0c70c0474b0ff0a1b4fc7aa5e` 指向同一清单；ARM64 镜像内已验证前端资源存在，且 `cv2`、`h5py`、NumPy 与 SBD 读取器可正常导入。

### 本地容器验证记录（已通过）

- **2026-11-14 (macOS Apple Container 1.6.1)**：
  - TypeScript 编译、Vite 打包及当时的前后端单元测试通过；
  - 真实双 PNG（$73953 \times 8538$，合计 482 MB）分片上传、gzip 传输、SHA-256 篡改拒绝与重复片幂等通过；
  - 上传首片后重建容器，断点续传恢复成功；
  - 瓦片金字塔、卷帘交互与 CSV 导出通过。
- **2026-11-17 (macOS Apple Container 1.6.1 6 阶段集成测试)**：
  - 容器环境检查（UID 10001、Python 3.12.16、Tesseract 5.3.0、`pyvips` / `cv2` / `h5py` 导入）；
  - 静态路由与 SPA 兜底（`/workbench` 返回 index.html，未知 `/api` 返回 404）；
  - 端到端双图配准（8 点方孔单应拟合 RMSE $< 10^{-12}\text{ px}$）；
  - 重建容器后持久化数据库与瓦片保持可用；
  - 合成 SBD 精简包解析出 3 个 spot 及 TIC 归一化字段（完整真实 SBD 光谱解码测试见 [SBD 验证](sbd-spectra-reader.md#验证)）。

### 生产服务器部署验收清单

部署到目标 Linux 服务器时逐项核对：

- [ ] **网络连通性**：首页、API、瓦片加载与 CSV 导出访问正常。
- [ ] **反向代理配置**：Nginx 设置 `client_max_body_size 24M`，16 MiB 分片上传无 `413` 错误。
- [ ] **大数据集上传**：上传真实 GB 级 SBD 与显微大图，验证中文文件名、断点续传、哈希校验及光谱读取。
- [ ] **光谱与数值**：验证自动关联项目 SBD、点击网格读取单点光谱、分页/排序/CSV、平均谱与多窗口提取。
- [ ] **外部源关联**：只读挂载外部 SBD 后验证容器内读取与重启后保留。
- [ ] **串行队列**：连续提交两个项目，确认按队列顺序处理且内存稳定。
- [ ] **中断恢复**：上传中途重启容器后可继续续传；切片处理中途重启后任务标记为 `failed` 并可重试。
- [ ] **备份恢复**：用 `tar --numeric-owner` 完成一次备份与恢复验证。
