import React, {Suspense, lazy, useEffect, useRef, useState} from 'react';
import ReactDOM from 'react-dom/client';
import {ConfigProvider, Spin} from 'antd';
import {AnimatePresence, motion} from 'motion/react';
import {parseRoute, screenTransitionKey} from './flow';
import type {AppRoute} from './flow';
import type {Project, DemoInfo} from './types';
import {apiFetch, errorText} from './api';
import {ProjectHome} from './components/ProjectHome';
import {ProcessingScreen, FailedProjectScreen} from './components/StatusScreens';
import {LanguageProvider, useI18n} from './i18n';
import 'antd/dist/reset.css';
import './styles.css';

// The workbench pulls in OpenSeadragon and the canvas viewer; load it only
// when a project is opened so the home page stays light.
const Planner = lazy(() => import('./components/Planner'));
const Workbench = lazy(() => import('./components/Workbench').then((module) => ({default: module.Workbench})));

function RedesignedApp() {
  const {t, language} = useI18n();
  const [route, setRoute] = useState<AppRoute>(() => parseRoute());
  const [projects, setProjects] = useState<Project[]>([]);
  const [activeProject, setActiveProject] = useState<Project | null>(null);
  const [demoAvailable, setDemoAvailable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [projectLoading, setProjectLoading] = useState(false);
  const [homeError, setHomeError] = useState('');
  const [connectionError, setConnectionError] = useState('');
  const requestVersion = useRef(0);
  const activeProjectRef = useRef<Project | null>(null);
  activeProjectRef.current = activeProject;
  const busyRef = useRef(false);
  const deletedIdsRef = useRef(new Set<string>());
  const filterVisibleProjects = (items: Project[]) => items.filter((item) => !item.deleted_at && !deletedIdsRef.current.has(item.id));
  const routeMotionDuration = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : .2;

  const navigateHome = () => {
    if (window.location.hash !== '#/') window.location.hash = '#/';
    else setRoute({kind: 'home'});
  };
  const navigatePlanning = (id?: string) => {
    const hash = id ? `#/planning/${encodeURIComponent(id)}` : '#/planning';
    if (window.location.hash !== hash) window.location.hash = hash;
    else setRoute({kind: 'planning', id});
  };
  const navigateProject = (id: string) => {
    const hash = `#/projects/${encodeURIComponent(id)}`;
    if (window.location.hash !== hash) window.location.hash = hash;
    else setRoute({kind: 'project', id});
  };

  useEffect(() => {
    const onHashChange = () => setRoute(parseRoute());
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => {
    let active = true;
    const load = async () => {
      const [projectsResult, demoResult] = await Promise.allSettled([
        apiFetch<Project[]>('/projects'),
        apiFetch<DemoInfo>('/demo'),
      ]);
      if (!active) return;
      if (projectsResult.status === 'fulfilled') setProjects(filterVisibleProjects(projectsResult.value));
      else setHomeError(errorText(projectsResult.reason));
      if (demoResult.status === 'fulfilled') {
        const demo = demoResult.value;
        setDemoAvailable(demo.available);
      } else if (projectsResult.status === 'fulfilled') {
        // Keep the project list usable when only the optional demo endpoint
        // is unavailable.
        setHomeError(errorText(demoResult.reason));
      }
      if (projectsResult.status === 'fulfilled' && demoResult.status === 'fulfilled') setHomeError('');
    };
    load();
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (route.kind !== 'project') {
      setProjectLoading(false);
      setConnectionError('');
      return;
    }
    const version = ++requestVersion.current;
    const hasCurrentProject = activeProjectRef.current?.id === route.id;
    let active = true;
    if (!hasCurrentProject) {
      setProjectLoading(true);
      setActiveProject(null);
    }
    setConnectionError('');
    apiFetch<Project>(`/projects/${encodeURIComponent(route.id)}`)
      .then((item) => {
        if (active && version === requestVersion.current) {
          setHomeError('');
          setActiveProject(item);
          setProjects((items) => items.some((existing) => existing.id === item.id)
            ? items.map((existing) => existing.id === item.id ? {...existing, ...item} : existing)
            : [item, ...items]);
        }
      })
      .catch((error) => {
        if (!active || version !== requestVersion.current) return;
        if (!hasCurrentProject) {
          setHomeError(errorText(error));
          navigateHome();
        } else {
          setConnectionError('offline');
        }
      })
      .finally(() => { if (active && version === requestVersion.current) setProjectLoading(false); });
    return () => { active = false; };
  }, [route.kind, route.kind === 'project' ? route.id : '']);

  useEffect(() => {
    if (route.kind !== 'project' || !activeProject || activeProject.id !== route.id || !['queued', 'running'].includes(activeProject.status)) return;
    let active = true;
    let timer: number | undefined;
    let delay = 900;
    const poll = async () => {
      try {
        const item = await apiFetch<Project>(`/projects/${activeProject.id}`);
        if (!active) return;
        setActiveProject(item);
        setProjects((items) => items.some((existing) => existing.id === item.id)
          ? items.map((existing) => existing.id === item.id ? {...existing, ...item} : existing)
          : [item, ...items]);
        setConnectionError('');
        delay = 900;
      } catch {
        if (active) setConnectionError('offline');
        delay = Math.min(delay * 2, 8000);
      } finally {
        if (active) timer = window.setTimeout(poll, delay);
      }
    };
    timer = window.setTimeout(poll, 0);
    return () => { active = false; if (timer) window.clearTimeout(timer); };
  }, [activeProject?.id, activeProject?.status, route.kind, route.kind === 'project' ? route.id : '']);

  const hasProcessingProjects = projects.some((item) => ['queued', 'running'].includes(item.status));
  useEffect(() => {
    const viewingProcessingProject = route.kind === 'project' && activeProject?.id === route.id &&
      Boolean(activeProject && ['queued', 'running'].includes(activeProject.status));
    if (viewingProcessingProject || !hasProcessingProjects) return;
    let active = true;
    let timer: number | undefined;
    let delay = 2400;
    const refresh = async () => {
      try {
        const items = filterVisibleProjects(await apiFetch<Project[]>('/projects'));
        if (active) {
          setProjects(items);
          setActiveProject((current) => current && items.some((item) => item.id === current.id)
            ? {...current, ...items.find((item) => item.id === current.id)}
            : current && deletedIdsRef.current.has(current.id) ? null : current);
          setHomeError('');
        }
        delay = 2400;
      } catch {
        // The next scheduled refresh retries without repeatedly surfacing a
        // toast while the processing task continues in the backend.
        if (active) setHomeError(t.main.refreshFailed);
        delay = Math.min(delay * 2, 8000);
      } finally {
        if (active) timer = window.setTimeout(refresh, delay);
      }
    };
    timer = window.setTimeout(refresh, delay);
    return () => { active = false; if (timer) window.clearTimeout(timer); };
  }, [activeProject?.id, activeProject?.status, hasProcessingProjects, route.kind === 'project' ? route.id : '', t.main.refreshFailed]);

  const startDemo = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setHomeError('');
    try {
      const item = await apiFetch<Project>('/demo', {method: 'POST'});
      setActiveProject(item);
      setProjects((items) => [item, ...items.filter((existing) => existing.id !== item.id)]);
      navigateProject(item.id);
    } catch (error) {
      setHomeError(errorText(error, language));
    } finally { busyRef.current = false; setBusy(false); }
  };
  const retryProject = async (item: Project) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setHomeError('');
    try {
      const retried = await apiFetch<Project>(`/projects/${encodeURIComponent(item.id)}/retry`, {method: 'POST'});
      setActiveProject(retried);
      setProjects((items) => [retried, ...items.filter((existing) => existing.id !== retried.id)]);
      navigateProject(retried.id);
    } catch (error) {
      setHomeError(errorText(error, language));
    } finally { busyRef.current = false; setBusy(false); }
  };
  const deleteProject = async (item: Project): Promise<boolean> => {
    if (busyRef.current) return false;
    busyRef.current = true;
    setBusy(true);
    setHomeError('');
    try {
      await apiFetch<{deleted: boolean; id: string}>(`/projects/${encodeURIComponent(item.id)}`, {method: 'DELETE'});
      deletedIdsRef.current.add(item.id);
      setProjects((items) => items.filter((existing) => existing.id !== item.id));
      setActiveProject((current) => current?.id === item.id ? null : current);
      return true;
    } catch (error) {
      setHomeError(errorText(error, language));
      return false;
    } finally { busyRef.current = false; setBusy(false); }
  };
  const handleUploadedProject = (item: Project) => {
    setActiveProject(item);
    setProjects((items) => [item, ...items.filter((existing) => existing.id !== item.id)]);
    navigateProject(item.id);
  };
  const openProject = (item: Project) => { setActiveProject(null); navigateProject(item.id); };
  const handleUpdatedProject = (item: Project) => {
    setActiveProject((current) => current?.id === item.id ? item : current);
    setProjects((items) => items.map((existing) => existing.id === item.id ? item : existing));
  };

  const routeLoading = (
    <div className="route-loading" role="status" aria-busy="true" aria-label={t.main.loadingProject}>
      <div className="route-loading-inner">
        <Spin />
        <span>{t.main.loadingProject}</span>
      </div>
    </div>
  );
  let content: React.ReactNode;
  if (route.kind === 'planning') {
    content = (
      <Suspense fallback={routeLoading}>
        <Planner planId={route.id} onSelectPlan={navigatePlanning} onHome={navigateHome} />
      </Suspense>
    );
  } else if (route.kind === 'home') {
    content = <ProjectHome projects={projects} currentProject={activeProject} onProject={handleUploadedProject} onDemo={startDemo} demoAvailable={demoAvailable} onOpen={openProject} onRetry={retryProject} onDelete={deleteProject} busy={busy} error={homeError || undefined} />;
  } else if (projectLoading || !activeProject) {
    content = routeLoading;
  } else if (activeProject.status === 'failed') {
    content = <FailedProjectScreen project={activeProject} onHome={navigateHome} onRetry={() => retryProject(activeProject)} busy={busy} error={homeError || undefined} />;
  } else if (activeProject.status === 'ready' && !activeProject.report) {
    content = <FailedProjectScreen project={activeProject} onHome={navigateHome} onRetry={() => retryProject(activeProject)} busy={busy} error={t.main.missingReport} />;
  } else if (activeProject.status !== 'ready') {
    content = <ProcessingScreen project={activeProject} onHome={navigateHome} connectionError={connectionError || undefined} />;
  } else {
    const review = activeProject.report?.spatial_mapping?.registration_review;
    const workbenchKey = JSON.stringify([activeProject.id, review?.revision, review?.selected_id]);
    content = <Suspense fallback={routeLoading}><Workbench key={workbenchKey} project={activeProject} onHome={navigateHome} onUpdated={handleUpdatedProject} /></Suspense>;
  }
  return <AnimatePresence initial={false} mode="wait"><motion.div key={screenTransitionKey(route, activeProject, projectLoading)} className="screen-transition" initial={{opacity: 0}} animate={{opacity: 1}} exit={{opacity: 0}} transition={{duration: routeMotionDuration}}>{content}</motion.div></AnimatePresence>;
}

const appRoot = ReactDOM.createRoot(document.getElementById('root')!);
appRoot.render(
  <ConfigProvider
    theme={{
      token: {
        fontFamily: 'var(--app-font)',
        colorPrimary: '#2d6a5b',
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
      <RedesignedApp />
    </LanguageProvider>
  </ConfigProvider>
);
const hotModule = (import.meta as ImportMeta & {hot?: {dispose: (callback: () => void) => void}}).hot;
hotModule?.dispose(() => appRoot.unmount());
