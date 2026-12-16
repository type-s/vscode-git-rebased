import { computeLineChanges, computeTextChanges, type DiffChange, type TextChange } from './diff';

export type Side = 'left' | 'right';
export type BlockType = 'left' | 'right' | 'identical' | 'simple' | 'conflict';
export type Choice = 'pending' | 'accepted' | 'ignored';

/**
 * A three-way merge unit derived from the base revision.
 *
 * `leftLines` / `rightLines` always describe what the respective side shows for
 * the base span `[baseStart, baseEnd)`: the side's replacement when that side
 * changed the span, otherwise the unchanged base lines.
 */
export interface MergeBlock {
  id: number;
  type: BlockType;
  baseStart: number;
  baseEnd: number;
  hasLeft: boolean;
  hasRight: boolean;
  baseLines: string[];
  leftLines: string[];
  rightLines: string[];
  /** Present for `simple` blocks: the clean character-level merge of both sides. */
  mergedLines?: string[];
  leftChoice: Choice;
  rightChoice: Choice;
  /** `simple` blocks: resolved by merging both sides instead of picking one. */
  simpleMerged: boolean;
  /** The result lines of this block were edited directly by the user. */
  manual: boolean;
}

export interface MergeSummary {
  changes: number;
  conflicts: number;
  resolvedConflicts: number;
  simpleConflicts: number;
  unresolvedSimpleConflicts: number;
}

function rangesInteract(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  const aEmpty = aStart === aEnd;
  const bEmpty = bStart === bEnd;
  if (aEmpty && bEmpty) {
    return aStart === bStart;
  }
  if (aEmpty) {
    return bStart < aStart && aStart < bEnd;
  }
  if (bEmpty) {
    return aStart < bStart && bStart < aEnd;
  }
  return aStart < bEnd && bStart < aEnd;
}

function textChangesInteract(a: TextChange, b: TextChange): boolean {
  return rangesInteract(a.baseStart, a.baseEnd, b.baseStart, b.baseEnd);
}

/**
 * Three-way merge of a single line at character level.
 * Returns null when the two sides touch overlapping characters with different edits.
 */
export function mergeLineChars(base: string, left: string, right: string): string | null {
  if (left === right) {
    return left;
  }
  if (left === base) {
    return right;
  }
  if (right === base) {
    return left;
  }
  const leftChanges = computeTextChanges(base, left);
  const rightChanges = computeTextChanges(base, right);

  const unique = new Map<string, TextChange>();
  for (const change of [...leftChanges, ...rightChanges]) {
    unique.set(`${change.baseStart}:${change.baseEnd}:${change.text}`, change);
  }
  const combined = [...unique.values()].sort(
    (a, b) => a.baseStart - b.baseStart || a.baseEnd - b.baseEnd,
  );

  // Duplicate changes are removed above. Pairwise interaction between distinct
  // changes from opposite sides is always a conflict.
  for (const lc of leftChanges) {
    for (const rc of rightChanges) {
      const sameEffect =
        lc.baseStart === rc.baseStart && lc.baseEnd === rc.baseEnd && lc.text === rc.text;
      if (!sameEffect && textChangesInteract(lc, rc)) {
        return null;
      }
    }
  }

  let output = '';
  let cursor = 0;
  for (const change of combined) {
    if (change.baseStart < cursor) {
      // Overlapping distinct changes that were not caught above (defensive).
      return null;
    }
    output += base.slice(cursor, change.baseStart) + change.text;
    cursor = change.baseEnd;
  }
  output += base.slice(cursor);
  return output;
}

/**
 * Character-level merge for a block where both sides replaced the same number
 * of base lines with the same number of lines. Returns null for hard conflicts.
 */
export function mergeSimpleLines(
  baseLines: readonly string[],
  leftLines: readonly string[],
  rightLines: readonly string[],
): string[] | null {
  if (baseLines.length === 0) {
    return null;
  }
  if (leftLines.length !== baseLines.length || rightLines.length !== baseLines.length) {
    return null;
  }
  const merged: string[] = [];
  let changed = false;
  for (let i = 0; i < baseLines.length; i += 1) {
    const line = mergeLineChars(baseLines[i], leftLines[i], rightLines[i]);
    if (line === null) {
      return null;
    }
    if (leftLines[i] !== rightLines[i]) {
      changed = true;
    }
    merged.push(line);
  }
  if (!changed) {
    return null;
  }
  return merged;
}

function sameLines(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

function sliceSideForGroup(
  sideLines: readonly string[],
  groupChanges: readonly DiffChange[],
  baseStart: number,
  baseEnd: number,
): string[] {
  const sorted = [...groupChanges].sort(
    (a, b) => a.baseStart - b.baseStart || a.baseEnd - b.baseEnd,
  );
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  const start = first.sideStart - (first.baseStart - baseStart);
  const end = last.sideEnd + (baseEnd - last.baseEnd);
  return sideLines.slice(Math.max(0, start), Math.max(0, end));
}

/**
 * Compute aligned three-way blocks from base, left ("yours") and right ("theirs").
 */
export function buildBlocks(
  base: readonly string[],
  left: readonly string[],
  right: readonly string[],
  options: { autoApplyNonConflicting?: boolean } = {},
): MergeBlock[] {
  const leftChanges = computeLineChanges(base, left);
  const rightChanges = computeLineChanges(base, right);
  const nL = leftChanges.length;
  const nR = rightChanges.length;

  const parent = Array.from({ length: nL + nR }, (_, i) => i);
  const find = (x: number): number => {
    let root = x;
    while (parent[root] !== root) {
      root = parent[root];
    }
    let cur = x;
    while (parent[cur] !== cur) {
      const next = parent[cur];
      parent[cur] = root;
      cur = next;
    }
    return root;
  };
  const union = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) {
      parent[rb] = ra;
    }
  };

  for (let i = 0; i < nL; i += 1) {
    const a = leftChanges[i];
    for (let j = 0; j < nR; j += 1) {
      const b = rightChanges[j];
      if (rangesInteract(a.baseStart, a.baseEnd, b.baseStart, b.baseEnd)) {
        union(i, nL + j);
      }
    }
  }

  interface Group {
    left: DiffChange[];
    right: DiffChange[];
  }
  const groups = new Map<number, Group>();
  const groupFor = (idx: number): Group => {
    const root = find(idx);
    let group = groups.get(root);
    if (!group) {
      group = { left: [], right: [] };
      groups.set(root, group);
    }
    return group;
  };
  for (let i = 0; i < nL; i += 1) {
    groupFor(i).left.push(leftChanges[i]);
  }
  for (let j = 0; j < nR; j += 1) {
    groupFor(nL + j).right.push(rightChanges[j]);
  }

  interface Draft {
    baseStart: number;
    baseEnd: number;
    hasLeft: boolean;
    hasRight: boolean;
    baseLines: string[];
    leftLines: string[];
    rightLines: string[];
    type: BlockType;
    mergedLines?: string[];
  }

  const drafts: Draft[] = [];
  for (const group of groups.values()) {
    let baseStart = Number.POSITIVE_INFINITY;
    let baseEnd = -1;
    for (const change of [...group.left, ...group.right]) {
      baseStart = Math.min(baseStart, change.baseStart);
      baseEnd = Math.max(baseEnd, change.baseEnd);
    }
    const baseLines = base.slice(baseStart, baseEnd);
    const hasLeft = group.left.length > 0;
    const hasRight = group.right.length > 0;
    const leftLines = hasLeft
      ? sliceSideForGroup(left, group.left, baseStart, baseEnd)
      : baseLines;
    const rightLines = hasRight
      ? sliceSideForGroup(right, group.right, baseStart, baseEnd)
      : baseLines;

    let type: BlockType;
    let mergedLines: string[] | undefined;
    if (hasLeft && hasRight) {
      if (sameLines(leftLines, rightLines)) {
        type = 'identical';
      } else {
        const merged = mergeSimpleLines(baseLines, leftLines, rightLines);
        if (merged) {
          type = 'simple';
          mergedLines = merged;
        } else {
          type = 'conflict';
        }
      }
    } else if (hasLeft) {
      type = 'left';
    } else {
      type = 'right';
    }
    drafts.push({
      baseStart,
      baseEnd,
      hasLeft,
      hasRight,
      baseLines,
      leftLines,
      rightLines,
      type,
      mergedLines,
    });
  }

  drafts.sort((a, b) => a.baseStart - b.baseStart || a.baseEnd - b.baseEnd);

  const blocks: MergeBlock[] = drafts.map((draft, id) => ({
    id,
    type: draft.type,
    baseStart: draft.baseStart,
    baseEnd: draft.baseEnd,
    hasLeft: draft.hasLeft,
    hasRight: draft.hasRight,
    baseLines: draft.baseLines,
    leftLines: draft.leftLines,
    rightLines: draft.rightLines,
    mergedLines: draft.mergedLines,
    leftChoice: draft.hasLeft ? 'pending' : 'ignored',
    rightChoice: draft.hasRight ? 'pending' : 'ignored',
    simpleMerged: false,
    manual: false,
  }));

  if (options.autoApplyNonConflicting) {
    applyNonConflicting(blocks, 'all');
  }
  return blocks;
}

/** Result lines contributed by a block for its current choices (ignores manual edits). */
export function getBlockResultLines(block: MergeBlock): string[] {
  switch (block.type) {
    case 'left':
      return block.leftChoice === 'accepted' ? block.leftLines : block.baseLines;
    case 'right':
      return block.rightChoice === 'accepted' ? block.rightLines : block.baseLines;
    case 'identical':
      return block.leftChoice === 'accepted' && block.rightChoice === 'accepted'
        ? block.leftLines
        : block.baseLines;
    case 'simple':
      if (block.simpleMerged) {
        return block.mergedLines ?? block.baseLines;
      }
      if (block.leftChoice === 'accepted') {
        return block.leftLines;
      }
      if (block.rightChoice === 'accepted') {
        return block.rightLines;
      }
      return block.baseLines;
    case 'conflict':
      if (block.leftChoice === 'accepted') {
        return block.leftLines;
      }
      if (block.rightChoice === 'accepted') {
        return block.rightLines;
      }
      return block.baseLines;
  }
}

/** Build the complete structured result for a set of blocks. */
export function buildResultLines(base: readonly string[], blocks: readonly MergeBlock[]): string[] {
  const sorted = [...blocks].sort((a, b) => a.baseStart - b.baseStart || a.baseEnd - b.baseEnd);
  const output: string[] = [];
  let cursor = 0;
  for (const block of sorted) {
    for (let i = cursor; i < block.baseStart; i += 1) {
      output.push(base[i]);
    }
    output.push(...getBlockResultLines(block));
    cursor = block.baseEnd;
  }
  for (let i = cursor; i < base.length; i += 1) {
    output.push(base[i]);
  }
  return output;
}

export function isConflictBlock(block: MergeBlock): boolean {
  return block.type === 'simple' || block.type === 'conflict';
}

export function isBlockResolved(block: MergeBlock): boolean {
  if (!isConflictBlock(block)) {
    return true;
  }
  if (block.manual || block.simpleMerged) {
    return true;
  }
  if (block.leftChoice === 'accepted' || block.rightChoice === 'accepted') {
    return true;
  }
  return block.leftChoice === 'ignored' && block.rightChoice === 'ignored';
}

export function isBlockFullyAccepted(block: MergeBlock): boolean {
  switch (block.type) {
    case 'left':
      return block.leftChoice === 'accepted';
    case 'right':
      return block.rightChoice === 'accepted';
    case 'identical':
      return block.leftChoice === 'accepted' && block.rightChoice === 'accepted';
    case 'simple':
      return (
        block.simpleMerged ||
        (block.leftChoice === 'accepted' && block.rightChoice === 'accepted')
      );
    case 'conflict':
      return block.leftChoice === 'accepted' && block.rightChoice === 'accepted';
  }
}

/** Accept the given side for one block. For conflicts this resolves the block. */
export function acceptSide(block: MergeBlock, side: Side): void {
  block.manual = false;
  switch (block.type) {
    case 'left':
      if (side === 'left') {
        block.leftChoice = 'accepted';
      }
      break;
    case 'right':
      if (side === 'right') {
        block.rightChoice = 'accepted';
      }
      break;
    case 'identical':
      block.leftChoice = 'accepted';
      block.rightChoice = 'accepted';
      break;
    case 'simple':
    case 'conflict':
      block.simpleMerged = false;
      if (side === 'left') {
        block.leftChoice = 'accepted';
        block.rightChoice = 'ignored';
      } else {
        block.rightChoice = 'accepted';
        block.leftChoice = 'ignored';
      }
      break;
  }
}

/** Ignore one side's change in a block. */
export function ignoreSide(block: MergeBlock, side: Side): void {
  block.manual = false;
  switch (block.type) {
    case 'left':
      if (side === 'left') {
        block.leftChoice = 'ignored';
      }
      break;
    case 'right':
      if (side === 'right') {
        block.rightChoice = 'ignored';
      }
      break;
    case 'identical':
      block.leftChoice = 'ignored';
      block.rightChoice = 'ignored';
      break;
    case 'simple':
    case 'conflict':
      if (block.simpleMerged) {
        block.simpleMerged = false;
        if (side === 'left') {
          block.leftChoice = 'ignored';
          block.rightChoice = 'accepted';
        } else {
          block.rightChoice = 'ignored';
          block.leftChoice = 'accepted';
        }
      } else if (side === 'left') {
        block.leftChoice = 'ignored';
      } else {
        block.rightChoice = 'ignored';
      }
      break;
  }
}

/** Ignore every change in a block, keeping the base lines in the result. */
export function ignoreBlock(block: MergeBlock): void {
  block.manual = false;
  block.simpleMerged = false;
  if (block.hasLeft) {
    block.leftChoice = 'ignored';
  }
  if (block.hasRight) {
    block.rightChoice = 'ignored';
  }
  if (block.type === 'identical') {
    block.leftChoice = 'ignored';
    block.rightChoice = 'ignored';
  }
}

/** Reset a block to its initial, undecided state. */
export function resetBlock(block: MergeBlock): void {
  block.manual = false;
  block.simpleMerged = false;
  block.leftChoice = block.hasLeft ? 'pending' : 'ignored';
  block.rightChoice = block.hasRight ? 'pending' : 'ignored';
}

/** Use the character-merged content of a simple conflict. */
export function resolveSimple(block: MergeBlock): boolean {
  if (block.type !== 'simple') {
    return false;
  }
  block.manual = false;
  block.simpleMerged = true;
  block.leftChoice = 'accepted';
  block.rightChoice = 'accepted';
  return true;
}

/** Apply non-conflicting changes from the chosen scope. Returns how many blocks changed. */
export function applyNonConflicting(blocks: MergeBlock[], scope: 'left' | 'right' | 'all'): number {
  let changed = 0;
  for (const block of blocks) {
    // Blocks edited by hand in the result are a user decision; never overwrite them.
    if (block.manual) {
      continue;
    }
    if (block.type === 'left' && (scope === 'left' || scope === 'all')) {
      if (block.leftChoice !== 'accepted') {
        changed += 1;
      }
      block.leftChoice = 'accepted';
    } else if (block.type === 'right' && (scope === 'right' || scope === 'all')) {
      if (block.rightChoice !== 'accepted') {
        changed += 1;
      }
      block.rightChoice = 'accepted';
    } else if (block.type === 'identical' && scope === 'all') {
      if (block.leftChoice !== 'accepted' || block.rightChoice !== 'accepted') {
        changed += 1;
      }
      block.leftChoice = 'accepted';
      block.rightChoice = 'accepted';
    }
  }
  return changed;
}

/** Resolve every remaining conflict (simple or hard) in favor of one side. */
export function acceptAllConflicts(blocks: MergeBlock[], side: Side): number {
  let changed = 0;
  for (const block of blocks) {
    if (!isConflictBlock(block) || !block.hasLeft || !block.hasRight) {
      continue;
    }
    const before = isBlockResolved(block);
    acceptSide(block, side);
    if (!before || block.leftChoice === 'accepted' || block.rightChoice === 'accepted') {
      changed += 1;
    }
  }
  return changed;
}

/** Resolve every unresolved simple conflict using its character-level merge. */
export function resolveAllSimple(blocks: MergeBlock[]): number {
  let changed = 0;
  for (const block of blocks) {
    if (block.type === 'simple' && !isBlockResolved(block)) {
      resolveSimple(block);
      changed += 1;
    }
  }
  return changed;
}

export function summarizeBlocks(blocks: readonly MergeBlock[]): MergeSummary {
  let changes = 0;
  let conflicts = 0;
  let resolvedConflicts = 0;
  let simpleConflicts = 0;
  let unresolvedSimpleConflicts = 0;
  for (const block of blocks) {
    if (block.type === 'identical') {
      changes += 1;
    } else {
      changes += (block.hasLeft ? 1 : 0) + (block.hasRight ? 1 : 0);
    }
    if (isConflictBlock(block)) {
      conflicts += 1;
      if (block.type === 'simple') {
        simpleConflicts += 1;
      }
      if (isBlockResolved(block)) {
        resolvedConflicts += 1;
      } else if (block.type === 'simple') {
        unresolvedSimpleConflicts += 1;
      }
    }
  }
  return {
    changes,
    conflicts,
    resolvedConflicts,
    simpleConflicts,
    unresolvedSimpleConflicts,
  };
}

export function serializeChoices(blocks: readonly MergeBlock[]): BlockChoiceState[] {
  return blocks.map((block) => ({
    id: block.id,
    leftChoice: block.leftChoice,
    rightChoice: block.rightChoice,
    simpleMerged: block.simpleMerged,
    manual: block.manual,
  }));
}

export interface BlockChoiceState {
  id: number;
  leftChoice: Choice;
  rightChoice: Choice;
  simpleMerged: boolean;
  manual: boolean;
}

export function applyChoices(blocks: MergeBlock[], states: readonly BlockChoiceState[]): void {
  for (const state of states) {
    const block = blocks[state.id];
    if (!block) {
      continue;
    }
    block.leftChoice = state.leftChoice;
    block.rightChoice = state.rightChoice;
    block.simpleMerged = state.simpleMerged;
    block.manual = state.manual;
  }
}

/**
 * Auto-resolve a whole file when it contains no hard conflicts.
 * Non-conflicting changes are applied and simple conflicts are character-merged.
 * Returns null when the file has at least one hard conflict or nothing to resolve.
 */
export function autoMergeFile(
  base: readonly string[],
  left: readonly string[],
  right: readonly string[],
): { lines: string[]; blocks: MergeBlock[]; simpleCount: number } | null {
  const blocks = buildBlocks(base, left, right);
  let simpleCount = 0;
  for (const block of blocks) {
    if (block.type === 'conflict') {
      return null;
    }
    if (block.type === 'simple') {
      simpleCount += 1;
    }
  }
  if (simpleCount === 0) {
    return null;
  }
  applyNonConflicting(blocks, 'all');
  for (const block of blocks) {
    if (block.type === 'simple') {
      resolveSimple(block);
    }
  }
  return { lines: buildResultLines(base, blocks), blocks, simpleCount };
}
