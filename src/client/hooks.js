/** React bindings for the client-owned stores and the shared ConfigForm. */
import { useCallback, useState, useSyncExternalStore } from 'react';
import { rebaseConfigDraft } from './defaults.js';

/**
 * @param {{subscribe: Function, getSnapshot: Function}} api - Memory API store.
 * @returns {object} the current immutable snapshot.
 */
export function useApiSnapshot(api) {
  return useSyncExternalStore(api.subscribe, api.getSnapshot, api.getSnapshot);
}

/**
 * @param {{subscribe: Function, getSnapshot: Function}} form - shared ConfigForm.
 * @returns {object} the current immutable ConfigForm snapshot.
 */
export function useFormSnapshot(form) {
  const subscribe = useCallback((listener) => form.subscribe(listener), [form]);
  const getSnapshot = useCallback(() => form.getSnapshot(), [form]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * Keep an editable draft of a ConfigForm value.
 *
 * Edits retain the Host value they started from. Untouched fields follow the
 * live snapshot, and conflicting fields block a save until edits are cleared.
 */
export function useConfigDraft(formSnapshot, project) {
  const [edits, setEdits] = useState({});
  const value = formSnapshot.value;
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return [null, null, null, false];
  const base = project(value);
  const { draft, conflict } = rebaseConfigDraft(base, edits);
  function setDraft(next) {
    if (next === null) {
      setEdits({});
      return;
    }
    const updated = {};
    for (const key of Object.keys(base)) {
      if (Object.is(next[key], base[key])) continue;
      const edit = edits[key];
      updated[key] = { value: next[key], from: edit && !Object.is(edit.value, base[key]) ? edit.from : base[key] };
    }
    setEdits(updated);
  }
  return [draft, setDraft, base, conflict];
}
