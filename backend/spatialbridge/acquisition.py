"""Acquisition plan persistence and selection, independent of HTTP."""
from typing import Annotated, Literal

from pydantic import BaseModel, Field, FiniteFloat, field_validator, model_validator

Point = tuple[FiniteFloat, FiniteFloat]
AreaDimension = Annotated[FiniteFloat, Field(ge=0.01, le=300000)]


class Target(BaseModel):
    id: int = Field(gt=0, le=999999999)
    position: Point
    name: str = Field(default='', max_length=80)
    group: str = Field(default='', max_length=48)
    enabled: bool = True


class Plan(BaseModel):
    pairs: list[tuple[Point, Point]] = Field(max_length=512)
    targets: list[Target] = Field(max_length=10000)
    strategy: Literal['single', 'standard', 'overlap'] = 'single'
    gridDiameter: FiniteFloat = Field(20.0, ge=0.01, le=100000)
    gridArea: tuple[AreaDimension, AreaDimension] | None = None
    side: FiniteFloat | None = Field(None, gt=0, le=100000)
    diameter: FiniteFloat | None = Field(None, gt=0, le=100000)
    confirmed: bool = False
    append: bool = False
    prefix: str = Field(default='SB', pattern=r'^[A-Za-z0-9_-]{1,32}$')
    raster: tuple[Annotated[int, Field(gt=0, le=100000)], Annotated[int, Field(gt=0, le=100000)]] | None = None
    nextId: int = Field(default=1, ge=1, le=1000000000)

    @field_validator('targets', mode='before')
    @classmethod
    def migrate_coordinates(cls, values):
        if not isinstance(values, list):
            return values
        return [dict(id=i, position=v) if isinstance(v, (list, tuple)) else v
                for i, v in enumerate(values, 1)]

    @model_validator(mode='after')
    def validate_ids(self):
        ids = {t.id for t in self.targets}
        if len(ids) != len(self.targets):
            raise ValueError('duplicate target id')
        self.nextId = max(self.nextId, max(ids, default=0) + 1)
        return self

    @property
    def grid_step(self) -> float | None:
        if self.strategy == 'single':
            return None
        return self.gridDiameter / (2 if self.strategy == 'overlap' else 1)

    @property
    def export_raster(self) -> tuple[int, int] | None:
        step = self.grid_step
        if step is None:
            return self.raster
        # Never silently round the planned spacing for the integer MIS writer.
        return (int(step), int(step)) if step.is_integer() else None

    def projection_settings(self) -> dict:
        return dict(side=self.side, diameter=self.gridDiameter if self.grid_step else self.diameter,
                    raster=self.export_raster, grid_step=self.grid_step, grid_area=self.gridArea)

    def project(self, template, info: dict, preview: bool) -> dict:
        active = [t for t in self.targets if t.enabled]
        rows = self.targets if preview else active
        if not preview and (not self.confirmed or not active):
            raise ValueError('confirm')
        result = template.project(self.pairs, [t.position for t in rows], info['pre'], info['board'],
                                  enabled=[t.enabled for t in rows], **self.projection_settings())
        if not preview and not all(result['valid']):
            raise ValueError('confirm')
        result['ids'] = [t.id for t in rows]
        return result
