from __future__ import annotations

import hashlib
import json
import math
import re
import subprocess
import uuid
from functools import lru_cache
from pathlib import Path
from typing import Any, Callable

import cv2
import numpy as np
from PIL import Image

from .calibration import png_calibration
from .models import Registration, Source, serialize
from .ome_tiff import (
    convert_tiff_to_png,
    inspect_tiff,
    is_tiff_path,
    load_tiff_gray,
    png_filename_for_tiff,
)
from .tiles import build_tile_pyramid

Image.MAX_IMAGE_PIXELS = None
HEAT_PATTERN = re.compile(r"([0-9]+(?:\.[0-9]+)?)")


class RegistrationError(RuntimeError):
    pass


def file_hash(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def dimensions(path: Path) -> tuple[int, int]:
    if is_tiff_path(path):
        info = inspect_tiff(path)
        return int(info["width"]), int(info["height"])
    with Image.open(path) as image:
        return image.size


def make_browser_preview(source: Path, cache_dir: Path) -> tuple[str | None, float | None]:
    """Build a durable low-zoom source pyramid base without modifying the source image.

    ``sips`` is fast on macOS, but the project also runs on Linux and CI. Keep
    a Pillow fallback so low-zoom browsing does not decode the huge original
    PNG for every tile request.
    """
    cache_dir.mkdir(parents=True, exist_ok=True)
    destination = cache_dir / f"{file_hash(source)[:16]}-max4096.png"
    if not (destination.is_file() and destination.stat().st_size > 0):
        temp_destination = cache_dir / f"{file_hash(source)[:16]}-max4096.{uuid.uuid4().hex}.tmp"
        try:
            subprocess.run(["sips", "-Z", "4096", str(source), "--out", str(temp_destination)], check=True,
                           stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True)
        except (OSError, subprocess.CalledProcessError):
            try:
                with Image.open(source) as image:
                    downscaled(image, 4096, "RGBA")[0].save(temp_destination, "PNG", optimize=True)
            except (OSError, ValueError):
                if temp_destination.exists():
                    temp_destination.unlink(missing_ok=True)
                return None, None
        try:
            temp_destination.replace(destination)
        except OSError:
            if temp_destination.exists():
                temp_destination.unlink(missing_ok=True)
    try:
        original_width, _ = dimensions(source)
        preview_width, _ = dimensions(destination)
        return str(destination), preview_width / original_width
    except OSError:
        return None, None


def make_quick_preview_thumbnail(source: Path, cache_dir: Path, max_size: int = 640) -> tuple[str | None, float | None]:
    """Build a tiny, heavily compressed thumbnail exclusively for the loading-screen preview.

    This thumbnail is strictly for the loading/refining preview and is not used
    for registration, tile pyramid, or workbench display.
    It writes to a temporary file and atomically replaces it so clients never
    read incomplete files.
    """
    cache_dir.mkdir(parents=True, exist_ok=True)
    source_hash = file_hash(source)[:16]
    destination = cache_dir / f"{source_hash}-thumb{max_size}.jpg"
    if destination.is_file() and destination.stat().st_size > 0:
        try:
            original_width, _ = dimensions(source)
            thumb_width, _ = dimensions(destination)
            return str(destination), thumb_width / original_width
        except OSError:
            return str(destination), 1.0

    temp_destination = cache_dir / f"{source_hash}-thumb{max_size}.{uuid.uuid4().hex}.tmp"
    try:
        subprocess.run(
            ["sips", "-s", "format", "jpeg", "-s", "formatOptions", "80", "-Z", str(max_size), str(source), "--out", str(temp_destination)],
            check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True
        )
    except (OSError, subprocess.CalledProcessError):
        try:
            if is_tiff_path(source):
                gray, _ = load_tiff_gray(source, max_width=max_size)
                img = Image.fromarray(gray, mode="L").convert("RGB")
                scale = min(1.0, max_size / max(img.width, img.height))
                new_size = (max(1, round(img.width * scale)), max(1, round(img.height * scale)))
                if img.size != new_size:
                    img = img.resize(new_size, Image.Resampling.BILINEAR)
                img.save(temp_destination, "JPEG", quality=80, optimize=True)
            else:
                with Image.open(source) as image:
                    if image.mode != "RGB":
                        rgb_img = Image.new("RGB", image.size, (255, 255, 255))
                        if image.mode == "RGBA":
                            rgb_img.paste(image, mask=image.split()[3])
                        else:
                            rgb_img.paste(image.convert("RGB"))
                    else:
                        rgb_img = image
                    scale = min(1.0, max_size / max(rgb_img.width, rgb_img.height))
                    new_size = (max(1, round(rgb_img.width * scale)), max(1, round(rgb_img.height * scale)))
                    resized = rgb_img.resize(new_size, Image.Resampling.BILINEAR)
                    resized.save(temp_destination, "JPEG", quality=80, optimize=True)
        except Exception:
            if temp_destination.exists():
                temp_destination.unlink(missing_ok=True)
            return None, None

    try:
        temp_destination.replace(destination)
    except OSError:
        if temp_destination.exists():
            temp_destination.unlink(missing_ok=True)
        if not destination.is_file():
            return None, None

    try:
        original_width, _ = dimensions(source)
        thumb_width, _ = dimensions(destination)
        return str(destination), thumb_width / original_width
    except OSError:
        return str(destination), 1.0


def _find_microscopy_file(micro_dir: Path, exact_names: tuple[str, ...], keywords: tuple[str, ...]) -> Path | None:
    for name in exact_names:
        candidate = micro_dir / name
        if candidate.is_file():
            return candidate
    if not micro_dir.is_dir():
        return None
    matches = [
        item for item in sorted(micro_dir.iterdir())
        if item.is_file()
        and item.suffix.lower() in {".png", ".tif", ".tiff"}
        and any(keyword in item.stem.lower() for keyword in keywords)
    ]
    return matches[0] if len(matches) == 1 else None


def find_inputs(source_dir: Path, input_manifest: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    """Locate registration inputs.

    Directory imports retain the original convention. Upload imports carry a
    server-created manifest so arbitrary client filenames never need to be
    renamed and cannot affect how a file is located.
    """
    if input_manifest:
        by_role: dict[str, list[Path]] = {}
        labels: dict[str, str] = {}
        channels: dict[str, int | None] = {}
        for item in input_manifest:
            path = Path(str(item.get("path", ""))).expanduser()
            if not path.is_absolute():
                path = source_dir / path
            if not path.is_file():
                raise RegistrationError(f"Uploaded source file is missing: {item.get('filename', path.name)}")
            role = str(item.get("role", ""))
            by_role.setdefault(role, []).append(path)
            if role in {"pre", "after"}:
                labels[role] = str(item.get("original_filename") or item.get("filename") or path.name)
                raw_channel = item.get("channel")
                channels[role] = int(raw_channel) if raw_channel is not None else None
        pre_files, after_files = by_role.get("pre", []), by_role.get("after", [])
        if len(pre_files) != 1 or len(after_files) != 1:
            raise RegistrationError("Uploaded inputs must contain exactly one pre and one after image")
        return {
            "pre": pre_files[0],
            "after": after_files[0],
            "maldi_data": by_role.get("sbd", [None])[0],
            "board_files": by_role.get("board", []),
            "heatmaps": by_role.get("heatmap", []),
            "labels": labels,
            "channels": channels,
        }
    micro = source_dir / "MALDI-显微图"
    pre = _find_microscopy_file(
        micro,
        ("pre-madle.png", "pre-madle.ome.tif", "pre-madle.ome.tiff", "pre-madle.tif", "pre-madle.tiff"),
        ("pre", "before"),
    )
    after = _find_microscopy_file(
        micro,
        ("after-madle.png", "after-madle.ome.tif", "after-madle.ome.tiff", "after-madle.tif", "after-madle.tiff"),
        ("after", "post"),
    )
    data_dir = source_dir / "MALDI-数据"
    maldi_files = sorted(data_dir.glob("*.sbd"))
    board_dir = source_dir / "MALDI-板图"
    board_files = sorted([*board_dir.glob("*.tif"), *board_dir.glob("*.tiff")])
    heatmap_dir = source_dir / "MALDI-hotmap"
    heatmaps = sorted([*heatmap_dir.glob("*.png"), *heatmap_dir.glob("*.tif"), *heatmap_dir.glob("*.tiff")]) if heatmap_dir.is_dir() else []
    if pre is None and after is None and not micro.is_dir() and source_dir.is_dir():
        top_images = [
            item for item in sorted(source_dir.iterdir())
            if item.is_file() and not item.name.startswith(".") and item.suffix.lower() in {".png", ".tif", ".tiff"}
        ]
        after = _find_microscopy_file(source_dir, (), ("after", "post"))
        pre = _find_microscopy_file(source_dir, (), ("pre", "before"))
        if after is not None and pre is None:
            remaining = [item for item in top_images if item != after]
            if len(remaining) == 1:
                pre = remaining[0]
        elif pre is not None and after is None:
            remaining = [item for item in top_images if item != pre]
            if len(remaining) == 1:
                after = remaining[0]
        if not maldi_files:
            maldi_files = sorted(item for item in source_dir.glob("*.sbd") if not item.name.startswith("."))
    if pre is None or after is None:
        missing = [name for name, found in [("pre-madle", pre), ("after-madle", after)] if found is None]
        raise RegistrationError("Expected pre-madle and after-madle microscopy images (.png/.tif): " + ", ".join(missing))
    # Board scans and heat maps are optional. When present, the integration
    # stage uses them to validate the SBD-to-microscopy coordinate chain;
    # missing optional inputs must not prevent the two-image viewer from
    # opening.
    return {"pre": pre, "after": after, "maldi_data": maldi_files[0] if maldi_files else None,
            "board_files": board_files, "heatmaps": heatmaps}


def _attribute_text(attributes: Any, key: str) -> str | None:
    value = attributes.get(key)
    if value is None:
        return None
    if isinstance(value, np.ndarray):
        if value.size == 0:
            return None
        value = value.reshape(-1)[0]
    if isinstance(value, bytes):
        return value.decode("utf-8", errors="replace")
    return str(value)


def inspect_maldi_data(path: Path | None) -> dict[str, Any]:
    """Inspect geometry and normalizations without bulk-loading spectra.

    The spectral workbench reads selected spectra/windows on demand through
    SBDReader. Manual annotations remain separate from the read-only SBD.
    """
    if path is None:
        return {"available": False, "reason": "未找到 MALDI-数据/*.sbd"}
    result: dict[str, Any] = {
        "available": True,
        "path": str(path.resolve()),
        "filename": path.name,
        "format": "sbd",
        "spot_count": None,
        "raster_count": None,
        "rasters": [],
        "value_fields": [],
    }
    try:
        import h5py  # type: ignore

        with h5py.File(path, "r") as handle:
            root_spots = _attribute_text(handle.attrs, "nSpots")
            coordinates = handle.get("Registrations/0/OriginalCoordinates")
            raster_indices = handle.get("MeasurementRasterIndices")
            spot_count = int(root_spots) if root_spots and root_spots.isdigit() else None
            if coordinates is not None and raster_indices is not None:
                original = np.asarray(coordinates[...], dtype=np.int64)
                raster = np.asarray(raster_indices[...], dtype=np.int32).reshape(-1)
                spot_count = int(original.shape[1])
                raster_summaries = []
                for raster_id in np.unique(raster):
                    indices = np.flatnonzero(raster == raster_id)
                    if indices.size == 0:
                        continue
                    raster_summaries.append({
                        "id": int(raster_id),
                        "spot_count": int(indices.size),
                        "x_min": int(original[0, indices].min()),
                        "x_max": int(original[0, indices].max()),
                        "y_min": int(original[1, indices].min()),
                        "y_max": int(original[1, indices].max()),
                    })
                result["rasters"] = raster_summaries
                result["raster_count"] = len(raster_summaries)

            result["spot_count"] = spot_count
            normalizations = handle.get("SpectraGroup/Normalizations")
            if normalizations is not None:
                for normalization_id, group in normalizations.items():
                    values = group.get("Values")
                    if values is None:
                        continue
                    array = np.asarray(values[...], dtype=np.float64)
                    finite = array[np.isfinite(array)]
                    if finite.size == 0:
                        continue
                    result["value_fields"].append({
                        "key": str(normalization_id),
                        "label": _attribute_text(group.attrs, "name") or str(normalization_id),
                        "count": int(finite.size),
                        "min": float(finite.min()),
                        "max": float(finite.max()),
                        "mean": float(finite.mean()),
                    })
    except Exception as error:
        result["available"] = False
        result["reason"] = f"读取 SBD 索引失败：{error}"
    return result


@lru_cache(maxsize=6)
def _load_gray_cached(path: str, modified_ns: int, size: int, max_width: int) -> tuple[np.ndarray, float]:
    source_path = Path(path)
    if is_tiff_path(source_path):
        return load_tiff_gray(source_path, max_width)
    with Image.open(path) as image:
        image = image.convert("L")
        scale = min(1.0, max_width / image.width)
        if scale < 1:
            image = image.resize((round(image.width * scale), round(image.height * scale)), Image.Resampling.LANCZOS)
        pixels = np.asarray(image)
    pixels.flags.writeable = False
    return pixels, scale


def load_gray(path: Path, max_width: int = 8000) -> tuple[np.ndarray, float]:
    """Return a read-only downscaled grayscale copy of an image.

    One import decodes each microscopy PNG at the same width several times;
    decoding a multi-gigapixel file dominates the run, so identical requests
    are served from a small cache keyed by the file's identity.
    """
    stat = path.stat()
    return _load_gray_cached(str(path), stat.st_mtime_ns, stat.st_size, int(max_width))


def downscaled(image: Image.Image, max_width: int, mode: str) -> tuple[Image.Image, float]:
    """Resize to at most ``max_width`` and convert to ``mode``.

    Grayscale sources are resized before conversion: the pixels are the same
    as converting first, without holding a full-resolution colour copy.
    """
    scale = min(1.0, max_width / image.width)
    size = (round(image.width * scale), round(image.height * scale))
    if image.mode == "L":
        return (image.resize(size, Image.Resampling.LANCZOS) if scale < 1 else image).convert(mode), scale
    converted = image.convert(mode)
    return (converted.resize(size, Image.Resampling.LANCZOS) if scale < 1 else converted), scale


def order_quad(points: np.ndarray) -> np.ndarray:
    centre = points.mean(axis=0)
    ordered = points[np.argsort(np.arctan2(points[:, 1] - centre[1], points[:, 0] - centre[0]))]
    # Make the cyclic ordering deterministic.  The first vertex is the one
    # nearest the top-left of the marker; the winding is kept unchanged.
    start = int(np.argmin(ordered[:, 0] + ordered[:, 1]))
    return np.roll(ordered, -start, axis=0)


def _extract_marker_candidates(binary: np.ndarray, shape: tuple[int, int], threshold: int) -> list[dict[str, Any]]:
    contours, hierarchy = cv2.findContours(binary, cv2.RETR_TREE, cv2.CHAIN_APPROX_SIMPLE)
    if hierarchy is None:
        return []
    candidates: list[dict[str, Any]] = []
    for index, contour in enumerate(contours):
        area = cv2.contourArea(contour)
        x, y, width, height = cv2.boundingRect(contour)
        parent_index = hierarchy[0, index, 3]
        if parent_index < 0 or area < 200 or not 0.65 < width / height < 1.4:
            continue
        quad = cv2.approxPolyDP(contour, 0.035 * cv2.arcLength(contour, True), True)
        if len(quad) != 4 or not cv2.isContourConvex(quad):
            continue
        outer = contours[parent_index]
        outer_area = cv2.contourArea(outer)
        perimeter = cv2.arcLength(outer, True)
        circularity = 4 * math.pi * outer_area / max(perimeter * perimeter, 1)
        area_ratio = outer_area / area
        if not 3 < area_ratio < 12:
            continue
        moments = cv2.moments(contour)
        if not moments["m00"]:
            continue
        centre = np.array([moments["m10"] / moments["m00"], moments["m01"] / moments["m00"]])
        # Surface texture inflates the perimeter of a real circle.
        # Check its overall roundness using the convex hull instead.
        # Solidity, complete bounds and a centred hole reject frames,
        # clipped rings and contours joined to background texture.
        hull = cv2.convexHull(outer)
        hull_area = cv2.contourArea(hull)
        hull_perimeter = cv2.arcLength(hull, True)
        hull_circularity = 4 * math.pi * hull_area / max(hull_perimeter ** 2, 1)
        ox, oy, ow, oh = cv2.boundingRect(outer)
        outer_moments = cv2.moments(outer)
        if not outer_moments["m00"]:
            continue
        outer_centre = np.array([outer_moments["m10"], outer_moments["m01"]]) / outer_moments["m00"]
        if not (hull_circularity > 0.85 and outer_area / max(hull_area, 1) > 0.90
                and 0.8 < ow / oh < 1.25
                and ox > 0 and oy > 0
                and ox + ow < shape[1] and oy + oh < shape[0]
                and np.linalg.norm(centre - outer_centre) < 0.1 * min(ow, oh)):
            continue
        candidates.append({"score": circularity, "centre": centre, "corners": quad.reshape(4, 2).astype(float),
                           "area_ratio": float(area_ratio), "threshold": threshold})
    return candidates


def _dedup_markers(candidates: list[dict[str, Any]]) -> list[dict[str, Any]]:
    candidates.sort(key=lambda item: item["score"], reverse=True)
    unique: list[dict[str, Any]] = []
    for item in candidates:
        if all(np.linalg.norm(item["centre"] - seen["centre"]) > 50 for seen in unique):
            unique.append(item)
    return unique


def _subpixel_sample(image: np.ndarray, points: np.ndarray) -> np.ndarray:
    x = points[:, 0].astype(np.float32)
    y = points[:, 1].astype(np.float32)
    return cv2.remap(image, x[None, :], y[None, :],
                     cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)[0]


def _fit_marker_edge(image: np.ndarray, first: np.ndarray, second: np.ndarray,
                     search_radius: float) -> tuple[np.ndarray, float] | None:
    edge = second - first
    length = float(np.linalg.norm(edge))
    if length < 4:
        return None
    tangent = edge / length
    normal = np.array([-tangent[1], tangent[0]])
    sample_count = max(24, round(length * 1.5))
    positions = np.linspace(first + tangent * 0.12 * length,
                            second - tangent * 0.12 * length, sample_count)
    offsets = np.linspace(-search_radius, search_radius, max(9, round(search_radius * 2) + 1))
    samples = np.stack([_subpixel_sample(image, positions + offset * normal) for offset in offsets], axis=1)
    gradients = np.abs(np.diff(samples, axis=1))
    strength = np.median(gradients, axis=0)
    best = int(np.argmax(strength))
    if strength[best] < 1.0:
        return None
    local_offsets = (offsets[:-1] + offsets[1:]) / 2
    step = float(local_offsets[1] - local_offsets[0]) if len(local_offsets) > 1 else 1.0
    # Per-sample peak restricted near the strongest median edge peak keeps
    # crystals and scratches from pulling the fitted line away from the rim.
    row_peaks = np.argmax(gradients, axis=1)
    selected = local_offsets[row_peaks].copy()
    for row in range(gradients.shape[0]):
        idx = int(row_peaks[row])
        if 0 < idx < gradients.shape[1] - 1:
            left, center, right = gradients[row, idx - 1], gradients[row, idx], gradients[row, idx + 1]
            denom = left - 2 * center + right
            if abs(denom) > 1e-6:
                selected[row] += float(np.clip(0.5 * (left - right) / denom, -0.5, 0.5)) * step
    residuals = np.abs(selected - local_offsets[best])
    # Filter gross outliers before fitting, then re-filter once against the line.
    mad = float(np.median(residuals))
    gate = max(1.5 * step, 2.5 * 1.4826 * mad)
    inliers = residuals <= gate
    if int(inliers.sum()) < max(8, sample_count // 4):
        return None
    points = positions[inliers] + selected[inliers, None] * normal
    centre = np.median(points, axis=0)
    _, _, vh = np.linalg.svd(points - centre, full_matrices=False)
    direction = vh[0]
    if np.dot(direction, tangent) < 0:
        direction = -direction
    line_normal = np.array([-direction[1], direction[0]])
    line_dist = np.abs((points - centre) @ line_normal)
    tight = line_dist <= max(1.0 * step, 2.5 * 1.4826 * float(np.median(line_dist)))
    if int(tight.sum()) >= max(8, sample_count // 4):
        points = points[tight]
        centre = points.mean(axis=0)
        _, _, vh = np.linalg.svd(points - centre, full_matrices=False)
        direction = vh[0]
        if np.dot(direction, tangent) < 0:
            direction = -direction
        line_normal = np.array([-direction[1], direction[0]])
    return np.array([line_normal[0], line_normal[1], -line_normal @ centre]), float(strength[best])


def refine_marker_corners(image: np.ndarray, corners: np.ndarray,
                          search_radius: float | None = None) -> np.ndarray:
    """Refine square-hole corners against the unblurred grayscale edges.

    Thresholded contours are deliberately used only for proposal generation. Each
    side is then fitted from robust subpixel normal-gradient peaks on a local
    crop and adjacent fitted lines are intersected, preserving subpixel
    coordinates without letting isolated crystals move a corner or edge.
    """
    points = order_quad(np.asarray(corners, dtype=float))
    side = float(np.mean(np.linalg.norm(np.roll(points, -1, axis=0) - points, axis=1)))
    radius = float(search_radius if search_radius is not None else np.clip(side * .08, 2.0, 12.0))
    pad = int(math.ceil(radius + 4))
    height, width = image.shape[:2]
    x0 = max(0, int(math.floor(points[:, 0].min())) - pad)
    y0 = max(0, int(math.floor(points[:, 1].min())) - pad)
    x1 = min(width, int(math.ceil(points[:, 0].max())) + pad + 1)
    y1 = min(height, int(math.ceil(points[:, 1].max())) + pad + 1)
    roi = image[y0:y1, x0:x1].astype(np.float32)
    origin = np.array([x0, y0], dtype=float)
    local_points = points - origin
    lines: list[np.ndarray] = []
    for index in range(4):
        result = _fit_marker_edge(roi, local_points[index], local_points[(index + 1) % 4], radius)
        if result is None:
            return points
        lines.append(result[0])
    refined = []
    for index in range(4):
        first, second = lines[index - 1], lines[index]
        determinant = first[0] * second[1] - first[1] * second[0]
        if abs(determinant) < 1e-6:
            return points
        refined.append(np.linalg.solve(np.array([[first[0], first[1]],
                                                  [second[0], second[1]]]),
                                       -np.array([first[2], second[2]])))
    result = order_quad(np.asarray(refined, dtype=float) + origin)
    if not np.isfinite(result).all() or np.max(np.linalg.norm(result - points, axis=1)) > 2.5 * radius:
        return points
    return result


def _refine_detected_markers(image: np.ndarray, markers: list[dict[str, Any]]) -> list[dict[str, Any]]:
    refined = []
    for marker in markers:
        corners = refine_marker_corners(image, marker["corners"])
        item = dict(marker, corners=corners, centre=corners.mean(axis=0))
        refined.append(item)
    return refined


def detect_markers(image: np.ndarray) -> list[dict[str, Any]]:
    """Detect a square hole enclosed by a round outer contour in either polarity."""
    blurred = cv2.GaussianBlur(image, (5, 5), 0)
    # Fixed 15-level steps can skip the entire useful contrast range of a
    # dark scan. Keep them for compatibility and sample the occupied range too.
    thresholds = sorted(set(range(35, 221, 15)) |
                        set(int(value) for value in np.percentile(blurred, np.linspace(2, 98, 25))))
    candidates: list[dict[str, Any]] = []
    for threshold in thresholds:
        for polarity in (cv2.THRESH_BINARY, cv2.THRESH_BINARY_INV):
            _, binary = cv2.threshold(blurred, threshold, 255, polarity)
            candidates.extend(_extract_marker_candidates(binary, image.shape, threshold))
    unique = _dedup_markers(candidates)
    if len(unique) >= 2:
        return _refine_detected_markers(image, unique)

    # Fallback 1: median smoothing + morphological opening breaks thin bridges
    # (e.g., matrix crystals or fine scratches) on noisy plate images.
    median = cv2.medianBlur(image, 7)
    kernel_open = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    median_thresholds = sorted(set(range(35, 221, 15)) |
                               set(int(value) for value in np.percentile(median, np.linspace(2, 98, 25))))
    for threshold in median_thresholds:
        for polarity in (cv2.THRESH_BINARY, cv2.THRESH_BINARY_INV):
            _, binary = cv2.threshold(median, threshold, 255, polarity)
            opened = cv2.morphologyEx(binary, cv2.MORPH_OPEN, kernel_open)
            candidates.extend(_extract_marker_candidates(opened, image.shape, threshold))
    unique = _dedup_markers(candidates)
    if len(unique) >= 2:
        return _refine_detected_markers(image, unique)

    # Fallback 2: adaptive thresholding handles uneven shading and rings
    # sitting close to dark scan bands or borders.
    kernel_close = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7))
    for block_size in (201, 401):
        for offset in (-10, 5):
            adaptive = cv2.adaptiveThreshold(
                median, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY, block_size, offset,
            )
            adaptive = cv2.morphologyEx(adaptive, cv2.MORPH_OPEN, kernel_open)
            adaptive = cv2.morphologyEx(adaptive, cv2.MORPH_CLOSE, kernel_close)
            candidates.extend(_extract_marker_candidates(adaptive, image.shape, 0))
            candidates.extend(_extract_marker_candidates(255 - adaptive, image.shape, 0))
    return _refine_detected_markers(image, _dedup_markers(candidates))


def select_two_markers(markers: list[dict[str, Any]], name: str) -> list[dict[str, Any]]:
    if len(markers) < 2:
        raise RegistrationError(f"{name}: fewer than two complete circle-square markers were detected")
    # A partial ring or a scratch can form a plausible square inside a circular
    # contour.  It often appears farther from the real fiducials than either of
    # the two markers we need, so distance alone can prefer a false diagonal.
    # Keep the widest pair among candidates with comparable contour quality.
    scored = [marker for marker in markers if np.isfinite(marker.get("score", 1.0))]
    if len(scored) >= 2:
        best_score = max(float(marker["score"]) for marker in scored)
        quality_floor = max(0.45, 0.72 * best_score)
        reliable = [marker for marker in scored if float(marker["score"]) >= quality_floor]
    else:
        reliable = markers
    pool = reliable if len(reliable) >= 2 else markers
    best = max(((a, b) for i, a in enumerate(pool) for b in pool[i + 1:]),
               key=lambda pair: np.linalg.norm(pair[0]["centre"] - pair[1]["centre"]))
    return sorted(best, key=lambda m: m["centre"][0])


def similarity(source: np.ndarray, target: np.ndarray) -> np.ndarray:
    if source.shape != target.shape or source.shape[0] < 2:
        raise RegistrationError("Similarity fit needs at least two matching landmarks")
    source_c, target_c = source.mean(axis=0), target.mean(axis=0)
    x, y = source - source_c, target - target_c
    denom = float((x * x).sum())
    if denom < 1e-8:
        raise RegistrationError("Marker centres are degenerate")
    a = float((x * y).sum() / denom)
    b = float((x[:, 0] * y[:, 1] - x[:, 1] * y[:, 0]).sum() / denom)
    linear = np.array([[a, -b], [b, a]])
    translation = target_c - linear @ source_c
    return np.array([[linear[0, 0], linear[0, 1], translation[0]],
                     [linear[1, 0], linear[1, 1], translation[1]], [0.0, 0.0, 1.0]])


def transform_points(matrix: np.ndarray, points: np.ndarray) -> np.ndarray:
    """Apply an ``xy`` homogeneous transform to an ``N x 2`` point array.

    The image arrays used by OpenCV are indexed as ``image[y, x]`` while all
    persisted SpatialBridge points are ``[x, y]``.  Keeping this conversion in
    one small function mirrors IMS MicroLink's explicit ``xy``/``yx`` matrix
    variants and prevents accidental transposition when composing the SBD
    coordinate chain.
    """
    array = np.asarray(matrix, dtype=float)
    if array.shape != (3, 3) or not np.isfinite(array).all():
        raise RegistrationError("Coordinate transform must be a finite 3x3 matrix")
    values = np.asarray(points, dtype=float)
    if values.ndim != 2 or values.shape[1] != 2:
        raise RegistrationError("Points must have shape N x 2 in xy order")
    if values.shape[0] == 0:
        return values.astype(float, copy=True)
    homogeneous = np.c_[values, np.ones(len(values))]
    output = homogeneous @ array.T
    denominator = output[:, 2:3]
    with np.errstate(divide="ignore", invalid="ignore"):
        transformed = output[:, :2] / denominator
    transformed[np.abs(denominator[:, 0]) < 1e-12] = np.nan
    return transformed


def scaled_matrix(matrix: np.ndarray, source_scale: float, target_scale: float) -> np.ndarray:
    return np.diag([1 / target_scale, 1 / target_scale, 1]) @ matrix @ np.diag([source_scale, source_scale, 1])


def marker_registration(source: Path, target: Path, label: str, *,
                        source_marker_pair: list[dict[str, Any]] | None = None,
                        allow_reflection: bool = False) -> Registration:
    source_image, source_scale = load_gray(source)
    target_image, target_scale = load_gray(target)
    source_markers = (sorted(source_marker_pair, key=lambda marker: marker["centre"][0])
                      if source_marker_pair is not None
                      else select_two_markers(detect_markers(source_image), source.name))
    target_markers = select_two_markers(detect_markers(target_image), target.name)
    source_corners = [order_quad(np.asarray(marker["corners"], dtype=float)) for marker in source_markers]

    # A transform fitted only to the two marker centres is under-constrained:
    # it cannot see shear, keystone distortion, or the small scale difference
    # between the two ends of a very wide microscopy scan.  Fit the eight
    # square-hole corners instead.  The detector does not guarantee the first
    # vertex or winding direction, so enumerate the finite cyclic/reversed
    # correspondences and retain the candidate with the smallest reprojection
    # error.  This follows SpaceM's grid/landmark idea while keeping the
    # transform explicit in xy homogeneous coordinates as in IMS MicroLink.
    source_points = np.concatenate(source_corners, axis=0).astype(np.float32)
    source_centres = np.array([marker["centre"] for marker in source_markers], dtype=float)
    fit_candidates: list[tuple[float, float, float, int, np.ndarray, np.ndarray, np.ndarray,
                              list[dict[str, Any]]]] = []
    for pairing_index, pairing in enumerate((target_markers, list(reversed(target_markers)))):
        target_corners = [order_quad(np.asarray(marker["corners"], dtype=float)) for marker in pairing]
        centre_target = np.array([marker["centre"] for marker in pairing], dtype=float)
        for reverse in (False, True):
            variants = []
            for corners in target_corners:
                base = corners[::-1] if reverse else corners
                variants.append([np.roll(base, shift, axis=0) for shift in range(4)])
            for first_shift in range(4):
                for second_shift in range(4):
                    target_points = np.concatenate(
                        [variants[0][first_shift], variants[1][second_shift]], axis=0,
                    ).astype(np.float32)
                    candidate_matrix, _ = cv2.findHomography(source_points, target_points, 0)
                    if candidate_matrix is None or candidate_matrix.shape != (3, 3):
                        continue
                    candidate_matrix = np.asarray(candidate_matrix, dtype=float)
                    if not np.isfinite(candidate_matrix).all() or abs(candidate_matrix[2, 2]) < 1e-12:
                        continue
                    candidate_matrix /= candidate_matrix[2, 2]
                    predicted = transform_points(candidate_matrix, source_points.astype(float))
                    if not np.isfinite(predicted).all():
                        continue
                    errors = np.linalg.norm(predicted - target_points, axis=1)
                    transformed_centres = transform_points(candidate_matrix, source_centres)
                    centre_error = np.linalg.norm(transformed_centres - centre_target, axis=1)

                    # Reject a folded or mirrored solution.  A positive local
                    # Jacobian at both anchors keeps a left-to-right scan
                    # left-to-right even when a reversed corner permutation
                    # happens to have a lower raw reprojection error.
                    orientation_determinants = []
                    for centre in source_centres:
                        anchor = transform_points(candidate_matrix, centre[None, :])[0]
                        x_step = transform_points(candidate_matrix, (centre + [1.0, 0.0])[None, :])[0] - anchor
                        y_step = transform_points(candidate_matrix, (centre + [0.0, 1.0])[None, :])[0] - anchor
                        orientation_determinants.append(float(x_step[0] * y_step[1] - x_step[1] * y_step[0]))
                    if not (all(value > 0 for value in orientation_determinants) or
                            (allow_reflection and all(value < 0 for value in orientation_determinants))):
                        continue
                    fit_candidates.append((float(np.median(errors)), float(np.quantile(errors, .95)),
                                           float(np.mean(centre_error)), pairing_index,
                                           candidate_matrix, errors, centre_error, pairing))
    if not fit_candidates:
        raise RegistrationError(f"{label}: unable to fit a homography from marker square corners")
    # Prefer the physically expected left-to-left/right-to-right pairing when
    # it has a valid orientation-preserving solution.  Reversed pairing is a
    # fallback for an explicitly mirrored scan, rather than a result that can
    # win just because a reflected square permutation fits a few pixels better.
    direct_candidates = [item for item in fit_candidates if item[3] == 0]
    eligible = fit_candidates if allow_reflection else (direct_candidates or fit_candidates)
    # Symmetric square holes can make the direct and reversed pairings fit
    # equally well (a 180° rotation about the marker midpoint).  Compare errors
    # at 0.01 px resolution so floating-point noise, which differs between
    # OpenCV/BLAS builds, cannot decide; an exact tie keeps the direct pairing.
    _, _, _, _, matrix_small, residual, centre_errors, selected_pairing = min(
        eligible, key=lambda item: (round(item[0], 2), round(item[1], 2), round(item[2], 2), item[3]),
    )
    matrix = scaled_matrix(matrix_small, source_scale, target_scale)
    source_w, source_h = dimensions(source)
    mapped = transform_points(matrix, np.array([[0, 0], [source_w, 0], [source_w, source_h], [0, source_h]], dtype=float))
    metric = {"marker_count": 2, "centre_rmse_px": float(np.sqrt(np.mean(centre_errors ** 2)) / target_scale),
              "corner_median_px": float(np.median(residual) / target_scale), "corner_p95_px": float(np.quantile(residual, .95) / target_scale),
              "threshold": "regional", "validation": "eight square-hole corners fitted and reprojection-checked",
              "fit_points": 8, "pairing": "left-to-left/right-to-right" if selected_pairing is target_markers else "left-to-right/right-to-left",
              "coordinate_order": "xy"}
    return Registration(label, matrix.tolist(), "passed", "two-marker homography", metric,
                        [float(mapped[:, 0].min()), float(mapped[:, 1].min()), float(mapped[:, 0].max()), float(mapped[:, 1].max())])


def sift_registration(source: Path, target: Path) -> dict[str, Any]:
    """Auxiliary board/heat proof, restricted to image texture rather than legends."""
    first, first_scale = load_gray(source, 5000)
    second, second_scale = load_gray(target, 5000)
    sift = cv2.SIFT_create(nfeatures=16000)
    keys_a, desc_a = sift.detectAndCompute(first, None)
    keys_b, desc_b = sift.detectAndCompute(second, None)
    if desc_a is None or desc_b is None:
        raise RegistrationError("No SIFT descriptors found for board auxiliary alignment")
    matches = cv2.BFMatcher().knnMatch(desc_a, desc_b, k=2)
    good = [m for m, n in matches if m.distance < .70 * n.distance]
    if len(good) < 12:
        raise RegistrationError("Too few independent board/heat texture matches")
    src = np.float32([keys_a[m.queryIdx].pt for m in good])
    dst = np.float32([keys_b[m.trainIdx].pt for m in good])
    homography, mask = cv2.findHomography(src, dst, cv2.RANSAC, 2.0)
    if homography is None or mask is None or int(mask.sum()) < 12:
        raise RegistrationError("Board/heat RANSAC did not find a stable transform")
    valid = mask.ravel().astype(bool)
    predicted = cv2.perspectiveTransform(src[:, None, :], homography)[:, 0, :]
    error = np.linalg.norm(predicted - dst, axis=1)[valid] / second_scale
    return {"matches": len(good), "inliers": int(valid.sum()), "inlier_ratio": float(valid.mean()),
            "median_reprojection_px": float(np.median(error)), "p95_reprojection_px": float(np.quantile(error, .95)),
            "matrix": scaled_matrix(homography, first_scale, second_scale).tolist()}


def extract_heat_text(path: Path) -> str | None:
    # Keep OCR optional. The file name and raw image remain the authoritative saved provenance.
    try:
        import pytesseract  # type: ignore
        with Image.open(path) as image:
            # The in-image m/z label is at the lower right, before the colour bar.
            crop = image.crop((int(image.width * .70), int(image.height * .90), image.width, image.height)).convert("L")
            crop = crop.resize((crop.width * 4, crop.height * 4), Image.Resampling.BICUBIC)
            result = pytesseract.image_to_string(crop, config="--psm 6")
            match = re.search(r"([0-9]{3}(?:\.?[0-9]{3,5}))\s*m/z", result.replace("\\", " "), flags=re.IGNORECASE)
            if not match:
                return None
            value = match.group(1)
            return value if "." in value else f"{value[:3]}.{value[3:]}"
    except Exception:
        return None


def heat_layout_check(paths: list[Path]) -> dict[str, Any]:
    if len(paths) < 2:
        return {"same_layout": True, "reason": "one heat-map"}
    arrays = []
    for path in paths:
        with Image.open(path) as image:
            arrays.append(np.asarray(image.convert("RGB").crop((0, 0, image.width, int(image.height * .4)))))
    base = arrays[0]
    comparisons = [float(np.mean(np.all(base == item, axis=2))) if item.shape == base.shape else 0.0 for item in arrays[1:]]
    return {"same_layout": all(value > .995 for value in comparisons), "top_optical_pixel_identity": comparisons,
            "reason": "upper optical background compared; colored signal, legend, and labels excluded"}


def write_validation_artifacts(project_dir: Path, pre: Path, after: Path,
                               after_matrix: list[list[float]]) -> list[str]:
    """Save compact, reproducible inspection overlays separate from the read-only sources."""
    artifact_dir = project_dir / "validation"
    artifact_dir.mkdir(parents=True, exist_ok=True)
    with Image.open(pre) as image:
        pre_image, pre_scale = downscaled(image, 1800, "L")
        preview_size = pre_image.size
        pre_preview = np.asarray(pre_image)

    def warped(path: Path, matrix: list[list[float]]) -> np.ndarray:
        with Image.open(path) as image:
            source, source_scale = downscaled(image, 1800, "RGBA")
            source_preview = np.asarray(source)
        preview_matrix = np.diag([pre_scale, pre_scale, 1]) @ np.asarray(matrix) @ np.diag([1 / source_scale, 1 / source_scale, 1])
        return cv2.warpPerspective(source_preview, preview_matrix, preview_size, flags=cv2.INTER_AREA,
                                   borderMode=cv2.BORDER_CONSTANT, borderValue=(0, 0, 0, 0))

    overlay = warped(after, after_matrix)
    base = cv2.cvtColor(pre_preview, cv2.COLOR_GRAY2RGBA)
    alpha = overlay[:, :, 3:4].astype(float) / 255
    composite = (base * (1 - alpha * .45) + overlay * alpha * .45).astype(np.uint8)
    destination = artifact_dir / "pre_after_overlay.png"
    Image.fromarray(composite).save(destination)
    return [str(destination.relative_to(project_dir))]


def build_project(source_dir: Path, project_dir: Path, progress: Callable[[str], None] | None = None,
                  input_manifest: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    def update(stage: str) -> None:
        if progress:
            progress(stage)

    update("扫描来源文件")
    files = find_inputs(source_dir, input_manifest)
    project_dir.mkdir(parents=True, exist_ok=True)
    cache_dir = project_dir / "cache"
    cache_dir.mkdir(parents=True, exist_ok=True)
    raw_pre, raw_after = files["pre"], files["after"]
    maldi_path = files.get("maldi_data")
    assert isinstance(raw_pre, Path) and isinstance(raw_after, Path)
    labels = files.get("labels") or {}
    channels = files.get("channels") or {}

    def materialize_png(key: str, path: Path, channel: int | None = None) -> tuple[Path, str]:
        label = labels.get(key) or path.name
        if not is_tiff_path(path):
            return path, label
        update(f"转换 {key} OME-TIFF（应用 LUT）并压缩为 PNG")
        digest = file_hash(path)[:16]
        channel_tag = f"ch{channel}" if channel is not None else "auto"
        converted = cache_dir / f"{key}-{digest}-{channel_tag}-v2.png"
        if not converted.is_file():
            convert_tiff_to_png(path, converted, channel=channel)
        return converted, label

    pre, pre_label = materialize_png("pre", raw_pre, channels.get("pre"))
    after, after_label = materialize_png("after", raw_after, channels.get("after"))
    heatmaps: list[Path] = []
    for idx, hm_path in enumerate(files.get("heatmaps", [])):
        if not isinstance(hm_path, Path):
            continue
        if is_tiff_path(hm_path):
            update(f"转换热图 TIFF 为 PNG：{hm_path.name}")
            converted_hm = cache_dir / f"heatmap-v2-{idx}-{file_hash(hm_path)[:16]}-{png_filename_for_tiff(hm_path.name)}"
            if not converted_hm.is_file():
                convert_tiff_to_png(hm_path, converted_hm)
            heatmaps.append(converted_hm)
        else:
            heatmaps.append(hm_path)

    source_objects: list[Source] = []
    update("生成多级图像瓦片")
    for key, role, path, label in [
        ("pre", "microscopy_pre", pre, pre_label),
        ("after", "microscopy_after", after, after_label),
    ]:
        with Image.open(path) as image:
            width, height = image.size
            calibration = png_calibration(image)
        source_sha256 = file_hash(path)
        preview_path, preview_scale = make_browser_preview(path, cache_dir)
        pyramid = build_tile_pyramid(
            path,
            project_dir / "pyramids" / f"{key}-{source_sha256[:16]}",
            source_sha256,
            progress=lambda completed, total, label=key: update(f"生成 {label} 高清瓦片（{completed}/{total}）"),
        )
        source_objects.append(Source(key, role, str(path.resolve()), width, height, source_sha256, label,
                                     spatial_calibration=calibration,
                                     preview_path=("project://" + Path(preview_path).resolve().relative_to(project_dir.resolve()).as_posix()) if preview_path else None,
                                     preview_scale=preview_scale,
                                     tile_pyramid_path="project://" + Path(pyramid["path"]).resolve().relative_to(project_dir.resolve()).as_posix(),
                                     tile_pyramid_max_level=int(pyramid["max_level"])))
    update("检测锚点并计算配准")
    pre_identity = Registration("pre", np.eye(3).tolist(), "passed", "reference identity", {"threshold": "regional"},
                                [0, 0, dimensions(pre)[0], dimensions(pre)[1]])
    after_to_pre = marker_registration(after, pre, "after")
    registrations = [pre_identity, after_to_pre]
    update("读取 MALDI 数据索引")
    maldi_data = inspect_maldi_data(maldi_path if isinstance(maldi_path, Path) else None)
    update("生成验证叠加图")
    artifacts = write_validation_artifacts(project_dir, pre, after, after_to_pre.matrix)
    update("建立 SBD 与显微图坐标对应关系")
    from .integration import build_spatial_mapping

    try:
        spatial_mapping, pit_artifact = build_spatial_mapping(
            project_dir, pre, after, maldi_path if isinstance(maldi_path, Path) else None,
            [item for item in files.get("board_files", []) if isinstance(item, Path)],
            heatmaps,
            after_to_pre.matrix, progress=update,
        )
    except Exception as error:
        # Optional integration must not make the basic two-image viewer
        # unusable. Preserve the failure in the report for review.
        spatial_mapping, pit_artifact = {"available": False, "status": "unavailable",
                                         "reason": f"建立 SBD 坐标链失败：{error}",
                                         "mapped_spot_count": 0, "candidate_count": 0,
                                         "detected_pit_count": 0}, None
    if pit_artifact:
        if isinstance(pit_artifact, list):
            artifacts.extend(pit_artifact)
        else:
            artifacts.append(pit_artifact)
    if spatial_mapping.get("available"):
        primary_raster = int(spatial_mapping.get("primary_raster", 0))
        calibration_version = spatial_mapping.get("calibration_version", "旧版")
        if spatial_mapping.get("status") == "calibrated" and spatial_mapping.get("coordinate_model"):
            model = spatial_mapping["coordinate_model"]
            if (spatial_mapping.get("registration_review") or {}).get("selected_id"):
                model_text = f"全幅光学网格已按人工确认候选及 {model.get('model_type')} degree {model.get('degree')} 拟合，校准版本 {calibration_version}。"
            else:
                model_text = f"全幅光学网格已按 {model.get('model_type')} degree {model.get('degree')} 拟合，校准版本 {calibration_version}。"
        elif (spatial_mapping.get("registration_review") or {}).get("geometry_passed") and not (spatial_mapping.get("registration_review") or {}).get("selected_id"):
            model_text = f"{spatial_mapping.get('quality', '几何拟合已通过，但网格身份待确认')}。"
        else:
            model_text = "矩阵坐标链可回算，但全幅图像身份/几何验证未通过，当前结果需复核。"
        limitations = [f"SBD raster {primary_raster} 的坐标链已通过板图→热图→显微图和 OriginalCoordinates 一致性验证。",
                       "其他 raster 若位于当前显微 PNG 覆盖范围外会保持未映射，不强行投影。",
                       model_text,
                       "灼烧坑检测先从全幅清晰方坑恢复相邻行列，再用 SpaceM 的尺度化局部响应确认节点；模糊区域保留网格候选，不逐点改写 20 μm 方框。",
                       "自动值来自所选 SBD normalization 字段；人工赋值单独保存，不会改写原始 SBD。"]
    else:
        limitations = ["当前没有建立 SBD→显微图坐标链，自动灼烧坑检测和自动取值不可用。",
                       "当前为区域级前后图像对齐，不承诺细胞尺度精度。",
                       "灼烧坑上的数值由用户人工录入，单独保存，不会改写原始 SBD。"]
    limitations.append("导入时读取 SBD 坐标和 normalization 数值；关联完整 SBD 后可在质谱面板按需读取单点光谱和质量窗口强度。")
    report = {"schema_version": 7, "common_coordinate_layer": "pre", "sources": [serialize(item) for item in source_objects],
              "registrations": [serialize(item) for item in registrations], "maldi_data": maldi_data,
              "spatial_mapping": spatial_mapping,
              "validation_artifacts": artifacts,
              "limitations": limitations}
    (project_dir / "report.json").write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    return report
