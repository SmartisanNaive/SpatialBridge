import {type ReactNode, useEffect, useMemo, useState} from 'react';
import {Alert, Button, Checkbox, Input, InputNumber} from 'antd';
import {Download, FileSpreadsheet} from 'lucide-react';
import {TranslatedText, useI18n} from '../i18n';
import {gridAreaSize, isBoardFilenameMismatch, samplingSummary, sanitizeAreaPrefix} from '../planning';
import type {PlanExport, PlanInfo, PlanProjection, TargetPlan} from '../types';
import {AcquisitionReview} from './AcquisitionReview';

interface Props {
  info: PlanInfo;
  draft: TargetPlan;
  data?: PlanProjection;
  selected: number;
  outside: number[];
  busy: boolean;
  canExportCsv: boolean;
  canExportMis: boolean;
  regionControls?: ReactNode;
  change: (patch: Partial<TargetPlan>) => void;
  locateTarget: (index: number) => void;
  onSetBeam?: () => void;
  downloadExport: (kind: PlanExport) => void;
}

export function SequenceOutput({info, draft, data, selected, outside, busy, canExportCsv, canExportMis,
  regionControls, change, locateTarget, onSetBeam, downloadExport}: Props) {
  const {t} = useI18n();
  const {raster} = draft;
  const grid = samplingSummary(draft.strategy, draft.gridDiameter, 1);
  const area = grid && gridAreaSize(grid.step, draft.gridArea);
  const [prefixInput, setPrefixInput] = useState(draft.prefix);
  const [rasterDraft, setRasterDraft] = useState<[number | null, number | null]>(() =>
    draft.raster ? [draft.raster[0], draft.raster[1]] : [null, null],
  );

  useEffect(() => {
    setPrefixInput(draft.prefix);
  }, [draft.prefix]);

  useEffect(() => {
    setRasterDraft(draft.raster ? [draft.raster[0], draft.raster[1]] : [null, null]);
  }, [draft.raster]);

  const mismatch = useMemo(
    () => isBoardFilenameMismatch(info.image, info.names.board),
    [info.image, info.names.board],
  );
  const methodDisplay = info.method ? info.method.split(/[\\/]/).pop() || info.method : '';
  const updateRasterAxis = (axis: 0 | 1, value: number | null) => {
    const next: [number | null, number | null] = [...rasterDraft] as [number | null, number | null];
    next[axis] = value;
    setRasterDraft(next);
    const [rx, ry] = next;
    if (rx !== null && ry !== null && Number.isInteger(rx) && Number.isInteger(ry) && rx > 0 && ry > 0) {
      change({raster: [rx, ry]});
    } else if (rx === null && ry === null) {
      change({raster: null});
    }
  };

  const rasterPartial = (rasterDraft[0] !== null) !== (rasterDraft[1] !== null);
  const handleRasterBlur = () => {
    if (rasterPartial) {
      change({raster: null});
    }
  };

  return (
    <>
      <div className="plan-section-card">
        <AcquisitionReview plan={draft} data={data} selected={selected} outside={outside} locate={locateTarget} onSetBeam={onSetBeam} />
        <hr className="plan-divider" />
        <div className="plan-kv-grid">
          <span><TranslatedText text={t.planning.imageFileLabel} /></span>
          <code title={info.image}>{info.image}</code>
          <span><TranslatedText text={t.planning.boardTitle} /></span>
          <code title={info.names.board}>{info.names.board}</code>
          <span><TranslatedText text={t.planning.methodLabel} /></span>
          <code title={info.method ?? ''}>{methodDisplay || <TranslatedText text={t.planning.methodMissing} />}</code>
        </div>

        {mismatch && <Alert type="warning" showIcon message={<TranslatedText text={t.planning.filenameMismatch} />} />}

        <Button
          block
          icon={<FileSpreadsheet size={15} />}
          disabled={busy || !canExportCsv}
          onClick={() => downloadExport('csv')}
        >
          <TranslatedText text={t.planning.exportCsv} />
        </Button>
        {grid && (
          <Button block icon={<FileSpreadsheet size={15} />} disabled={busy || !canExportCsv}
            onClick={() => downloadExport('samples')}>
            {t.planning.gridCsv}
          </Button>
        )}
      </div>

      <div className="plan-section-card">
        <h3 className="plan-card-title"><TranslatedText text={grid ? t.planning[draft.strategy] : t.planning.generateTitle} /></h3>
        <div className="plan-field-row">
          <span><TranslatedText text={t.planning.areaPrefixLabel} /></span>
          <Input
            size="small"
            maxLength={32}
            disabled={busy}
            value={prefixInput}
            onBlur={() => setPrefixInput(draft.prefix)}
            onChange={(e) => {
              const cleaned = sanitizeAreaPrefix(e.target.value);
              setPrefixInput(cleaned);
              if (cleaned) change({prefix: cleaned});
            }}
          />
        </div>

        {grid && area ? (
          <>
            <Alert type="warning" showIcon message={t.planning.gridNotice} />
            <div className="plan-field-row">
              <span>Raster (µm)</span><code>{grid.step} × {grid.step}</code>
            </div>
            <Checkbox checked={Boolean(draft.gridArea)} disabled={busy}
              onChange={(e) => change({gridArea: e.target.checked ? area : null})}>
              {t.planning.gridCustom}
            </Checkbox>
            <div className="plan-field-row">
              <span>{t.planning.gridSize}</span>
              <div className="plan-raster-inputs">
                {([0, 1] as const).map((axis) => (
                  <InputNumber<number> key={axis} size="small" aria-label={`MIS ${axis ? 'Y' : 'X'}`}
                    min={0.01} max={300000} disabled={busy || !draft.gridArea} value={area[axis]}
                    onChange={(value) => {
                      if (value !== null) change({gridArea: axis ? [area[0], value] : [value, area[1]]});
                    }} />
                ))}
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="plan-field-row">
              <span><TranslatedText text={t.planning.squareSideLabel} /></span>
              <InputNumber<number>
                size="small"
                min={0.01}
                max={100000}
                placeholder={t.planning.autoSize}
                disabled={busy}
                value={draft.side}
                onChange={(side) => change({side})}
              />
            </div>

            <div className="plan-field-row">
              <span><TranslatedText text={t.planning.rasterLabel} /></span>
              <div className="plan-raster-inputs">
                <InputNumber<number>
                  size="small"
                  aria-label="Raster X"
                  placeholder="X"
                  precision={0}
                  min={1}
                  max={100000}
                  disabled={busy}
                  value={rasterDraft[0]}
                  onBlur={handleRasterBlur}
                  onChange={(v) => updateRasterAxis(0, v)}
                />
                <span className="plan-raster-sep">×</span>
                <InputNumber<number>
                  size="small"
                  aria-label="Raster Y"
                  placeholder="Y"
                  precision={0}
                  min={1}
                  max={100000}
                  disabled={busy}
                  value={rasterDraft[1]}
                  onBlur={handleRasterBlur}
                  onChange={(v) => updateRasterAxis(1, v)}
                />
              </div>
            </div>

            {!regionControls && draft.side === null && raster && !rasterPartial && (
              <p className="plan-export-note"><TranslatedText text={t.planning.rasterFootprint(raster[0], raster[1])} /></p>
            )}
            {rasterPartial && (
              <Alert type="info" showIcon message={<TranslatedText text={t.planning.rasterIncomplete} />} />
            )}

          </>
        )}
        {regionControls}

        {info.areaCount > 0 && (
          <Checkbox
            checked={draft.append}
            disabled={busy}
            onChange={(e) => change({append: e.target.checked})}
          >
            <TranslatedText text={t.planning.appendOriginalAreas(info.areaCount)} />
          </Checkbox>
        )}

        {(grid || draft.side || raster) && draft.targets.length > 0 && data && !data.regionsValid && (
          <Alert type="warning" showIcon message={<TranslatedText text={t.planning.regionsInvalidWarning} />} />
        )}

        <p className="plan-export-note">
          <TranslatedText text={t.planning.exportDisclaimer} />
        </p>

        <details className="sequence-replay">
          <summary><TranslatedText text={t.planning.replay} /></summary>
          <Button block icon={<Download size={15} />} disabled={busy || !canExportMis}
            onClick={() => downloadExport('py')}>
            <TranslatedText text={t.planning.downloadPython} />
          </Button>
          <p className="plan-export-note"><TranslatedText text={t.planning.scriptHelp} /></p>
          <code className="sequence-command">uv run generate.py template.mis output.mis</code>
        </details>
      </div>
    </>
  );
}
