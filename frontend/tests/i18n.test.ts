import assert from 'node:assert/strict';
import test from 'node:test';
import {zh} from '../src/i18n/locales/zh.ts';
import {en} from '../src/i18n/locales/en.ts';
import {localizeBackendStage} from '../src/flow.ts';
import {limitationLabel, qualityLabel} from '../src/utils.ts';
import {errorText} from '../src/api.ts';

function checkKeys(zhObj: Record<string, unknown>, enObj: Record<string, unknown>, path = '') {
  for (const key of Object.keys(zhObj)) {
    const currentPath = path ? `${path}.${key}` : key;
    assert.ok(key in enObj, `Missing key in en: ${currentPath}`);
    const zhVal = zhObj[key];
    const enVal = enObj[key];
    assert.equal(typeof enVal, typeof zhVal, `Type mismatch for key ${currentPath}`);
    if (typeof zhVal === 'object' && zhVal !== null && !Array.isArray(zhVal)) {
      checkKeys(zhVal as Record<string, unknown>, enVal as Record<string, unknown>, currentPath);
    }
  }
}

test('i18n zh and en locales have matching keys and structural parity', () => {
  checkKeys(zh as unknown as Record<string, unknown>, en as unknown as Record<string, unknown>);
  checkKeys(en as unknown as Record<string, unknown>, zh as unknown as Record<string, unknown>);
});

test('localizeBackendStage translates integration and pipeline stages to English', () => {
  const stages = [
    '排队等待处理',
    '正在准备校验与合并文件…',
    '正在合并与校验 sample.sbd',
    '正在校验并转换 TIFF：pre.tif',
    '正在校验图像文件：after.png',
    '正在校验 SBD 文件：sample.sbd',
    '已完成校验：sample.sbd',
    '准备处理来源数据',
    '扫描来源文件',
    '生成多级图像瓦片',
    '生成 pre 高清瓦片（2/6）',
    '检测锚点并计算配准',
    '读取 MALDI 数据索引',
    '生成验证叠加图',
    '建立 SBD 与显微图坐标对应关系',
    '验证板图与热图对应关系：hotspot.png',
    '计算 SBD 板图到显微图变换',
    '计算热图到采集前/采集后显微图变换',
    '从全幅清晰弹坑恢复行列、方向和稀疏采集轮廓',
    '用采集后显微图确认灼烧坑候选',
    '已完成',
    '处理失败',
    '已中断',
  ];
  for (const stage of stages) {
    assert.equal(localizeBackendStage(stage, 'zh'), stage);
    const translated = localizeBackendStage(stage, 'en');
    assert.notEqual(translated, stage, `Expected English translation for stage: ${stage}`);
    assert.equal(/[\u4e00-\u9fff]/.test(translated), false, `Unexpected Chinese chars in: ${translated}`);
  }
});

test('limitationLabel and errorText translate backend report strings and errors to English', () => {
  const limitations = [
    'SBD raster 2 的坐标链已通过板图→热图→显微图和 OriginalCoordinates 一致性验证。',
    '其他 raster 若位于当前显微 PNG 覆盖范围外会保持未映射，不强行投影。',
    '全幅光学网格已按 polynomial degree 3 拟合，校准版本 sbd-optical-lattice-v2-degree3。',
    '全幅光学网格已按人工确认候选及 normalized_polynomial degree 2 拟合，校准版本 sbd-optical-lattice-v2-degree2。',
    '坐标链与几何拟合通过，但网格整数偏移待人工确认。',
    '当前没有建立 SBD→显微图坐标链，自动灼烧坑检测和自动取值不可用。',
    '导入时读取 SBD 坐标和 normalization 数值；关联完整 SBD 后可在质谱面板按需读取单点光谱和质量窗口强度。',
  ];
  for (const item of limitations) {
    const translated = limitationLabel(item, 'en');
    assert.equal(/[\u4e00-\u9fff]/.test(translated), false, `Unexpected Chinese chars in limitation: ${translated}`);
  }

  assert.equal(
    errorText('处理进程在上次会话中断，请重试。', 'en'),
    'Processing was interrupted in the previous session. Please retry.',
  );
  assert.equal(
    errorText('建立 SBD 坐标链失败：missing board', 'en'),
    'Failed to build SBD coordinate chain: missing board',
  );

  for (const quality of [
    '已按人工确认候选建立全幅网格（几何拟合通过）；统一 coordinate_model degree 2 已启用',
    '全幅网格方向与几何验证通过；统一 coordinate_model degree 2 已启用',
    '坐标链与几何拟合通过，但网格方向和整数偏移待人工确认',
    '坐标链与几何拟合通过，但网格方向待人工确认',
    '坐标链与几何拟合通过，但网格整数偏移待人工确认',
  ]) {
    const translated = qualityLabel(quality, 'en');
    assert.equal(/[\u4e00-\u9fff]/.test(translated), false, `Unexpected Chinese chars in quality: ${translated}`);
  }
});
