"""Physical pixel spacing for TIFF imports and same-size PNG derivatives."""
from __future__ import annotations

import json
import math
import struct
import xml.etree.ElementTree as ET
from typing import Any

from PIL import Image, PngImagePlugin
import tifffile

PNG_KEY = 'SpatialBridge.Calibration'
_UNITS = {'µm': 1, 'μm': 1, 'um': 1, 'nm': 0.001, 'mm': 1000, 'cm': 10000, 'm': 1e6}


def _spacing(x: float, y: float, source: str) -> dict[str, Any] | None:
    if not all(math.isfinite(v) and v > 0 for v in (x, y)):
        return None
    return {'pixel_size_x_um': x, 'pixel_size_y_um': y, 'source': source}


def tiff_calibration(tif: tifffile.TiffFile, page: Any = None) -> dict[str, Any] | None:
    """Use the selected page's tags and its containing OME image."""
    page = page if page is not None else tif.pages[0]
    tags = page.tags
    if tif.is_ome:
        try:
            series_index = next((i for i, series in enumerate(tif.series)
                                 if any(p is not None and p.index == page.index for p in series.pages)), 0)
            images = ET.fromstring(tif.ome_metadata).findall('{*}Image')
            pixels = images[series_index].find('{*}Pixels') if series_index < len(images) else None
            if pixels is not None:
                def size(axis: str) -> float:
                    key = 'PhysicalSize' + axis
                    return float(pixels.attrib[key]) * _UNITS[pixels.get(key + 'Unit', 'µm')]

                result = _spacing(size('X'), size('Y'), 'ome')
                if result:
                    return result
        except (ET.ParseError, KeyError, ValueError, TypeError):
            pass

    # Nikon private IDs can be reused by other vendors. Require a calibrated
    # NIS-Elements record and agreement with the duplicate scalar on this IFD.
    if all(k in tags for k in (65326, 65331, 65332)) and max(tags[k].count for k in (65331, 65332)) <= 16_777_216:
        app = tags[65332].value
        meta = tags[65331].value
        scale = tags[65326].value
        if (isinstance(app, bytes)
                and 'NIS-Elements'.encode('utf-16le') in app and isinstance(meta, bytes)):
            if (isinstance(scale, float) and 'bCalibrated\0'.encode('utf-16le') + b'\x01' in meta
                    and 'dCalibration\0'.encode('utf-16le') + struct.pack('<d', scale) in meta):
                return _spacing(scale, scale, 'nikon_nis_elements')
            return None

    # TIFF 6.0 defaults to inches when ResolutionUnit is absent. Unit 1 is
    # aspect ratio only. Record the source so nominal DPI stays distinguishable.
    if 282 in tags and 283 in tags:
        unit = tags[296].value if 296 in tags else 2
        if unit in (2, 3):
            try:
                def size_um(code: int) -> float:
                    n, d = tags[code].value
                    if n <= 0 or d <= 0:
                        raise ValueError
                    return (25400 if unit == 2 else 10000) * d / n

                source = 'tiff_default_inch' if 296 not in tags else ('tiff_inch' if unit == 2 else 'tiff_cm')
                return _spacing(size_um(282), size_um(283), source)
            except (TypeError, ValueError):
                pass
    return None


def png_options(calibration: dict[str, Any] | None) -> dict[str, Any]:
    """Keep exact spacing in iTXt even outside the integer pHYs range."""
    if not calibration:
        return {}
    info = PngImagePlugin.PngInfo()
    info.add_itxt(PNG_KEY, json.dumps(calibration, allow_nan=False))
    options: dict[str, Any] = {'pnginfo': info}
    ppm = [1e6 / calibration[f'pixel_size_{axis}_um'] for axis in 'xy']
    if all(0.5 <= v < 2**32 - 0.5 for v in ppm):
        options['dpi'] = tuple(int(v + 0.5) * 0.0254 for v in ppm)
    return options


def png_calibration(image: Image.Image) -> dict[str, Any] | None:
    """Use header chunks only, without decoding large image pixels."""
    if PNG_KEY in image.info:
        try:
            data = json.loads(image.info[PNG_KEY])
            source = data['source']
            if isinstance(source, str) and len(source) <= 64:
                result = _spacing(float(data['pixel_size_x_um']), float(data['pixel_size_y_um']), source)
                if result:
                    return result
        except (KeyError, TypeError, ValueError, OverflowError, RecursionError):
            pass
    dpi = image.info.get('dpi')
    if isinstance(dpi, tuple) and len(dpi) == 2 and all(isinstance(v, (int, float)) and v > 0 for v in dpi):
        return _spacing(25400 / dpi[0], 25400 / dpi[1], 'png_phys')
    return None
