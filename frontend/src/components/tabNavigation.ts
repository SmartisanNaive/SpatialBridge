import type {KeyboardEvent} from 'react';
import {nextTabIndex} from '../tabNavigation';

export function handleTabListKeyDown(event: KeyboardEvent<HTMLElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;
  const currentTab = target.closest<HTMLElement>('[role="tab"]');
  if (!currentTab) return;
  const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]'))
    .filter((tab) => !tab.hasAttribute('disabled') && tab.getAttribute('aria-disabled') !== 'true');
  const next = nextTabIndex(tabs.indexOf(currentTab), event.key, tabs.length);
  if (next === undefined) return;
  event.preventDefault();
  tabs[next].scrollIntoView({block: 'nearest', inline: 'nearest'});
  tabs[next].focus();
  tabs[next].click();
}
