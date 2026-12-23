/** Why Merge can't be asked for yet, for its tip while it is disabled. Empty when it can. */
export function mergeBlocked(stage: string, base = 'main'): string {
  return stage === 'fail' ? 'Checks are failing. Fix them first' : stage === 'conflicts' ? `It has conflicts with ${base}. Fix them first` : stage === 'draft' ? 'Still a draft. Mark it ready first' : '';
}
