import { useEffect, useRef } from 'react';
import { cn } from '@/lib/utils';
import './GeneratingLoader.css';

interface GeneratingLoaderProps {
  label: string;
  className?: string;
}

export function GeneratingLoader({ label, className }: GeneratingLoaderProps) {
  const timerRef = useRef<HTMLSpanElement>(null);
  const letters = Array.from(label);

  useEffect(() => {
    const startedAt = performance.now();
    const timer = window.setInterval(() => {
      const deciseconds = Math.floor((performance.now() - startedAt) / 100);
      const seconds = ((deciseconds % 600) / 10).toFixed(1);
      if (timerRef.current) {
        timerRef.current.textContent = deciseconds < 600
          ? `${seconds}s`
          : `${Math.floor(deciseconds / 600)}m ${seconds}s`;
      }
    }, 100);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <div
      className={cn('generating-loader-wrapper', className)}
      role="status"
      aria-live="polite"
      aria-label={label}
    >
      <div className="generating-loader-head">
        <div className="generating-loader-text" aria-hidden="true">
          {letters.map((char, index) => (
            <span
              key={index}
              className="generating-loader-letter"
              style={{ animationDelay: `${(index * 0.08).toFixed(2)}s` }}
            >
              {char === ' ' ? '\u00A0' : char}
            </span>
          ))}
        </div>
        <span ref={timerRef} className="generating-loader-timer" aria-hidden="true">0.0s</span>
      </div>
      <div className="generating-loader-bar" aria-hidden="true" />
    </div>
  );
}
