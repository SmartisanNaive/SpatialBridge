import {useMemo} from 'react';
import {useI18n} from '../i18n';
import {AppHeader} from './AppHeader';
import {type FolderSheet, FrostedFolderLookbook} from './FrostedFolderLookbook';
import LetterGlitch from './LetterGlitch';
import './WorkspaceHome.css';

export function WorkspaceHome() {
  const {t: {workspace: w}} = useI18n();

  const sheets = useMemo<FolderSheet[]>(() => [
    {
      image: '/images/workspace-before.webp?v=2',
      alt: w.beforeAlt,
      code: w.before,
      title: w.plan,
      detail: w.planDesc,
      action: w.openPlan,
      href: '#/planning',
    },
    {
      image: '/images/workspace-after.webp?v=2',
      alt: w.afterAlt,
      code: w.after,
      title: w.analyze,
      detail: w.analysisDesc,
      action: w.openAnalysis,
      href: '#/analysis',
    },
  ], [w]);

  return (
    <div className="workspace-home">
      <LetterGlitch />
      <AppHeader className="app-header--home" />
      <main className="workspace-home__stage">
        <FrostedFolderLookbook
          title="SpatialBridge"
          subtitle={w.folderSubtitle}
          line={w.folderLine}
          footer={w.title}
          wordmark="Bridge"
          sheets={sheets}
          openLabel={w.openFolder}
          closeLabel={w.closeFolder}
          tint="#4fb6a1"
          paper="#fbfcfb"
          background="transparent"
          surface="light"
          showHint={false}
          height="100dvh"
        />
      </main>
    </div>
  );
}
