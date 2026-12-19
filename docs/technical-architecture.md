# SpatialBridge 技术架构

[← 返回文档索引](README.md) | [返回项目首页](../README.md)

SpatialBridge 的空间配准与质谱读取共用项目和 SBD 点位编号。配准负责建立显微图与采样网格的对应关系；质谱读取保留文件数值语义，按需返回平均谱、单点谱或质量窗口信号。

## 1. 总体架构与数据流

浏览器使用 React、OpenSeadragon 和 Canvas；FastAPI 同时提供生产前端、API、瓦片、处理预览与 CSV。常规运行只有一个应用进程：

```bash
bun run --cwd frontend build
uv run spatialbridge serve --data-dir ./workspace-data --frontend-dir frontend/dist --port 8000
```

本地开发同样使用 8000 入口。修改前端后重新构建并刷新浏览器，修改后端后重启服务，见[开发时更新代码](deployment.md#24-开发时更新代码)。

```mermaid
flowchart TD
    FILES["显微图（PNG / TIFF）、完整 SBD 与可选热图"] --> UPLOAD["16 MiB 分片、SHA-256 与续传"]
    UPLOAD --> STORE["数据目录：完整来源文件与 SQLite"]
    STORE --> QUEUE["串行图像处理队列"]
    QUEUE --> REG["标志物配准、坐标链与晶格拟合"]
    QUEUE --> TILES["多尺度瓦片与诊断预览"]
    REG --> REPORT["report.json 与 sbd-spots.npz"]
    STORE --> READER["spectra.py：只读、按需解码"]
    REPORT --> API["FastAPI 同源服务"]
    TILES --> API
    READER --> API
    API --> UI["工作台、点位详情、光谱数值与 CSV"]
```

`app.py` 负责接口和任务编排；`registration.py`、`integration.py`、`lattice.py`、`ome_tiff.py`、`heatmap.py`、`tiles.py` 与 `spectra.py` 承担计算与读取。SQLite 保存项目、上传及人工标注等状态；项目目录保存报告、图像缓存和可选 `spectra-source.json`。

## 2. 显微图与空间配准

### 标志物单应变换

`registration.py` 的标志物检测使用多阈值、正反极性轮廓树，结合圆形度、内孔四边形和面积比例筛选标志物。两个标志物各提供四个方孔角点，合计八点。

配准枚举角点循环相位、绕向与标志物配对，调用 `cv2.findHomography` 求解：

$$p' \sim H p, \quad H \in \mathbb{R}^{3\times3}.$$

候选需通过有限性与局部方向检查，评分综合角点中位数、p95 与标志物中心误差（常规输入优先保持左右配对）。报告同时输出中心 RMSE 与角点误差，中心残差仅反映标志物角点拟合误差，单应变换也不描述组织内部的非刚性形变。

![八点方孔单应配准](images/homography-registration.png)

### 坐标链与 raster

空间链可表示为：

$$\text{SBD World} \rightarrow \text{板图像素} \rightarrow \text{热图像素} \rightarrow \text{采集后像素} \rightarrow \text{采集前像素}.$$

板图通常从 SBD 读取。板图与热图纹理匹配后，以 `OriginalCoordinates` 做独立一致性检查；raster 的 `PixelToWorld`、可逆性、回算误差及显微图覆盖范围写入报告。矩阵显式约定 `xy` / `yx`，避免以数组行列顺序隐式决定方向。

参考样本 raster 0 的一致性 p95 小于 1 px；其他 raster 或校准域外的点可在报告中核对覆盖范围，纹理匹配仅反映几何相似性。

![多模态坐标链](images/coordinate-chain.png)

### 灼烧坑与光学晶格

`lattice.py` 借鉴 SpaceM 从清晰区域恢复规则晶格的思路：

1. 从高对比区域的带通响应检测候选节点。
2. 用 FLANN 近轴邻接和图遍历恢复整数网格，容忍缺失节点并记录回路冲突。
3. 与 SBD 非对称稀疏轮廓互相关，确定原点、方向与镜像。
4. 对仿射、二阶和三阶归一化多项式做空间分块留出验证。

候选需通过与晶格间距相关的中位数、p95、分区误差和模型折叠/边界检查。从合格低阶模型开始，升阶要求 p95 至少改善 15%，且分区 p95 恶化不超过 10%。当前参考数据选用二阶模型，具体阶数由每次留出集评估决定。

`coordinate_model` 是权威位置模型；旧矩阵只保留仿射近似。网格四角由同一模型求值，局部响应峰用于确认和诊断，不逐点移动或重编号。

![灼烧坑与晶格拟合](images/lattice-workflow.png)

## 3. 大图处理与浏览

图像密集任务经 `ThreadPoolExecutor(max_workers=1)` 串行执行，避免多个超大图项目同时解码造成内存峰值叠加。金字塔构建尽可能保留灰度通道，避免全幅提前膨胀为 RGBA；可选 pyvips 加速大图处理。

`tiles.py` 生成 256×256 多尺度瓦片。请求配准图层时，后端反向映射目标瓦片，仅读取相交源瓦片并局部 `warpPerspective`，随后落盘缓存。浏览器按可见范围与屏幕密度筛选网格，Canvas 批量绘制足迹。

工作台支持采集前、采集后与卷帘视图，在当前标签页会话内延续视野和观察设置。人工标注单独持久化；点位详情以 spot ID 连接几何与光谱，排序或抽样时保持编号不变。

## 4. 上传与来源文件

### 完整 SBD

`ProjectHome.tsx` 直接上传完整 SBD 原始文件，经分片校验、合并与续传保存。配准只读取坐标与板图，无需将全部光谱读入内存；服务端需保留完整文件及合并临时空间。

`h5wasm`、`.sbdx` 提取和后端还原代码保留用于兼容历史精简包，读取光谱则需关联完整 SBD。

### TIFF 转换与像素标定

`calibration.py` 优先读取 OME 的 `PhysicalSizeX/Y`，其次检查 Nikon NIS-Elements 的已标定状态和两处一致的 `dCalibration` 数值，再考虑标准 TIFF 的 X/Y 分辨率。`ResolutionUnit` 缺省时按 TIFF 默认英寸处理并标记 `tiff_default_inch`，明确为无单位时不推算物理尺寸。普通打印 DPI 也可能来自导出软件，使用前应核对设备设置。

普通转换和大图流式转换都在 PNG 的 `pHYs` 中记录可表示的整数像素数（每米），在 `SpatialBridge.Calibration` iTXt 中保存 `pixel_size_x_um`、`pixel_size_y_um` 和 `source`。同尺寸灰度转换沿用标定。项目报告的显微图 `sources[].spatial_calibration` 和采集规划 `spatial_calibration.pre/board` 可读取标定。旧文件缺失标定时仍可导入。缩放或旋转图像时需相应更新像素尺寸，无法从无标定的旧 PNG 单独还原原始尺度。

### PNG 无损优化

Worker 用浏览器原生 Deflate API 流式重压 IDAT，保持扫描行、尺寸、位深及非 IDAT 块一致；已充分压缩或收益不足的 PNG 直接复用原文件。详细机制见[配准方法与输出](algorithm.md#浏览器本地无损优化-png)。

### 路径与迁移

数据目录内来源及缓存采用 `data://` / `project://` 相对引用；目录导入和本地 SBD 关联记录外部绝对路径而不复制文件，跨机器或容器部署时需保持路径可访问（或重新关联）。

## 5. 独立 SBD 光谱读取

`backend/spatialbridge/spectra.py` 基于 h5py、NumPy、zlib 和 struct 独立实现 SCiLS Peaks 质心格式读取（不依赖 imzy 或 Bruker SDK）。每次请求持有独立只读 HDF5 句柄，读取全局轴、偏移表及所选压缩块。

| 数据表示 | 返回内容 | 语义 |
| --- | --- | --- |
| 保存的平均光谱 | 全局轴与 `MeanSpectra` 强度 | 直接读取，保留区域/归一化标识 |
| spectrum-major | 精确单点质心 m/z 与配对强度 | 还原定点质量编码，点 ID 从 0 开始 |
| image-major | 多目标的逐点信号 | 按全局分箱中心的闭区间筛选，sum/max 聚合 |

单点 m/z 参数位于 zlib 流后的 `<Bdd` 尾部；索引数据由字节平面还原小端 delta 后累加。读取器校验偏移、长度、压缩流、索引范围和数值有效性。

离子提取支持 1–32 个目标，窗口合计最多 4,096 个分箱，可按保存的区域筛选并以 `raw / Values[spot_id]` 归一化（非正因子输出 0）；全局分箱提取与单点精确质心存在量化差异，稀疏缺失项填 0 表示无记录。

`SpectraPanel` 自动使用项目完整 SBD（缺失或更换时显示路径编辑器），可将选定通道作为离子热图叠加到画布；`SpotSpectrum` 在选点后请求对应光谱，快速切点时取消旧请求。目前主要在 SCiLS Lab 12.01（Version 36）Peaks 样本上验证，解码细节与 API 见 [SBD 质谱读取](sbd-spectra-reader.md)。
