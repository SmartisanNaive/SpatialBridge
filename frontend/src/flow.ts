export type AnalysisRoute = {kind: 'analysis'} | {kind: 'project'; id: string};
export type AppRoute = {kind: 'planning'; id?: string} | {kind: 'home'} | AnalysisRoute;

export type ProjectLike = {id: string; source_dir?: string; project_name?: string; created_at?: string; status: string};
export type ViewLike = {viewport?: Record<string, unknown> | null; settings?: Record<string, unknown>};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

export function parseRoute(hash?: string): AppRoute {
  const value = hash ?? (typeof window === 'undefined' ? '' : window.location.hash);
  if (value === '#/analysis' || value === '#/analysis/') return {kind: 'analysis'};
  if (value === '#/planning' || value === '#/planning/') return {kind: 'planning'};
  const planMatch = value.match(/^#\/planning\/([^/]+)$/);
  if (planMatch) {
    try { return {kind: 'planning', id: decodeURIComponent(planMatch[1])}; } catch { return {kind: 'planning'}; }
  }
  const match = value.match(/^#\/projects\/([^/]+)$/);
  if (!match) return {kind: 'home'};
  try { return {kind: 'project', id: decodeURIComponent(match[1])}; } catch { return {kind: 'home'}; }
}

export function projectName(project: ProjectLike, lang: 'zh' | 'en' = 'zh') {
  const name = project.project_name?.trim();
  if (name === '内置示例') return 'DEMO';
  if (name) return name;
  const source = project.source_dir?.replace(/[\\/]+$/, '').split(/[\\/]/).pop();
  return source || (lang === 'en' ? `Project ${project.id.slice(0, 8)}` : `项目 ${project.id.slice(0, 8)}`);
}

export function projectStatusLabel(status: string, lang: 'zh' | 'en' = 'zh') {
  if (lang === 'en') {
    if (status === 'ready') return 'Ready';
    if (status === 'failed') return 'Failed';
    if (status === 'assembling') return 'Assembling';
    if (status === 'running') return 'Processing';
    return 'Queued';
  }
  if (status === 'ready') return '已就绪';
  if (status === 'failed') return '处理失败';
  if (status === 'assembling') return '文件合并中';
  if (status === 'running') return '处理中';
  return '排队中';
}

export function localizeBackendStage(rawStage: string, lang: 'zh' | 'en'): string {
  if (lang !== 'en') return rawStage;
  if (!rawStage) return '';
  if (rawStage.includes('正在准备校验与合并文件')) return 'Preparing server file validation & assembly…';
  const mergeMatch = rawStage.match(/^正在合并与校验\s+(.+)$/);
  if (mergeMatch) return `Assembling & verifying ${mergeMatch[1]}`;
  const tiffVerifyMatch = rawStage.match(/^正在校验并转换 TIFF[：:]\s*(.+)$/);
  if (tiffVerifyMatch) return `Validating & converting TIFF: ${tiffVerifyMatch[1]}`;
  const imageVerifyMatch = rawStage.match(/^正在校验图像文件[：:]\s*(.+)$/);
  if (imageVerifyMatch) return `Validating image: ${imageVerifyMatch[1]}`;
  const sbdVerifyMatch = rawStage.match(/^正在校验 SBD 文件[：:]\s*(.+)$/);
  if (sbdVerifyMatch) return `Validating SBD file: ${sbdVerifyMatch[1]}`;
  const doneVerifyMatch = rawStage.match(/^已完成校验[：:]\s*(.+)$/);
  if (doneVerifyMatch) return `Verified: ${doneVerifyMatch[1]}`;
  if (rawStage.includes('排队等待处理')) return 'Queued for processing';
  if (rawStage.includes('准备处理数据') || rawStage.includes('准备处理来源数据')) return 'Preparing data for processing';
  if (rawStage.includes('扫描来源文件')) return 'Scanning source files';
  const omeConvertMatch = rawStage.match(/转换\s*(\w+)\s*OME-TIFF/);
  if (omeConvertMatch) {
    const layer = omeConvertMatch[1] === 'pre' ? 'pre-acquisition' : omeConvertMatch[1] === 'after' ? 'post-acquisition' : omeConvertMatch[1];
    return `Converting ${layer} OME-TIFF with LUT to PNG`;
  }
  if (rawStage.includes('转换热图 TIFF')) return 'Converting heatmap TIFF to PNG';
  if (rawStage.includes('生成多级图像瓦片')) return 'Generating multi-level image tiles';
  const tileMatch = rawStage.match(/生成\s*(\w+)\s*高清瓦片[（(](\d+\s*\/\s*\d+)[)）]/);
  if (tileMatch) {
    const layer = tileMatch[1] === 'pre' ? 'pre-acquisition' : tileMatch[1] === 'after' ? 'post-acquisition' : tileMatch[1];
    return `Generating ${layer} tiles (${tileMatch[2]})`;
  }
  if (rawStage.includes('高清瓦片')) return 'Generating high-res tiles';
  if (rawStage.includes('检测锚点并计算配准')) return 'Detecting anchors & computing registration';
  if (rawStage.includes('读取 MALDI 数据索引')) return 'Reading MALDI data index';
  if (rawStage.includes('生成验证叠加图')) return 'Generating validation overlay';
  if (rawStage.includes('建立 SBD 与显微图坐标对应关系')) return 'Building SBD to microscopy coordinate mapping';
  const plateHeatmapMatch = rawStage.match(/验证板图与热图对应关系[：:]\s*(.+)/);
  if (plateHeatmapMatch) return `Verifying plate-to-heatmap alignment: ${plateHeatmapMatch[1]}`;
  if (rawStage.includes('验证板图与热图对应关系')) return 'Verifying plate-to-heatmap alignment';
  if (rawStage.includes('计算 SBD 板图到显微图变换')) return 'Computing SBD plate-to-microscopy transform';
  if (rawStage.includes('计算热图到采集前/采集后显微图变换')) return 'Computing heatmap-to-microscopy transform';
  if (rawStage.includes('从全幅清晰弹坑恢复行列、方向和稀疏采集轮廓')) {
    return 'Recovering grid rows/cols, orientation, and sparse footprint from clear burn pits';
  }
  if (rawStage.includes('用采集后显微图确认灼烧坑候选')) return 'Confirming burn pit candidates on post-acquisition microscopy';
  if (rawStage.includes('已完成')) return 'Completed';
  if (rawStage.includes('处理失败')) return 'Processing failed';
  if (rawStage.includes('已中断')) return 'Interrupted';
  return rawStage;
}

export function formatCreatedAt(value?: string, lang: 'zh' | 'en' = 'zh') {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString(lang === 'en' ? 'en-US' : 'zh-CN', {month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit'});
}

export function selectInitialViewport(session: ViewLike | null | undefined) {
  const viewport = isRecord(session?.viewport) ? session.viewport : undefined;
  return hasViewport(viewport) ? viewport! : {};
}

export function hasViewport(viewport: Record<string, unknown> | null | undefined) {
  return Boolean(viewport && typeof viewport.x === 'number' && Number.isFinite(viewport.x) && typeof viewport.y === 'number' && Number.isFinite(viewport.y) && typeof viewport.zoom === 'number' && Number.isFinite(viewport.zoom));
}

export function screenTransitionKey(
  route: AppRoute,
  activeProject: {id: string; status: string; report?: unknown} | null | undefined,
  projectLoading: boolean,
): string {
  if (route.kind === 'planning') return route.id ? `planning-${route.id}` : 'planning';
  if (route.kind !== 'project') return route.kind;
  if (projectLoading || !activeProject || activeProject.id !== route.id) {
    return `project-${route.id}-loading`;
  }
  if (activeProject.status === 'failed' || (activeProject.status === 'ready' && !activeProject.report)) {
    return `project-${route.id}-failed`;
  }
  if (activeProject.status !== 'ready') {
    // Keep queued/running/processing on one key so ProcessingScreen does not unmount and flash.
    return `project-${route.id}-processing`;
  }
  return `project-${route.id}-ready`;
}
