import json

import cv2
import numpy as np
from PIL import Image
import pytest

from spatialbridge.calibration import png_options
from spatialbridge.markerless import fit_markerless, search, write_fit


def _save(path, data, x, y):
    with Image.fromarray(data) as image:
        image.save(path, **png_options(dict(pixel_size_x_um=x, pixel_size_y_um=y, source='test')))


@pytest.mark.parametrize('angle,mirror', [(37., True), (283., False)])
def test_markerless_calibrated_similarity(tmp_path, angle, mirror):
    crop = np.full((160, 224), 210, np.uint8)
    cv2.polylines(crop, [np.int32([[10, 20], [50, 48], [112, 48], [180, 136]])], False, 35, 12)
    cv2.line(crop, (25, 134), (210, 65), 60, 11)
    cv2.circle(crop, (154, 20), 12, 55, -1)
    matrix = cv2.getRotationMatrix2D((0, 0), angle, .5)
    if mirror:
        matrix[:, 1] *= -1
    matrix[:, 2] = [244, 124] - matrix[:, :2] @ [111.5, 79.5]
    board = cv2.warpAffine(crop, matrix, (400, 250), borderValue=210)
    noise = np.random.default_rng(0).normal(0, 5, board.shape)
    board = np.clip(board * .45 + 40 + noise, 0, 255).astype(np.uint8)
    src, dst = tmp_path / 'local.png', tmp_path / 'scan.png'
    _save(src, crop, .2, .2)
    _save(dst, board, .4, .4)
    out = tmp_path / 'fit'
    write_fit(src, dst, out)
    report = json.loads((out / 'fit.json').read_text())
    assert report['status'] == 'review_required'
    best = report['candidates'][0]
    assert best['flip_y'] is mirror
    points = np.array([[0, 0, 1], [223, 0, 1], [0, 159, 1], [223, 159, 1]])
    assert np.max(np.abs(points @ (best['crop_to_board_px'] - matrix).T)) < 2
    assert (out / 'overlay.png').is_file()


def test_markerless_requires_spacing_and_structure(tmp_path):
    path = tmp_path / 'input.png'
    data = np.full((80, 120), 200, np.uint8)
    Image.fromarray(data).save(path)
    with pytest.raises(ValueError, match='calibrated PNG'):
        fit_markerless(path, path)
    _save(path, data, 1, 2)
    with pytest.raises(ValueError, match='square pixels'):
        fit_markerless(path, path)
    with pytest.raises(ValueError, match='structure'):
        search(data, data, (64, 64))


def test_repeated_features_keep_both_locations():
    crop = np.full((70, 92), 200, np.uint8)
    cv2.line(crop, (20, 10), (50, 60), 60, 7)
    cv2.line(crop, (16, 50), (76, 30), 20, 5)
    board = np.full((160, 400), 200, np.uint8)
    board[45:115, 44:136] = board[45:115, 244:336] = crop
    peaks = search(crop, board, (92, 70))
    assert abs(peaks[0][0] - peaks[1][0]) < .001
    assert abs(peaks[0][3][0] - peaks[1][3][0]) == 200
