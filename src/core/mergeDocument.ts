import {
  acceptAllConflicts,
  acceptSide,
  applyChoices,
  applyNonConflicting,
  buildBlocks,
  getBlockResultLines,
  ignoreBlock,
  ignoreSide,
  isBlockResolved,
  isConflictBlock,
  resetBlock,
  resolveAllSimple,
  resolveSimple,
  serializeChoices,
  summarizeBlocks,
  type BlockChoiceState,
  type Choice,
  type MergeBlock,
  type MergeSummary,
  type Side,
} from './mergeEngine';

export type UnitKind = 'equal' | 'block' | 'manual';

/**
 * One aligned row-group in the merge result.
 * - equal: an unchanged base line shared by all three panes
 * - block: the result lines of a three-way merge block
 * - manual: result-only lines inserted directly in unchanged regions
 */
export interface MergeUnit {
  id: number;
  kind: UnitKind;
  blockId?: number;
  baseLine?: number;
  leftLines: string[];
  rightLines: string[];
  resultLines: string[];
}

export interface DisplayRow {
  unitId: number;
  unitIndex: number;
  kind: UnitKind;
  blockId?: number;
  /** 0-based index of this row inside its unit. */
  rowInUnit: number;
  isFirstRowOfUnit: boolean;
  leftText?: string;
  leftLineNumber?: number;
  rightText?: string;
  rightLineNumber?: number;
  resultText?: string;
  resultLineNumber?: number;
}

export interface LinePos {
  unitIndex: number;
  lineIndex: number;
  col: number;
}

export interface SavedUnitState {
  kind: UnitKind;
  blockId?: number;
  baseLine?: number;
  resultLines: string[];
}

export interface SavedMergeState {
  choices: BlockChoiceState[];
  units: SavedUnitState[];
}

export interface MergeDocumentOptions {
  autoApplyNonConflicting?: boolean;
  /** Review mode: block results come from the base revision (e.g. a historical merge result). */
  reviewResultFromBase?: boolean;
}

export interface CollapsedEntry {
  kind: 'unit' | 'collapsed';
  unitIndex?: number;
  runStartUnit?: number;
  runEndUnit?: number;
  hiddenCount?: number;
  runKey?: string;
}

function cloneLines(lines: readonly string[]): string[] {
  return [...lines];
}

/**
 * Mutable document backing the Merge Revisions window.
 * Keeps the block choices (merge model) and the editable result rows in sync.
 */
export class MergeDocument {
  readonly base: string[];
  readonly left: string[];
  readonly right: string[];
  readonly reviewResultFromBase: boolean;
  blocks: MergeBlock[];
  units: MergeUnit[];
  private nextUnitId = 1;

  constructor(
    base: readonly string[],
    left: readonly string[],
    right: readonly string[],
    options: MergeDocumentOptions = {},
  ) {
    this.base = cloneLines(base);
    this.left = cloneLines(left);
    this.right = cloneLines(right);
    this.reviewResultFromBase = Boolean(options.reviewResultFromBase);
    this.blocks = buildBlocks(this.base, this.left, this.right, {
      autoApplyNonConflicting: options.autoApplyNonConflicting,
    });
    this.units = [];
    this.buildDefaultUnits();
  }

  private buildDefaultUnits(): void {
    const units: MergeUnit[] = [];
    let cursor = 0;
    for (const block of this.blocks) {
      for (let i = cursor; i < block.baseStart; i += 1) {
        units.push(this.makeEqualUnit(i));
      }
      const unit = this.makeBlockUnit(block);
      units.push(unit);
      cursor = block.baseEnd;
    }
    for (let i = cursor; i < this.base.length; i += 1) {
      units.push(this.makeEqualUnit(i));
    }
    this.units = units;
    this.syncAllBlockUnits();
  }

  private makeEqualUnit(baseLine: number): MergeUnit {
    const line = this.base[baseLine];
    return {
      id: this.nextUnitId++,
      kind: 'equal',
      baseLine,
      leftLines: [line],
      rightLines: [line],
      resultLines: [line],
    };
  }

  private makeBlockUnit(block: MergeBlock): MergeUnit {
    return {
      id: this.nextUnitId++,
      kind: 'block',
      blockId: block.id,
      leftLines: cloneLines(block.leftLines),
      rightLines: cloneLines(block.rightLines),
      resultLines: this.blockResultLines(block),
    };
  }

  private blockResultLines(block: MergeBlock): string[] {
    return this.reviewResultFromBase
      ? cloneLines(block.baseLines)
      : getBlockResultLines(block);
  }

  /** Restore a previously saved partial merge session. Returns false if it does not fit. */
  restore(saved: SavedMergeState): boolean {
    try {
      const blocks = buildBlocks(this.base, this.left, this.right);
      if (saved.choices.length !== blocks.length) {
        return false;
      }
      // Validate ids map 1:1 to block indices.
      for (const choice of saved.choices) {
        if (!Number.isInteger(choice.id) || choice.id < 0 || choice.id >= blocks.length) {
          return false;
        }
      }
      if (new Set(saved.choices.map((c) => c.id)).size !== blocks.length) {
        return false;
      }
      applyChoices(blocks, saved.choices);

      const expectedEqualBaseLines: number[] = [];
      let cursor = 0;
      for (const block of blocks) {
        for (let i = cursor; i < block.baseStart; i += 1) {
          expectedEqualBaseLines.push(i);
        }
        cursor = block.baseEnd;
      }
      for (let i = cursor; i < this.base.length; i += 1) {
        expectedEqualBaseLines.push(i);
      }

      const savedEqualBaseLines: number[] = [];
      for (const unit of saved.units) {
        if (unit.kind === 'equal') {
          if (unit.baseLine === undefined) {
            return false;
          }
          savedEqualBaseLines.push(unit.baseLine);
        }
      }
      if (
        savedEqualBaseLines.length !== expectedEqualBaseLines.length ||
        savedEqualBaseLines.some((line, i) => line !== expectedEqualBaseLines[i])
      ) {
        return false;
      }

      const nextUnits: MergeUnit[] = [];
      const seenBlocks = new Set<number>();
      for (const savedUnit of saved.units) {
        if (savedUnit.kind === 'equal') {
          const line = this.base[savedUnit.baseLine!];
          nextUnits.push({
            id: this.nextUnitId++,
            kind: 'equal',
            baseLine: savedUnit.baseLine,
            leftLines: [line],
            rightLines: [line],
            resultLines: cloneLines(savedUnit.resultLines),
          });
        } else if (savedUnit.kind === 'block') {
          const blockId = savedUnit.blockId;
          if (blockId === undefined || blockId < 0 || blockId >= blocks.length || seenBlocks.has(blockId)) {
            return false;
          }
          seenBlocks.add(blockId);
          const block = blocks[blockId];
          nextUnits.push({
            id: this.nextUnitId++,
            kind: 'block',
            blockId,
            leftLines: cloneLines(block.leftLines),
            rightLines: cloneLines(block.rightLines),
            resultLines: block.manual
              ? cloneLines(savedUnit.resultLines)
              : this.blockResultLines(block),
          });
        } else if (savedUnit.kind === 'manual') {
          nextUnits.push({
            id: this.nextUnitId++,
            kind: 'manual',
            leftLines: [],
            rightLines: [],
            resultLines: cloneLines(savedUnit.resultLines),
          });
        } else {
          return false;
        }
      }
      if (seenBlocks.size !== blocks.length) {
        return false;
      }
      this.blocks = blocks;
      this.units = nextUnits;
      return true;
    } catch {
      return false;
    }
  }

  serialize(): SavedMergeState {
    return {
      choices: serializeChoices(this.blocks),
      units: this.units.map((unit) => ({
        kind: unit.kind,
        blockId: unit.blockId,
        baseLine: unit.baseLine,
        resultLines: cloneLines(unit.resultLines),
      })),
    };
  }

  getBlock(blockId: number): MergeBlock | undefined {
    return this.blocks[blockId];
  }

  getBlockUnit(blockId: number): MergeUnit | undefined {
    return this.units.find((unit) => unit.kind === 'block' && unit.blockId === blockId);
  }

  private refreshUnitForBlock(block: MergeBlock): void {
    const unit = this.getBlockUnit(block.id);
    if (!unit) {
      return;
    }
    if (block.manual) {
      return;
    }
    unit.resultLines = this.blockResultLines(block);
  }

  syncAllBlockUnits(): void {
    for (const block of this.blocks) {
      this.refreshUnitForBlock(block);
    }
  }

  /** Re-sync a single block's result unit, e.g. after changing its choices. */
  syncBlock(blockId: number): void {
    const block = this.getBlock(blockId);
    if (block) {
      this.refreshUnitForBlock(block);
    }
  }

  // ---------------------------------------------------------------------------
  // Block actions
  // ---------------------------------------------------------------------------

  accept(blockId: number, side: Side): void {
    const block = this.getBlock(blockId);
    if (!block) {
      return;
    }
    acceptSide(block, side);
    this.refreshUnitForBlock(block);
  }

  ignore(blockId: number, side: Side): void {
    const block = this.getBlock(blockId);
    if (!block) {
      return;
    }
    ignoreSide(block, side);
    this.refreshUnitForBlock(block);
  }

  ignoreWholeBlock(blockId: number): void {
    const block = this.getBlock(blockId);
    if (!block) {
      return;
    }
    ignoreBlock(block);
    this.refreshUnitForBlock(block);
  }

  reset(blockId: number): void {
    const block = this.getBlock(blockId);
    if (!block) {
      return;
    }
    resetBlock(block);
    this.refreshUnitForBlock(block);
  }

  resolveSimpleBlock(blockId: number): boolean {
    const block = this.getBlock(blockId);
    if (!block || !resolveSimple(block)) {
      return false;
    }
    // resolveSimple sets simpleMerged and accepts both sides; force the structured sync.
    block.manual = false;
    this.refreshUnitForBlock(block);
    return true;
  }

  applyNonConflicting(scope: 'left' | 'right' | 'all'): number {
    const changed = applyNonConflicting(this.blocks, scope);
    this.syncAllBlockUnits();
    return changed;
  }

  acceptAll(side: Side): number {
    const changed = acceptAllConflicts(this.blocks, side);
    this.syncAllBlockUnits();
    return changed;
  }

  resolveAllSimpleBlocks(): number {
    const changed = resolveAllSimple(this.blocks);
    this.syncAllBlockUnits();
    return changed;
  }

  // ---------------------------------------------------------------------------
  // Queries
  // ---------------------------------------------------------------------------

  summarize(): MergeSummary {
    return summarizeBlocks(this.blocks);
  }

  hasUnresolvedConflicts(): boolean {
    return this.blocks.some((block) => isConflictBlock(block) && !isBlockResolved(block));
  }

  getResultLines(): string[] {
    return this.units.flatMap((unit) => unit.resultLines);
  }

  getResultText(): string {
    return this.getResultLines().join('\n');
  }

  /** Rows for all visible units; units in `hiddenUnitIds` still advance line numbers. */
  buildRows(hiddenUnitIds?: ReadonlySet<number>): DisplayRow[] {
    const rows: DisplayRow[] = [];
    let leftNumber = 0;
    let rightNumber = 0;
    let resultNumber = 0;
    for (let unitIndex = 0; unitIndex < this.units.length; unitIndex += 1) {
      const unit = this.units[unitIndex];
      const rowCount = Math.max(
        unit.leftLines.length,
        unit.resultLines.length,
        unit.rightLines.length,
      );
      const hidden = hiddenUnitIds?.has(unit.id) ?? false;
      for (let i = 0; i < rowCount; i += 1) {
        const hasLeft = i < unit.leftLines.length;
        const hasRight = i < unit.rightLines.length;
        const hasResult = i < unit.resultLines.length;
        if (hasLeft) {
          leftNumber += 1;
        }
        if (hasRight) {
          rightNumber += 1;
        }
        if (hasResult) {
          resultNumber += 1;
        }
        if (hidden) {
          continue;
        }
        rows.push({
          unitId: unit.id,
          unitIndex,
          kind: unit.kind,
          blockId: unit.blockId,
          rowInUnit: i,
          isFirstRowOfUnit: i === 0,
          leftText: hasLeft ? unit.leftLines[i] : undefined,
          leftLineNumber: hasLeft ? leftNumber : undefined,
          rightText: hasRight ? unit.rightLines[i] : undefined,
          rightLineNumber: hasRight ? rightNumber : undefined,
          resultText: hasResult ? unit.resultLines[i] : undefined,
          resultLineNumber: hasResult ? resultNumber : undefined,
        });
      }
    }
    return rows;
  }

  /**
   * Collapse long runs of unchanged equal units into a single placeholder entry.
   * Only units whose three panes still contain the identical single line take part.
   */
  getVisibleEntries(
    collapse: boolean,
    expandedRuns: ReadonlySet<string> = new Set(),
    context = 2,
  ): CollapsedEntry[] {
    const entries: CollapsedEntry[] = [];
    const isCollapsible = (unit: MergeUnit): boolean =>
      unit.kind === 'equal' &&
      unit.leftLines.length === 1 &&
      unit.rightLines.length === 1 &&
      unit.resultLines.length === 1 &&
      unit.resultLines[0] === unit.leftLines[0] &&
      unit.resultLines[0] === unit.rightLines[0];

    let i = 0;
    while (i < this.units.length) {
      if (!isCollapsible(this.units[i])) {
        entries.push({ kind: 'unit', unitIndex: i });
        i += 1;
        continue;
      }
      let j = i;
      while (j < this.units.length && isCollapsible(this.units[j])) {
        j += 1;
      }
      const runLength = j - i;
      const hiddenCount = runLength - context * 2;
      const runKey = `${this.units[i].id}:${this.units[j - 1].id}`;
      if (collapse && hiddenCount > 1 && !expandedRuns.has(runKey)) {
        for (let k = i; k < i + context; k += 1) {
          entries.push({ kind: 'unit', unitIndex: k });
        }
        entries.push({
          kind: 'collapsed',
          runStartUnit: i + context,
          runEndUnit: j - context - 1,
          hiddenCount,
          runKey,
        });
        for (let k = j - context; k < j; k += 1) {
          entries.push({ kind: 'unit', unitIndex: k });
        }
      } else {
        for (let k = i; k < j; k += 1) {
          entries.push({ kind: 'unit', unitIndex: k });
        }
      }
      i = j;
    }
    return entries;
  }

  /** Unit ids hidden by the current collapse configuration. */
  getHiddenUnitIds(entries: readonly CollapsedEntry[]): Set<number> {
    const hidden = new Set<number>();
    for (const entry of entries) {
      if (entry.kind === 'collapsed' && entry.runStartUnit !== undefined && entry.runEndUnit !== undefined) {
        for (let i = entry.runStartUnit; i <= entry.runEndUnit; i += 1) {
          hidden.add(this.units[i].id);
        }
      }
    }
    return hidden;
  }

  // ---------------------------------------------------------------------------
  // Editing the result
  // ---------------------------------------------------------------------------

  private markUnitEdited(unitIndex: number): void {
    const unit = this.units[unitIndex];
    if (!unit) {
      return;
    }
    if (unit.kind === 'block' && unit.blockId !== undefined) {
      const block = this.blocks[unit.blockId];
      if (block) {
        block.manual = true;
      }
    }
  }

  private cleanupEmptyManualUnits(protectedUnitIndex?: number): void {
    for (let i = this.units.length - 1; i >= 0; i -= 1) {
      if (i === protectedUnitIndex) {
        continue;
      }
      const unit = this.units[i];
      if (unit.kind === 'manual' && unit.resultLines.length === 0) {
        this.units.splice(i, 1);
      }
    }
  }

  private flattenRefs(): Array<{ unitIndex: number; lineIndex: number }> {
    const refs: Array<{ unitIndex: number; lineIndex: number }> = [];
    for (let u = 0; u < this.units.length; u += 1) {
      for (let l = 0; l < this.units[u].resultLines.length; l += 1) {
        refs.push({ unitIndex: u, lineIndex: l });
      }
    }
    return refs;
  }

  private flatIndexOf(refs: ReadonlyArray<{ unitIndex: number; lineIndex: number }>, pos: LinePos): number {
    return refs.findIndex((ref) => ref.unitIndex === pos.unitIndex && ref.lineIndex === pos.lineIndex);
  }

  private lineOf(pos: LinePos): string {
    const unit = this.units[pos.unitIndex];
    if (!unit) {
      throw new Error(`Invalid unit index ${pos.unitIndex}`);
    }
    const line = unit.resultLines[pos.lineIndex];
    if (line === undefined) {
      throw new Error(`Invalid line index ${pos.lineIndex} for unit ${pos.unitIndex}`);
    }
    return line;
  }

  private clampCol(pos: LinePos): LinePos {
    const line = this.lineOf(pos);
    return { ...pos, col: Math.max(0, Math.min(pos.col, line.length)) };
  }

  private normalizeRange(start: LinePos, end: LinePos): { a: LinePos; b: LinePos } {
    const refs = this.flattenRefs();
    const si = this.flatIndexOf(refs, start);
    const ei = this.flatIndexOf(refs, end);
    if (si < 0) {
      throw new Error('Invalid start position');
    }
    if (ei < 0) {
      if (refs.length === 0) {
        throw new Error('Document has no result lines');
      }
      const last = refs[refs.length - 1];
      const fallback = { ...last, col: this.units[last.unitIndex].resultLines[last.lineIndex].length };
      return this.normalizeRange(start, fallback);
    }
    if (si > ei) {
      return { a: this.clampCol(end), b: this.clampCol(start) };
    }
    return { a: this.clampCol(start), b: this.clampCol(end) };
  }

  /**
   * Replace the text between two result positions with `text`.
   * Returns the caret position immediately after the inserted text.
   */
  replaceRange(start: LinePos, end: LinePos, text: string): LinePos {
    const { a, b } = this.normalizeRange(start, end);
    const startUnit = this.units[a.unitIndex];
    const endUnit = this.units[b.unitIndex];
    const startLine = startUnit.resultLines[a.lineIndex];
    const endLine = endUnit.resultLines[b.lineIndex];
    const prefix = startLine.slice(0, a.col);
    const suffix = endLine.slice(b.col);

    if (a.unitIndex === b.unitIndex) {
      const combined = prefix + text + suffix;
      const newLines = combined.split('\n');
      const removeCount = b.lineIndex - a.lineIndex + 1;
      startUnit.resultLines.splice(a.lineIndex, removeCount, ...newLines);
      this.markUnitEdited(a.unitIndex);
      const caretPart = prefix + text;
      const caretOffsetLines = caretPart.split('\n');
      return {
        unitIndex: a.unitIndex,
        lineIndex: a.lineIndex + caretOffsetLines.length - 1,
        col: caretOffsetLines[caretOffsetLines.length - 1].length,
      };
    }

    // Multi-line replacement: everything from the start line through the end
    // line is merged into the start unit; the end line's suffix is retained.
    const combined = prefix + text + suffix;
    const newLines = combined.split('\n');
    startUnit.resultLines.splice(a.lineIndex, startUnit.resultLines.length - a.lineIndex, ...newLines);
    this.markUnitEdited(a.unitIndex);
    for (let u = a.unitIndex + 1; u < b.unitIndex; u += 1) {
      const unit = this.units[u];
      if (unit.resultLines.length > 0) {
        unit.resultLines = [];
        this.markUnitEdited(u);
      }
    }
    const endRemoveCount = b.lineIndex + 1;
    endUnit.resultLines.splice(0, endRemoveCount);
    this.markUnitEdited(b.unitIndex);
    this.cleanupEmptyManualUnits(a.unitIndex);

    const caretPart = prefix + text;
    const caretOffsetLines = caretPart.split('\n');
    return {
      unitIndex: a.unitIndex,
      lineIndex: a.lineIndex + caretOffsetLines.length - 1,
      col: caretOffsetLines[caretOffsetLines.length - 1].length,
    };
  }

  insertText(pos: LinePos, text: string): LinePos {
    return this.replaceRange(pos, pos, text);
  }

  insertTextInRange(start: LinePos, end: LinePos, text: string): LinePos {
    return this.replaceRange(start, end, text);
  }

  deleteRange(start: LinePos, end: LinePos): LinePos {
    return this.replaceRange(start, end, '');
  }

  backspace(pos: LinePos): LinePos {
    const clamped = this.clampCol(pos);
    if (clamped.col > 0) {
      return this.replaceRange(
        { ...clamped, col: clamped.col - 1 },
        clamped,
        '',
      );
    }
    const refs = this.flattenRefs();
    const idx = this.flatIndexOf(refs, clamped);
    if (idx <= 0) {
      return clamped;
    }
    const prevRef = refs[idx - 1];
    const prevLine = this.units[prevRef.unitIndex].resultLines[prevRef.lineIndex];
    return this.replaceRange(
      { unitIndex: prevRef.unitIndex, lineIndex: prevRef.lineIndex, col: prevLine.length },
      clamped,
      '',
    );
  }

  deleteForward(pos: LinePos): LinePos {
    const clamped = this.clampCol(pos);
    const line = this.lineOf(clamped);
    if (clamped.col < line.length) {
      return this.replaceRange(clamped, { ...clamped, col: clamped.col + 1 }, '');
    }
    const refs = this.flattenRefs();
    const idx = this.flatIndexOf(refs, clamped);
    if (idx < 0 || idx >= refs.length - 1) {
      return clamped;
    }
    const nextRef = refs[idx + 1];
    return this.replaceRange(clamped, { unitIndex: nextRef.unitIndex, lineIndex: nextRef.lineIndex, col: 0 }, '');
  }

  /** Text between two result positions (start inclusive, end exclusive). */
  getTextInRange(start: LinePos, end: LinePos): string {
    const { a, b } = this.normalizeRange(start, end);
    const refs = this.flattenRefs();
    const si = this.flatIndexOf(refs, a);
    const ei = this.flatIndexOf(refs, b);
    if (si < 0 || ei < 0) {
      return '';
    }
    const lines: string[] = [];
    for (let i = si; i <= ei; i += 1) {
      const ref = refs[i];
      const line = this.units[ref.unitIndex].resultLines[ref.lineIndex];
      if (si === ei) {
        lines.push(line.slice(a.col, b.col));
      } else if (i === si) {
        lines.push(line.slice(a.col));
      } else if (i === ei) {
        lines.push(line.slice(0, b.col));
      } else {
        lines.push(line);
      }
    }
    return lines.join('\n');
  }

  /** Update a line after native contenteditable typing. */
  setLineText(unitIndex: number, lineIndex: number, text: string): void {
    const unit = this.units[unitIndex];
    if (!unit || lineIndex < 0 || lineIndex >= unit.resultLines.length) {
      return;
    }
    unit.resultLines[lineIndex] = text;
    this.markUnitEdited(unitIndex);
  }

  /** First result position in the document, or null when it has no result lines. */
  firstPos(): LinePos | null {
    const refs = this.flattenRefs();
    if (refs.length === 0) {
      return null;
    }
    return { unitIndex: refs[0].unitIndex, lineIndex: refs[0].lineIndex, col: 0 };
  }

  /** Last result position in the document, or null when it has no result lines. */
  lastPos(): LinePos | null {
    const refs = this.flattenRefs();
    if (refs.length === 0) {
      return null;
    }
    const last = refs[refs.length - 1];
    const line = this.units[last.unitIndex].resultLines[last.lineIndex];
    return { unitIndex: last.unitIndex, lineIndex: last.lineIndex, col: line.length };
  }

  /** Flat index (0-based line number) of a position, used for navigation. */
  flatLineIndex(pos: LinePos): number {
    const refs = this.flattenRefs();
    return this.flatIndexOf(refs, pos);
  }

  /** Resolve a flat result line index to a position. */
  posAtFlatLine(index: number, col = 0): LinePos | null {
    const refs = this.flattenRefs();
    if (refs.length === 0) {
      return null;
    }
    const clamped = Math.max(0, Math.min(index, refs.length - 1));
    const ref = refs[clamped];
    const line = this.units[ref.unitIndex].resultLines[ref.lineIndex];
    return {
      unitIndex: ref.unitIndex,
      lineIndex: ref.lineIndex,
      col: Math.max(0, Math.min(col, line.length)),
    };
  }

  /** Unit index containing a given merged result line (flat index), if any. */
  unitIndexForFlatLine(index: number): number | null {
    const refs = this.flattenRefs();
    if (index < 0 || index >= refs.length) {
      return null;
    }
    return refs[index].unitIndex;
  }
}
