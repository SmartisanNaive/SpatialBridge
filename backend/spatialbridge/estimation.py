"""Explicit, reversible row assumptions for geometrically registered crops.

Only coordinates are completed. SBD measurements and spot identities in the
source file are never synthesized or overwritten.
"""
from copy import deepcopy
from typing import Any

import numpy as np

from .lattice import evaluate_coordinate_model
from .registration import transform_points


def estimate_cropped_mapping(report: dict[str, Any], arrays: dict[str, np.ndarray],
                             row_offset_steps: int = 3, max_completion_steps: int = 4
                             ) -> tuple[dict[str, Any], dict[str, np.ndarray]]:
    """Relabel a crop by +N original-grid rows and extrapolate only nearby edges.

    A positive offset assigns a formerly estimated row r to row r+N. Consequently
    F_assumed(world) = F_original(world - N * world_row_vector). This preserves
    optical grid geometry while changing its assumed SBD identity.
    """
    if not -4 <= row_offset_steps <= 4 or not 0 <= max_completion_steps <= 4:
        raise ValueError('行偏移和边界补全范围不得超过 4 行。')
    mapping = report.get('spatial_mapping') or {}
    identity = mapping.get('identity_validation') or {}
    axis_name = identity.get('cropped_axis')
    if (not mapping.get('available') or identity.get('resolved') is not False or
            axis_name not in {'original_x', 'original_y'} or not mapping.get('coordinate_model')):
        raise ValueError('只有已建立几何配准且裁切方向行号待复核的项目可应用行号假设。')
    if (mapping.get('estimation') or {}).get('enabled'):
        raise ValueError('此项目已经应用过行号假设；请从原始配准结果创建新估计。')
    original = np.c_[arrays['original_x'], arrays['original_y']].astype(float)
    world = np.c_[arrays['world_x'], arrays['world_y']].astype(float)
    if len(original) < 3 or not np.isfinite(original).all() or not np.isfinite(world).all():
        raise ValueError('原始行列或世界坐标无效。')
    design = np.c_[original, np.ones(len(original))]
    coefficients, _, rank, _ = np.linalg.lstsq(design, world, rcond=None)
    if rank != 3 or np.max(np.linalg.norm(design @ coefficients - world, axis=1)) > .1:
        raise ValueError('无法可靠地将原始行偏移换算为世界坐标。')
    axis = 0 if axis_name == 'original_x' else 1
    shift = coefficients[axis] * row_offset_steps
    changed = deepcopy(report)
    updated = changed['spatial_mapping']
    model = updated['coordinate_model']
    model['normalization']['center'] = (np.asarray(model['normalization']['center']) + shift).tolist()
    domain = np.asarray(model['valid_domain']['world'], dtype=float) + np.tile(shift, 2)
    original_domain = domain.copy()
    # Permit at most four grid steps beyond observed support in either direction.
    padding = np.abs(coefficients[:2]).sum(axis=0) * max_completion_steps
    domain[:2] -= padding + 1e-7
    domain[2:] += padding + 1e-7
    model['valid_domain']['world'] = domain.tolist()
    model['valid_domain']['outside_behavior'] = 'not_mapped outside explicitly bounded estimated edge completion'
    half = np.asarray((model.get('grid_geometry') or {}).get('spot_size_um', [20., 20.])) / 2
    model['footprint_domain'] = {'world': (domain + np.r_[-half, half]).tolist(),
                                 'reason': 'estimated edge completion, not independently calibrated'}
    version = f"{mapping.get('calibration_version', 'cropped')}-assumed-row{row_offset_steps:+d}-edge{max_completion_steps}"
    model['calibration_version'] = version
    model['calibration_status'] = 'estimated'
    model['health_scope'] = 'original geometric validation predates row assumption and edge extrapolation'
    after = evaluate_coordinate_model(model, world, enforce_domain=True)
    after_to_pre = np.asarray(mapping['matrices']['after_to_pre'], dtype=float)
    pre = transform_points(after_to_pre, after)
    sources = {source['key']: source for source in report.get('sources', [])}
    if not {'pre', 'after'} <= sources.keys():
        raise ValueError('缺少显微镜图像尺寸。')
    mapped = np.ones(len(world), dtype=bool)
    for layer, coordinates in [('after', after), ('pre', pre)]:
        mapped &= (np.isfinite(coordinates).all(axis=1) & (coordinates[:, 0] >= 0) &
                   (coordinates[:, 1] >= 0) & (coordinates[:, 0] < sources[layer]['width']) &
                   (coordinates[:, 1] < sources[layer]['height']))
    observed = ((world[:, 0] >= original_domain[0] - 1e-7) & (world[:, 1] >= original_domain[1] - 1e-7) &
                (world[:, 0] <= original_domain[2] + 1e-7) & (world[:, 1] <= original_domain[3] + 1e-7))
    completed = mapped & ~observed
    # Optical-confirmation diagnostics follow their locations, not their old IDs.
    lookup = {(int(raster), int(round(x)), int(round(y))): i
              for i, (raster, (x, y)) in enumerate(zip(arrays['raster'], original))}
    previous = original.copy()
    previous[:, axis] -= row_offset_steps
    source_indices = np.array([lookup.get((int(r), int(round(x)), int(round(y))), -1)
                               for r, (x, y) in zip(arrays['raster'], previous)], dtype=int)
    known = source_indices >= 0
    output = {key: value.copy() for key, value in arrays.items()}
    for key in ['detected', 'pit_score', 'pit_offset_px', 'response_pre_x', 'response_pre_y',
                'response_after_x', 'response_after_y']:
        if key not in arrays:
            continue
        fallback = 0 if key == 'detected' else -1e9 if key == 'pit_score' else -1. if key == 'pit_offset_px' else np.nan
        output[key] = np.full_like(arrays[key], fallback)
        output[key][known] = arrays[key][source_indices[known]]
    output['detected'] = (output['detected'].astype(bool) & mapped & ~completed).astype(np.uint8)
    output['mapped'] = mapped.astype(np.uint8)
    output['identity_estimated'] = mapped.astype(np.uint8)
    output['geometry_estimated'] = completed.astype(np.uint8)
    output['row_offset_steps'] = np.full(len(world), row_offset_steps, dtype=np.int16)
    for layer, coordinates in [('pre', pre), ('after', after)]:
        for column, axis_label in enumerate('xy'):
            output[f'{layer}_{axis_label}'] = coordinates[:, column].astype(np.float32)
            output[f'grid_{layer}_{axis_label}'] = coordinates[:, column].astype(np.float32)
    # Legacy affine fields must carry the same assumed world-input shift.
    translation = np.eye(3)
    translation[:2, 2] = -shift
    for name in ['world_to_pre', 'world_to_after']:
        if name in updated['matrices']:
            updated['matrices'][name] = (np.asarray(updated['matrices'][name]) @ translation).tolist()
    model['valid_domain']['after'] = None
    updated['calibration_version'] = version
    updated['status'] = 'warning'
    updated['automatic_values_enabled'] = True
    updated['identity_validation']['automatic_values_enabled'] = True
    updated['identity_validation']['resolved'] = False
    updated['identity_validation']['reason'] = f'用户指定行号假设 {row_offset_steps:+d} 行；并非独立验证的绝对行号'
    updated['estimation'] = {
        'enabled': True, 'row_offset_steps': row_offset_steps, 'cropped_axis': axis_name,
        'max_completion_steps': max_completion_steps, 'completed_spot_count': int(completed.sum()),
        'method': 'assumed integer row offset; bounded polynomial edge extrapolation',
        'intensity_source': 'unchanged SBD measurements; no intensity imputation',
        'original_calibration_version': mapping.get('calibration_version'),
        'world_shift': shift.tolist(),
    }
    updated['mapped_spot_count'] = int(mapped.sum())
    updated['detected_pit_count'] = int(output['detected'].sum())
    updated['mapped_rasters'] = np.unique(arrays['raster'][mapped]).astype(int).tolist()
    for region in updated.get('regions') or []:
        region['row_offset_assumed'] = region['row_offset_estimate'] + row_offset_steps
    updated['quality'] = f'行号按 {row_offset_steps:+d} 行假设；{int(completed.sum())} 个边界位置为估计，SBD 强度保留原始测量值'
    changed['limitations'] = [
        f'本项目使用用户指定的 {row_offset_steps:+d} 行编号假设，绝对行号尚未独立验证。',
        f'仅对原可见域外最多 {max_completion_steps} 个网格间距的边界位置作模型外推，图像外仍不映射。',
        '自动取值依据假定的点位对应关系；强度来自原始 SBD，不插值、不补造强度，也不改写原文件。',
        '逐点结果与 CSV 明确记录 identity_estimated、geometry_estimated 和 row_offset_steps。',
    ]
    return changed, output
