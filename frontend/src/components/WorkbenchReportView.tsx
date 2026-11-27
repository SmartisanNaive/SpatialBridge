import {Collapse, Typography} from 'antd';
import {CheckCircleFilled, SettingOutlined} from '@ant-design/icons';
import {apiUrl} from '../api';
import {TranslatedText, useI18n} from '../i18n';
import type {Project, Registration, Report, Source, SpatialMapping} from '../types';
import {RegistrationEstimateControl} from './RegistrationEstimateControl';
import {limitationLabel, methodLabel, qualityLabel} from '../utils';

export function WorkbenchReportView({
  projectId,
  report,
  preSource,
  afterSource,
  activeRegistration,
  mapping,
  mappingSuccess,
  autoPitTotal,
  onProjectChange,
  upwardOffsetSign,
}: {
  projectId: string;
  report: Report;
  preSource: Source;
  afterSource: Source;
  activeRegistration: Registration;
  mapping?: SpatialMapping;
  mappingSuccess: boolean;
  autoPitTotal: number;
  onProjectChange: (project: Project) => void;
  upwardOffsetSign: number | null;
}) {
  const {t, language} = useI18n();
  const estimatedMapping = mapping?.estimation?.enabled === true;
  const estimatedStatus = language === 'zh' ? '估计配准' : 'Estimated registration';
  const chainP95 = mapping?.coordinate_validation?.world_chain_pre_vs_after_px?.p95_px;
  const opticalP95 = mapping?.metrics?.lattice_matching?.optical_validation?.candidates?.find(
    (item) => item.degree === mapping?.metrics?.lattice_matching?.optical_validation?.selected_degree,
  )?.validation?.p95_px;
  const cornerMedian = activeRegistration.metric.corner_median_px;
  const artifact = report.validation_artifacts?.find((item) => item.includes('pre_after_overlay'));
  const pitArtifact = report.validation_artifacts?.find((item) => item.includes('after_burn_pits_overlay'));
  const regionArtifact = report.validation_artifacts?.find((item) => item.includes('lattice_fixed_regions'));

  return (
    <div className="wb-report-view">
      <div className="report-summary">
        <div className={`report-summary-icon${mappingSuccess ? ' is-success' : ' is-warning'}`}>
          {mappingSuccess ? <CheckCircleFilled /> : <SettingOutlined />}
        </div>
        <div>
          {!mappingSuccess && (
            <strong>
              <TranslatedText text={estimatedMapping ? estimatedStatus : t.workbench.suggestReview} />
            </strong>
          )}
          {!estimatedMapping && <span>
            <TranslatedText text={qualityLabel(mapping?.quality, language)} />
          </span>}
        </div>
      </div>

      <RegistrationEstimateControl projectId={projectId} mapping={mapping} upwardOffsetSign={upwardOffsetSign} onApplied={onProjectChange} />

      <div className="report-metrics wb-report-metrics">
        <div>
          <strong>{mapping?.mapped_spot_count?.toLocaleString() ?? '—'}</strong>
          <span>
            <TranslatedText text={t.workbench.mappedSpotsMetric} />
          </span>
        </div>
        <div>
          <strong>{autoPitTotal.toLocaleString()}</strong>
          <span>
            <TranslatedText text={t.workbench.confirmedPitsMetric} />
          </span>
        </div>
        <div>
          <strong>{Number.isFinite(opticalP95) ? `${opticalP95!.toFixed(2)} px` : '—'}</strong>
          <span>
            <TranslatedText text={t.workbench.opticalP95} />
          </span>
        </div>
      </div>

      <Collapse
        className="report-collapse"
        defaultActiveKey={['data', 'validation']}
        ghost
        items={[
          {
            key: 'data',
            label: t.workbench.regParamsTab,
            children: (
              <div className="report-detail-grid">
                <div>
                  <span><TranslatedText text={t.workbench.preImage} /></span>
                  <strong>{preSource.label || preSource.path || '—'}</strong>
                </div>
                <div>
                  <span><TranslatedText text={t.workbench.afterImage} /></span>
                  <strong>{afterSource.label || afterSource.path || '—'}</strong>
                </div>
                <div>
                  <span><TranslatedText text={t.workbench.regAlgorithm} /></span>
                  <strong><TranslatedText text={methodLabel(activeRegistration.method, language)} /></strong>
                </div>
                <div>
                  <span><TranslatedText text={t.workbench.coordModel} /></span>
                  <strong>{mapping?.coordinate_model ? `normalized_polynomial · degree ${mapping.coordinate_model.degree}` : '—'}</strong>
                </div>
                <div>
                  <span><TranslatedText text={t.workbench.calibrationVer} /></span>
                  <strong>{mapping?.calibration_version ?? '—'}</strong>
                </div>
                <div>
                  <span><TranslatedText text={t.workbench.primaryRasterSpot(mapping?.primary_raster ?? '—', mapping?.mapped_spot_count?.toLocaleString() ?? '—')} /></span>
                </div>
                <div>
                  <span><TranslatedText text={t.workbench.coordConsistency(Number.isFinite(chainP95) ? `${chainP95!.toFixed(3)} px · world→pre/after` : '—')} /></span>
                </div>
                <div>
                  <span><TranslatedText text={t.workbench.cornerMedian(typeof cornerMedian === 'number' && Number.isFinite(cornerMedian) ? cornerMedian.toFixed(2) : '—')} /></span>
                </div>
              </div>
            ),
          },
          {
            key: 'validation',
            label: t.workbench.validationTab,
            children: (
              <div className="report-previews">
                {artifact && (
                  <figure>
                    <img src={apiUrl(`/projects/${projectId}/validation/${artifact.replace(/^validation\//, '')}`)} alt={t.workbench.preAfterOverlay} />
                    <figcaption><TranslatedText text={t.workbench.preAfterOverlayCaption} /></figcaption>
                  </figure>
                )}
                {pitArtifact && (
                  <figure>
                    <img src={apiUrl(`/projects/${projectId}/validation/${pitArtifact.replace(/^validation\//, '')}`)} alt={t.workbench.pitDetection} />
                    <figcaption><TranslatedText text={t.workbench.pitDetectionCaption(autoPitTotal.toLocaleString())} /></figcaption>
                  </figure>
                )}
                {regionArtifact && (
                  <figure>
                    <img src={apiUrl(`/projects/${projectId}/validation/${regionArtifact.replace(/^validation\//, '')}`)} alt={t.workbench.regionValidation} />
                    <figcaption><TranslatedText text={t.workbench.regionValidationCaption} /></figcaption>
                  </figure>
                )}
                {!artifact && !pitArtifact && !regionArtifact && (
                  <Typography.Text type="secondary">
                    <TranslatedText text={t.workbench.noValidationPreview} />
                  </Typography.Text>
                )}
              </div>
            ),
          },
          ...(!estimatedMapping ? [{
            key: 'limitations',
            label: t.workbench.limitationsTab,
            children: (
              <ul className="report-limitations">
                {report.limitations.map((item) => (
                  <li key={item}>
                    <TranslatedText text={limitationLabel(item, language)} />
                  </li>
                ))}
              </ul>
            ),
          }] : []),
        ]}
      />
    </div>
  );
}
