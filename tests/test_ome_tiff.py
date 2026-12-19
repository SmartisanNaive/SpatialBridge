import gzip
import hashlib
import io
import json
from pathlib import Path
import struct
import time

import cv2
import numpy as np
from PIL import Image
import pytest
import tifffile
from fastapi.testclient import TestClient

from spatialbridge import app as app_module
from spatialbridge import ome_tiff
from spatialbridge.registration import build_project, find_inputs
from spatialbridge.storage import Store


def _build_nikon_lut_tag(*, global_range=(0, 65535, 1.0), components=()):
    comp_xml = "".join(
        f'<a{idx:02d} runtype="CLxListVariant">'
        f'<uiMinSrc runtype="lx_uint32" value="{low}"/>'
        f'<uiMaxSrc runtype="lx_uint32" value="{high}"/>'
        f'<dGammaSrc runtype="double" value="{gamma:.6f}"/>'
        f"</a{idx:02d}>"
        for idx, (low, high, gamma) in enumerate(components)
    )
    xml_text = (
        '<variant version="1.0"><no_name runtype="CLxListVariant">'
        '<m_sLutParam runtype="CLxListVariant">'
        f'<uiMinSrc runtype="lx_uint32" value="{global_range[0]}"/>'
        f'<uiMaxSrc runtype="lx_uint32" value="{global_range[1]}"/>'
        f'<dGammaSrc runtype="double" value="{global_range[2]:.6f}"/>'
        f'<uiLutComponentCount runtype="lx_uint32" value="{len(components)}"/>'
        f'<sCompLutParam runtype="CLxListVariant">{comp_xml}</sCompLutParam>'
        "</m_sLutParam></no_name></variant>"
    )
    xml_bytes = xml_text.encode("utf-16le") + b"\x00\x00"
    name_bytes = "LUTDataV1_0".encode("utf-16le")
    header_size = 4 + 4 + len(name_bytes) + 8
    return (
        struct.pack("<II", 1, len("LUTDataV1_0"))
        + name_bytes
        + struct.pack("<II", len(xml_bytes), header_size)
        + xml_bytes
    )


def _draw_two_markers_uint16(width=1000, height=400, bg=1000, fg=2000):
    img = np.full((height, width), bg, dtype=np.uint16)
    for cx, cy in ((180, 200), (820, 200)):
        cv2.circle(img, (cx, cy), 110, int(fg), -1)
        cv2.rectangle(img, (cx - 42, cy - 42), (cx + 42, cy + 42), int(bg), -1)
    return img


def test_inspect_tiff_prefers_brightfield_channel_and_validates_bounds(tmp_path):
    ome_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<OME xmlns="http://www.openmicroscopy.org/Schemas/OME/2015-01">'
        '<Image ID="Image:0"><Pixels DimensionOrder="XYCZT" ID="Pixels:0" '
        'SizeC="2" SizeT="1" SizeX="64" SizeY="48" SizeZ="1" Type="uint16">'
        '<Channel Color="16711680" ID="Channel:0" Name="TCRED"/>'
        '<Channel Color="16777215" ID="Channel:1" Name="BF"/>'
        "</Pixels></Image></OME>"
    )
    data = np.zeros((2, 48, 64), dtype=np.uint16)
    data[0] = 100
    data[1] = 2000
    path = tmp_path / "multi.ome.tif"
    tifffile.imwrite(path, data, description=ome_xml, metadata=None)

    info = ome_tiff.inspect_tiff(path)
    assert info["width"] == 64
    assert info["height"] == 48
    assert info["channel_count"] == 2
    assert info["default_channel"] == 1
    assert info["channels"][0]["name"] == "TCRED"
    assert info["channels"][1]["is_brightfield"] is True

    with pytest.raises(ome_tiff.TiffConversionError, match="超出范围"):
        ome_tiff.convert_tiff_to_png(path, tmp_path / "bad.png", channel=2)


def test_nikon_component_and_global_lut_conversion(tmp_path):
    # Case 1: Multi-channel component LUT
    ome_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<OME xmlns="http://www.openmicroscopy.org/Schemas/OME/2015-01">'
        '<Image ID="Image:0"><Pixels DimensionOrder="XYCZT" ID="Pixels:0" '
        'SizeC="2" SizeT="1" SizeX="32" SizeY="24" SizeZ="1" Type="uint16">'
        '<Channel Color="16777215" ID="Channel:0" Name="BF"/>'
        '<Channel Color="16711680" ID="Channel:1" Name="TCRED"/>'
        "</Pixels></Image></OME>"
    )
    data = np.zeros((2, 24, 32), dtype=np.uint16)
    data[0, :, :16] = 1000
    data[0, :, 16:] = 3000
    data[1, :, :] = 4000
    lut_tag = _build_nikon_lut_tag(global_range=(0, 65535, 1.0), components=[(1000, 5000, 1.0), (2000, 6000, 1.0)])
    multi_path = tmp_path / "nikon_multi.ome.tif"
    tifffile.imwrite(multi_path, data, description=ome_xml, metadata=None, extratags=[(65332, "B", len(lut_tag), lut_tag, True)])

    out_bf = tmp_path / "bf.png"
    info_bf = ome_tiff.convert_tiff_to_png(multi_path, out_bf)
    assert info_bf["channel"] == 0
    assert info_bf["lut_source"] == "nikon_component_lut"
    with Image.open(out_bf) as im:
        assert im.mode == "L"
        arr = np.asarray(im)
        assert arr[0, 0] == 0
        assert arr[0, 20] == 128  # (3000 - 1000) / 4000 * 255 = 127.5 -> 128

    out_ch1 = tmp_path / "ch1.png"
    info_ch1 = ome_tiff.convert_tiff_to_png(multi_path, out_ch1, channel=1)
    assert info_ch1["channel"] == 1
    with Image.open(out_ch1) as im:
        assert np.asarray(im)[0, 0] == 128  # (4000 - 2000) / 4000 * 255 = 127.5 -> 128

    # Case 2: Single-channel global m_sLutParam LUT when component is default 0..65535
    single = np.full((24, 32), 10000, dtype=np.uint16)
    global_tag = _build_nikon_lut_tag(global_range=(0, 20000, 1.0), components=[(0, 65535, 1.0)])
    single_path = tmp_path / "nikon_single.ome.tif"
    tifffile.imwrite(single_path, single, metadata=None, extratags=[(65332, "B", len(global_tag), global_tag, True)])
    out_single = tmp_path / "single.png"
    info_single = ome_tiff.convert_tiff_to_png(single_path, out_single)
    assert info_single["lut_source"] == "nikon_global_lut"
    with Image.open(out_single) as im:
        assert np.asarray(im)[0, 0] == 128  # 10000 / 20000 * 255 = 127.5 -> 128


def test_colormap_lut_and_streaming_strip_or_tiled_tiff(tmp_path, monkeypatch):
    # Indexed palette TIFF with ColorMap
    indices = np.zeros((24, 32), dtype=np.uint8)
    indices[:, 16:] = 1
    colormap = np.zeros((3, 256), dtype=np.uint16)
    colormap[:, 0] = [10 * 257, 20 * 257, 30 * 257]
    colormap[:, 1] = [200 * 257, 50 * 257, 10 * 257]
    pal_path = tmp_path / "palette.tif"
    tifffile.imwrite(pal_path, indices, colormap=colormap)
    pal_png = tmp_path / "palette.png"
    pal_info = ome_tiff.convert_tiff_to_png(pal_path, pal_png)
    assert pal_info["mode"] == "RGB"
    with Image.open(pal_png) as im:
        arr = np.asarray(im)
        assert tuple(arr[0, 0]) == (10, 20, 30)
        assert tuple(arr[0, 20]) == (200, 50, 10)

    # Streaming strip & tiled uint16 conversion
    monkeypatch.setattr(ome_tiff, "STREAM_PIXEL_THRESHOLD", 100)
    ramp = (np.arange(64 * 96, dtype=np.uint16).reshape(64, 96) * 5)
    lut_tag = _build_nikon_lut_tag(global_range=(0, 64 * 96 * 5, 1.0), components=[(0, 65535, 1.0)])
    strip_tif = tmp_path / "strip.tif"
    tiled_tif = tmp_path / "tiled.tif"
    tifffile.imwrite(strip_tif, ramp, rowsperstrip=16, extratags=[(65332, "B", len(lut_tag), lut_tag, True)])
    tifffile.imwrite(tiled_tif, ramp, tile=(32, 32), extratags=[(65332, "B", len(lut_tag), lut_tag, True)])

    ome_tiff.convert_tiff_to_png(strip_tif, tmp_path / "strip.png")
    ome_tiff.convert_tiff_to_png(tiled_tif, tmp_path / "tiled.png")
    with Image.open(tmp_path / "strip.png") as a, Image.open(tmp_path / "tiled.png") as b:
        assert a.size == (96, 64) and a.mode == "L"
        assert np.array_equal(np.asarray(a), np.asarray(b))


def test_upload_ome_tiff_converts_compresses_and_registers(tmp_path):
    ome_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<OME xmlns="http://www.openmicroscopy.org/Schemas/OME/2015-01">'
        '<Image ID="Image:0"><Pixels DimensionOrder="XYCZT" ID="Pixels:0" '
        'PhysicalSizeX="0.25" PhysicalSizeY="0.5" SizeC="2" SizeT="1" SizeX="1000" SizeY="400" SizeZ="1" Type="uint16">'
        '<Channel Color="16711680" ID="Channel:0" Name="TCRED"/>'
        '<Channel Color="16777215" ID="Channel:1" Name="BF"/>'
        "</Pixels></Image></OME>"
    )
    bf_layer = _draw_two_markers_uint16(1000, 400, bg=1000, fg=2000)
    fl_layer = np.zeros((400, 1000), dtype=np.uint16)
    stack = np.stack([fl_layer, bf_layer], axis=0)
    # Tight LUT turns subtle 1000..2000 contrast into full 0..255 marker contrast.
    lut_tag = _build_nikon_lut_tag(components=[(0, 65535, 1.0), (1000, 2000, 1.0)])

    pre_tif = tmp_path / "pre_scan.ome.tif"
    after_tif = tmp_path / "after_scan.ome.tif"
    tifffile.imwrite(pre_tif, stack, description=ome_xml, metadata=None, extratags=[(65332, "B", len(lut_tag), lut_tag, True)])
    tifffile.imwrite(after_tif, stack, description=ome_xml, metadata=None, extratags=[(65332, "B", len(lut_tag), lut_tag, True)])

    pre_bytes = pre_tif.read_bytes()
    after_bytes = after_tif.read_bytes()

    data_dir = tmp_path / "data"
    with TestClient(app_module.create_app(data_dir)) as client:
        upload = client.post("/api/uploads", json={
            "project_name": "OME测试项目",
            "files": [
                {"role": "pre", "filename": pre_tif.name, "size": len(pre_bytes)},
                {"role": "after", "filename": after_tif.name, "size": len(after_bytes), "channel": 1},
            ],
        })
        assert upload.status_code == 201
        session = upload.json()
        assert session["files"][0]["channel"] is None
        assert session["files"][1]["channel"] == 1

        for item, raw in zip(session["files"], (pre_bytes, after_bytes), strict=True):
            digest = hashlib.sha256(raw).hexdigest()
            resp = client.put(
                f"/api/uploads/{session['id']}/files/{item['id']}/chunks/0",
                content=gzip.compress(raw),
                headers={"Content-Encoding": "gzip", "X-Chunk-SHA256": digest},
            )
            assert resp.status_code == 200

        completed = client.post(f"/api/uploads/{session['id']}/complete")
        assert completed.status_code == 202
        project_id = completed.json()["id"]

        deadline = time.monotonic() + 30
        while True:
            response = client.get(f"/api/projects/{project_id}")
            assert response.status_code == 200, response.text
            project = response.json()
            if project["status"] in {"ready", "failed"}:
                break
            assert time.monotonic() < deadline, f"Project processing timed out: {project}"
            time.sleep(0.02)
        assert project["status"] == "ready", project.get("error")
        report = project["report"]
        assert report["sources"][0]["spatial_calibration"] == {
            "source": "ome", "pixel_size_x_um": 0.25, "pixel_size_y_um": 0.5,
        }
        assert report["sources"][0]["label"] == "pre_scan.ome.tif"
        assert report["sources"][0]["path"].endswith(".png")
        assert report["registrations"][1]["status"] == "passed"

        # Original raw TIFFs were replaced by compressed PNGs inside uploads storage.
        upload_files_dir = data_dir / "uploads" / session["id"] / "files"
        assert not list(upload_files_dir.rglob("*.tif"))
        pngs = list(upload_files_dir.rglob("*.png"))
        assert len(pngs) == 2
        assert sum(p.stat().st_size for p in pngs) < len(pre_bytes) + len(after_bytes)

        tile = client.get(f"/api/projects/{project_id}/layers/after/tiles/0/0/0.png")
        assert tile.status_code == 200
        assert tile.headers["content-type"] == "image/png"


def test_directory_import_supports_ome_tiff_read_only(tmp_path, monkeypatch):
    # Reproduce Windows' legacy default encoding even on UTF-8 hosts.
    original_write_text = Path.write_text

    def write_text(path, data, encoding=None, errors=None, newline=None):
        return original_write_text(path, data, encoding=encoding or "cp1252", errors=errors, newline=newline)

    monkeypatch.setattr(Path, "write_text", write_text)
    source_dir = tmp_path / "source"
    micro = source_dir / "MALDI-显微图"
    micro.mkdir(parents=True)
    bf = _draw_two_markers_uint16(1000, 400, bg=1000, fg=2000)
    lut_tag = _build_nikon_lut_tag(global_range=(1000, 2000, 1.0), components=[(0, 65535, 1.0)])
    pre_path = micro / "pre-madle.ome.tif"
    after_path = micro / "after-madle.ome.tif"
    tifffile.imwrite(pre_path, bf, extratags=[(65332, "B", len(lut_tag), lut_tag, True)])
    tifffile.imwrite(after_path, bf, extratags=[(65332, "B", len(lut_tag), lut_tag, True)])

    inputs = find_inputs(source_dir)
    assert inputs["pre"] == pre_path
    assert inputs["after"] == after_path

    project_dir = tmp_path / "project"
    report = build_project(source_dir, project_dir)
    assert json.loads((project_dir / "report.json").read_text(encoding="utf-8")) == report
    assert report["registrations"][1]["status"] == "passed"
    assert report["sources"][0]["label"] == "pre-madle.ome.tif"
    assert Path_is_inside(report["sources"][0]["path"], project_dir)
    # Source directory remains untouched and strictly read-only.
    assert sorted(p.name for p in micro.iterdir()) == ["after-madle.ome.tif", "pre-madle.ome.tif"]


def Path_is_inside(path_str: str, root) -> bool:
    from pathlib import Path
    return Path(path_str).resolve().is_relative_to(root.resolve())


def test_heatmap_endpoint_accepts_tiff_with_colormap(tmp_path, monkeypatch):
    data_dir = tmp_path / "data"
    project_dir = data_dir / "projects" / "p_tiff_hm"
    project_dir.mkdir(parents=True)
    reference = tmp_path / "ref.png"
    Image.new("RGB", (24, 24), (100, 100, 100)).save(reference, "PNG")
    np.savez_compressed(
        project_dir / "spots.npz",
        spot_id=np.arange(12),
        raster=np.zeros(12, dtype=int),
        world_x=np.arange(12) + 2,
        world_y=np.full(12, 3),
        mapped=np.ones(12, dtype=bool),
    )
    store = Store(data_dir)
    store.create_project("p_tiff_hm", str(tmp_path), "热图TIFF测试", "directory")
    store.update_project("p_tiff_hm", "ready", {"report": {"spatial_mapping": {
        "available": True, "spot_cache": "spots.npz", "primary_raster": 0,
        "heatmap": {"path": str(reference)}, "matrices": {"world_to_heat": np.eye(3).tolist()},
    }}})
    store.close()

    monkeypatch.setattr(
        app_module,
        "match_heatmap",
        lambda _s, _r: {"matrix": np.eye(3), "mirrored": False, "rotation_degrees": 0,
                        "inliers": 80, "error_p95_px": 0.1, "coverage": 0.8},
    )

    indices = np.full((24, 24), 1, dtype=np.uint8)
    colormap = np.zeros((3, 256), dtype=np.uint16)
    colormap[:, 1] = [15 * 257, 140 * 257, 220 * 257]
    hm_buf = io.BytesIO()
    tifffile.imwrite(hm_buf, indices, colormap=colormap)

    with TestClient(app_module.create_app(data_dir)) as client:
        res = client.post(
            "/api/projects/p_tiff_hm/heatmap",
            data={"label": "TIFF 热图"},
            files={"file": ("ion_map.ome.tif", hm_buf.getvalue(), "image/tiff")},
        )
        assert res.status_code == 200
        assert res.json()["available"] is True
        colors = client.get("/api/projects/p_tiff_hm/heatmap/colors?raster=0").json()["items"]
        assert colors[0] == [0, 15, 140, 220]


def test_lzw_multichannel_ome_tiff_with_tiffframe_and_plain_multipage_tiff(tmp_path):
    # 1. LZW-compressed multi-channel OME-TIFF (tifffile wraps channel 1 as TiffFrame)
    ome_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<OME xmlns="http://www.openmicroscopy.org/Schemas/OME/2015-01">'
        '<Image ID="Image:0"><Pixels DimensionOrder="XYCZT" ID="Pixels:0" '
        'SizeC="2" SizeT="1" SizeX="64" SizeY="48" SizeZ="1" Type="uint16">'
        '<Channel Color="16777215" ID="Channel:0" Name="BF"/>'
        '<Channel Color="16711680" ID="Channel:1" Name="TCRED"/>'
        "</Pixels></Image></OME>"
    )
    stack = np.zeros((2, 48, 64), dtype=np.uint16)
    stack[0] = 3000
    stack[1] = 5000
    lut_tag = _build_nikon_lut_tag(components=[(1000, 5000, 1.0), (2000, 8000, 1.0)])
    lzw_path = tmp_path / "lzw_multi.ome.tif"
    with tifffile.TiffWriter(lzw_path) as writer:
        writer.write(stack[0], description=ome_xml, compression="lzw", metadata=None)
        writer.write(stack[1], compression="lzw", extratags=[(65332, "B", len(lut_tag), lut_tag, True)], metadata=None)

    info = ome_tiff.inspect_tiff(lzw_path)
    assert info["channel_count"] == 2
    assert info["default_channel"] == 0

    out0 = tmp_path / "lzw_ch0.png"
    res0 = ome_tiff.convert_tiff_to_png(lzw_path, out0, channel=0)
    assert res0["lut_source"] == "nikon_component_lut"
    with Image.open(out0) as im:
        assert np.asarray(im)[0, 0] == 128

    out1 = tmp_path / "lzw_ch1.png"
    res1 = ome_tiff.convert_tiff_to_png(lzw_path, out1, channel=1)
    assert res1["lut_source"] == "nikon_component_lut"
    with Image.open(out1) as im:
        assert np.asarray(im)[0, 0] == 128

    # 2. Plain non-OME multi-page TIFF (e.g. exported from Nikon ND2 as regular .tif)
    plain_desc = "Metadata:\nPlane #1:\n Name: FITC\nPlane #2:\n Name: BF\n"
    plain_path = tmp_path / "regular_nikon_export.tif"
    with tifffile.TiffWriter(plain_path) as writer:
        writer.write(np.full((32, 40), 4000, dtype=np.uint16), description=plain_desc, compression="lzw")
        writer.write(np.full((32, 40), 12000, dtype=np.uint16), compression="lzw")

    plain_info = ome_tiff.inspect_tiff(plain_path)
    assert plain_info["channel_count"] == 2
    assert plain_info["default_channel"] == 1
    assert plain_info["channels"][0]["name"] == "FITC"
    assert plain_info["channels"][1]["is_brightfield"] is True

    plain_png = tmp_path / "regular_bf.png"
    plain_res = ome_tiff.convert_tiff_to_png(plain_path, plain_png)
    assert plain_res["channel"] == 1
    assert plain_res["width"] == 40 and plain_res["height"] == 32


def test_convert_tiff_to_png_reports_monotonic_streaming_progress(tmp_path, monkeypatch):
    monkeypatch.setattr(ome_tiff, "STREAM_PIXEL_THRESHOLD", 100)
    src = tmp_path / "striped.tif"
    dst = tmp_path / "striped.png"
    data = np.arange(120 * 40, dtype=np.uint16).reshape(120, 40)
    with tifffile.TiffWriter(src) as writer:
        writer.write(data, rowsperstrip=4)
    seen: list[float] = []
    ome_tiff.convert_tiff_to_png(src, dst, progress=seen.append)
    assert dst.is_file()
    assert len(seen) >= 5
    assert seen[0] > 0.0
    assert seen[-1] == 1.0
    assert seen == sorted(seen)


@pytest.mark.parametrize('threshold', [0, 10000])
@pytest.mark.parametrize('calibrated', [True, False])
def test_nikon_calibration_roundtrip(tmp_path, monkeypatch, threshold, calibrated):
    from spatialbridge.calibration import png_calibration, PNG_KEY

    monkeypatch.setattr(ome_tiff, 'STREAM_PIXEL_THRESHOLD', threshold)
    scale = 0.21180103443061735
    app = 'NIS-Elements AR'.encode('utf-16le')
    meta = ('dCalibration\0'.encode('utf-16le') + struct.pack('<d', scale)
            + 'bCalibrated\0'.encode('utf-16le') + bytes([calibrated]))
    tags = [(65326, 'd', 1, scale, True), (65331, 'B', len(meta), meta, True),
            (65332, 'B', len(app), app, True)]
    src, dst = tmp_path / 'raw.tif', tmp_path / 'converted.png'
    data = np.arange(400, dtype=np.uint8).reshape(20, 20)
    tifffile.imwrite(src, data, extratags=tags, resolution=(72, 72))
    result = ome_tiff.convert_tiff_to_png(src, dst)
    with Image.open(dst) as image:
        assert np.array_equal(np.asarray(image), data)
        assert png_calibration(image) == result['spatial_calibration']
        if calibrated:
            assert image.info['dpi'] == pytest.approx((25400 / scale,) * 2)
            assert json.loads(image.info[PNG_KEY]) == {
                'pixel_size_x_um': scale, 'pixel_size_y_um': scale, 'source': 'nikon_nis_elements',
            }
        else:
            assert 'dpi' not in image.info and PNG_KEY not in image.info


@pytest.mark.parametrize('unit,expected', [('INCH', (5.291666666666667, 3.96875)),
                                           ('CENTIMETER', (10000 / 4800, 10000 / 6400)), ('NONE', None)])
def test_tiff_resolution_units(tmp_path, unit, expected):
    from spatialbridge.calibration import png_calibration

    src, dst = tmp_path / 'board.tif', tmp_path / 'board.png'
    tifffile.imwrite(src, np.zeros((10, 12, 3), np.uint8), resolution=(4800, 6400), resolutionunit=unit)
    ome_tiff.convert_tiff_to_png(src, dst)
    with Image.open(dst) as image:
        cal = png_calibration(image)
        if expected:
            assert (cal['pixel_size_x_um'], cal['pixel_size_y_um']) == expected
        else:
            assert cal is None


def test_ome_physical_units_override_dpi(tmp_path):
    src = tmp_path / 'acquisition.ome.tif'
    tifffile.imwrite(src, np.zeros((12, 10), np.uint8), resolution=(72, 72), metadata={
        'PhysicalSizeX': 225, 'PhysicalSizeXUnit': 'nm', 'PhysicalSizeY': 0.0005, 'PhysicalSizeYUnit': 'mm',
    })
    assert ome_tiff.inspect_tiff(src)['spatial_calibration'] == {
        'pixel_size_x_um': 0.225, 'pixel_size_y_um': 0.5, 'source': 'ome',
    }
