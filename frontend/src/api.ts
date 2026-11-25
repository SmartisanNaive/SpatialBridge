
export const API = '/api';

export function apiUrl(path: string) {
  return `${API}${path.startsWith('/') ? path : `/${path}`}`;
}

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(apiUrl(path), init);
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.detail || `请求失败（${response.status}）`);
  return payload as T;
}

export function errorText(error: unknown, lang: 'zh' | 'en' = 'zh') {
  const value = error instanceof Error ? error.message : String(error);
  if (lang === 'en') {
    const knownEn: Record<string, string> = {
      'The source directory is required': 'Please specify the data directory.',
      'The source directory does not exist': 'The specified directory does not exist. Please check the path.',
      'Project not found': 'Project not found or has been deleted. Please return to home.',
      'Failed to fetch': 'Cannot connect to backend service. Please ensure the server is running.',
      'NetworkError when attempting to fetch resource.': 'Cannot connect to backend service. Please ensure the server is running.',
      'Load failed': 'Cannot connect to backend service. Please ensure the server is running.',
      'Network request failed': 'Cannot connect to backend service. Please ensure the server is running.',
      '上传来源清单不可用，请重新上传文件': 'Upload session expired. Please reselect files to upload.',
      '处理进程在上次会话中断，请重试。': 'Processing was interrupted in the previous session. Please retry.',
      '服务重启时文件合并中断。请重新提交完成操作，已上传分片会保留。': 'File assembly was interrupted by a server restart. Resubmit to complete (uploaded chunks are preserved).',
      '文件合并失败，请重试。': 'File assembly failed. Please retry.',
      '内置示例数据不可用': 'Demo dataset is unavailable.',
      '未找到 MALDI-数据/*.sbd': 'No MALDI-数据/*.sbd file found.',
      'SBD 中没有内嵌板图，也没有提供 TIFF/TIF 板图': 'No embedded optical board found in SBD and no TIFF/TIF board provided.',
      '板图→热图没有通过 SBD OriginalCoordinates 一致性验证': 'Plate-to-heatmap alignment failed SBD OriginalCoordinates consistency verification.',
      '没有可用的 SBD 点位': 'No SBD spots available.',
      '没有可用的已确认灼烧坑': 'No confirmed burn pits available.',
      '点击位置附近没有已确认的 SBD 灼烧坑': 'No confirmed SBD burn pit found near the clicked position.',
      '项目尚未关联完整 SBD 文件，请填写本机 SBD 路径。': 'Full SBD file not yet linked. Enter the absolute path to the .sbd file on the server.',
      '完整 SBD 源文件不存在，请重新关联本机文件或上传。': 'Linked full SBD source file no longer exists. Re-link or re-upload it.',
      '此项目使用的是坐标精简包，请关联或重新上传完整 SBD 文件以读取质谱。': 'This project uses a lightweight coordinate package; link or upload the full SBD file to read spectra.',
      '此 SBD 不包含可读取的全局质量轴和质谱数据。': 'This SBD does not contain a readable global m/z axis or mass spectra.',
      'SBD 不包含可读取的光谱或空间信号。': 'This SBD does not contain readable spectra or spatial signals.',
      '此 SBD 未保存可读取的单点光谱': 'This SBD does not store readable single-spot spectra.',
      '此 SBD 未保存按质量分箱的空间信号': 'This SBD does not store mass-binned spatial signals.',
    };
    if (knownEn[value]) return knownEn[value];
    const prefixRules: Array<[RegExp, string]> = [
      [/^读取 SBD 内嵌板图失败[：:]\s*(.+)$/, 'Failed to read embedded SBD board: '],
      [/^读取 SBD\/板图失败[：:]\s*(.+)$/, 'Failed to read SBD/board: '],
      [/^建立 SBD 坐标链失败[：:]\s*(.+)$/, 'Failed to build SBD coordinate chain: '],
      [/^读取 SBD 索引失败[：:]\s*(.+)$/, 'Failed to read SBD index: '],
      [/^读取 SBD 质谱失败[：:]\s*(.+)$/, 'Failed to read SBD spectra: '],
      [/^请求失败[（(](\d+)[）)]$/, 'Request failed ($1)'],
    ];
    for (const [pattern, replacement] of prefixRules) {
      const match = value.match(pattern);
      if (match) {
        return replacement.includes('$1') ? value.replace(pattern, replacement) : `${replacement}${match[1]}`;
      }
    }
    return value;
  }
  const known: Record<string, string> = {
    'The source directory is required': '请填写数据所在目录。',
    'The source directory does not exist': '指定的目录不存在，请检查路径。',
    'Project not found': '项目不存在或已被删除，请返回首页重新选择。',
    'Failed to fetch': '无法连接后端服务，请确认服务已启动。',
    'NetworkError when attempting to fetch resource.': '无法连接后端服务，请确认服务已启动。',
    'Load failed': '无法连接后端服务，请确认服务已启动。',
    'Network request failed': '无法连接后端服务，请确认服务已启动。',
    '上传来源清单不可用，请重新上传文件': '上传文件信息失效，请重新选择文件上传。',
  };
  return known[value] ?? value;
}
