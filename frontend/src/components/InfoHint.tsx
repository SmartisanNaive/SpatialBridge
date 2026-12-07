import type {ReactNode} from 'react';
import {Popover} from 'antd';
import type {TooltipPlacement} from 'antd/es/tooltip';
import {Info} from 'lucide-react';
import './InfoHint.css';

export function InfoHint({
  content,
  title,
  label = 'Info',
  placement = 'top',
  className,
}: {
  content: string | string[] | ReactNode;
  title?: ReactNode;
  label?: string;
  placement?: TooltipPlacement;
  className?: string;
}) {
  const renderedContent = Array.isArray(content) ? (
    <ul className="info-hint-list">
      {content.map((item, index) => (
        <li key={`${index}-${item}`}>{item}</li>
      ))}
    </ul>
  ) : (
    <div className="info-hint-text">{content}</div>
  );

  return (
    <Popover
      title={title}
      content={renderedContent}
      trigger={['hover', 'click']}
      placement={placement}
      overlayClassName="info-hint-popover"
    >
      <button
        type="button"
        className={className ? `info-hint-btn ${className}` : 'info-hint-btn'}
        aria-label={label}
        onClick={(event) => event.stopPropagation()}
      >
        <Info size={13} strokeWidth={2} aria-hidden="true" />
      </button>
    </Popover>
  );
}
