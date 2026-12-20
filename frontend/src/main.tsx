import {Suspense, lazy, useEffect, useState} from 'react';
import ReactDOM from 'react-dom/client';
import {ConfigProvider, Spin} from 'antd';
import {parseRoute} from './flow';
import {applyDesktopTitlebarAttribute} from './desktopShell';
import {LanguageProvider, TranslatedText, useI18n} from './i18n';
import GradientASCII from './components/GradientASCII';
import {WorkspaceHome} from './components/WorkspaceHome';
import 'antd/dist/reset.css';
import './styles.css';

const Planner = lazy(() => import('./components/Planner'));
const AnalysisApp = lazy(() => import('./AnalysisApp'));

function App() {
  const {t} = useI18n();
  const [route, setRoute] = useState(() => parseRoute());
  useEffect(() => {
    const sync = () => setRoute(parseRoute());
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  }, []);

  if (route.kind === 'home') return <WorkspaceHome />;
  return (
    <Suspense fallback={
      <div className="route-loading" role="status" aria-busy="true">
        <GradientASCII />
        <div className="route-loading-inner">
          <Spin />
          <span><TranslatedText text={t.main.loadingProject} /></span>
        </div>
      </div>
    }>
      {route.kind === 'planning' ? (
        <Planner planId={route.id} onHome={() => {window.location.hash = '#/';}}
          onSelectPlan={(id) => {window.location.hash = id ? `#/planning/${encodeURIComponent(id)}` : '#/planning';}} />
      ) : <AnalysisApp route={route} />}
    </Suspense>
  );
}

applyDesktopTitlebarAttribute();
const appRoot = ReactDOM.createRoot(document.getElementById('root')!);
appRoot.render(
  <ConfigProvider
    theme={{
      token: {
        fontFamily: 'var(--app-font)',
        colorPrimary: '#2d6a5b',
        colorSuccess: '#2d6a5b',
        colorSuccessBg: '#f2f6f4',
        colorSuccessBorder: '#d1ded8',
        colorSuccessText: '#235347',
        colorWarning: '#8d5b24',
        colorWarningBg: '#f7f4ef',
        colorWarningBorder: '#e1d8ca',
        colorWarningText: '#6b461d',
        colorError: '#a63f35',
        colorErrorBg: '#f8f2f1',
        colorErrorBorder: '#e5d0cd',
        colorErrorText: '#853129',
        colorInfo: '#3d5f6a',
        colorInfoBg: '#f2f5f6',
        colorInfoBorder: '#d4dde0',
        colorInfoText: '#2e4a53',
        fontSize: 12.5,
        fontSizeSM: 11.5,
        controlHeight: 32,
        controlHeightSM: 26,
        controlHeightLG: 36,
      },
      components: {
        Button: {
          contentFontSize: 12.5,
          contentFontSizeSM: 11.5,
          contentFontSizeLG: 13,
          paddingInline: 13,
          paddingInlineSM: 9,
          controlHeight: 32,
          controlHeightSM: 26,
          controlHeightLG: 36,
        },
      },
    }}
  >
    <LanguageProvider>
      <App />
    </LanguageProvider>
  </ConfigProvider>
);
const hotModule = (import.meta as ImportMeta & {hot?: {dispose: (callback: () => void) => void}}).hot;
hotModule?.dispose(() => appRoot.unmount());
