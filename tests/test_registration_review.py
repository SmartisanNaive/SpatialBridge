import io
import json

import h5py
import numpy as np
from PIL import Image, ImageDraw
from fastapi.testclient import TestClient

from spatialbridge.app import create_app
from spatialbridge.storage import Store

from spatialbridge.lattice import fit_optical_lattice, match_outline
from spatialbridge.registration import build_project


def make_review_source(root):
    micro = root / "MALDI-显微图"
    data = root / "MALDI-数据"
    micro.mkdir(parents=True)
    data.mkdir()
    image = Image.new("L", (1800, 900), 100)
    draw = ImageDraw.Draw(image)
    for x in (100, 1700):
        draw.ellipse((x-75, 375, x+75, 525), fill=20)
        draw.rectangle((x-25, 425, x+25, 475), fill=245)
    original = np.array([[row, column] for row in range(21) for column in range(61)], dtype=float)
    world = original * 20.
    for row, column in original.astype(int):
        x, y = 300 + column * 20, 650 - row * 20
        draw.rectangle((x-6, y-6, x+6, y+6), fill=220)
    image.save(micro / "pre-madle.png")
    image.save(micro / "after-madle.png")
    board = io.BytesIO()
    image.save(board, "PNG")
    matrix = np.array([[0., 1., 300.], [-1., 0., 650.], [0., 0., 1.]])
    embedded = np.eye(4)
    embedded[:2, :2] = matrix[:2, :2]
    embedded[:2, 3] = matrix[:2, 2]
    with h5py.File(data / "synthetic.sbd", "w") as handle:
        handle.create_dataset("Registrations/0/Coordinates", data=np.vstack([world.T, np.zeros(len(world))]))
        handle.create_dataset("Registrations/0/OriginalCoordinates", data=original.T)
        handle.create_dataset("Registrations/0/SpotSizes", data=np.full((3, len(world)), 20.))
        handle.create_dataset("MeasurementRasterIndices", data=np.zeros((1, len(world)), dtype=np.int32))
        group = handle.create_group("OpticalImages/synthetic")
        group.attrs["name"] = "Synthetic validation board"
        group.create_dataset("ImageData", data=np.frombuffer(board.getvalue(), dtype=np.uint8))
        group.create_dataset("World2Px", data=embedded)
    return image, original, world, matrix


def test_optical_direction_prior_does_not_invent_absolute_row_identity():
    original = np.array([[row, column] for row in range(30) for column in range(40)], dtype=int)
    observed = original[(original[:, 0] >= 8) & (original[:, 0] <= 22)]
    recovered = observed * [-1, 1] + [50, -70]
    # An arbitrarily translated coarse seed can identify direction, but cannot
    # select one of the many equally valid integer offsets inside a rectangle.
    predicted = observed + [100, -200]
    result = match_outline(recovered, original, predicted)
    assert result["orientation_resolved"]
    assert result["signs"] == [-1, 1]
    assert result["optical_prior_used"]
    assert not result["integer_offset_resolved"]
    assert result["integer_offset_margin_nodes"] == 0
    assert result["competitive_offset_count"] > 1


def test_complete_rectangle_has_unique_offset_but_requires_direction_evidence():
    original = np.array([[row, column] for row in range(20) for column in range(30)], dtype=int)
    recovered = original * [-1, 1] + [40, -50]
    unresolved = match_outline(recovered, original)
    assert not unresolved["orientation_resolved"]
    assert unresolved["integer_offset_resolved"]
    resolved = match_outline(recovered, original, original.astype(float) + [.1, -.2])
    assert resolved["orientation_resolved"]
    assert resolved["integer_offset_resolved"]
    assert resolved["offset"] == [40, 50]


def test_general_lattice_offers_candidates_then_validates_explicit_confirmation(tmp_path):
    image, original, world, matrix = make_review_source(tmp_path / "source")
    raster = np.zeros(len(original), dtype=int)
    first = fit_optical_lattice(np.asarray(image), 1., 20., original, raster, world, matrix, 0)
    assert first is not None
    review = first["registration_review"]
    assert not review["direction_resolved"]
    assert review["integer_offset_resolved"]
    assert review["geometry_passed"]
    assert len(review["candidates"]) == 4
    selected = review["candidates"][-1]
    confirmed = fit_optical_lattice(np.asarray(image), 1., 20., original, raster, world, matrix, 0,
                                    selected_candidate=selected)
    assert confirmed["registration_review"]["selected_id"] == selected["id"]
    assert confirmed["direction_validation"]["resolved"]
    assert confirmed["direction_validation"]["integer_offset_resolved"]
    assert confirmed["optical_validation"]["passed"]
    assert "user-confirmed" in confirmed["direction_validation"]["evidence"]


def test_project_build_exports_candidate_previews_from_synthetic_data(tmp_path):
    source = tmp_path / "source"
    make_review_source(source)
    project = tmp_path / "project"
    report = build_project(source, project)
    mapping = report["spatial_mapping"]
    assert mapping["available"], mapping
    assert mapping["status"] == "warning"
    review = mapping["registration_review"]
    assert review["revision"]
    assert review["geometry_passed"]
    assert len(review["candidates"]) == 4
    for candidate in review["candidates"]:
        preview = project / candidate["preview"]
        assert preview.is_file()
        with Image.open(preview) as image:
            assert image.size == (1536, 452)
    assert json.loads((project / "report.json").read_text())["spatial_mapping"]["registration_review"] == review


def test_actual_candidate_api_recalculates_and_persists_reselection(tmp_path):
    source = tmp_path / "source"
    make_review_source(source)
    data = tmp_path / "data"
    project_dir = data / "projects" / "synthetic"
    report = build_project(source, project_dir)
    store = Store(data)
    store.create_project("synthetic", str(source))
    store.update_project("synthetic", "ready", {"report": report})
    store.close()
    initial = report["spatial_mapping"]["registration_review"]
    review = initial
    cache_paths = set()
    with TestClient(create_app(data)) as client:
        for candidate in (initial["candidates"][0], initial["candidates"][-1]):
            response = client.post("/api/projects/synthetic/registration-choice", json={
                "candidate_id": candidate["id"], "revision": review["revision"],
            })
            assert response.status_code == 200, response.text
            updated = response.json()["report"]
            mapping = updated["spatial_mapping"]
            review = mapping["registration_review"]
            assert review["selected_id"] == candidate["id"]
            assert review["source_revision"] == initial["revision"]
            assert review["geometry_passed"]
            assert mapping["status"] == "calibrated"
            assert mapping["direction_validation"]["signs"] == candidate["signs"]
            cache_paths.add(mapping["spot_cache"])
            assert (project_dir / mapping["spot_cache"]).is_file()
            assert json.loads((project_dir / "report.json").read_text()) == updated
            assert client.get("/api/projects/synthetic").json()["report"] == updated
            for item in review["candidates"]:
                preview = item["preview"].removeprefix("validation/")
                assert client.get(f"/api/projects/synthetic/validation/{preview}").status_code == 200
            diagnostics = [item for item in updated["validation_artifacts"] if "lattice_fixed_regions" in item]
            assert len(diagnostics) == 1
            assert diagnostics[0].startswith(mapping["spot_cache"].rsplit("/", 1)[0] + "/")
    assert len(cache_paths) == 2
