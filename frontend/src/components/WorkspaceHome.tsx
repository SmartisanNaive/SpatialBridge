import {useMemo} from 'react';
import {useI18n} from '../i18n';
import {AppHeader} from './AppHeader';
import {type FolderSheet, FrostedFolderLookbook} from './FrostedFolderLookbook';
import './WorkspaceHome.css';

export function WorkspaceHome() {
  const {t: {workspace: w}} = useI18n();

  const sheets = useMemo<FolderSheet[]>(() => [
    {
      image: '/images/workspace-before.webp',
      alt: w.beforeAlt,
      code: w.before,
      title: w.plan,
      detail: w.planDesc,
      action: w.openPlan,
      href: '#/planning',
    },
    {
      image: '/images/workspace-after.webp',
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
          tint="#52b8a3"
          paper="#f3f7f6"
          background="#080d0b"
          height="100dvh"
        />
      </main>
    </div>
  );
}
