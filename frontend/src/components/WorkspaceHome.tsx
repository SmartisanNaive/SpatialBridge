import {useCallback, useMemo, useState} from 'react';
import {useI18n} from '../i18n';
import {AppHeader} from './AppHeader';
import {type FolderSheet, FrostedFolderLookbook} from './FrostedFolderLookbook';
import LetterGlitch from './LetterGlitch';
import './WorkspaceHome.css';

const FOLDER_OPEN_KEY = 'spatialbridge_home_folder_open';
let memoryFolderOpen = false;

function readFolderOpen(): boolean {
  if (typeof window === 'undefined') return memoryFolderOpen;
  try {
    const saved = window.sessionStorage.getItem(FOLDER_OPEN_KEY);
    if (saved === '1') return true;
    if (saved === '0') return false;
  } catch {
    // Fall back to in-memory state when sessionStorage is unavailable.
  }
  return memoryFolderOpen;
}

function writeFolderOpen(open: boolean): void {
  memoryFolderOpen = open;
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(FOLDER_OPEN_KEY, open ? '1' : '0');
  } catch {
    // Keep the in-memory fallback when sessionStorage cannot be written.
  }
}

export function WorkspaceHome() {
  const {t: {workspace: w}} = useI18n();
  const [defaultOpen] = useState(readFolderOpen);
  const handleOpenChange = useCallback((open: boolean) => {
    writeFolderOpen(open);
  }, []);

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
          defaultOpen={defaultOpen}
          onOpenChange={handleOpenChange}
          height="100dvh"
        />
      </main>
    </div>
  );
}
