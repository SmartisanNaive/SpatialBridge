import {ArrowRight, Layers, ScanLine} from 'lucide-react';
import {TranslatedText, useI18n} from '../i18n';
import {AppHeader} from './AppHeader';
import LetterGlitch from './LetterGlitch';
import './WorkspaceHome.css';

export function WorkspaceHome() {
  const {t: {workspace: w}} = useI18n();
  const choices = [
    {path: 'planning', Icon: ScanLine, phase: w.before, title: w.plan, description: w.planDesc, action: w.openPlan},
    {path: 'analysis', Icon: Layers, phase: w.after, title: w.analyze, description: w.analysisDesc, action: w.openAnalysis},
  ];
  return (
    <div className="workspace-home">
      <LetterGlitch />
      <AppHeader className="app-header--home" />
      <main>
        <h1><TranslatedText text={w.title} /></h1>
        <div className="workspace-choices">
          {choices.map(({path, Icon, phase, title, description, action}) => (
            <a href={`#/${path}`} key={path} className={`workspace-choice workspace-choice--${path}`}>
              <div className="workspace-phase"><Icon size={28} strokeWidth={1.6} /><TranslatedText text={phase} /></div>
              <h2><TranslatedText text={title} /></h2>
              <p><TranslatedText text={description} /></p>
              <div className="workspace-enter"><TranslatedText text={action} /><ArrowRight size={19} /></div>
            </a>
          ))}
        </div>
      </main>
    </div>
  );
}
