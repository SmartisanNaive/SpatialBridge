"""Separate storage and API for planning without any post-acquisition inputs."""
import asyncio
import hashlib
import json
import shutil
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Literal
from xml.etree.ElementTree import ParseError

import cv2
import tifffile
from fastapi import APIRouter, Body, HTTPException, Request, Response
from fastapi.responses import FileResponse
from PIL import Image
from pydantic import BaseModel, FiniteFloat

from .acquisition import Plan, Point
from .calibration import png_calibration, png_options, tiff_calibration
from .ome_tiff import convert_tiff_to_png, is_tiff_path
from .planning import Template, automatic_pairs, coordinates_csv, inside, pixel_preview, python_script
from .registration import RegistrationError
from .tiles import build_tile_pyramid, stitch_pyramid_preview

Role = Literal['pre', 'board', 'mis']
CHUNK = 16 * 1024 * 1024


class MarkerHints(BaseModel):
    centers: tuple[Point, Point]


class Inputs(BaseModel):
    pre: str
    board: str
    mis: str | None = None


def write_json(path: Path, value: dict) -> None:
    temp = path.with_suffix(f'.{uuid.uuid4().hex}.tmp')
    temp.write_text(json.dumps(value, allow_nan=False), encoding='utf-8')
    temp.replace(path)


def source(folder: Path, role: str, names: dict) -> Path:
    return folder / ('mis.mis' if role == 'mis' else role + Path(names[role]).suffix.lower())


def load_template(path: Path) -> Template:
    try:
        return Template(path)
    except (ParseError, LookupError, ValueError, OSError, ArithmeticError) as exc:
        raise HTTPException(400, 'template') from exc


def validate_name(name: str, role: str) -> None:
    extensions = {'.mis', '.bak'} if role == 'mis' else {'.png', '.tif', '.tiff'}
    if len(name) > 255 or '/' in name or '\\' in name or Path(name).suffix.lower() not in extensions:
        raise HTTPException(400, 'files')


async def checked_chunk(request: Request, limit: int) -> bytearray:
    data = bytearray()
    async for part in request.stream():
        if len(data) + len(part) > limit:
            raise HTTPException(413, 'size')
        data.extend(part)
    if not data or hashlib.sha256(data).hexdigest() != request.headers.get('x-chunk-sha256'):
        raise HTTPException(400, 'chunk')
    return data


def prepare(folder: Path, names: dict) -> dict:
    template = load_template(folder / 'mis.mis') if names.get('mis') else None
    info = (
        dict(names=names, **template.describe())
        if template is not None
        else dict(names=names, image='', teach=[], areaCount=0, outlines=[], raster=None, method=None)
    )
    for role in ('board', 'pre'):
        path = source(folder, role, names)
        try:
            with Image.open(path) as image:
                if image.format not in ('PNG', 'TIFF'):
                    raise ValueError('image')
                calibration = png_calibration(image) if image.format == 'PNG' else None
                info[role] = list(image.size)
                image.verify()
            if role == 'board' and is_tiff_path(path):
                with tifffile.TiffFile(path) as tif:
                    calibration = tiff_calibration(tif)
            if template is not None and role == 'board' and not inside(template.teach, info[role]).all():
                raise HTTPException(400, 'bounds')
            if role == 'pre':
                if is_tiff_path(path):
                    converted = folder / 'converted.png'
                    calibration = convert_tiff_to_png(path, converted)['spatial_calibration']
                    path = converted
                with Image.open(path) as image:
                    if image.mode != 'L':
                        path = folder / 'microscopy.png'
                        with image.convert('L') as gray:
                            gray.save(path, compress_level=1, **png_options(calibration))
                if path.name == 'converted.png':
                    path = path.replace(folder / 'microscopy.png')
            if calibration:
                info.setdefault('spatial_calibration', {})[role] = calibration
            manifest = build_tile_pyramid(path, folder / role)
            info[role] = [manifest['width'], manifest['height']]
            info['tileSize'] = manifest['tile_size']
        except (OSError, ValueError, RuntimeError, Image.DecompressionBombError) as exc:
            raise HTTPException(400, 'image') from exc
    write_json(folder / 'ready.json', info)
    return info


def planning_router(data_dir: Path, pool: ThreadPoolExecutor) -> APIRouter:
    router = APIRouter(prefix='/api/plans')
    base = data_dir / 'plans'
    processing: set[str] = set()

    def directory(key: uuid.UUID, ready: bool = True) -> Path:
        folder = base / key.hex
        if not (folder / ('ready.json' if ready else 'inputs.json')).is_file():
            raise HTTPException(404, 'missing')
        return folder

    def read(folder: Path, name: str) -> dict:
        return json.loads((folder / name).read_text(encoding='utf-8'))

    @router.get('')
    def history() -> list:
        items = []
        for path in base.glob('*/ready.json'):
            folder = path.parent
            saved = folder / 'plan.json'
            plan = Plan.model_validate(read(folder, saved.name)) if saved.exists() else None
            info = read(folder, path.name)
            items.append(dict(id=folder.name, name=info['names']['pre'], template=info['names']['mis'],
                              modified=(saved if plan else path).stat().st_mtime,
                              count=sum(t.enabled for t in plan.targets) if plan else 0,
                              strategy=plan.strategy if plan else None, gridStep=plan.grid_step if plan else None,
                              pairs=len(plan.pairs) if plan else 0, raster=plan.raster if plan else None))
        return sorted(items, key=lambda item: item['modified'], reverse=True)

    @router.post('')
    def create(inputs: Inputs) -> dict:
        names = inputs.model_dump()
        for role, name in names.items():
            if role == 'mis' and name is None:
                continue
            validate_name(name, role)
        folder = base / uuid.uuid4().hex
        folder.mkdir(parents=True)
        write_json(folder / 'inputs.json', names)
        return {'id': folder.name}

    @router.put('/{key}/inputs/{role}')
    async def upload(key: uuid.UUID, role: Role, offset: int, request: Request) -> dict:
        folder = directory(key, False)
        limit = 8 * 1024 * 1024 if role == 'mis' else CHUNK
        data = await checked_chunk(request, limit)
        names = read(folder, 'inputs.json')
        if not names[role]:
            raise HTTPException(400, 'files')
        path = source(folder, role, names)
        if (key.hex in processing or (folder / 'ready.json').exists() or
                offset != (path.stat().st_size if path.exists() else 0) or (role == 'mis' and offset)):
            raise HTTPException(409, 'chunk')
        with path.open('ab') as stream:
            stream.write(data)
        return {'offset': offset + len(data)}

    @router.delete('/{key}/inputs')
    async def discard_incomplete(key: uuid.UUID) -> dict:
        folder = directory(key, False)
        if key.hex in processing or (folder / 'ready.json').exists():
            raise HTTPException(409, 'busy')
        shutil.rmtree(folder)
        return {}

    @router.post('/{key}/prepare')
    async def finish(key: uuid.UUID) -> dict:
        folder = directory(key, False)
        if key.hex in processing or (folder / 'ready.json').exists():
            raise HTTPException(409, 'busy')
        names = read(folder, 'inputs.json')
        processing.add(key.hex)
        try:
            return await asyncio.get_running_loop().run_in_executor(pool, prepare, folder, names)
        finally:
            processing.discard(key.hex)

    @router.get('/{key}')
    def open_plan(key: uuid.UUID) -> dict:
        folder = directory(key)
        plan = read(folder, 'plan.json') if (folder / 'plan.json').exists() else None
        return {'info': read(folder, 'ready.json'), 'plan': Plan.model_validate(plan) if plan else None}

    @router.delete('/{key}')
    def delete_plan(key: uuid.UUID) -> dict:
        folder = directory(key)
        if key.hex in processing:
            raise HTTPException(409, 'busy')
        shutil.rmtree(folder)
        return {}

    @router.put('/{key}')
    def save(key: uuid.UUID, plan: Plan) -> dict:
        write_json(directory(key) / 'plan.json', plan.model_dump())
        return {}

    @router.put('/{key}/template')
    async def attach_template(key: uuid.UUID, name: str, request: Request) -> dict:
        folder = directory(key)
        validate_name(name, 'mis')
        data = await checked_chunk(request, 8 * 1024 * 1024)
        info = read(folder, 'ready.json')
        if info['names']['mis']:
            raise HTTPException(409, 'attached')
        temp = folder / f'{uuid.uuid4().hex}.tmp'
        try:
            temp.write_bytes(data)
            template = load_template(temp)
            if not inside(template.teach, info['board']).all():
                raise HTTPException(400, 'bounds')
            info.update(template.describe())
            info['names']['mis'] = name
            temp.replace(folder / 'mis.mis')
            write_json(folder / 'ready.json', info)
        finally:
            temp.unlink(missing_ok=True)
        return info

    @router.get('/{key}/thumbnail')
    def thumbnail(key: uuid.UUID):
        folder = directory(key)
        info = read(folder, 'ready.json')
        level = min((max(info['pre']) - 1).bit_length(), info['tileSize'].bit_length() - 1, 8)
        return FileResponse(folder / 'pre' / str(level) / '0' / '0.png', media_type='image/png')

    @router.get('/{key}/preview/{role}')
    def preview(key: uuid.UUID, role: Literal['pre', 'board'], max_width: int = 3200):
        folder = directory(key)
        info = read(folder, 'ready.json')
        width, height = info[role]
        clamped = max(256, min(4096, max_width))
        try:
            data = stitch_pyramid_preview(folder / role, width, height, info['tileSize'], clamped)
        except FileNotFoundError as exc:
            raise HTTPException(404, 'missing') from exc
        return Response(data, media_type='image/png', headers={'Cache-Control': 'private, max-age=3600'})

    @router.get('/{key}/tiles/{role}/{level}/{x}/{y}.png')
    def tile(key: uuid.UUID, role: Literal['pre', 'board'], level: int, x: int, y: int):
        path = directory(key) / role / str(level) / str(x) / f'{y}.png'
        if not path.is_file():
            raise HTTPException(404, 'missing')
        return FileResponse(path, media_type='image/png')

    @router.post('/{key}/markers')
    async def markers(key: uuid.UUID, window: tuple[FiniteFloat, FiniteFloat, FiniteFloat, FiniteFloat]
                      | MarkerHints | None = Body(None)) -> list:
        folder = directory(key)
        names = read(folder, 'inputs.json')
        pre = folder / 'microscopy.png'
        try:
            return await asyncio.get_running_loop().run_in_executor(
                pool, automatic_pairs, pre if pre.exists() else folder / 'pre.png',
                source(folder, 'board', names), window if isinstance(window, tuple) else None,
                window.centers if isinstance(window, MarkerHints) else None)
        except (ValueError, RegistrationError, cv2.error, OSError) as exc:
            raise HTTPException(400, 'ambiguous' if str(exc) == 'ambiguous' else 'markers') from exc

    @router.post('/{key}/project/{kind}')
    def project(key: uuid.UUID, kind: Literal['preview', 'csv', 'samples', 'mis', 'py'], plan: Plan):
        folder = directory(key)
        info = read(folder, 'ready.json')
        try:
            if not info['names']['mis']:
                if kind != 'preview':
                    raise ValueError('unattached')
                return pixel_preview(plan.pairs, [t.position for t in plan.targets], info)
            template = load_template(folder / 'mis.mis')
            result = plan.project(template, info, kind == 'preview')
            if kind == 'preview':
                return result
            if kind == 'samples' and plan.strategy == 'single':
                raise ValueError('gridRequired')
            if kind in ('csv', 'samples'):
                rows = [t for t in plan.targets if t.enabled]
                return Response(coordinates_csv(rows, result, plan, kind == 'samples'), media_type='text/csv')
            if plan.strategy != 'single':
                raise ValueError('gridMisUnverified')
            if not plan.raster:
                raise ValueError('regions')
            draft = template.draft(result, plan.raster, plan.append, plan.prefix)
            if kind == 'py':
                return Response(python_script(template, info, plan), media_type='text/x-python',
                                headers={'Content-Disposition': 'attachment; filename="generate.py"'})
            return Response(draft, media_type='application/xml')
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc

    return router
