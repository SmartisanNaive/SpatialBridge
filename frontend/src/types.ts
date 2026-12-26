export type SpatialCalibration = {
  pixel_size_x_um: number;
  pixel_size_y_um: number;
  source: string;
};
export type Source = {
  spatial_calibration?: SpatialCalibration | null;
  key: string;
  role: string;
  path: string;
  width: number;
  height: number;
  label: string;
  filename_parameter?: string;
  image_parameter?: string;
};
export type Registration = {
  source_key: string;
  matrix: number[][];
  status: string;
  method: string;
  metric: Record<string, unknown>;
  coverage: number[];
};
export type Report = {
  sources: Source[];
  registrations: Registration[];
  maldi_data?: MaldiData;
  spatial_mapping?: SpatialMapping;
  limitations: string[];
  validation_artifacts?: string[];
};
export type ProgressInfo = {stage?: string; completed?: number; total?: number};
export type Project = {id: string; created_at?: string; deleted_at?: string | null; source_dir?: string; project_name?: string; import_type?: string; upload_id?: string; status: string; error?: string; stage?: string; progress?: ProgressInfo; report?: Report};
export type DemoInfo = {available: boolean; label: string};
export type UploadRole = 'pre' | 'after' | 'sbd' | 'heatmap';
export type UploadChunk = {index: number; size: number; sha256: string};
export type UploadFileState = {id: string; role: UploadRole; filename: string; size: number; chunk_size: number; total_chunks: number; channel?: number | null; uploaded_chunks: number[]; chunks: UploadChunk[]; uploaded_size: number};
export type AssemblyProgress = {
  stage?: string;
  current_file?: string;
  completed_files?: number;
  total_files?: number;
  completed_bytes?: number;
  total_bytes?: number;
  percent?: number;
};
export type UploadSession = {id: string; created_at: string; project_name?: string | null; status: string; completed_project_id?: string | null; error?: string | null; files: UploadFileState[]; assembly_progress?: AssemblyProgress | null};
export type CoordinateModel = {
  schema_version?: number;
  calibration_version?: string;
  calibration_status?: string;
  model_type: string;
  source?: string;
  target?: string;
  coordinate_order?: string;
  degree: number;
  term_order?: string[];
  normalization: {center: [number, number]; scale: [number, number]};
  coefficients: number[][];
  valid_domain?: {world?: [number, number, number, number]; outside_behavior?: string};
  footprint_domain?: {world?: [number, number, number, number]};
  grid_geometry?: {spot_size_um?: [number, number]; physical_spacing_um?: [number, number]; expected_image_pitch_px?: number};
};
export type MaldiData = {
  available: boolean;
  filename?: string;
  spot_count?: number | null;
  raster_count?: number | null;
  rasters?: Array<{id: number; spot_count: number; x_min: number; x_max: number; y_min: number; y_max: number}>;
  value_fields?: Array<{key: string; label: string; min: number; max: number; mean: number; index?: number}>;
  reason?: string;
};
export type RegistrationCandidate = {
  id: string;
  signs: [number, number];
  offset: [number, number];
  overlap_fraction: number;
  preview: string;
};
export type RegistrationReview = {
  revision: string;
  candidates: RegistrationCandidate[];
  selected_id?: string;
  direction_resolved: boolean;
  integer_offset_resolved: boolean;
  geometry_passed: boolean;
  truncated: boolean;
};
export type DirectionValidation = {
  resolved?: boolean;
  signs?: [number, number];
  integer_offset?: [number, number];
  margin_nodes?: number;
  integer_offset_resolved?: boolean;
  integer_offset_margin_nodes?: number;
  offset_bounds?: [[number, number], [number, number]];
  evidence?: string;
};
export type SpatialMapping = {
  registration_review?: RegistrationReview;
  available: boolean;
  status: string;
  reason?: string;
  alignment_reference?: 'sbd_board' | 'heatmap';
  quality?: string;
  primary_raster?: number;
  coordinate_convention?: {point_order?: string; image_array_order?: string; homogeneous?: string; pixel_origin?: string};
  coordinate_validation?: {world_chain_pre_vs_after_px?: {median_px?: number; p95_px?: number; p99_px?: number}; roundtrip_px?: Record<string, {median_px?: number; p95_px?: number; p99_px?: number; valid_count?: number}>};
  coordinate_model?: CoordinateModel | null;
  calibration_version?: string;
  direction_validation?: DirectionValidation;
  geometry_validation?: {selected_degree?: number; passed?: boolean; final_fit?: {median_px?: number; p95_px?: number; p99_px?: number}; geometry?: {folding_rejected?: boolean; boundary_rejected?: boolean}};
  matrix_roles?: Record<string, string>;
  matrices?: {world_to_pre?: number[][]; after_to_pre?: number[][]; world_to_after?: number[][]; heat_to_pre?: number[][]};
  board?: {filename: string; width: number; height: number; path?: string};
  heatmap?: {filename: string; mz?: string | null; path?: string};
  heatmap_candidates?: Array<{filename: string; path?: string; mz?: string | null; sbd_original_consistency?: {median_px?: number; p95_px?: number; p99_px?: number}}>;
  metrics?: {
    sbd_original_consistency?: {global?: {median_px?: number; p95_px?: number; p99_px?: number}; by_raster?: unknown[]};
    lattice_matching?: {
      applied?: boolean;
      method?: string;
      seed_name?: string;
      display_mode?: string;
      anchor_after_px?: [number, number];
      translation_after_px?: [number, number];
      integer_phase_shift_after_px?: [number, number];
      lattice_vectors_after_px?: Array<[number, number]>;
      expected_grid_pitch_px?: number;
      confidence?: number;
      direction_validation?: DirectionValidation;
      topology?: {connected_count?: number; matched_count?: number; cycle_conflicts?: number; unmatched_optical_count?: number};
      optical_validation?: {selected_degree?: number; passed?: boolean; holdout_fraction?: number; candidates?: Array<{degree: number; validation?: {median_px?: number; p95_px?: number; max_regional_p95_px?: number}}>; geometry?: {folding_rejected?: boolean; boundary_rejected?: boolean}};
    };
    pit_detection?: {
      threshold?: number;
      spot_size_world?: [number, number];
      spot_size_pre_px?: [number, number];
      spot_vectors_pre_px?: Array<[number, number]>;
      expected_spot_diameter_px?: number;
      expected_grid_pitch_px?: number;
      match_tolerance_px?: number;
      threshold_method?: string;
      offset_percentiles_px?: Record<string, number>;
      grid_matching?: {matched_count?: number; accepted_count?: number; unmatched_count?: number}
    };
  };
  spot_cache?: string;
  spot_count?: number;
  mapped_spot_count?: number;
  candidate_count?: number;
  detected_pit_count?: number;
  value_fields?: Array<{key: string; label: string; index?: number; min?: number | null; max?: number | null; mean?: number | null}>;
};
export type Viewport = {layer?: string; x?: number; y?: number; zoom?: number; imageX?: number; imageY?: number; manualPoints?: ManualPoint[]};
export type ActivityTab = 'layers' | 'ion' | 'report' | 'settings';
export type BottomPanelTab = 'picker' | 'table';

export type WorkspaceSettings = {
  version: 2;
  layer: ViewLayer;
  mode: ViewMode;
  swapLayers: boolean;
  comparePosition: number;
  lensSize: number;
  lensOverlap: number;
  lensFixed: boolean;
  showGrid: boolean;
  showPits: boolean;
  overlayOpacity: number;
  sidebarOpen: boolean;
  reducedMotion: boolean;
  activityTab?: ActivityTab;
  sidebarWidth?: number;
  bottomOpen?: boolean;
  bottomTab?: BottomPanelTab;
  bottomHeight?: number;
  inspectorOpen?: boolean;
  inspectorWidth?: number;
};
export type SavedViewResponse = {version?: number; viewport?: Viewport | null; settings?: Partial<WorkspaceSettings>};
export type ViewLayer = 'pre' | 'after';
export type ViewMode = 'single' | 'compare' | 'lens';
export type LensCenter = {x: number; y: number};
export type LensRoles = {outer: ViewLayer; inner: ViewLayer};
export type LensTransitionPhase = 'expand' | 'crossfade-prep' | 'crossfade';
export type LensTransition = {from: LensRoles; to: LensRoles; phase: LensTransitionPhase; id: number};
export type ManualPoint = {
  id: string;
  x: number;
  y: number;
  value?: number;
  note?: string;
  sbd_spot_id?: number;
  raster?: number;
  field_key?: string;
  match_distance_px?: number;
  pit_score?: number;
  auto_detected?: boolean;
};
export type PendingPoint = {
  x: number;
  y: number;
  value?: number;
  sbd_spot_id?: number;
  raster?: number;
  field_key?: string;
  field_label?: string;
  match_distance_px?: number;
  pit_score?: number;
  auto_detected?: boolean;
};
export type SpotRow = {
  spot_id: number;
  raster: number;
  x: number;
  y: number;
  pre_x: number;
  pre_y: number;
  after_x: number | null;
  after_y: number | null;
  original_x?: number | null;
  original_y?: number | null;
  world_x?: number | null;
  world_y?: number | null;
  mapped: boolean;
  detected: boolean;
  calibration_version?: string | null;
  hit_mode?: string;
  footprint_distance_px?: number;
  footprint_hit?: boolean;
  pit_score?: number | null;
  pit_offset_px?: number | null;
  value?: number | null;
  field_key?: string | null;
  field_label?: string | null;
  normalizations?: Array<{key: string; label: string; value: number | null}>;
};
export type GridPoint = {spot_id: number; raster: number; x: number; y: number; pre_x?: number; pre_y?: number; after_x?: number | null; after_y?: number | null; original_x?: number | null; original_y?: number | null; world_x?: number | null; world_y?: number | null; mapped?: boolean; calibration_version?: string | null; detected: boolean};
export type SpotOverlayResponse = {items: GridPoint[]; total: number; detected_total: number; returned: number; sampled: boolean; primary_raster?: number | null; calibration_version?: string | null};
export type NearestSpot = SpotRow & {found: boolean; distance_px?: number; reason?: string};
export type HeatmapInfo = {available: boolean; filename?: string; label?: string; mirrored?: boolean; rotation_degrees?: number; inliers?: number; error_p95_px?: number; warning?: string};
export type HeatmapColors = Map<number, string>;

export type FramePoint = {x: number; y: number; index?: number};
export type GridSpatialIndex = {source: GridPoint[]; bucketSize: number; buckets: Map<string, number[]>};

export type PlanPoint = [number, number];
export type PlanPair = [PlanPoint, PlanPoint];
export type PlanRole = 'pre' | 'board';
export interface PlanInfo {
  spatial_calibration?: Partial<Record<PlanRole, SpatialCalibration>>;
  names: Record<PlanRole, string> & {mis: string | null};
  pre: PlanPoint;
  board: PlanPoint;
  tileSize: number;
  image: string;
  teach: PlanPoint[];
  areaCount: number;
  outlines: PlanPoint[][];
  raster: string | null;
  method: string | null;
}
export interface AcquisitionTarget {
  id: number;
  position: PlanPoint;
  name: string;
  group: string;
  enabled: boolean;
}
export type PlanExport = 'mis' | 'csv' | 'py' | 'samples';
export interface TargetPlan {
  strategy: 'single' | 'standard' | 'overlap';
  gridDiameter: number;
  gridArea: PlanPoint | null;
  nextId: number;
  raster: PlanPoint | null;
  append: boolean;
  prefix: string;
  pairs: PlanPair[];
  targets: AcquisitionTarget[];
  diameter: number | null;
  side: number | null;
  confirmed: boolean;
}
export interface PlanProjection {
  clippedGrids?: number[];
  lowSpotGrids?: number[];
  regionStats?: {dimensions: PlanPoint[]; centerShift: number[]; areaError: number[]; estimatedSpots: number[]};
  coverageOffsets?: {pre: PlanPoint[]; board: PlanPoint[]};
  sampleOffsets?: {pre: PlanPoint[]; board: PlanPoint[]; stage: PlanPoint[]};
  overlaps: number[];
  invalidRegions: number[];
  idealOffsets: {pre: PlanPoint[]; board: PlanPoint[]} | null;
  prePolygons: PlanPoint[][];
  board: PlanPoint[];
  stage: PlanPoint[];
  valid: boolean[];
  footprints: [PlanPair, PlanPair] | null;
  polygons: PlanPoint[][];
  regionsValid: boolean;
}
