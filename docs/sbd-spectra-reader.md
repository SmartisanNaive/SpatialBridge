# SBD 质谱读取

[← 返回文档索引](README.md) | [返回项目首页](../README.md)

工作台顶部的「光谱数据」面板支持读取 SCiLS Lab 的 Peaks 质心 SBD：查看数据概要、读取保存的平均光谱、查询任意点位的完整 m/z–强度光谱、批量提取质量窗口内的离子强度并导出 CSV，也可以将选中的提取通道作为离子热图叠加到画布上。

## 使用

1. 新建项目时选择完整 `.sbd`，通过分片续传流程保留原文件。
2. 进入工作台打开「光谱数据」，面板自动使用项目关联或上传的完整 SBD 并收起路径输入；点击「更换数据文件」可切换外部源文件（取消会收起，更换失败保留原文件）。
3. 在已配准区域放大到单点网格并点击采样点，右侧「MALDI 采样点详情」会读取该点位的完整光谱，支持翻页、强度排序和下载全部峰；连续点击不同点位时取消未完成的旧请求。缩略视图下第一次点击会先放大到可选尺度。
4. 旧精简包项目或外部源路径失效时，可填写后端机器上的完整 SBD 绝对路径并关联。关联仅记录路径而不复制文件，会先校验结构并核对原始坐标、raster 和文件 UUID。
5. 单点编号从 **0** 开始；选择平均光谱时同步显示关联区域和归一化类型。
6. 离子提取支持 1–32 个逗号分隔的 m/z、ppm 或 Da 容差以及窗口内 `sum` / `max` 聚合。容差表示中心两侧各自的宽度（例如 `726.5025 ± 5 ppm` 对应约 `[726.49886749, 726.50613251]`）。
7. 可选文件保存的归一化因子和区域。单次提取所有窗口分箱合计上限为 **4,096**（重叠窗口分别计数）；导出 CSV 包含点位编号、原始网格 X/Y、raster 和各通道强度，并可将任一通道应用到画布展示。

页面表格预览部分行（平均谱与按 ID 查询显示前 20 个点，离子提取按最强通道降序显示前 50 个点），完整结果通过 CSV 下载；选点详情中的光谱表支持翻页与排序。

本地单进程运行见[项目首页](../README.md#本地运行)；容器环境关联外部 SBD 需使用容器内路径，见[部署与备份](deployment.md#62-备份策略)。

## 数值含义

- **单点光谱**：读取 spectrum-major 数据，提供精确质心 m/z 和配对强度。
- **空间离子信号**：读取 image-major 数据，按全局质量轴分箱中心的闭区间筛选（未命中时输出 0）。
- **两者差异**：SBD 对单点 m/z 使用定点量化，靠近分箱中点的峰在空间索引中可能落在相邻分箱，窄窗口分析时需注意这一差异。
- **稀疏零值**：未记录强度的条目补 0，仅表示无记录或未命中，不等同于物理信号不存在。
- **归一化**：按 `raw / Values[spot_id]` 计算（非正因子输出 0），未额外乘以 TargetValue 或做 median scaling，尚未与 SCiLS 导出逐点核对一致。
- **字段区分**：点位详情中的 normalization 为缩放因子，PNG 热图 RGB 为图片颜色，选点光谱表为该点原始峰强度；面板中的归一化选项仅作用于离子提取。
- **平均光谱**：直接读取文件保存的 `Intensities` 及 RegionId / NormalizationId。
- **支持范围**：主要在 SCiLS Lab 12.01（Version 36）Peaks 质心样本上验证过，非 Peaks 编码会直接拒绝读取。

## 实现

`backend/spatialbridge/spectra.py` 基于 h5py、NumPy 和标准库 zlib / struct 独立实现（参考 imzy SCiLS reader 揭示的格式结构，运行时不依赖 imzy 或 Bruker SDK）。

读取器以只读方式打开 HDF5，每次请求持有独立句柄，只缓存质量轴和较小的偏移表，按需解压所选数据块，避免将数 GB 文件整体载入内存。

| 用途 | HDF5 路径 |
| --- | --- |
| 全局质量轴 | `SamplePositions/GlobalMassAxis/SamplePositions` |
| 单点压缩 m/z | `SpectraGroup/compressedMz`、`mzOffsets` |
| 单点强度 | `SpectraGroup/intensities`、`intensityOffsets` |
| 空间点位压缩索引 | `SpectraGroup/compressedImageSpots`、`imageSpotOffsets` |
| 空间强度 | `SpectraGroup/imageIntensities`、`imageIntensityOffsets` |
| 平均光谱 | `MeanSpectra/<id>/Intensities` |
| 原始点位坐标 | `Registrations/0/OriginalCoordinates` |
| 区域与归一化 | `Regions/**/SpotList`、`SpectraGroup/Normalizations/<id>/Values` |

偏移表存储每段起点，末段以 payload 总长度收尾。解压数据按字节平面组织，还原小端无符号 delta 后累加。空间索引块在样本中带有 zlib 流外的字节宽度尾部（同时兼容省略该尾部的块）；单点 m/z 的 zlib 流后附带 17 字节 `<Bdd` 参数（宽度、scale、初始质量值），按 `origin + cumsum(delta) / scale` 还原。

读取前会校验偏移单调性、数组形状、解压长度、索引唯一性与范围，以及质量轴和强度的有限性；单次提取上限为 32 个目标、合计 4,096 个分箱。

## 接口

路径前缀：`/api/projects/{project_id}`。

| 方法 | 路径 | 参数 / 返回 |
| --- | --- | --- |
| GET | `/spectra` | 文件概要、能力状态、平均光谱/区域/归一化目录；缺少完整源时 `available: false` |
| POST | `/spectra/source` | `{"path":"/absolute/path/file.sbd"}`；验证后持久化本地源关联 |
| GET | `/spectra/mean?id=<id>` | 完整 `mz` 与 `intensities`，以及区域和归一化标识 |
| GET | `/spectra/spots/{spot_id}` | 完整单点质心 m/z 与配对强度 |
| POST | `/spectra/ions` | 多目标质量窗口；返回点位、原始网格坐标、raster、逐通道强度 |

离子请求示例：

```json
{
  "targets": [
    {"mz": 726.5025, "tolerance": 5, "unit": "ppm"},
    {"mz": 700, "tolerance": 0.01, "unit": "Da"}
  ],
  "aggregation": "sum",
  "normalization": null,
  "region": null
}
```

## 验证

合成文件测试覆盖 1–8 字节索引、质量参数尾部、异常/截断压缩流、末段偏移、空窗口、闭区间、ppm/Da、sum/max、区域筛选、归一化与接口错误处理。

真实样本的自动测试可用以下命令执行：

```bash
SPATIALBRIDGE_TEST_SBD='/absolute/path/OD2-OD0.005-2608252148.sbd' uv run pytest tests/test_spectra.py -q
```

已确认该样本的点位 149125 包含 4,886 个峰，其中第 2763 个峰的精确 m/z 为 **726.5024230225748**，强度 **36,762**。空间全局分箱 **726.5016154578016** 包含 62,434 个非零强度，最大值同为 36,762，点位同为 149125，原始网格坐标为 (1619, 561)。

另抽样首点、末点及中间共 7 个点位的 22,268 个峰与 image-major 数据交叉检查：22,261 个与最近全局分箱精确匹配，其余 7 个与相邻分箱精确匹配，均在量化精度内靠近分箱中点。
