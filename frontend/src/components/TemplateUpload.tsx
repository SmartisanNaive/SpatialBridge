import {useRef} from 'react';
import {Button} from 'antd';
import {FilePlus2} from 'lucide-react';
import {useI18n} from '../i18n';

export function TemplateUpload({busy, onFile}: {busy: boolean; onFile: (file: File) => void}) {
  const {t: {planning: text}} = useI18n();
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="plan-section-card">
      <h3>{text.pendingTemplate}</h3>
      <span>{text.templateHint}</span>
      <small>{text.templateLocked}</small>
      <input type="file" ref={input} hidden accept=".mis,.bak" disabled={busy}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) onFile(file);
        }} />
      <Button disabled={busy} onClick={() => input.current?.click()} icon={<FilePlus2 size={15} />}>
        {text.attachTemplate}
      </Button>
    </div>
  );
}
