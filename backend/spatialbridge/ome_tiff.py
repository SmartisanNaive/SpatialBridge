"""OME-TIFF / TIFF validation, channel discovery, LUT rendering, and PNG conversion.

Pure-logic module independent of FastAPI. Supports single-channel brightfield
extraction from multi-channel OME-TIFFs, embedded Nikon LUTDataV1_0 tags,
standard TIFF ColorMap palettes, ImageJ LUT/Ranges metadata, and streaming
row/tile conversion so multi-gigapixel TIFFs never expand unnecessarily in RAM.
"""
from __future__ import annotations

from collections.abc import Callable
import os
import re
import struct
import uuid
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any
import zlib

import numpy as np
from PIL import Image
import tifffile

from .calibration import png_options, tiff_calibration

Image.MAX_IMAGE_PIXELS = None

TIFF_EXTENSIONS = {".tif", ".tiff"}
TIFF_MAGIC_HEADERS = (b"II*\x00", b"MM\x00*", b"II+\x00", b"MM\x00+")
BRIGHTFIELD_NAME_RE = re.compile(
    r"(?:^|[^a-z])(bf|bright[\s_-]*field|transmitted|dia|tl|td|phase|ph)(?:[^a-z]|$)|明场",
    re.IGNORECASE,
)
STREAM_PIXEL_THRESHOLD = 16_000_000


class TiffConversionError(ValueError):
    """Raised when a TIFF/OME-TIFF file is invalid or cannot be converted."""


def is_tiff_path(path: Path | str) -> bool:
    return Path(path).suffix.lower() in TIFF_EXTENSIONS


def is_tiff_bytes(data: bytes | bytearray | memoryview) -> bool:
    return len(data) >= 4 and bytes(data[:4]) in TIFF_MAGIC_HEADERS


def png_filename_for_tiff(filename: str) -> str:
    stem = re.sub(r"\.tiff?$", "", filename, flags=re.IGNORECASE)
    return f"{stem}.png"


def _local_tag(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def _parse_ome_channels(ome_xml: str | None) -> list[dict[str, Any]]:
    if not ome_xml:
        return []
    try:
        root = ET.fromstring(ome_xml.strip().rstrip("\x00"))
    except ET.ParseError:
        return []
    channels: list[dict[str, Any]] = []
    for element in root.iter():
        if _local_tag(element.tag) != "Channel":
            continue
        name = element.attrib.get("Name")
        raw_color = element.attrib.get("Color")
        color: int | None = None
        if raw_color is not None:
            try:
                color = int(raw_color)
            except ValueError:
                color = None
        channels.append({
            "index": len(channels),
            "name": name.strip() if name else None,
            "color": color,
            "is_brightfield": bool(name and BRIGHTFIELD_NAME_RE.search(name)),
        })
    return channels


def _is_white_ome_color(color: int | None) -> bool:
    if color is None:
        return False
    # OME uses signed 32-bit RGBA (-1 == 0xFFFFFFFF); Nikon writes 0x00FFFFFF (16777215).
    return color in {-1, 0xFFFFFF, 0xFFFFFFFF}


def _choose_default_channel(channels: list[dict[str, Any]]) -> int:
    for item in channels:
        if item.get("is_brightfield"):
            return int(item["index"])
    for item in channels:
        if _is_white_ome_color(item.get("color")):
            return int(item["index"])
    return 0


def _parse_nikon_plane_names(description: str | None) -> list[dict[str, Any]]:
    if not description or "Plane #" not in description:
        return []
    channels: list[dict[str, Any]] = []
    blocks = re.split(r"Plane\s*#\s*\d+\s*:", description)
    for block in blocks[1:]:
        match = re.search(r"^\s*Name\s*:\s*(.+)$", block, flags=re.MULTILINE)
        name = match.group(1).strip() if match else None
        channels.append({
            "index": len(channels),
            "name": name or None,
            "color": None,
            "is_brightfield": bool(name and BRIGHTFIELD_NAME_RE.search(name)),
        })
    return channels


def _page_tags(page: Any) -> Any | None:
    tags = getattr(page, "tags", None)
    if tags is not None:
        return tags
    keyframe = getattr(page, "keyframe", None)
    return getattr(keyframe, "tags", None) if keyframe is not None else None


def _page_keyframe(page: Any) -> Any:
    return getattr(page, "keyframe", page)


def _page_colormap(page: Any) -> Any | None:
    cmap = getattr(page, "colormap", None)
    if cmap is not None:
        return cmap
    keyframe = getattr(page, "keyframe", None)
    return getattr(keyframe, "colormap", None) if keyframe is not None else None


def _analyze_layout(tif: tifffile.TiffFile, all_pages: list[Any]) -> dict[str, Any]:
    if not tif.series:
        if not all_pages:
            raise TiffConversionError("TIFF 文件不包含任何图像页")
        first = _page_keyframe(all_pages[0])
        axes = str(first.axes)
        shape = tuple(int(dim) for dim in first.shape)
        if "Y" not in axes or "X" not in axes:
            raise TiffConversionError(f"不支持的 TIFF 维度格式：{axes}")
        width = shape[axes.index("X")]
        height = shape[axes.index("Y")]
        is_rgb = "S" in axes and shape[axes.index("S")] >= 3 and int(first.photometric) == 2
        if len(all_pages) > 1 and all(
            _page_keyframe(pg).imagewidth == width and _page_keyframe(pg).imagelength == height
            for pg in all_pages
        ):
            return {
                "mode": "multi_series",
                "series_list": all_pages,
                "axes": axes,
                "width": width,
                "height": height,
                "dtype": np.dtype(first.dtype),
                "channel_axis": None,
                "channel_count": len(all_pages),
                "is_rgb_samples": is_rgb,
            }
        return {
            "mode": "single_level",
            "level": first,
            "axes": axes,
            "shape": shape,
            "width": width,
            "height": height,
            "dtype": np.dtype(first.dtype),
            "channel_axis": None,
            "channel_count": 1,
            "is_rgb_samples": is_rgb,
        }

    primary = tif.series[0]
    level = primary.levels[0] if getattr(primary, "levels", None) else primary
    axes = str(level.axes)
    shape = tuple(int(dim) for dim in level.shape)
    dtype = np.dtype(level.dtype)
    if "Y" not in axes or "X" not in axes:
        raise TiffConversionError(f"不支持的 TIFF 维度格式：{axes}")
    width = shape[axes.index("X")]
    height = shape[axes.index("Y")]
    keyframe0 = _page_keyframe(level.keyframe if hasattr(level, "keyframe") else all_pages[0])
    photometric = int(getattr(keyframe0, "photometric", 1))

    if "C" in axes:
        channel_axis: str | None = "C"
        channel_count = shape[axes.index("C")]
        is_rgb = "S" in axes and shape[axes.index("S")] >= 3
        return {
            "mode": "single_level",
            "level": level,
            "axes": axes,
            "shape": shape,
            "width": width,
            "height": height,
            "dtype": dtype,
            "channel_axis": channel_axis,
            "channel_count": channel_count,
            "is_rgb_samples": is_rgb,
        }
    for alt_axis in ("I", "Q"):
        if alt_axis in axes and shape[axes.index(alt_axis)] > 1:
            is_rgb = "S" in axes and shape[axes.index("S")] >= 3
            return {
                "mode": "single_level",
                "level": level,
                "axes": axes,
                "shape": shape,
                "width": width,
                "height": height,
                "dtype": dtype,
                "channel_axis": alt_axis,
                "channel_count": shape[axes.index(alt_axis)],
                "is_rgb_samples": is_rgb,
            }
    if "S" in axes and shape[axes.index("S")] >= 2 and photometric != 2:
        # Planar multi-channel TIFF stored with MINISBLACK SamplesPerPixel > 1
        return {
            "mode": "single_level",
            "level": level,
            "axes": axes,
            "shape": shape,
            "width": width,
            "height": height,
            "dtype": dtype,
            "channel_axis": "S",
            "channel_count": shape[axes.index("S")],
            "is_rgb_samples": False,
        }

    # Multi-page non-OME TIFFs often split uniform 2D pages into separate series.
    if len(tif.series) > 1:
        matching: list[Any] = []
        for s in tif.series:
            lvl = s.levels[0] if getattr(s, "levels", None) else s
            if "Y" in lvl.axes and "X" in lvl.axes:
                sw = int(lvl.shape[lvl.axes.index("X")])
                sh = int(lvl.shape[lvl.axes.index("Y")])
                if (sw, sh) == (width, height):
                    matching.append(lvl)
        if len(matching) > 1:
            is_rgb = "S" in axes and shape[axes.index("S")] >= 3 and photometric == 2
            return {
                "mode": "multi_series",
                "series_list": matching,
                "axes": axes,
                "width": width,
                "height": height,
                "dtype": dtype,
                "channel_axis": None,
                "channel_count": len(matching),
                "is_rgb_samples": is_rgb,
            }

    is_rgb = "S" in axes and shape[axes.index("S")] >= 3
    return {
        "mode": "single_level",
        "level": level,
        "axes": axes,
        "shape": shape,
        "width": width,
        "height": height,
        "dtype": dtype,
        "channel_axis": None,
        "channel_count": 1,
        "is_rgb_samples": is_rgb,
    }


def _channel_metadata(tif: tifffile.TiffFile, all_pages: list[Any], channel_count: int) -> list[dict[str, Any]]:
    ome_channels = _parse_ome_channels(tif.ome_metadata)
    if not ome_channels and all_pages:
        tags0 = _page_tags(all_pages[0])
        desc_tag = tags0.get(270) if tags0 is not None else None
        if desc_tag is not None and isinstance(desc_tag.value, str):
            ome_channels = _parse_nikon_plane_names(desc_tag.value)
    channels: list[dict[str, Any]] = []
    for idx in range(channel_count):
        if idx < len(ome_channels):
            entry = dict(ome_channels[idx])
            entry["index"] = idx
            channels.append(entry)
        else:
            channels.append({
                "index": idx,
                "name": None,
                "color": None,
                "is_brightfield": False,
            })
    return channels


def inspect_tiff(path: Path) -> dict[str, Any]:
    """Inspect TIFF/OME-TIFF dimensions, dtype, and channel metadata without decoding pixels."""
    try:
        with tifffile.TiffFile(path) as tif:
            tif.pages.useframes = False
            all_pages = list(tif.pages)
            layout = _analyze_layout(tif, all_pages)
            width = int(layout["width"])
            height = int(layout["height"])
            if width <= 0 or height <= 0:
                raise TiffConversionError("TIFF 图像尺寸无效")
            channel_count = int(layout["channel_count"])
            channels = _channel_metadata(tif, all_pages, channel_count)
            return {
                "width": width,
                "height": height,
                "axes": layout["axes"],
                "dtype": str(layout["dtype"]),
                "spatial_calibration": tiff_calibration(tif),
                "is_ome": bool(tif.is_ome),
                "is_bigtiff": bool(tif.is_bigtiff),
                "channel_count": channel_count,
                "default_channel": _choose_default_channel(channels),
                "channels": channels,
            }
    except TiffConversionError:
        raise
    except Exception as error:
        raise TiffConversionError(f"无法解析 TIFF 文件：{error}") from error


def validate_tiff(path: Path) -> dict[str, Any]:
    """Validate TIFF readability and spatial geometry without loading full-resolution pixels."""
    return inspect_tiff(path)


def _parse_nikon_lut(pages: list[Any], channel: int, dtype_max: int) -> dict[str, Any] | None:
    """Extract Nikon NIS-Elements LUTDataV1_0 from tag 65332 when present."""
    for page in pages:
        tags = _page_tags(page)
        if tags is None:
            continue
        tag = tags.get(65332)
        if tag is None or not isinstance(tag.value, (bytes, bytearray)):
            continue
        data = bytes(tag.value)
        if len(data) < 4:
            continue
        try:
            entry_count = struct.unpack_from("<I", data, 0)[0]
            pos = 4
            for _ in range(entry_count):
                if pos + 4 > len(data):
                    break
                name_len = struct.unpack_from("<I", data, pos)[0]
                pos += 4
                name_bytes = name_len * 2
                if pos + name_bytes + 8 > len(data):
                    break
                name = data[pos:pos + name_bytes].decode("utf-16le", errors="ignore")
                pos += name_bytes
                size, offset = struct.unpack_from("<II", data, pos)
                pos += 8
                if name != "LUTDataV1_0" or offset + size > len(data):
                    continue
                xml_text = data[offset:offset + size].decode("utf-16le", errors="ignore").rstrip("\x00")
                xml = ET.fromstring(xml_text)

                def _read_param(node: ET.Element | None) -> dict[str, Any] | None:
                    if node is None:
                        return None
                    values = {child.tag: child.attrib.get("value") for child in node}
                    if "uiMinSrc" not in values or "uiMaxSrc" not in values:
                        return None
                    low = int(values["uiMinSrc"])
                    high = int(values["uiMaxSrc"])
                    gamma = float(values.get("dGammaSrc") or 1.0)
                    if high <= low:
                        return None
                    return {"min": low, "max": high, "gamma": gamma}

                global_lut = _read_param(xml.find(".//m_sLutParam"))
                count_el = xml.find(".//uiLutComponentCount")
                comp_count = int(count_el.attrib["value"]) if count_el is not None else 0
                comp_container = xml.find(".//sCompLutParam")
                components = list(comp_container)[:comp_count] if comp_container is not None else []
                comp_lut = _read_param(components[channel]) if channel < len(components) else None

                def _is_customized(lut: dict[str, Any] | None) -> bool:
                    if lut is None:
                        return False
                    return lut["min"] > 0 or lut["max"] < dtype_max or abs(lut["gamma"] - 1.0) > 1e-6

                # Nikon single-channel files may leave sCompLutParam at full range
                # while storing the actual contrast bounds in global m_sLutParam.
                if _is_customized(comp_lut):
                    return {**comp_lut, "source": "nikon_component_lut"}
                if _is_customized(global_lut):
                    return {**global_lut, "source": "nikon_global_lut"}
                chosen = comp_lut or global_lut
                if chosen is not None:
                    return {**chosen, "source": "nikon_default_lut"}
        except Exception:
            continue
    return None


def _build_uint16_lut_table(low: float, high: float, gamma: float = 1.0) -> np.ndarray:
    span = max(float(high) - float(low), 1e-9)
    scaled = np.clip((np.arange(65536, dtype=np.float64) - float(low)) / span, 0.0, 1.0)
    if gamma > 0 and abs(gamma - 1.0) > 1e-6:
        scaled = np.power(scaled, 1.0 / gamma)
    return np.rint(scaled * 255.0).astype(np.uint8)


def _apply_linear_lut(array: np.ndarray, low: float, high: float, gamma: float = 1.0) -> np.ndarray:
    if array.dtype == np.uint16:
        table = _build_uint16_lut_table(low, high, gamma)
        return table[array]
    span = max(float(high) - float(low), 1e-9)
    scaled = np.clip((array.astype(np.float64) - float(low)) / span, 0.0, 1.0)
    if gamma > 0 and abs(gamma - 1.0) > 1e-6:
        scaled = np.power(scaled, 1.0 / gamma)
    return np.rint(scaled * 255.0).astype(np.uint8)


def _sample_page_for_range(page: Any, max_samples: int = 1_000_000) -> np.ndarray:
    total = int(len(page.dataoffsets))
    if total == 0:
        return page.asarray()
    step = max(1, total // 64)
    chunks: list[np.ndarray] = []
    count = 0
    handle = page.parent.filehandle
    for idx in range(0, total, step):
        offset = page.dataoffsets[idx]
        byte_count = page.databytecounts[idx]
        if byte_count <= 0:
            continue
        handle.seek(offset)
        encoded = handle.read(byte_count)
        decoded, _, _ = page.decode(encoded, idx)
        flat = np.asarray(decoded).reshape(-1)
        if flat.size > 4096:
            stride = max(1, flat.size // 4096)
            flat = flat[::stride]
        chunks.append(flat)
        count += flat.size
        if count >= max_samples:
            break
    if not chunks:
        return np.zeros((1,), dtype=page.dtype)
    return np.concatenate(chunks)


def _robust_range(sample: np.ndarray, dtype: np.dtype) -> tuple[float, float]:
    finite = sample[np.isfinite(sample)] if np.issubdtype(dtype, np.floating) else sample
    if finite.size == 0:
        return (0.0, 255.0)
    p_low, p_high = np.percentile(finite, [0.1, 99.9])
    if p_high > p_low:
        return float(p_low), float(p_high)
    min_val, max_val = float(finite.min()), float(finite.max())
    if max_val > min_val:
        return min_val, max_val
    if np.issubdtype(dtype, np.integer):
        return 0.0, float(np.iinfo(dtype).max)
    return 0.0, 1.0


def _resolve_lut_plan(
    tif: tifffile.TiffFile,
    all_pages: list[Any],
    target_page: Any | None,
    channel: int,
    dtype: np.dtype,
    sample_source: Any,
    *,
    is_rgb_samples: bool,
) -> dict[str, Any]:
    """Determine how to map source pixel values to 8-bit grayscale or RGB."""
    if is_rgb_samples:
        if dtype == np.uint8:
            return {"kind": "identity", "mode": "RGB", "source": "rgb_uint8"}
        dtype_max = float(np.iinfo(dtype).max) if np.issubdtype(dtype, np.integer) else 1.0
        return {"kind": "linear", "min": 0.0, "max": dtype_max, "gamma": 1.0, "mode": "RGB", "source": "rgb_scaled"}

    # 1. Standard TIFF ColorMap palette (e.g. indexed LUT TIFFs / heatmaps)
    cmap_raw = _page_colormap(target_page) if target_page is not None else None
    if cmap_raw is not None:
        cmap = np.asarray(cmap_raw)
        if cmap.ndim == 2 and cmap.shape[0] >= 3:
            rgb_lut = np.rint(cmap[:3].T.astype(np.float64) / 257.0).clip(0, 255).astype(np.uint8)
            if np.array_equal(rgb_lut[:, 0], rgb_lut[:, 1]) and np.array_equal(rgb_lut[:, 0], rgb_lut[:, 2]):
                return {"kind": "palette_l", "palette": rgb_lut[:, 0], "mode": "L", "source": "tiff_colormap_gray"}
            return {"kind": "palette_rgb", "palette": rgb_lut, "mode": "RGB", "source": "tiff_colormap_rgb"}

    # 2. Nikon NIS-Elements embedded LUTDataV1_0 (Tag 65332)
    dtype_max_int = int(np.iinfo(dtype).max) if np.issubdtype(dtype, np.integer) else 65535
    nikon = _parse_nikon_lut(all_pages, channel, dtype_max_int)
    if nikon is not None:
        return {"kind": "linear", "min": float(nikon["min"]), "max": float(nikon["max"]),
                "gamma": float(nikon["gamma"]), "mode": "L", "source": nikon["source"]}

    # 3. ImageJ Ranges / LUTs metadata
    if tif.is_imagej and tif.imagej_metadata:
        ij = tif.imagej_metadata
        low, high = None, None
        ranges = ij.get("Ranges")
        if isinstance(ranges, (list, tuple)) and len(ranges) >= 2 * (channel + 1):
            low, high = float(ranges[2 * channel]), float(ranges[2 * channel + 1])
        elif "min" in ij and "max" in ij:
            low, high = float(ij["min"]), float(ij["max"])
        luts = ij.get("LUTs")
        rgb_lut = None
        if isinstance(luts, (list, tuple)) and channel < len(luts):
            arr = np.asarray(luts[channel])
            if arr.ndim == 2 and arr.shape[0] >= 3 and arr.shape[1] == 256:
                rgb_lut = arr[:3].T.astype(np.uint8)
        if rgb_lut is not None and not (
            np.array_equal(rgb_lut[:, 0], rgb_lut[:, 1]) and np.array_equal(rgb_lut[:, 0], rgb_lut[:, 2])
        ):
            if low is None or high is None or high <= low:
                low, high = (0.0, float(dtype_max_int)) if dtype != np.uint8 else (0.0, 255.0)
            return {"kind": "range_palette_rgb", "min": low, "max": high, "palette": rgb_lut,
                    "mode": "RGB", "source": "imagej_lut_rgb"}
        if low is not None and high is not None and high > low:
            return {"kind": "linear", "min": low, "max": high, "gamma": 1.0,
                    "mode": "L", "source": "imagej_ranges"}

    # 4. Fallback: preserve uint8 directly, stretch uint16/float via robust sampled percentiles
    if dtype == np.uint8:
        return {"kind": "identity", "mode": "L", "source": "uint8_direct"}
    if target_page is not None and hasattr(target_page, "dataoffsets"):
        sample = _sample_page_for_range(target_page)
    else:
        arr = np.asarray(sample_source)
        stride = max(1, arr.size // 500_000)
        sample = arr.reshape(-1)[::stride]
    low, high = _robust_range(sample, dtype)
    return {"kind": "linear", "min": low, "max": high, "gamma": 1.0, "mode": "L", "source": "percentile_stretch"}


class _StreamingPngWriter:
    """Write 8-bit L or RGB PNG row-by-row with adaptive Sub/Up row filtering."""

    def __init__(self, path: Path, width: int, height: int, channels: int, compress_level: int = 6):
        self.path = path
        self.width = width
        self.height = height
        self.channels = channels
        self.rows = 0
        self.previous = np.zeros(width * channels, dtype=np.uint8)
        self.compressor = zlib.compressobj(compress_level)
        self.pending = bytearray()
        self.handle = path.open("wb")
        self.handle.write(b"\x89PNG\r\n\x1a\n")
        color_type = 0 if channels == 1 else 2
        self._chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, color_type, 0, 0, 0))

    def _chunk(self, kind: bytes, data: bytes) -> None:
        self.handle.write(struct.pack(">I", len(data)))
        self.handle.write(kind)
        self.handle.write(data)
        self.handle.write(struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF))

    def write_row(self, row: np.ndarray) -> None:
        raw = np.ascontiguousarray(row, dtype=np.uint8).reshape(-1)
        if raw.size != self.width * self.channels:
            raise TiffConversionError(f"PNG 行宽不匹配：{raw.size} != {self.width * self.channels}")
        sub = raw.copy()
        sub[self.channels:] -= raw[:-self.channels]
        up = raw - self.previous
        score_sub = int(np.abs(sub.view(np.int8).astype(np.int16)).sum())
        score_up = int(np.abs(up.view(np.int8).astype(np.int16)).sum())
        filtered = b"\x01" + sub.tobytes() if score_sub <= score_up else b"\x02" + up.tobytes()
        self.pending.extend(self.compressor.compress(filtered))
        if len(self.pending) >= 1024 * 1024:
            self._chunk(b"IDAT", bytes(self.pending))
            self.pending.clear()
        self.previous = raw
        self.rows += 1

    def finish(self) -> None:
        try:
            if self.rows != self.height:
                raise TiffConversionError(f"PNG 写入行数不完整：{self.rows}/{self.height}")
            self.pending.extend(self.compressor.flush())
            if self.pending:
                self._chunk(b"IDAT", bytes(self.pending))
            self._chunk(b"IEND", b"")
        finally:
            self.handle.close()


def _map_array_with_plan(array: np.ndarray, plan: dict[str, Any], table16: np.ndarray | None) -> np.ndarray:
    kind = plan["kind"]
    if kind == "identity":
        if array.ndim == 3 and array.shape[2] >= 4:
            array = array[:, :, :3]
        return np.ascontiguousarray(array, dtype=np.uint8)
    if kind == "linear":
        if table16 is not None and array.dtype == np.uint16:
            mapped = table16[array]
        else:
            mapped = _apply_linear_lut(array, plan["min"], plan["max"], plan.get("gamma", 1.0))
        if mapped.ndim == 3 and mapped.shape[2] >= 4:
            mapped = mapped[:, :, :3]
        return np.ascontiguousarray(mapped, dtype=np.uint8)
    if kind == "palette_l":
        palette = plan["palette"]
        return np.ascontiguousarray(palette[np.clip(array, 0, len(palette) - 1)], dtype=np.uint8)
    if kind == "palette_rgb":
        palette = plan["palette"]
        return np.ascontiguousarray(palette[np.clip(array, 0, len(palette) - 1)], dtype=np.uint8)
    if kind == "range_palette_rgb":
        indices = _apply_linear_lut(array, plan["min"], plan["max"], 1.0)
        return np.ascontiguousarray(plan["palette"][indices], dtype=np.uint8)
    raise TiffConversionError(f"不支持的 LUT 映射类型：{kind}")


def _extract_2d_slice(level: Any, axes: str, channel: int, *, channel_axis: str | None = None, is_rgb_samples: bool = False) -> np.ndarray:
    array = level.asarray()
    index: list[int | slice] = []
    for axis in axes:
        if axis in {"Y", "X"}:
            index.append(slice(None))
        elif axis == "S":
            index.append(channel if channel_axis == "S" else slice(None))
        elif axis in {"C", "I", "Q"}:
            index.append(channel)
        else:
            index.append(0)
    sliced = np.asarray(array[tuple(index)])
    # Ensure Y, X(, S) axis order if file stored X, Y or S, Y, X
    kept_axes = [
        axis for axis in axes
        if axis in {"Y", "X"} or (axis == "S" and channel_axis != "S")
    ]
    target_order = ["Y", "X", "S"] if ("S" in kept_axes and is_rgb_samples) else ["Y", "X"]
    if "S" in kept_axes and not is_rgb_samples:
        target_order = ["Y", "X", "S"]
    if kept_axes != target_order:
        perm = [kept_axes.index(axis) for axis in target_order]
        sliced = np.transpose(sliced, perm)
    if sliced.ndim == 3 and sliced.shape[2] == 1:
        sliced = sliced[:, :, 0]
    elif sliced.ndim == 3 and sliced.shape[2] >= 4:
        sliced = sliced[:, :, :3]
    return sliced


def _stream_page_to_png(
    page: Any,
    temp_png: Path,
    width: int,
    height: int,
    plan: dict[str, Any],
    table16: np.ndarray | None,
    compress_level: int,
    calibration: dict[str, Any] | None,
    progress: Callable[[float], None] | None = None,
) -> None:
    out_channels = 1 if plan["mode"] == "L" else 3
    keyframe = _page_keyframe(page)
    writer = _StreamingPngWriter(temp_png, width, height, out_channels, compress_level=compress_level)
    last_reported = -1.0

    def emit_rows(done_rows: int) -> None:
        nonlocal last_reported
        if progress is None or height <= 0:
            return
        fraction = min(1.0, max(0.0, done_rows / height))
        if fraction >= 1.0 or fraction - last_reported >= 0.015:
            last_reported = fraction
            progress(fraction)

    try:
        options = png_options(calibration)
        if 'dpi' in options:
            x, y = (round(v / 0.0254) for v in options['dpi'])
            writer._chunk(b'pHYs', struct.pack('>IIB', x, y, 1))
        if 'pnginfo' in options:
            for kind, data, *_ in options['pnginfo'].chunks:
                writer._chunk(kind, data)
        if not keyframe.is_tiled:
            next_y = 0
            for seg, pos, shp in page.segments(maxworkers=1):
                if seg is None:
                    raise TiffConversionError("TIFF 分段解码结果为空")
                seg_y = int(pos[2])
                if seg_y != next_y:
                    raise TiffConversionError("TIFF strip 顺序异常，无法流式导出")
                valid_h = min(int(shp[1]), height - seg_y)
                block = np.asarray(seg)[0, :valid_h, :width, :]
                if block.shape[2] == 1:
                    block = block[:, :, 0]
                elif block.shape[2] >= 4:
                    block = block[:, :, :3]
                mapped = _map_array_with_plan(block, plan, table16)
                for row_idx in range(valid_h):
                    writer.write_row(mapped[row_idx])
                next_y += valid_h
                emit_rows(next_y)
        else:
            tile_h = int(keyframe.tilelength)
            band_y = 0
            band: np.ndarray | None = None
            for seg, pos, shp in page.segments(maxworkers=1):
                if seg is None:
                    raise TiffConversionError("TIFF 瓦片解码结果为空")
                seg_y, seg_x = int(pos[2]), int(pos[3])
                while band is not None and seg_y >= band_y + tile_h:
                    valid_h = min(tile_h, height - band_y)
                    for row_idx in range(valid_h):
                        writer.write_row(band[row_idx])
                    emit_rows(band_y + valid_h)
                    band = None
                if band is None:
                    band_y = seg_y
                    band_shape = (tile_h, width) if out_channels == 1 else (tile_h, width, out_channels)
                    band = np.zeros(band_shape, dtype=np.uint8)
                valid_h = min(int(shp[1]), height - seg_y, band_y + tile_h - seg_y)
                valid_w = min(int(shp[2]), width - seg_x)
                block = np.asarray(seg)[0, :valid_h, :valid_w, :]
                if block.shape[2] == 1:
                    block = block[:, :, 0]
                elif block.shape[2] >= 4:
                    block = block[:, :, :3]
                mapped = _map_array_with_plan(block, plan, table16)
                local_y = seg_y - band_y
                band[local_y:local_y + valid_h, seg_x:seg_x + valid_w] = mapped
            if band is not None:
                valid_h = min(tile_h, height - band_y)
                for row_idx in range(valid_h):
                    writer.write_row(band[row_idx])
                emit_rows(band_y + valid_h)
        writer.finish()
    except Exception:
        writer.handle.close()
        raise


def _resolve_target_level_and_page(
    layout: dict[str, Any],
    all_pages: list[Any],
    selected_channel: int,
) -> tuple[Any, str, Any | None]:
    if layout["mode"] == "multi_series":
        series_item = layout["series_list"][selected_channel]
        axes = str(series_item.axes)
        target_page = all_pages[selected_channel] if len(all_pages) == layout["channel_count"] else getattr(series_item, "keyframe", series_item)
        return series_item, axes, target_page
    level = layout["level"]
    axes = str(layout["axes"])
    channel_axis = layout["channel_axis"]
    channel_count = int(layout["channel_count"])
    target_page = None
    level_pages = getattr(level, "pages", None)
    if level_pages is not None and len(level_pages) > 0:
        if channel_axis is None and len(level_pages) == 1:
            target_page = all_pages[0] if all_pages else level_pages[0]
        elif channel_axis in {"C", "I", "Q"} and len(level_pages) == channel_count and "Z" not in axes and "T" not in axes:
            target_page = all_pages[selected_channel] if len(all_pages) == channel_count else level_pages[selected_channel]
    elif hasattr(level, "keyframe") and channel_count == 1:
        target_page = all_pages[0] if all_pages else level
    return level, axes, target_page


def convert_tiff_to_png(
    source_path: Path,
    destination_path: Path,
    *,
    channel: int | None = None,
    compress_level: int = 6,
    progress: Callable[[float], None] | None = None,
) -> dict[str, Any]:
    """Convert a TIFF/OME-TIFF (applying embedded LUTs) into an 8-bit PNG atomically."""
    source_path = source_path.expanduser().resolve()
    destination_path = destination_path.expanduser().resolve()
    destination_path.parent.mkdir(parents=True, exist_ok=True)
    temp_png = destination_path.with_name(f".{destination_path.name}.{uuid.uuid4().hex}.tmp")

    try:
        with tifffile.TiffFile(source_path) as tif:
            tif.pages.useframes = False
            all_pages = list(tif.pages)
            layout = _analyze_layout(tif, all_pages)
            if progress is not None:
                progress(0.02)
            width = int(layout["width"])
            height = int(layout["height"])
            dtype = layout["dtype"]
            channel_axis = layout["channel_axis"]
            channel_count = int(layout["channel_count"])
            is_rgb_samples = bool(layout["is_rgb_samples"])
            channels = _channel_metadata(tif, all_pages, channel_count)

            if channel is None:
                selected_channel = _choose_default_channel(channels)
            else:
                if channel < 0 or channel >= channel_count:
                    raise TiffConversionError(
                        f"请求的通道索引 {channel} 超出范围（共有 {channel_count} 个通道）"
                    )
                selected_channel = int(channel)

            target_level, target_axes, target_page = _resolve_target_level_and_page(
                layout, all_pages, selected_channel,
            )
            keyframe = _page_keyframe(target_page) if target_page is not None else None
            can_stream = (
                target_page is not None
                and keyframe is not None
                and keyframe.planarconfig == 1
                and keyframe.imagedepth == 1
                and target_axes in {"YX", "CYX", "IYX", "QYX", "YXS", "CYXS"}
            )

            sample_source = (
                None if can_stream
                else _extract_2d_slice(
                    target_level,
                    target_axes,
                    selected_channel,
                    channel_axis=channel_axis,
                    is_rgb_samples=is_rgb_samples,
                )
            )
            plan = _resolve_lut_plan(
                tif, all_pages, target_page, selected_channel, dtype, sample_source, is_rgb_samples=is_rgb_samples,
            )
            if progress is not None:
                progress(0.06)
            table16 = (
                _build_uint16_lut_table(plan["min"], plan["max"], plan.get("gamma", 1.0))
                if plan["kind"] == "linear" and dtype == np.uint16
                else None
            )

            calibration = tiff_calibration(tif, keyframe)
            if can_stream and width * height > STREAM_PIXEL_THRESHOLD:
                stream_progress = (
                    (lambda f: progress(0.06 + 0.88 * f)) if progress is not None else None
                )
                _stream_page_to_png(
                    target_page, temp_png, width, height, plan, table16, compress_level, calibration, stream_progress,
                )
            else:
                slice_2d = (
                    sample_source if sample_source is not None
                    else _extract_2d_slice(
                        target_level,
                        target_axes,
                        selected_channel,
                        channel_axis=channel_axis,
                        is_rgb_samples=is_rgb_samples,
                    )
                )
                if progress is not None:
                    progress(0.45)
                mapped = _map_array_with_plan(slice_2d, plan, table16)
                with Image.fromarray(mapped, mode=plan["mode"]) as image:
                    image.save(temp_png, format="PNG", compress_level=compress_level, **png_options(calibration))
                if progress is not None:
                    progress(0.94)

        if progress is not None:
            progress(0.96)
        with Image.open(temp_png) as check:
            check.verify()
        os.replace(temp_png, destination_path)
        if progress is not None:
            progress(1.0)
        return {
            "path": str(destination_path),
            "width": width,
            "height": height,
            "mode": plan["mode"],
            "channel": selected_channel,
            "channel_count": channel_count,
            "channel_name": channels[selected_channel].get("name"),
            "spatial_calibration": calibration,
            "lut_source": plan["source"],
            "size": destination_path.stat().st_size,
        }
    except TiffConversionError:
        raise
    except Exception as error:
        raise TiffConversionError(f"TIFF 转换 PNG 失败：{error}") from error
    finally:
        temp_png.unlink(missing_ok=True)


def convert_tiff_bytes_to_png_bytes(
    contents: bytes | bytearray,
    *,
    channel: int | None = None,
    compress_level: int = 6,
) -> tuple[bytes, dict[str, Any]]:
    """Convert in-memory TIFF bytes (such as uploaded heatmaps) to PNG bytes."""
    import tempfile

    with tempfile.TemporaryDirectory(prefix="spatialbridge-tiff-") as tmp_dir:
        tmp = Path(tmp_dir)
        src = tmp / "input.tif"
        dst = tmp / "output.png"
        src.write_bytes(contents)
        info = convert_tiff_to_png(src, dst, channel=channel, compress_level=compress_level)
        return dst.read_bytes(), info


def load_tiff_gray(
    path: Path,
    max_width: int = 8000,
    *,
    channel: int | None = None,
) -> tuple[np.ndarray, float]:
    """Load a TIFF/OME-TIFF as a downsampled read-only uint8 grayscale array."""
    import cv2

    source_path = path.expanduser().resolve()
    try:
        with tifffile.TiffFile(source_path) as tif:
            tif.pages.useframes = False
            all_pages = list(tif.pages)
            layout = _analyze_layout(tif, all_pages)
            width = int(layout["width"])
            height = int(layout["height"])
            dtype = layout["dtype"]
            channel_axis = layout["channel_axis"]
            channel_count = int(layout["channel_count"])
            is_rgb_samples = bool(layout["is_rgb_samples"])
            channels = _channel_metadata(tif, all_pages, channel_count)
            if channel is None:
                selected_channel = _choose_default_channel(channels)
            else:
                if channel < 0 or channel >= channel_count:
                    raise TiffConversionError(
                        f"请求的通道索引 {channel} 超出范围（共有 {channel_count} 个通道）"
                    )
                selected_channel = int(channel)

            target_level, target_axes, target_page = _resolve_target_level_and_page(
                layout, all_pages, selected_channel,
            )
            keyframe = _page_keyframe(target_page) if target_page is not None else None
            scale = min(1.0, max_width / width)
            target_width = max(1, round(width * scale))
            target_height = max(1, round(height * scale))
            can_stream = (
                target_page is not None
                and keyframe is not None
                and not keyframe.is_tiled
                and keyframe.planarconfig == 1
                and keyframe.imagedepth == 1
                and target_axes in {"YX", "CYX", "IYX", "QYX", "YXS", "CYXS"}
            )
            sample_source = (
                None if can_stream
                else _extract_2d_slice(
                    target_level,
                    target_axes,
                    selected_channel,
                    channel_axis=channel_axis,
                    is_rgb_samples=is_rgb_samples,
                )
            )
            plan = _resolve_lut_plan(
                tif, all_pages, target_page, selected_channel, dtype, sample_source, is_rgb_samples=is_rgb_samples,
            )
            table16 = (
                _build_uint16_lut_table(plan["min"], plan["max"], plan.get("gamma", 1.0))
                if plan["kind"] == "linear" and dtype == np.uint16
                else None
            )

            if can_stream and width * height > STREAM_PIXEL_THRESHOLD:
                # Strided vertical sampling before area resize keeps peak RAM tiny.
                step_y = max(1, height // max(target_height * 2, 1))
                sampled_rows: list[np.ndarray] = []
                for seg, pos, shp in target_page.segments(maxworkers=1):
                    if seg is None:
                        continue
                    seg_y = int(pos[2])
                    valid_h = min(int(shp[1]), height - seg_y)
                    for local_y in range(valid_h):
                        if (seg_y + local_y) % step_y == 0:
                            row = np.asarray(seg)[0, local_y, :width, :]
                            if row.shape[1] == 1:
                                row = row[:, 0]
                            elif row.shape[1] >= 4:
                                row = row[:, :3]
                            mapped = _map_array_with_plan(row, plan, table16)
                            if mapped.ndim == 2 and mapped.shape[1] == 3:
                                mapped = cv2.cvtColor(mapped[None, :, :], cv2.COLOR_RGB2GRAY)[0]
                            sampled_rows.append(mapped)
                reduced = np.vstack(sampled_rows) if sampled_rows else np.zeros((1, width), dtype=np.uint8)
                pixels = cv2.resize(reduced, (target_width, target_height), interpolation=cv2.INTER_AREA)
            else:
                slice_2d = (
                    sample_source if sample_source is not None
                    else _extract_2d_slice(
                        target_level,
                        target_axes,
                        selected_channel,
                        channel_axis=channel_axis,
                        is_rgb_samples=is_rgb_samples,
                    )
                )
                mapped = _map_array_with_plan(slice_2d, plan, table16)
                if mapped.ndim == 3 and mapped.shape[2] >= 3:
                    mapped = cv2.cvtColor(mapped[:, :, :3], cv2.COLOR_RGB2GRAY)
                if scale < 1.0:
                    pixels = cv2.resize(mapped, (target_width, target_height), interpolation=cv2.INTER_AREA)
                else:
                    pixels = np.ascontiguousarray(mapped, dtype=np.uint8)
        pixels.flags.writeable = False
        return pixels, scale
    except TiffConversionError:
        raise
    except Exception as error:
        raise TiffConversionError(f"无法读取 TIFF 灰度图：{error}") from error
