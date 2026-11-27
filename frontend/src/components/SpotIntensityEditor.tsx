import {useRef, useState} from 'react';
import {Alert, Input} from 'antd';
import {errorText} from '../api';
import {useI18n} from '../i18n';
import {spotNumber} from '../utils';
import './SpotIntensityEditor.css';

export function SpotIntensityEditor({value, disabled = false, onSave}: {
  value: number | null | undefined;
  disabled?: boolean;
  onSave: (value: number | null) => Promise<void>;
}) {
  const {language} = useI18n();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submitting = useRef(false);

  const save = async (next: number | null) => {
    if (submitting.current || disabled) return;
    submitting.current = true;
    setBusy(true);
    setError('');
    try {
      await onSave(next);
      setEditing(false);
    } catch (cause) {
      setError(errorText(cause, language));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };
  const activate = (event: {ctrlKey: boolean; metaKey: boolean; shiftKey: boolean}) => {
    if (busy || disabled) return;
    if (event.shiftKey) {
      void save(null);
    } else if (event.ctrlKey || event.metaKey) {
      setDraft(value == null ? '' : String(value));
      setError('');
      setEditing(true);
    }
  };

  return (
    <>
      {editing ? (
        <Input
          className="spot-intensity-input"
          aria-label={language === 'zh' ? '强度值' : 'Intensity'}
          autoFocus
          inputMode="decimal"
          value={draft}
          disabled={busy}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === 'Escape') {
              setEditing(false);
              setError('');
            } else if (event.key === 'Enter') {
              event.preventDefault();
              const parsed = Number(draft);
              if (!draft.trim() || !Number.isFinite(parsed) || parsed < 0) {
                setError(language === 'zh' ? '请输入非负数值。' : 'Enter a nonnegative number.');
                return;
              }
              void save(parsed);
            }
          }}
        />
      ) : (
        <strong>
          <button
            type="button"
            className="spot-intensity-value"
            aria-label={language === 'zh' ? '强度值' : 'Intensity'}
            aria-busy={busy}
            disabled={disabled || busy}
            onClick={activate}
            onContextMenu={(event) => {
              if (event.ctrlKey) {
                event.preventDefault();
                activate(event);
              }
            }}
          >{spotNumber(value, 3)}</button>
        </strong>
      )}
      {error && <Alert type="error" message={error} showIcon />}
    </>
  );
}
