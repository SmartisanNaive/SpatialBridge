import copy
import json
import threading
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from spatialbridge import app as app_module
from spatialbridge.storage import Store


@pytest.fixture
def ready_project(tmp_path):
    data = tmp_path / "data"
    root = data / "projects" / "sample"
    root.mkdir(parents=True)
    for name in ("pre.png", "after.png"):
        Image.new("L", (40, 40), 120).save(root / name)
    (root / "sample.sbd").write_bytes(b"fixture: reader is mocked for API transaction tests")
    np.savez_compressed(root / "original.npz", spot_id=np.arange(2))
    report = {
        "sources": [{"key": key, "path": f"project://{key}.png"} for key in ("pre", "after")],
        "registrations": [{"source_key": "after", "matrix": np.eye(3).tolist()}],
        "maldi_data": {"path": "project://sample.sbd"},
        "validation_artifacts": ["validation/pre_after_overlay.png", "validation/one.jpg"],
        "spatial_mapping": {
            "available": True, "status": "warning", "spot_cache": "original.npz",
            "board": {"origin": "sbd_embedded"}, "alignment_reference": "sbd_board",
            "registration_review": {
                "revision": "source-v1", "direction_resolved": True,
                "integer_offset_resolved": False, "geometry_passed": False, "truncated": False,
                "candidates": [{"id": "one", "signs": [1, -1], "offset": [5, 6],
                                "overlap_fraction": 1., "preview": "validation/one.jpg"}],
            },
        },
    }
    store = Store(data)
    store.create_project("sample", str(tmp_path))
    store.update_project("sample", "ready", {"report": report})
    (root / "report.json").write_text(json.dumps(report), encoding="utf-8")
    store.close()
    return data, root, report


def fake_mapping(previous):
    def build(project_dir, pre, after, sbd, boards, heatmaps, matrix, *, registration_choice):
        assert pre.is_file() and after.is_file() and sbd.is_file()
        assert not boards and not heatmaps
        assert registration_choice["id"] == "one"
        np.savez_compressed(project_dir / "sbd-spots.npz", spot_id=np.arange(3))
        (project_dir / "validation").mkdir()
        Image.new("L", (24, 24), 80).save(project_dir / "validation/one.jpg")
        mapping = copy.deepcopy(previous["spatial_mapping"])
        mapping["spot_cache"] = "sbd-spots.npz"
        mapping["registration_review"]["selected_id"] = "one"
        mapping["registration_review"]["integer_offset_resolved"] = True
        # User confirmation must not bypass an unsuccessful geometry check.
        return mapping, ["validation/one.jpg"]
    return build


def test_choice_publishes_cache_previews_report_and_new_revision(ready_project, monkeypatch):
    data, root, previous = ready_project
    monkeypatch.setattr(app_module, "build_spatial_mapping", fake_mapping(previous))
    with TestClient(app_module.create_app(data)) as client:
        response = client.post("/api/projects/sample/registration-choice", json={"candidate_id": "one", "revision": "source-v1"})
        assert response.status_code == 200, response.text
        project = response.json()
        mapping = project["report"]["spatial_mapping"]
        review = mapping["registration_review"]
        assert review["selected_id"] == "one"
        assert review["source_revision"] == "source-v1"
        assert review["revision"] != "source-v1"
        assert mapping["status"] == "warning"  # Failed geometry stays a warning.
        artifacts = project["report"]["validation_artifacts"]
        assert "validation/pre_after_overlay.png" in artifacts
        assert "validation/one.jpg" not in artifacts
        assert review["candidates"][0]["preview"] in artifacts
        assert (root / "original.npz").is_file()
        assert (root / mapping["spot_cache"]).is_file()
        preview = review["candidates"][0]["preview"].removeprefix("validation/")
        assert client.get(f"/api/projects/sample/validation/{preview}").status_code == 200
        assert json.loads((root / "report.json").read_text(encoding="utf-8")) == project["report"]
        assert client.get("/api/projects/sample").json()["report"] == project["report"]
        assert client.post("/api/projects/sample/registration-choice", json={"candidate_id": "one", "revision": "source-v1"}).status_code == 409
        # Reopening the chooser uses the new review revision; the underlying
        # algorithm revision is still checked against the original geometry.
        repeated = client.post("/api/projects/sample/registration-choice", json={"candidate_id": "one", "revision": review["revision"]})
        assert repeated.status_code == 200, repeated.text


@pytest.mark.parametrize("body,status", [
    ({"candidate_id": "one", "revision": "outdated"}, 409),
    ({"candidate_id": "invented", "revision": "source-v1"}, 400),
    ({"candidate_id": "", "revision": "source-v1"}, 422),
])
def test_invalid_choice_never_runs_calculation(ready_project, monkeypatch, body, status):
    data, root, previous = ready_project
    def forbidden(*args, **kwargs):
        pytest.fail("Invalid request reached image processing")
    monkeypatch.setattr(app_module, "build_spatial_mapping", forbidden)
    with TestClient(app_module.create_app(data)) as client:
        assert client.post("/api/projects/sample/registration-choice", json=body).status_code == status
        assert client.get("/api/projects/sample").json()["report"] == previous
        assert not list(root.glob("validation/registration-run-*"))


@pytest.mark.parametrize("failure", ["calculation", "candidate-changed", "concurrent-change", "disk"])
def test_failed_recalculation_preserves_original_report_and_cache(ready_project, monkeypatch, failure):
    data, root, previous = ready_project
    build = fake_mapping(previous)
    def calculate(*args, **kwargs):
        if failure == "calculation":
            raise RuntimeError("failed image processing")
        result, artifacts = build(*args, **kwargs)
        if failure == "candidate-changed":
            result["registration_review"]["revision"] = "different-source"
        return result, artifacts
    monkeypatch.setattr(app_module, "build_spatial_mapping", calculate)
    if failure == "concurrent-change":
        monkeypatch.setattr(Store, "replace_report", lambda *args: False)
    if failure == "disk":
        def failed(*args):
            raise OSError("disk full")
        monkeypatch.setattr(Store, "replace_report", failed)
    with TestClient(app_module.create_app(data)) as client:
        response = client.post("/api/projects/sample/registration-choice", json={"candidate_id": "one", "revision": "source-v1"})
        assert response.status_code == (409 if failure in {"candidate-changed", "concurrent-change"} else 500)
        assert client.get("/api/projects/sample").json()["report"] == previous
        assert json.loads((root / "report.json").read_text(encoding="utf-8")) == previous
        assert (root / "original.npz").is_file()
        assert not list(root.glob("validation/registration-run-*"))


def test_busy_project_keeps_original_readable_and_rejects_duplicate_submit(ready_project, monkeypatch):
    data, root, previous = ready_project
    started, resume = threading.Event(), threading.Event()
    build = fake_mapping(previous)
    def slow(*args, **kwargs):
        started.set()
        assert resume.wait(10)
        return build(*args, **kwargs)
    monkeypatch.setattr(app_module, "build_spatial_mapping", slow)
    with TestClient(app_module.create_app(data)) as client, ThreadPoolExecutor(max_workers=1) as executor:
        future = executor.submit(client.post, "/api/projects/sample/registration-choice", json={"candidate_id": "one", "revision": "source-v1"})
        try:
            assert started.wait(5)
            assert client.get("/api/projects/sample").json()["report"] == previous
            assert client.post("/api/projects/sample/registration-choice", json={"candidate_id": "one", "revision": "source-v1"}).status_code == 409
        finally:
            resume.set()
        assert future.result(timeout=10).status_code == 200


@pytest.mark.parametrize("failure", ["rename", "commit"])
def test_store_publication_failure_restores_database_and_report(ready_project, monkeypatch, failure):
    from spatialbridge import storage as storage_module

    data, root, previous = ready_project
    store = Store(data)
    connection = store.db

    class FailedCommit:
        def __getattr__(self, name):
            return getattr(connection, name)

        def commit(self):
            raise OSError("commit failed")

    if failure == "commit":
        store.db = FailedCommit()
    else:
        def failed_replace(*args):
            raise OSError("rename failed")
        monkeypatch.setattr(storage_module.os, "replace", failed_replace)
    try:
        with pytest.raises(OSError):
            store.replace_report("sample", previous, {**previous, "note": "new"})
        assert store.get_project("sample")["report"] == previous
        assert json.loads((root / "report.json").read_text(encoding="utf-8")) == previous
        assert not list(root.glob(".report-*.tmp"))
    finally:
        store.close()


def test_store_compare_and_swap_does_not_overwrite_changes_or_restore_deleted_projects(ready_project):
    data, root, previous = ready_project
    with_store = Store(data)
    replacement = {**previous, "note": "candidate confirmed"}
    try:
        assert with_store.replace_report("sample", previous, replacement)
        assert not with_store.replace_report("sample", previous, {"stale": True})
        assert json.loads((root / "report.json").read_text(encoding="utf-8")) == replacement
        assert with_store.delete_project("sample")
        assert not with_store.replace_report("sample", replacement, previous)
        assert with_store.get_project("sample") is None
    finally:
        with_store.close()
