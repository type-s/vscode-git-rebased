import { describe, expect, it } from 'vitest';
import { MergeDocument, type LinePos } from '../src/core/mergeDocument';

// Unchanged separator lines keep each change in its own diff block:
//  block 0: [1,2)  old -> LEFT / old -> RIGHT          (hard conflict)
//  block 1: [3,4)  line4 -> line4-left                 (left only)
//  block 2: [5,6)  hello world -> HELLO/hello WORLD    (simple conflict)
const base = ['line1', 'old', 'line3', 'line4', 'sep', 'hello world', 'tail'];
const left = ['line1', 'LEFT', 'line3', 'line4-left', 'sep', 'HELLO world', 'tail'];
const right = ['line1', 'RIGHT', 'line3', 'line4', 'sep', 'hello WORLD', 'tail'];

function makeDoc(auto = false): MergeDocument {
  return new MergeDocument(base, left, right, { autoApplyNonConflicting: auto });
}

function pos(doc: MergeDocument, text: string, occurrence = 0, colOffset = 0): LinePos {
  let seen = 0;
  for (let u = 0; u < doc.units.length; u += 1) {
    const lines = doc.units[u].resultLines;
    for (let l = 0; l < lines.length; l += 1) {
      const idx = lines[l].indexOf(text);
      if (idx >= 0) {
        if (seen === occurrence) {
          return { unitIndex: u, lineIndex: l, col: idx + colOffset };
        }
        seen += 1;
      }
    }
  }
  throw new Error(`Text not found: ${text}`);
}

describe('MergeDocument basics', () => {
  it('builds units and rows aligned for all three panes', () => {
    const doc = makeDoc();
    expect(doc.blocks.map((b) => b.type)).toEqual(['conflict', 'left', 'simple']);
    expect(doc.units.map((u) => u.kind)).toEqual([
      'equal',
      'block',
      'equal',
      'block',
      'equal',
      'block',
      'equal',
    ]);
    expect(doc.getResultLines()).toEqual(base);

    const rows = doc.buildRows();
    expect(rows).toHaveLength(7);
    expect(rows[0]).toMatchObject({
      leftText: 'line1',
      rightText: 'line1',
      resultText: 'line1',
      leftLineNumber: 1,
      rightLineNumber: 1,
      resultLineNumber: 1,
    });
    expect(rows[1]).toMatchObject({
      leftText: 'LEFT',
      rightText: 'RIGHT',
      resultText: 'old',
      leftLineNumber: 2,
      rightLineNumber: 2,
      resultLineNumber: 2,
    });
    expect(rows[5]).toMatchObject({
      leftText: 'HELLO world',
      rightText: 'hello WORLD',
      resultText: 'hello world',
      leftLineNumber: 6,
      rightLineNumber: 6,
      resultLineNumber: 6,
    });
    expect(rows.map((r) => r.leftLineNumber)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(rows.map((r) => r.rightLineNumber)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(rows.map((r) => r.resultLineNumber)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it('pads shorter panes with gap rows', () => {
    const doc = new MergeDocument(
      ['a', 'old', 'b'],
      ['a', 'L1', 'L2', 'b'],
      ['a', 'R', 'b'],
    );
    expect(doc.blocks.map((b) => b.type)).toEqual(['conflict']);
    const rows = doc.buildRows();
    expect(rows).toHaveLength(4); // a, L1/R/old, L2 + gaps, b
    expect(rows[0]).toMatchObject({ leftText: 'a', rightText: 'a', resultText: 'a' });
    expect(rows[1]).toMatchObject({
      leftText: 'L1',
      rightText: 'R',
      resultText: 'old',
      leftLineNumber: 2,
      rightLineNumber: 2,
      resultLineNumber: 2,
    });
    expect(rows[2]).toMatchObject({
      leftText: 'L2',
      rightText: undefined,
      resultText: undefined,
      leftLineNumber: 3,
    });
    expect(rows[2].rightLineNumber).toBeUndefined();
    expect(rows[2].resultLineNumber).toBeUndefined();
    expect(rows[3]).toMatchObject({
      leftText: 'b',
      rightText: 'b',
      resultText: 'b',
      leftLineNumber: 4,
      rightLineNumber: 3,
      resultLineNumber: 3,
    });
  });

  it('accept, ignore, reset and simple resolution update result units', () => {
    const doc = makeDoc();
    doc.accept(0, 'left');
    expect(doc.getResultLines()).toEqual([
      'line1',
      'LEFT',
      'line3',
      'line4',
      'sep',
      'hello world',
      'tail',
    ]);
    expect(doc.summarize()).toMatchObject({ conflicts: 2, resolvedConflicts: 1 });

    doc.resolveSimpleBlock(2);
    expect(doc.getResultLines()).toEqual([
      'line1',
      'LEFT',
      'line3',
      'line4',
      'sep',
      'HELLO WORLD',
      'tail',
    ]);
    expect(doc.hasUnresolvedConflicts()).toBe(false);

    // non-conflicting block stays pending until applied
    doc.applyNonConflicting('left');
    expect(doc.getResultLines()).toEqual([
      'line1',
      'LEFT',
      'line3',
      'line4-left',
      'sep',
      'HELLO WORLD',
      'tail',
    ]);

    doc.reset(0);
    expect(doc.getResultLines()).toEqual([
      'line1',
      'old',
      'line3',
      'line4-left',
      'sep',
      'HELLO WORLD',
      'tail',
    ]);
    expect(doc.hasUnresolvedConflicts()).toBe(true);
  });

  it('acceptAll resolves every conflict to one side', () => {
    const doc = makeDoc();
    doc.acceptAll('right');
    expect(doc.getResultLines()).toEqual([
      'line1',
      'RIGHT',
      'line3',
      'line4',
      'sep',
      'hello WORLD',
      'tail',
    ]);
    expect(doc.hasUnresolvedConflicts()).toBe(false);
    doc.acceptAll('left');
    expect(doc.getResultLines()).toEqual([
      'line1',
      'LEFT',
      'line3',
      'line4',
      'sep',
      'HELLO world',
      'tail',
    ]);
  });

  it('auto-applies non-conflicting changes when constructed with the option', () => {
    const doc = makeDoc(true);
    expect(doc.getResultLines()).toEqual([
      'line1',
      'old',
      'line3',
      'line4-left',
      'sep',
      'hello world',
      'tail',
    ]);
  });
});

describe('MergeDocument editing', () => {
  it('edits within a line and marks a conflict block as manually resolved', () => {
    const doc = makeDoc();
    const p = pos(doc, 'old', 0, 0);
    const caret = doc.replaceRange(p, { ...p, col: 3 }, 'OLD');
    expect(doc.getResultLines()).toEqual([
      'line1',
      'OLD',
      'line3',
      'line4',
      'sep',
      'hello world',
      'tail',
    ]);
    expect(caret).toEqual({ unitIndex: 1, lineIndex: 0, col: 3 });
    expect(doc.blocks[0].manual).toBe(true);
    expect(doc.hasUnresolvedConflicts()).toBe(true); // simple conflict still open

    doc.resolveSimpleBlock(2);
    expect(doc.hasUnresolvedConflicts()).toBe(false);

    // accepting a side later overrides manual edits
    doc.accept(0, 'right');
    expect(doc.blocks[0].manual).toBe(false);
    expect(doc.getResultLines()[1]).toBe('RIGHT');
  });

  it('inserts newlines within a unit', () => {
    const doc = makeDoc();
    const p = pos(doc, 'line3', 0, 5);
    doc.replaceRange(p, p, '\ninserted');
    expect(doc.getResultLines()).toEqual([
      'line1',
      'old',
      'line3',
      'inserted',
      'line4',
      'sep',
      'hello world',
      'tail',
    ]);
    const rows = doc.buildRows();
    const insertedRow = rows.find((r) => r.resultText === 'inserted');
    expect(insertedRow?.leftText).toBeUndefined();
    expect(insertedRow?.rightText).toBeUndefined();
    expect(insertedRow?.resultLineNumber).toBe(4);
  });

  it('deletes a selection spanning multiple units and keeps suffix', () => {
    const doc = makeDoc();
    const start = pos(doc, 'old', 0, 1);
    const end = pos(doc, 'hello world', 0, 5);
    const caret = doc.replaceRange(start, end, 'X');
    expect(doc.getResultLines()).toEqual(['line1', 'oX world', 'tail']);
    expect(caret).toEqual({ unitIndex: 1, lineIndex: 0, col: 2 });
    expect(doc.blocks[0].manual).toBe(true);
    expect(doc.blocks[2].manual).toBe(true);
    expect(doc.hasUnresolvedConflicts()).toBe(false);
  });

  it('pastes multi-line text into a unit', () => {
    const doc = makeDoc();
    const p = pos(doc, 'line1', 0, 2);
    const caret = doc.replaceRange(p, p, 'A\nB');
    expect(doc.getResultLines().slice(0, 3)).toEqual(['liA', 'Bne1', 'old']);
    expect(caret).toEqual({ unitIndex: 0, lineIndex: 1, col: 1 });
    const rows = doc.buildRows().slice(0, 3);
    expect(rows[1].leftText).toBeUndefined();
    expect(rows[1].rightText).toBeUndefined();
    expect(rows[1].resultText).toBe('Bne1');
    // left/right line numbers still count only real side lines
    expect(rows[2].leftLineNumber).toBe(2);
    expect(rows[2].resultLineNumber).toBe(3);
  });

  it('backspace joins lines across units', () => {
    const doc = makeDoc();
    const p = pos(doc, 'line3', 0, 0);
    const caret = doc.backspace(p);
    expect(caret).toEqual({ unitIndex: 1, lineIndex: 0, col: 3 });
    expect(doc.getResultLines()).toEqual([
      'line1',
      'oldline3',
      'line4',
      'sep',
      'hello world',
      'tail',
    ]);
  });

  it('deleteForward joins the next line', () => {
    const doc = makeDoc();
    const p = pos(doc, 'line1', 0, 5);
    const caret = doc.deleteForward(p);
    expect(caret).toEqual({ unitIndex: 0, lineIndex: 0, col: 5 });
    expect(doc.getResultLines()).toEqual([
      'line1old',
      'line3',
      'line4',
      'sep',
      'hello world',
      'tail',
    ]);
  });

  it('backspace at the start of the document is a no-op', () => {
    const doc = makeDoc();
    const first = doc.firstPos()!;
    expect(doc.backspace(first)).toEqual(first);
    expect(doc.getResultLines()).toEqual(base);
  });

  it('extracts text in ranges', () => {
    const doc = makeDoc();
    const start = pos(doc, 'old', 0, 1);
    const end = pos(doc, 'hello world', 0, 5);
    expect(doc.getTextInRange(start, end)).toBe('ld\nline3\nline4\nsep\nhello');
  });

  it('edits across lines inside the same block unit', () => {
    const doc = new MergeDocument(
      ['a', 'b', 'c'],
      ['a', 'L1', 'L2', 'c'],
      ['a', 'R', 'c'],
    );
    expect(doc.blocks.map((b) => b.type)).toEqual(['conflict']);
    doc.accept(0, 'left');
    expect(doc.getResultLines()).toEqual(['a', 'L1', 'L2', 'c']);
    // Units: equal(a), block(L1, L2), equal(c). Join the two block lines.
    const caret = doc.backspace({ unitIndex: 1, lineIndex: 1, col: 0 });
    expect(caret).toEqual({ unitIndex: 1, lineIndex: 0, col: 2 });
    expect(doc.getResultLines()).toEqual(['a', 'L1L2', 'c']);
    expect(doc.blocks[0].manual).toBe(true);
    // Split the joined line and then delete forward across the split.
    const caret2 = doc.replaceRange({ unitIndex: 1, lineIndex: 0, col: 2 }, { unitIndex: 1, lineIndex: 0, col: 2 }, '\nX');
    expect(caret2).toEqual({ unitIndex: 1, lineIndex: 1, col: 1 });
    expect(doc.getResultLines()).toEqual(['a', 'L1', 'XL2', 'c']);
    doc.deleteForward({ unitIndex: 1, lineIndex: 0, col: 2 });
    expect(doc.getResultLines()).toEqual(['a', 'L1XL2', 'c']);
  });

  it('applyNonConflicting does not overwrite manually edited blocks', () => {
    const doc = makeDoc();
    // Manually edit the left-only block on "line4".
    const p = pos(doc, 'line4', 0, 0);
    doc.replaceRange(p, { ...p, col: 5 }, 'manual');
    doc.applyNonConflicting('left');
    expect(doc.getResultLines()).toEqual([
      'line1',
      'old',
      'line3',
      'manual',
      'sep',
      'hello world',
      'tail',
    ]);
    expect(doc.blocks[1].manual).toBe(true);
    expect(doc.blocks[1].leftChoice).toBe('pending');
  });

  it('setLineText updates the model and marks manual', () => {
    const doc = makeDoc();
    doc.setLineText(1, 0, 'typed');
    expect(doc.getResultLines()[1]).toBe('typed');
    expect(doc.blocks[0].manual).toBe(true);
  });

  it('can delete result lines across blocks, leaving gaps without crashing', () => {
    const doc = makeDoc();
    const start = pos(doc, 'old', 0, 0);
    const end = pos(doc, 'line4', 0, 0);
    doc.replaceRange(start, end, '');
    expect(doc.getResultLines()).toEqual(['line1', 'line4', 'sep', 'hello world', 'tail']);
    expect(doc.buildRows().filter((r) => r.resultLineNumber !== undefined)).toHaveLength(5);
    expect(doc.blocks[0].manual).toBe(true);
  });
});

describe('MergeDocument collapse & persistence', () => {
  it('collapses long unchanged runs and keeps line numbers accurate', () => {
    const baseLines = Array.from({ length: 12 }, (_, i) => `l${i + 1}`);
    // Changes at the start and end leave 10 unchanged equal units in the middle.
    const doc = new MergeDocument(
      baseLines,
      ['L1', ...baseLines.slice(1)],
      [...baseLines.slice(0, 11), 'R12'],
    );
    expect(doc.units.length).toBe(12); // 2 blocks + 10 equal units
    const entries = doc.getVisibleEntries(true, new Set(), 2);
    const collapsed = entries.find((e) => e.kind === 'collapsed');
    expect(collapsed).toBeDefined();
    expect(collapsed?.hiddenCount).toBe(6);
    const hidden = doc.getHiddenUnitIds(entries);
    const rows = doc.buildRows(hidden);
    // Visible rows: first block row + 2 context + 2 context + last block row.
    expect(rows.filter((r) => r.resultLineNumber !== undefined)).toHaveLength(6);
    expect(rows[rows.length - 1].resultLineNumber).toBe(12);
    expect(rows[rows.length - 1].rightText).toBe('R12');
    // Left line numbers skip the hidden middle rows correctly.
    expect(rows[rows.length - 1].leftLineNumber).toBe(12);

    const expandedEntries = doc.getVisibleEntries(true, new Set([collapsed!.runKey!]), 2);
    expect(expandedEntries.some((e) => e.kind === 'collapsed')).toBe(false);

    const noCollapse = doc.getVisibleEntries(false, new Set(), 2);
    expect(noCollapse.every((e) => e.kind === 'unit')).toBe(true);
    expect(noCollapse).toHaveLength(12);
  });

  it('serializes and restores manual edits and choices', () => {
    const doc = makeDoc();
    doc.accept(0, 'left');
    doc.applyNonConflicting('left');
    doc.resolveSimpleBlock(2);
    const p = pos(doc, 'line3', 0, 5);
    doc.replaceRange(p, p, '!');
    const saved = doc.serialize();

    const restored = new MergeDocument(base, left, right);
    expect(restored.restore(saved)).toBe(true);
    expect(restored.getResultLines()).toEqual([
      'line1',
      'LEFT',
      'line3!',
      'line4-left',
      'sep',
      'HELLO WORLD',
      'tail',
    ]);
    expect(restored.hasUnresolvedConflicts()).toBe(false);
    expect(restored.summarize()).toMatchObject({ conflicts: 2, resolvedConflicts: 2 });

    const fresh = new MergeDocument(base, left, right);
    const invalid = { ...saved, units: saved.units.slice(0, 2) };
    expect(fresh.restore(invalid)).toBe(false);
  });
});
