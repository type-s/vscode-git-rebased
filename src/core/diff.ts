import { diffArrays, diffChars } from 'diff';

/** A contiguous replacement of `base[baseStart, baseEnd)` with `side[sideStart, sideEnd)`. */
export interface DiffChange {
  baseStart: number;
  baseEnd: number;
  sideStart: number;
  sideEnd: number;
}

/** A contiguous character replacement of `base[baseStart, baseEnd)` with `text`. */
export interface TextChange {
  baseStart: number;
  baseEnd: number;
  text: string;
}

/** Line-level diff. Empty ranges denote pure insertions or deletions. */
export function computeLineChanges(base: readonly string[], side: readonly string[]): DiffChange[] {
  if (base.length === 0 && side.length === 0) {
    return [];
  }
  const parts = diffArrays(base as string[], side as string[]);
  const changes: DiffChange[] = [];
  let basePos = 0;
  let sidePos = 0;
  let i = 0;
  while (i < parts.length) {
    const part = parts[i];
    if (!part.added && !part.removed) {
      basePos += part.value.length;
      sidePos += part.value.length;
      i += 1;
      continue;
    }
    const baseStart = basePos;
    const sideStart = sidePos;
    while (i < parts.length) {
      const current = parts[i];
      if (!current.added && !current.removed) {
        break;
      }
      if (current.removed) {
        basePos += current.value.length;
      } else {
        sidePos += current.value.length;
      }
      i += 1;
    }
    changes.push({ baseStart, baseEnd: basePos, sideStart, sideEnd: sidePos });
  }
  return changes;
}

/** Character-level diff grouped into replacement chunks. */
export function computeTextChanges(base: string, side: string): TextChange[] {
  if (base === side) {
    return [];
  }
  const parts = diffChars(base, side);
  const changes: TextChange[] = [];
  let basePos = 0;
  let i = 0;
  while (i < parts.length) {
    const part = parts[i];
    if (!part.added && !part.removed) {
      basePos += part.value.length;
      i += 1;
      continue;
    }
    const baseStart = basePos;
    let baseEnd = basePos;
    let text = '';
    while (i < parts.length) {
      const current = parts[i];
      if (!current.added && !current.removed) {
        break;
      }
      if (current.removed) {
        baseEnd += current.value.length;
      } else {
        text += current.value;
      }
      i += 1;
    }
    basePos = baseEnd;
    changes.push({ baseStart, baseEnd, text });
  }
  return changes;
}
