import { describe, expect, it } from 'vitest';
import { computeLineChanges, computeTextChanges } from '../src/core/diff';
import {
  acceptAllConflicts,
  acceptSide,
  applyChoices,
  applyNonConflicting,
  autoMergeFile,
  buildBlocks,
  buildResultLines,
  getBlockResultLines,
  ignoreBlock,
  ignoreSide,
  isBlockResolved,
  mergeLineChars,
  mergeSimpleLines,
  resetBlock,
  resolveAllSimple,
  resolveSimple,
  serializeChoices,
  summarizeBlocks,
  type MergeBlock,
} from '../src/core/mergeEngine';

function lines(text: string): string[] {
  return text === '' ? [] : text.split('\n');
}

function mergeText(base: string, left: string, right: string, auto = false) {
  const b = lines(base);
  const l = lines(left);
  const r = lines(right);
  const blocks = buildBlocks(b, l, r, { autoApplyNonConflicting: auto });
  return { blocks, result: buildResultLines(b, blocks) };
}

describe('diff helpers', () => {
  it('computes line changes including insertions and deletions', () => {
    const changes = computeLineChanges(['a', 'b', 'c', 'd'], ['a', 'x', 'c', 'd', 'e']);
    expect(changes).toEqual([
      { baseStart: 1, baseEnd: 2, sideStart: 1, sideEnd: 2 },
      { baseStart: 4, baseEnd: 4, sideStart: 4, sideEnd: 5 },
    ]);
  });

  it('computes text changes grouped into replacements', () => {
    expect(computeTextChanges('hello world', 'hello brave world')).toEqual([
      { baseStart: 6, baseEnd: 6, text: 'brave ' },
    ]);
    expect(computeTextChanges('abc', 'axc')).toEqual([{ baseStart: 1, baseEnd: 2, text: 'x' }]);
  });
});

describe('mergeLineChars', () => {
  it('merges edits at different parts of a line', () => {
    expect(mergeLineChars('hello world', 'HELLO world', 'hello WORLD')).toBe('HELLO WORLD');
    expect(mergeLineChars('abc', 'Xbc', 'abZ')).toBe('XbZ');
  });

  it('merges identical edits once', () => {
    expect(mergeLineChars('abc', 'aXc', 'aXc')).toBe('aXc');
  });

  it('handles insertions at change boundaries', () => {
    expect(mergeLineChars('abc', 'aXbc', 'aBc')).toBe('aXBc');
    expect(mergeLineChars('abc', 'abXc', 'aBc')).toBe('aBXc');
    expect(mergeLineChars('abc', 'Xabc', 'Abc')).toBe('XAbc');
    expect(mergeLineChars('abc', 'abcX', 'abC')).toBe('abCX');
  });

  it('detects overlapping edits', () => {
    expect(mergeLineChars('abc', 'aXc', 'aYc')).toBeNull();
    expect(mergeLineChars('abc', 'abXc', 'aBB')).toBeNull();
    expect(mergeLineChars('abc', 'aXbc', 'aYbc')).toBeNull();
  });
});

describe('buildBlocks', () => {
  it('classifies non-overlapping changes as left/right blocks', () => {
    const { blocks, result } = mergeText('a\nb\nc\nd\ne', 'A\nb\nc\nd\ne', 'a\nb\nc\nd\nE');
    expect(blocks.map((b) => b.type)).toEqual(['left', 'right']);
    // Result starts as base until changes are applied.
    expect(result).toEqual(lines('a\nb\nc\nd\ne'));
    applyNonConflicting(blocks, 'left');
    expect(buildResultLines(lines('a\nb\nc\nd\ne'), blocks)).toEqual(lines('A\nb\nc\nd\ne'));
    applyNonConflicting(blocks, 'all');
    expect(buildResultLines(lines('a\nb\nc\nd\ne'), blocks)).toEqual(lines('A\nb\nc\nd\nE'));
  });

  it('handles insertions on both sides at different positions', () => {
    const base = lines('a\nb\nc');
    const left = lines('a\nL\nb\nc');
    const right = lines('a\nb\nR\nc');
    const blocks = buildBlocks(base, left, right);
    expect(blocks.map((b) => b.type)).toEqual(['left', 'right']);
    applyNonConflicting(blocks, 'all');
    expect(buildResultLines(base, blocks)).toEqual(lines('a\nL\nb\nR\nc'));
  });

  it('treats identical insertions and replacements as identical blocks', () => {
    const base = lines('a\nb\nc');
    const left = lines('a\nX\nb\nc');
    const right = lines('a\nX\nb\nc');
    const blocks = buildBlocks(base, left, right);
    expect(blocks.map((b) => b.type)).toEqual(['identical']);
    expect(getBlockResultLines(blocks[0])).toEqual([]);
    expect(buildResultLines(base, blocks)).toEqual(lines('a\nb\nc'));
    applyNonConflicting(blocks, 'all');
    expect(buildResultLines(base, blocks)).toEqual(lines('a\nX\nb\nc'));
  });

  it('conflicts on different insertions at the same point', () => {
    const base = lines('a\nb');
    const left = lines('a\nL\nb');
    const right = lines('a\nR\nb');
    const blocks = buildBlocks(base, left, right);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe('conflict');
    expect(blocks[0].baseStart).toBe(1);
    expect(blocks[0].baseEnd).toBe(1);
    expect(blocks[0].leftLines).toEqual(['L']);
    expect(blocks[0].rightLines).toEqual(['R']);
    expect(buildResultLines(base, blocks)).toEqual(lines('a\nb'));
    acceptSide(blocks[0], 'left');
    expect(buildResultLines(base, blocks)).toEqual(lines('a\nL\nb'));
    acceptSide(blocks[0], 'right');
    expect(buildResultLines(base, blocks)).toEqual(lines('a\nR\nb'));
  });

  it('conflicts on overlapping replacements', () => {
    const base = lines('a\nb\nc');
    const left = lines('a\nLEFT\nc');
    const right = lines('a\nRIGHT\nc');
    const { blocks } = mergeText(base.join('\n'), left.join('\n'), right.join('\n'));
    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe('conflict');
    expect(blocks[0].baseLines).toEqual(['b']);
    acceptSide(blocks[0], 'left');
    expect(getBlockResultLines(blocks[0])).toEqual(['LEFT']);
    expect(blocks[0].rightChoice).toBe('ignored');
  });

  it('groups a broad change with multiple changes from the other side', () => {
    const base = lines('a\nb\nc');
    const left = lines('X\nb\nZ');
    const right = lines('Y');
    const blocks = buildBlocks(base, left, right);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe('conflict');
    expect(blocks[0].leftLines).toEqual(['X', 'b', 'Z']);
    expect(blocks[0].rightLines).toEqual(['Y']);
    acceptSide(blocks[0], 'left');
    expect(buildResultLines(base, blocks)).toEqual(lines('X\nb\nZ'));
  });

  it('merges compatible insertion and replacement at the same boundary', () => {
    const base = lines('a\nb');
    const left = lines('a\nL\nb');
    const right = lines('R\nb');
    const blocks = buildBlocks(base, left, right);
    expect(blocks.map((b) => b.type)).toEqual(['right', 'left']);
    expect(blocks.map((b) => [b.baseStart, b.baseEnd])).toEqual([[0, 1], [1, 1]]);
    applyNonConflicting(blocks, 'all');
    expect(buildResultLines(base, blocks)).toEqual(lines('R\nL\nb'));
  });

  it('treats an insertion inside a replaced range as a conflict', () => {
    const base = lines('a\nb\nc\nd');
    const left = lines('a\nb\nINS\nc\nd');
    const right = lines('a\nb\nc\nD');
    // left insertion at base index 2; right change at [3,4): no interaction
    expect(buildBlocks(base, left, right).map((b) => b.type)).toEqual(['left', 'right']);

    // insertion at base index 2 is strictly inside right's replacement of [1,3)
    const left2 = lines('a\nb\nINS\nc\nd');
    const right2 = lines('a\nY\nZ\nd');
    const blocks = buildBlocks(base, left2, right2);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe('conflict');
    expect(blocks[0].leftLines).toEqual(['b', 'INS', 'c']);
    expect(blocks[0].rightLines).toEqual(['Y', 'Z']);
    expect(blocks[0].baseLines).toEqual(['b', 'c']);
  });

  it('handles add/add conflicts without a base', () => {
    const blocks = buildBlocks([], ['left'], ['right']);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe('conflict');
    expect(blocks[0].baseLines).toEqual([]);
    acceptSide(blocks[0], 'right');
    expect(buildResultLines([], blocks)).toEqual(['right']);
  });

  it('handles a deleted side (modify/delete conflict)', () => {
    const base = lines('a\nb\nc');
    const blocks = buildBlocks(base, base, lines('a\nB\nc'));
    // left unchanged, right changed -> not a conflict, right-only block
    expect(blocks.map((b) => b.type)).toEqual(['right']);
    const deleted = buildBlocks(base, [], lines('a\nB\nc'));
    expect(deleted[0].type).toBe('conflict');
    expect(deleted[0].leftLines).toEqual([]);
    acceptSide(deleted[0], 'left');
    expect(buildResultLines(base, deleted)).toEqual([]);
    acceptSide(deleted[0], 'right');
    expect(buildResultLines(base, deleted)).toEqual(lines('a\nB\nc'));
  });

  it('auto-applies non-conflicting changes when requested', () => {
    const base = lines('a\nb\nc\nd\ne');
    const left = lines('A\nb\nc\nd\ne');
    const right = lines('a\nb\nc\nd\nE');
    const blocks = buildBlocks(base, left, right, { autoApplyNonConflicting: true });
    expect(buildResultLines(base, blocks)).toEqual(lines('A\nb\nc\nd\nE'));
  });
});

describe('simple conflicts', () => {
  it('detects simple conflicts when both sides edit different parts of the same line', () => {
    const base = lines('hello world');
    const left = lines('HELLO world');
    const right = lines('hello WORLD');
    const blocks = buildBlocks(base, left, right);
    expect(blocks[0].type).toBe('simple');
    expect(blocks[0].mergedLines).toEqual(['HELLO WORLD']);
    // Not applied by apply all non-conflicting changes.
    applyNonConflicting(blocks, 'all');
    expect(buildResultLines(base, blocks)).toEqual(lines('hello world'));
    expect(isBlockResolved(blocks[0])).toBe(false);
    expect(resolveSimple(blocks[0])).toBe(true);
    expect(isBlockResolved(blocks[0])).toBe(true);
    expect(buildResultLines(base, blocks)).toEqual(lines('HELLO WORLD'));
  });

  it('rejects multi-line edits that change line counts', () => {
    expect(mergeSimpleLines(['a', 'b'], ['A', 'b'], ['a', 'B', 'extra'])).toBeNull();
    expect(mergeSimpleLines([], ['a'], ['b'])).toBeNull();
  });

  it('classifies a hard conflict as conflict, not simple', () => {
    const blocks = buildBlocks(lines('abc'), lines('aXc'), lines('aYc'));
    expect(blocks[0].type).toBe('conflict');
    expect(blocks[0].mergedLines).toBeUndefined();
  });

  it('resolveAllSimple only resolves unresolved simple blocks', () => {
    const base = lines('hello world\nsep\nfoo bar');
    const left = lines('HELLO world\nsep\nleft');
    const right = lines('hello WORLD\nsep\nright');
    const blocks = buildBlocks(base, left, right);
    expect(blocks.map((b) => b.type)).toEqual(['simple', 'conflict']);
    expect(resolveAllSimple(blocks)).toBe(1);
    expect(buildResultLines(base, blocks)).toEqual(lines('HELLO WORLD\nsep\nfoo bar'));
    expect(isBlockResolved(blocks[0])).toBe(true);
    expect(isBlockResolved(blocks[1])).toBe(false);
  });

  it('autoMergeFile returns null when a hard conflict exists', () => {
    const base = lines('hello world\nold');
    const left = lines('HELLO world\nleft');
    const right = lines('hello WORLD\nright');
    expect(autoMergeFile(base, left, right)).toBeNull();
  });

  it('autoMergeFile succeeds with simple and non-conflicting changes only', () => {
    const base = lines('hello world\na\nb\nc');
    const left = lines('HELLO world\nA\nb\nc');
    const right = lines('hello WORLD\na\nb\nC');
    const merged = autoMergeFile(base, left, right);
    expect(merged?.lines).toEqual(lines('HELLO WORLD\nA\nb\nC'));
    expect(merged?.simpleCount).toBe(1);
  });
});

describe('block resolution state machine', () => {
  function conflictBlock(): MergeBlock {
    return buildBlocks(lines('a\nold\nb'), lines('a\nleft\nb'), lines('a\nright\nb'))[0];
  }

  it('accept and ignore transitions for conflicts', () => {
    const block = conflictBlock();
    ignoreSide(block, 'left');
    expect(block.leftChoice).toBe('ignored');
    expect(block.rightChoice).toBe('pending');
    expect(isBlockResolved(block)).toBe(false);
    expect(getBlockResultLines(block)).toEqual(['old']);
    ignoreSide(block, 'right');
    expect(isBlockResolved(block)).toBe(true);
    expect(getBlockResultLines(block)).toEqual(['old']);

    acceptSide(block, 'left');
    expect(block.leftChoice).toBe('accepted');
    expect(block.rightChoice).toBe('ignored');
    expect(isBlockResolved(block)).toBe(true);
    expect(getBlockResultLines(block)).toEqual(['left']);

    acceptSide(block, 'right');
    expect(getBlockResultLines(block)).toEqual(['right']);

    // Ignoring the accepted side too leaves both sides ignored -> keeps base, resolved.
    ignoreSide(block, 'right');
    expect(isBlockResolved(block)).toBe(true);
    expect(getBlockResultLines(block)).toEqual(['old']);

    // Pending conflict: ignoring only one side is not enough.
    resetBlock(block);
    ignoreSide(block, 'right');
    expect(block.leftChoice).toBe('pending');
    expect(isBlockResolved(block)).toBe(false);

    resetBlock(block);
    expect(block.leftChoice).toBe('pending');
    expect(block.rightChoice).toBe('pending');
  });

  it('ignoreBlock keeps base for a whole conflict', () => {
    const block = conflictBlock();
    ignoreBlock(block);
    expect(isBlockResolved(block)).toBe(true);
    expect(getBlockResultLines(block)).toEqual(['old']);
  });

  it('ignoring one side of a merged simple conflict keeps the other side', () => {
    const block = buildBlocks(lines('hello world'), lines('HELLO world'), lines('hello WORLD'))[0];
    resolveSimple(block);
    expect(getBlockResultLines(block)).toEqual(['HELLO WORLD']);
    ignoreSide(block, 'left');
    expect(block.simpleMerged).toBe(false);
    expect(getBlockResultLines(block)).toEqual(['hello WORLD']);
    expect(isBlockResolved(block)).toBe(true);
  });

  it('acceptAllConflicts applies the chosen side to every conflict', () => {
    const base = lines('old1\nmid\nold2');
    const left = lines('L1\nmid\nL2');
    const right = lines('R1\nmid\nR2');
    const blocks = buildBlocks(base, left, right);
    expect(blocks).toHaveLength(2);
    acceptAllConflicts(blocks, 'left');
    expect(buildResultLines(base, blocks)).toEqual(left);
    acceptAllConflicts(blocks, 'right');
    expect(buildResultLines(base, blocks)).toEqual(right);
  });

  it('applyNonConflicting only touches non-conflicting blocks', () => {
    const base = lines('a\nb\nc\nd\ne');
    const left = lines('A\nb\nC\nd\ne');
    const right = lines('a\nb\nc\nD\nE');
    // left: [0,1) and [2,3), right: [3,4) and [4,5)
    const blocks = buildBlocks(base, left, right);
    // Adjacent right changes D and E are one diff block.
    expect(blocks.map((b) => b.type)).toEqual(['left', 'left', 'right']);
    expect(applyNonConflicting(blocks, 'left')).toBe(2);
    expect(buildResultLines(base, blocks)).toEqual(lines('A\nb\nC\nd\ne'));
    expect(applyNonConflicting(blocks, 'right')).toBe(1);
    expect(buildResultLines(base, blocks)).toEqual(lines('A\nb\nC\nD\nE'));
  });

  it('summarizes changes and conflicts', () => {
    const base = lines('hello world\nsep\nold');
    const left = lines('HELLO world\nsep\nleft');
    const right = lines('hello WORLD\nsep\nright');
    const blocks = buildBlocks(base, left, right);
    const summary = summarizeBlocks(blocks);
    // simple counts 2 side-changes, conflict counts 2 side-changes
    expect(summary.changes).toBe(4);
    expect(summary.conflicts).toBe(2);
    expect(summary.simpleConflicts).toBe(1);
    expect(summary.unresolvedSimpleConflicts).toBe(1);
    expect(summary.resolvedConflicts).toBe(0);
    resolveAllSimple(blocks);
    const after = summarizeBlocks(blocks);
    expect(after.resolvedConflicts).toBe(1);
    expect(after.unresolvedSimpleConflicts).toBe(0);
  });

  it('serializes and restores choices', () => {
    const base = lines('a\nb\nc');
    const blocks = buildBlocks(base, lines('A\nb\nc'), lines('a\nb\nC'));
    acceptSide(blocks[0], 'left');
    const saved = serializeChoices(blocks);
    const restored = buildBlocks(base, lines('A\nb\nc'), lines('a\nb\nC'));
    applyChoices(restored, saved);
    expect(restored[0].leftChoice).toBe('accepted');
    expect(buildResultLines(base, restored)).toEqual(lines('A\nb\nc'));
  });
});
