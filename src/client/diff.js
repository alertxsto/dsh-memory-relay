/**
 * Bounded textual diffs for pending owner review.
 *
 * Memory stores are canonical entry lists separated by a lone § line; grouping
 * by entry keeps a changed paragraph together instead of presenting it as
 * unrelated line edits. Skill files diff by line. Both paths cap the work so a
 * hostile or huge record cannot freeze the settings surface.
 */

const MAX_CELLS = 200_000;
const MAX_LINES = 600;
const MAX_SEQUENCE = 900;

/** @param {unknown} value */
function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * @param {unknown} text - raw memory store text.
 * @returns {string[]} trimmed entries.
 */
function entriesOf(text) {
  if (typeof text !== 'string' || text.length === 0) return [];
  return text
    .split(/^§$/m)
    .map((part) => part.replace(/^\n/, '').replace(/\n$/, ''))
    .filter((part) => part.trim().length > 0);
}

/**
 * @param {unknown} text - file content.
 * @returns {string[]} lines, without inventing a trailing empty line.
 */
function linesOf(text) {
  if (typeof text !== 'string' || text.length === 0) return [];
  const lines = text.split('\n');
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/**
 * @param {string[]} before
 * @param {string[]} after
 * @returns {{added: number, removed: number, lines: Array<{type: 'same'|'add'|'remove', text: string}>, truncated: boolean}}
 */
function diffSequences(before, after) {
  const a = before.length > MAX_SEQUENCE ? before.slice(0, MAX_SEQUENCE) : before;
  const b = after.length > MAX_SEQUENCE ? after.slice(0, MAX_SEQUENCE) : after;
  const truncatedSequence = before.length > MAX_SEQUENCE || after.length > MAX_SEQUENCE;
  let operations;
  if (a.length === 0) {
    operations = b.map((text) => ({ type: 'add', text }));
  } else if (b.length === 0) {
    operations = a.map((text) => ({ type: 'remove', text }));
  } else if ((a.length + 1) * (b.length + 1) > MAX_CELLS) {
    operations = [
      ...a.map((text) => ({ type: 'remove', text })),
      ...b.map((text) => ({ type: 'add', text })),
    ];
  } else {
    const width = b.length + 1;
    const table = new Uint32Array((a.length + 1) * width);
    for (let i = a.length - 1; i >= 0; i--) {
      for (let j = b.length - 1; j >= 0; j--) {
        table[i * width + j] = a[i] === b[j]
          ? table[(i + 1) * width + j + 1] + 1
          : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
      }
    }
    operations = [];
    let i = 0;
    let j = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) {
        operations.push({ type: 'same', text: a[i] });
        i++;
        j++;
      } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) {
        operations.push({ type: 'remove', text: a[i] });
        i++;
      } else {
        operations.push({ type: 'add', text: b[j] });
        j++;
      }
    }
    while (i < a.length) operations.push({ type: 'remove', text: a[i++] });
    while (j < b.length) operations.push({ type: 'add', text: b[j++] });
  }
  let added = 0;
  let removed = 0;
  for (const operation of operations) {
    if (operation.type === 'add') added++;
    else if (operation.type === 'remove') removed++;
  }
  return {
    added,
    removed,
    lines: operations.slice(0, MAX_LINES),
    truncated: truncatedSequence || operations.length > MAX_LINES,
  };
}

/**
 * Entry-level diff for a memory record.
 * @param {unknown} before
 * @param {unknown} after
 */
export function diffMemoryEntries(before, after) {
  return diffSequences(entriesOf(before), entriesOf(after));
}

/**
 * Line-level diff for a text file.
 * @param {unknown} before
 * @param {unknown} after
 */
export function diffFileContent(before, after) {
  return diffSequences(linesOf(before), linesOf(after));
}

/**
 * @param {unknown} entry
 * @returns {{path: string, content: string|null}|null}
 */
function readFileEntry(entry) {
  if (!isRecord(entry)) return null;
  const path = typeof entry.path === 'string' ? entry.path : '';
  if (path.length === 0) return null;
  const content = typeof entry.content === 'string'
    ? entry.content
    : typeof entry.text === 'string' ? entry.text : null;
  return { path, content };
}

/**
 * @param {unknown} side - skill before/after payload.
 * @returns {Map<string, {path: string, content: string|null}>}
 */
function filesOf(side) {
  const files = new Map();
  if (!isRecord(side)) return files;
  const list = Array.isArray(side.files) ? side.files : (typeof side.path === 'string' ? [side] : []);
  for (const entry of list) {
    const file = readFileEntry(entry);
    if (file !== null) files.set(file.path, file);
  }
  return files;
}

/**
 * Build per-file views for a staged skill proposal.
 * @param {unknown} before - staged baseline payload.
 * @param {unknown} after - proposed payload.
 * @returns {Array<{path: string, status: 'new'|'removed'|'changed'|'unchanged'|'unknown', before: string|null, after: string|null}>}
 */
export function skillFileViews(before, after) {
  const previous = filesOf(before);
  const next = filesOf(after);
  const paths = [
    ...next.keys(),
    ...[...previous.keys()].filter((path) => !next.has(path)),
  ];
  return paths.map((path) => {
    const oldFile = previous.get(path);
    const newFile = next.get(path);
    if (oldFile === undefined) {
      return { path, status: 'new', before: null, after: newFile.content };
    }
    if (newFile === undefined) {
      return { path, status: 'removed', before: oldFile.content, after: null };
    }
    if (oldFile.content === null || newFile.content === null) {
      return { path, status: 'unknown', before: oldFile.content, after: newFile.content };
    }
    return {
      path,
      status: oldFile.content === newFile.content ? 'unchanged' : 'changed',
      before: oldFile.content,
      after: newFile.content,
    };
  });
}

/**
 * Build per-file views for one pending detail record. The Host now reports
 * staged skills as `detail.skill.files` with explicit before/after text; older
 * or memory records fall back to the generic before/after payload.
 * @param {unknown} detail - pending-detail response.
 * @returns {Array<{path: string, status: 'new'|'removed'|'changed'|'unchanged'|'unknown', before: string|null, after: string|null}>}
 */
export function skillViewsFromDetail(detail) {
  if (isRecord(detail) && isRecord(detail.skill) && Array.isArray(detail.skill.files)) {
    return detail.skill.files
      .filter(isRecord)
      .map((file) => {
        const path = typeof file.path === 'string' ? file.path : '';
        const before = typeof file.beforeText === 'string' ? file.beforeText : null;
        const after = typeof file.afterText === 'string' ? file.afterText : null;
        let status;
        if (before === null && after === null) status = 'unknown';
        else if (before === null) status = 'new';
        else if (after === null) status = 'removed';
        else if (before === after) status = 'unchanged';
        else status = 'changed';
        return { path, status, before, after };
      })
      .filter((view) => view.path.length > 0);
  }
  return skillFileViews(detail?.before, detail?.after);
}
