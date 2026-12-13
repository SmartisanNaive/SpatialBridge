import type {AcquisitionTarget, PlanPoint, TargetPlan} from './types';

export function newTargets(points: PlanPoint[], nextId: number, group: string): AcquisitionTarget[] {
  return points.map((position, i) => ({id: nextId + i, position, enabled: true, group, name: ''}));
}

export interface TargetHistory {
  past: AcquisitionTarget[][];
  future: AcquisitionTarget[][];
  plan: TargetPlan;
}

export function editPlan(state: TargetHistory, action: Partial<TargetPlan> | 'undo' | 'redo'): TargetHistory {
  const {past, future, plan} = state;
  if (action === 'undo' || action === 'redo') {
    const undo = action === 'undo';
    const targets = (undo ? past : future).at(-1);
    if (!targets) return state;
    return {
      plan: {...plan, targets},
      past: undo ? past.slice(0, -1) : [...past, plan.targets],
      future: undo ? [...future, plan.targets] : future.slice(0, -1),
    };
  }
  return {
    plan: {...plan, ...action, confirmed: action.pairs ? false : action.confirmed ?? plan.confirmed},
    past: action.targets ? [...past.slice(-49), plan.targets] : past,
    future: action.targets ? [] : future,
  };
}
