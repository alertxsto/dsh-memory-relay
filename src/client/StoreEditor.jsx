/**
 * Owner editor for one memory store.
 *
 * The draft is bound to the raw canonical text (including the § separators),
 * the live counter mirrors the Host's UTF-16 character count, and Save is a
 * revision-fenced explicit commit. Reload discards local edits and refreshes
 * the owner snapshot.
 */
import { useEffect, useId, useRef, useState } from 'react';
import { categoryFromStoreCode, errorText } from './api.js';
import { formatNumber } from './format.js';
import { Alert, AlertWithActions, SavedStatus } from './primitives.jsx';

/**
 * @param {{t: Function, api: object, target: 'user'|'memory', store: object|null|undefined, limitFallback: number}} props
 */
export function StoreEditor({ t, api, target, store, limitFallback }) {
  const titleId = useId();
  const editorId = useId();
  const usageId = useId();
  const noteId = useId();
  const errorId = useId();
  const initialText = typeof store?.text === 'string' ? store.text : '';
  const [draft, setDraft] = useState(initialText);
  const [loaded, setLoaded] = useState({
    text: initialText,
    revision: typeof store?.revision === 'string' ? store.revision : null,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [saved, setSaved] = useState(false);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const loadedRef = useRef(loaded);
  loadedRef.current = loaded;

  // Adopt external revisions only while the draft still matches what was
  // loaded; user edits survive unrelated refreshes and a stale Save surfaces
  // the documented conflict instead of silently rebasing.
  useEffect(() => {
    if (store === null || store === undefined) return;
    const nextText = typeof store.text === 'string' ? store.text : '';
    if (draftRef.current === loadedRef.current.text) {
      setDraft(nextText);
      setLoaded({
        text: nextText,
        revision: typeof store.revision === 'string' ? store.revision : null,
      });
    }
  }, [store?.text, store?.revision]);

  useEffect(() => {
    if (!saved) return undefined;
    const timer = setTimeout(() => { setSaved(false); }, 4_000);
    return () => { clearTimeout(timer); };
  }, [saved]);

  if (!store) {
    return <Alert tone="error">{t('error.unavailable')}</Alert>;
  }

  const limit = Number.isSafeInteger(store.usage?.limit)
    ? store.usage.limit
    : Number.isSafeInteger(limitFallback) ? limitFallback : 0;
  const used = draft.length;
  const over = limit > 0 && used > limit;
  const percent = limit > 0 ? Math.floor(used / limit * 100) : 0;
  const storeCategory = store.error?.code ? categoryFromStoreCode(store.error.code) : null;
  const readOnlyStore = store.enabled !== true || store.text === null;
  const unchanged = draft === loaded.text;
  const canSave = !busy && !over && !unchanged && loaded.revision !== null && !readOnlyStore;
  const usageText = t('usage', {
    used: formatNumber(used),
    limit: formatNumber(limit),
    percent: formatNumber(percent),
  });
  const describedBy = [usageId, noteId, error ? errorId : null].filter(Boolean).join(' ');
  const invalid = over || storeCategory !== null || error !== null;

  async function save() {
    if (!canSave) return;
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const result = await api.write(target, draft, loadedRef.current.revision);
      const text = typeof result.text === 'string' ? result.text : '';
      setDraft(current => current === draft ? text : current);
      setLoaded({ text, revision: typeof result.revision === 'string' ? result.revision : null });
      setSaved(true);
    } catch (failure) {
      if (failure?.category === 'aborted') return;
      setError(failure?.category ?? 'unknown');
    } finally {
      setBusy(false);
    }
  }

  function reload() {
    const text = typeof store?.text === 'string' ? store.text : '';
    setDraft(text);
    setLoaded({ text, revision: typeof store?.revision === 'string' ? store.revision : null });
    setError(null);
    setSaved(false);
    void api.refresh({ silent: true });
  }

  return (
    <section className="dm-card" aria-labelledby={titleId}>
      <div className="dm-cardHead">
        <div>
          <h3 className="dm-cardTitle" id={titleId}>{t('store.' + target + '.title')}</h3>
          <p className="dm-cardHint">{t('store.' + target + '.subtitle')}</p>
        </div>
      </div>

      {store.enabled !== true
        ? <Alert tone="warn">{t('editor.disabledStore')}</Alert>
        : null}

      {store.text === null
        ? (
          <AlertWithActions
            actions={(
              <button type="button" className="dm-secondary" onClick={reload}>
                {t('reload')}
              </button>
            )}
          >
            {t('editor.unreadable')}
          </AlertWithActions>
        )
        : null}

      <label className="dm-label" htmlFor={editorId}>
        {t(target === 'user' ? 'editor.label.user' : 'editor.label.memory')}
      </label>
      <textarea
        id={editorId}
        className="dm-editor"
        value={draft}
        rows={12}
        spellCheck={false}
        disabled={readOnlyStore}
        placeholder={t('editor.placeholder')}
        aria-invalid={invalid ? 'true' : undefined}
        aria-describedby={describedBy}
        onChange={(event) => { setDraft(event.target.value); setSaved(false); }}
      />

      <div className="dm-usage">
        <div id={usageId} className={'dm-usageText' + (over ? ' dm-usageTextOver' : '')}>
          {usageText}
        </div>
        <div
          className="dm-usageTrack"
          role="progressbar"
          aria-label={t('usage.label')}
          aria-valuemin={0}
          aria-valuemax={limit > 0 ? limit : 0}
          aria-valuenow={Math.min(used, limit > 0 ? limit : 0)}
          aria-valuetext={usageText}
        >
          <div
            className={'dm-usageFill' + (over ? ' dm-usageFillOver' : '')}
            style={{ width: Math.min(100, Math.max(0, percent)) + '%' }}
          />
        </div>
      </div>

      {over
        ? <p className="dm-error" role="status">{t('editor.overLimit', { over: formatNumber(Math.max(0, used - limit)) })}</p>
        : null}
      {storeCategory !== null
        ? <p className="dm-error" role="alert">{errorText(t, storeCategory)}</p>
        : null}
      {error !== null
        ? <p className="dm-error" id={errorId} role="alert">{errorText(t, error)}</p>
        : null}

      <div className="dm-actions">
        <button type="button" className="dm-primary" onClick={() => { void save(); }} disabled={!canSave}>
          {busy ? t('saving') : t('save')}
        </button>
        <button type="button" className="dm-secondary" onClick={reload} disabled={busy} title={t('editor.reloadHint')}>
          {t('reload')}
        </button>
        <SavedStatus saved={saved} saving={false} savedText={t('saved')} savingText={t('saving')} />
      </div>

      <p className="dm-note" id={noteId}>{t('savedNextSession')}</p>
    </section>
  );
}
