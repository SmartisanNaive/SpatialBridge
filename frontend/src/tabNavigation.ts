export function nextTabIndex(current: number, key: string, count: number): number | undefined {
  if (count <= 0) return undefined;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  const offset = key === 'ArrowRight' || key === 'ArrowDown'
    ? 1
    : key === 'ArrowLeft' || key === 'ArrowUp'
      ? -1
      : 0;
  if (!offset) return undefined;
  const start = current >= 0 && current < count ? current : 0;
  return (start + offset + count) % count;
}
