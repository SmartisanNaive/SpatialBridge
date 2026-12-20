# 配准方法与输出

[← 返回 README](../README.md)

## 无定位标记的局部笔迹搜索（实验）

两张带物理标定、像素为正方形的 PNG 即可单独运行，不需要 MIS、SBD 或完整显微图。输出目录须为新目录。

```bash
uv run spatialbridge fit-crop --crop crop.png --board scan.png --output-dir workspace-data/trial-01
```

`markerless.py` 按显微图与板图的 μm/px 比例固定尺度。确认两张图的标定来自设备，普通打印 DPI 可能无效。算法对灰度图做局部对比度归一化，按 6° 步长搜索整圈和镜像，保留多个峰，在邻域内细化至 0.25° 步长。适用于两图都有深色笔迹、裁剪区域完整落入板图的情况。工作分辨率下模板短边至少需要 32 px。

`fit.json` 最多保留五个候选。`crop_to_board_px` 为 2 × 3 矩阵，左乘原始裁剪图的列向量 `[x, y, 1]` 得到原始板图像素坐标。原点为左上角像素中心，X 向右、Y 向下。`flip_y` 表示旋转前反转 Y 轴，`angle_deg` 为 OpenCV 逆时针角度。`score` 是归一化互相关，`score_gap` 是前两名之差。重复笔迹和长直线可能产生高分误配，所有结果均标为 `review_required`。对照 `scan.png`、`enhanced.png`、`ink.png` 和 `overlay.png` 检查首选结果。该命令不写入采集计划。

## 坐标链

SpatialBridge 读取 SBD 的逐点坐标和 normalization 值，建立 `SBD world → 板图像素 → 热图像素 → 显微 PNG 像素` 变换。板图不需要上传：SBD 内嵌了 SCiLS 配准用的板图及其坐标矩阵，坐标链直接使用它；目录导入时若存在 `MALDI-板图`，仍优先使用原始板图。

坐标链先用板图与热图的纹理匹配，再用 SBD `OriginalCoordinates` 做独立一致性检查。同时记录 raster 的 `PixelToWorld`、矩阵可逆性、坐标回算误差和各 raster 的显微图覆盖率，并按 IMS MicroLink 的显式 `xy`/`yx` 约定固定矩阵方向。当前参考数据 raster 0 的一致性 p95 小于 1 px，并映射到采集后显微 PNG。未落在有效校准域内的 raster 保持未映射。

### 内嵌板图直接配准

仅上传采集前图、采集后图和 SBD 时，坐标链为 `SBD world → 内嵌板图 → 采集后显微图 → 采集前显微图`，不需要热图。算法用定位标记中心生成区域、旋转和镜像候选，再比较灰度梯度幅值，利用共同的笔迹、组织边界等结构区分候选；梯度幅值支持光学明暗反转，不依赖笔迹颜色或固定区域编号。

结构评分排除定位标记和图像边框，并要求采集区域至少 97% 的点位落入视野、最佳候选明显优于其他候选，以及至少三个空间分区的结构一致。随后在独立空间块上拟合和验证受限的仿射修正。报告在 `metrics.heat_to_after_markers` 中记录选中 raster、相关性、候选差距、分区相关性和镜像方向。缺少可区分结构时保留原有严格角点配准。

结构匹配只建立光学初始坐标关系，灼烧坑晶格仍独立验证绝对行列和几何精度；未通过时状态保持 `warning`。固定右下锚点只用于符合其方向假设的网格，其他旋转或镜像使用通用相位搜索。

## 灼烧坑晶格检测

灼烧坑检测借鉴 [SpaceM](https://github.com/alexandrovteam/SpaceM) 的“清晰区域先拟合规则晶格”思路：

1. 从右下等清晰区域恢复整幅相邻行列。
2. 分别校验网格方向和整数行列偏移：非对称采集轮廓可提供两类证据；独立共同结构配准仅提供方向证据，不用于确定绝对行列。最佳整数偏移与次优偏移必须有足够的匹配节点差距。
3. 比较仿射、二阶和三阶归一化平滑模型，以空间分块留出集选择最低阶合格模型。

当前参考数据选择 `sbd-optical-lattice-v2-degree2`。局部频带/对比响应只负责确认节点，不会逐点移动或重新编号。

`coordinate_model` 是当前权威坐标，旧 `matrices` 字段仅作为兼容近似。公开点位保留 SBD 理论网格坐标，20 × 20 μm 方框四角由同一模型生成，因此相邻方框共享边界。

### 配准候选复核

当长方形或重复采集区域存在对称方向、相邻整数偏移等歧义时，报告保留 `warning`，并在 `registration_review` 中提供最多 12 个候选。每个候选记录稳定 ID、方向、整数偏移、轮廓匹配率及相同四个图像窗口的预览；候选数超过展示上限时明确提示截断。无法从预览判断时可暂不选择，规则网格本身可能没有足以确定绝对行列的特征。

工作台首次遇到未解决的候选版本会弹出选择框，不默认选中第一项；之后也可从配准报告打开。确认时提交 `candidate_id` 和 `revision`，后端核对当前候选并在单任务队列中重算。新点位缓存、验证图和报告在独立目录生成，成功后检查原报告仍为当前版本再保存；失败时保留原结果，过期或重复请求返回 409。

方向、整数偏移与几何拟合分别展示。`registration_review` 中的 `direction_resolved` 与 `integer_offset_resolved` 始终保留算法自动判定的结果；人工选择记录为 `selected_id` 及 `direction_validation.confirmation_source = "user"`，报告文案也会明确标注“已按人工确认候选建立全幅网格”，不将人工确认伪装为算法自动证明。几何留出集、分区误差和折叠检查仍独立执行；几何拟合失败时继续保持警告。

## 热图

上传项目时提供的热图会在首次打开工作台时自动配准并显示。也可在工作台上传其他包含同一板图纹理的 PNG，系统自动识别旋转与镜像后按 SBD 点位映射颜色；图片右下角的 m/z 标签会尝试通过 Tesseract OCR 读取（未安装时跳过）。

需要注意：

- 热图图片颜色是渲染图片的近似采样，不是原始 m/z 离子强度；底色、边框或缺失区域不提供数值。
- 板图纹理匹配仅说明几何一致，热图与项目是否同次采集需结合样本来源核对。

## 完整 SBD 上传与按需读取

网页端直接上传完整 `.sbd`，通过 16 MiB 分片、SHA-256 校验、按需 gzip 与断点续传保留原文件。配准阶段读取坐标、normalization 与板图；光谱阶段由 `spectra.py` 按需读取压缩块，保持较低内存占用。

历史 `.sbdx` 精简包及其还原的 HDF5 仍可兼容加载（仅含坐标、raster、归一化因子和光学图像）。旧项目可关联后端机器上的完整 SBD（验证点数并在旧源可用时比对坐标、raster 和 UUID），关联只记录路径而不复制文件。

完整 SBD 支持读取平均光谱、精确单点质心谱与多目标离子提取（全局分箱闭区间、1–32 个目标、合计最多 4,096 个分箱、ppm/Da、sum/max、区域筛选及 `raw / Values[spot_id]`），结果可导出 CSV，并可将选定通道作为离子热图叠加到画布。完整格式说明见 [SBD 质谱读取](sbd-spectra-reader.md)。

## 浏览器本地无损优化 PNG

采集前、采集后和热图 PNG 在创建上传会话前逐个检查。Worker 使用浏览器原生 `DecompressionStream('deflate')` / `CompressionStream('deflate')` 流式重压连续 IDAT 数据，保持解压后扫描行字节、位深、调色板、透明度和非 IDAT 块（颜色配置、文本等元数据）完全一致，并重算输出 IDAT 的 CRC。

原生压缩 API 无法指定更高的压缩级别，因此根据 zlib 级别提示跳过已充分压缩的输入。仅当体积至少减少 3% 且节省 1 KiB 以上时采用重压结果，否则直接上传原图（累计解压上限 1 GiB，压缩缓存上限 128 MiB；浏览器内过程可随时取消，原文件不变）。

输出采用 1 MiB IDAT 分块并以内容 SHA-256 命名。同一浏览器刷新重选时，若重新生成相同内容哈希可匹配原上传会话跳过已传分片；由于不同浏览器版本的原生 Deflate 输出可能略有差异，内容哈希可确保只复用完全一致的字节流。PNG 分片不再额外 gzip，省去重复压缩和后端解压。

2026-11-14 Chromium 实测：低压缩 PNG 从 1,049,788 字节压至 268,987 字节，刷新续传未新建会话或重传已完成图片，后端 Pillow 解码像素与非 IDAT 块均与原文件一致（8/16 位和 Adam7 扫描行保真另有自动测试覆盖）；两张 73953×8538 高压缩显微 PNG 经约 10–14 ms 检查后直接复用原文件。

## 项目输出文件

处理结果保存在 `<data-dir>/projects/<id>/`：

| 文件 | 内容 |
| --- | --- |
| `report.json` | 两张显微图的来源 SHA-256、前后图像变换、锚点误差、SBD 索引摘要和 `spatial_mapping` |
| `sbd-spots.npz` | 每个 SBD 点的 world/original/pre/after 坐标、normalization 值和灼烧坑检测结果 |
| `validation/after_burn_pits_overlay.jpg` | 全幅候选叠加 |
| `validation/lattice_fixed_regions.jpg` | 五个固定区域放大复核 |
| `validation/lattice_validation.json` | 方向、留出集和分区误差报告 |
| `validation/pre_after_overlay.png` | 前后叠加预览 |
| `validation/registration-<revision>-<candidate>.jpg` | 方向与整数偏移候选的对照预览 |
| `validation/registration-run-<id>/` | 确认候选后独立生成的点位缓存和验证文件，当前路径以报告为准 |

导入项目时会在项目缓存目录生成 256×256 多级图像瓦片金字塔。浏览时按需读取源瓦片并缓存配准后的结果瓦片；安装 `--extra tiles`（pyvips）可加速生成金字塔。

数据目录内文件使用 `data://`、`project://` 相对引用；目录导入与本地关联的完整 SBD 路径记录在 `spectra-source.json`，迁移数据时需同步保留或重新关联外部来源。

## 工作台交互

- 采集前、采集后与前后卷帘视图共享同一视口。
- 画布按 SBD 坐标显示所有映射网格点方框（浅色为理论候选，绿色为图像响应确认节点），两者对齐到同一平铺网格，响应峰偏移仅作诊断参考。方框尺寸来自 SBD `SpotSizes`（20 × 20 μm），逐角点通过 `coordinate_model` 求值，在宽图上也能保持局部贴合。
- 远景按屏幕密度抽样，放大后仅绘制视口内方框，并通过批量 Canvas 路径优化十万级点位绘制性能。
- 放大后点击网格点，右侧展示 SBD spot ID、raster、OriginalCoordinates、world/显微坐标、校准与 normalization 因子，并读取完整质心光谱（支持分页、强度排序与 CSV 导出；缩略视图下首次点击先放大）。
- 在采集后视图点击「新增赋值点」后点选灼烧坑，可自动读取最近 SBD 点的值或手动改写，也支持对网格点内联编辑/重置手动强度；人工点以采集前显微像素坐标保存在项目内。
- 当前标签页按项目记忆视野与图层设置；「光谱数据」面板默认读取项目完整 SBD，仅在来源缺失或点击「更换数据文件」时展开路径编辑。
- 指针移动超过 5 个 CSS 像素后视为拖拽而非选点；画布外释放、窗口失焦或触控多指操作会结束当前手势。已有人工点支持 Enter 或空格键编辑。

## HTTP API

所有接口都在 `/api` 下，由 `backend/spatialbridge/app.py` 定义。常用接口：

| 方法与路径 | 用途 |
| --- | --- |
| `GET /api/health` | 健康检查 |
| `GET /api/projects` | 项目列表 |
| `POST /api/uploads` → `PUT …/chunks/{i}` → `POST …/complete` | 分片上传并创建项目 |
| `POST /api/projects` | 从服务器本地目录导入项目 |
| `DELETE /api/projects/{id}` | 删除项目记录 |
| `GET /api/projects/{id}/spectra` | 完整 SBD 可用状态和光谱目录 |
| `POST /api/projects/{id}/spectra/source` | 校验并关联完整 SBD |
| `GET /api/projects/{id}/spectra/mean?id=…` | 已保存的平均光谱 |
| `GET /api/projects/{id}/spectra/spots/{spot_id}` | 精确单点质心光谱 |
| `POST /api/projects/{id}/spectra/ions` | 全局分箱多目标离子强度；参数见 [SBD 文档](sbd-spectra-reader.md#接口) |
| `GET /api/projects/{id}/report` | 处理报告 |
| `POST /api/projects/{id}/registration-choice` | 提交 `{candidate_id, revision}`，重算并返回更新后的项目；候选版本过期或重算中返回 409 |
| `GET /api/projects/{id}/spots` | 分页/抽样点 |
| `GET /api/projects/{id}/spots/overlay` | 画布所需的全部点、四类坐标及确认状态 |
| `GET /api/projects/{id}/spots/nearest` | 20 μm 足迹命中和最近 SBD 点 |
| `GET /api/projects/{id}/burn-pits.csv` | 导出带校准版本的自动确认结果 |
| `GET /api/projects/{id}/manual-points.csv` | 导出人工赋值点 |
| `GET /api/projects/{id}/layers/{layer}/tiles/{z}/{x}/{y}.png` | 图像瓦片 |
