import { isDeepStrictEqual } from 'node:util';

import { extractionSchemaV13, type ExtractionV13 } from '../../../shared/agentDistillation/v13';
import { ChangeOp, type ResolutionChange } from '../../../shared/agentDistillation/v131';
import { locatePath } from '../v13/decisions';

export function containsPath(parent: string, child: string): boolean {
  return child === parent || child.startsWith(`${parent}.`) || child.startsWith(`${parent}[`);
}

export function pathsOverlap(first: string, second: string): boolean {
  return containsPath(first, second) || containsPath(second, first);
}

export function applyChanges(original: ExtractionV13, changes: ResolutionChange[]): ExtractionV13 {
  const output = structuredClone(original);
  const edits = changes.filter(change => change.op !== ChangeOp.Keep);
  const replacements = edits.filter(change => change.op !== ChangeOp.Append);
  for (const [index, change] of replacements.entries()) {
    if (replacements.slice(0, index).some(other => pathsOverlap(other.path, change.path))) throw new Error(`Overlapping changes: ${change.path}`);
  }
  const operations = edits.map(change => {
    const target = locatePath(output, change.path);
    const destinationPath = change.op === ChangeOp.Move ? change.to : change.op === ChangeOp.Append ? change.path : undefined;
    const destination = destinationPath ? locatePath(output, destinationPath) : undefined;
    if (destination && (!Array.isArray(destination.value) || replacements.some(other => containsPath(other.path, destinationPath!)))) {
      throw new Error(`Append/move requires an unchanged destination array: ${destinationPath}`);
    }
    const value = change.op === ChangeOp.Move && change.value === undefined ? target.value : 'value' in change ? change.value : undefined;
    if ((change.op === ChangeOp.Set || change.op === ChangeOp.Append) && value === undefined) throw new Error(`Missing change value: ${change.path}`);
    return { change, target, destination, value: structuredClone(value) };
  });
  const removals: ReturnType<typeof locatePath>[] = [];
  for (const { change, target, destination, value } of operations) {
    if (change.op === ChangeOp.Set) target.parent[target.key] = value;
    if (destination) (destination.value as unknown[]).push(value);
    if (change.op === ChangeOp.Move || change.op === ChangeOp.Delete) removals.push(target);
  }
  for (const parent of new Set(removals.map(removal => removal.parent))) {
    for (const { key, value } of removals.filter(removal => removal.parent === parent).sort((first, second) => Number(second.key) - Number(first.key))) {
      if (Array.isArray(parent)) parent.splice(Number(key), 1);
      else parent[key] = Array.isArray(value) ? [] : null;
    }
  }
  return extractionSchemaV13.parse(output);
}

export function assertChangesMatch(original: ExtractionV13, resolved: ExtractionV13, changes: ResolutionChange[]): void {
  if (!isDeepStrictEqual(applyChanges(original, changes), resolved)) {
    throw new Error('resolved_extraction must exactly match the audited changes applied to the original snapshot');
  }
}
