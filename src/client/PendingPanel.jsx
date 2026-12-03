/**
 * Pending owner approvals.
 *
 * The list shows Host-generated summaries only; expanding a row fetches the
 * bounded exact diff. Approve is revision-fenced by the Host, reject asks for
 * confirmation, and a conflict keeps the row in place with an inline reason.
 */
import { useEffect, useState } from 'react';
import { categoryFromStoreCode, errorText } from './api.js';
import { diffFileContent, diffMemoryEntries, skillViewsFromDetail } from './diff.js';
import { formatNumber, relativeTime } from './format.js';
import { Alert } from './primitives.jsx';

/** @param {unknown} value */
function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** @param {Function} t @param {object} row */
function kindLabel(t, row) {
  if (row.kind === 'memory') return t('pending.kind.memory');
  if (row.kind === 'skill') return t('pending.kind.skill');
  return t('pending.kind.unknown');
}

/** @param {Function} t @param {object} row */
function sourceLabel(t, row) {
  if (row.source === 'tool') return t('pending.source.tool');
  if (row.source === 'review') return t('pending.source.review');
  return t('pending.source.unknown');
}

/** @param {Function} t @param {object} row */
function targetLabel(t, row) {
  if (row.kind === 'memory') {
    if (row.target === 'user') return t('pending.target.user');
    if (row.target === 'memory') return t('pending.target.memory');
    return t('pending.target.unknown');
  }
  if (row.kind === 'skill') return row.name || row.target || t('pending.target.unknown');
  return row.name || row.target || t('pending.target.unknown');
}

/**
 * Localize the Host's fixed memory summary grammar. Skill summaries are Host
 * data; when absent the localized generic proposal label is used.
 * @param {Function} t @param {object} row
 */
function summaryLabel(t, row) {
  if (row.kind === 'corrupt') return t('pending.summary.corrupt');
  const summary = typeof row.summary === 'string' ? row.summary : '';
  if (row.kind === 'memory') {
    const match = /^([0-9]{1,2}) entries? changed$/.exec(summary);
    if (match !== null) return t('pending.summary.changed', { n: formatNumber(Number(match[1])) });
    if (summary === 'Memory change proposed') return t('pending.summary.proposed');
    return t('pending.summary.proposed');
  }
  if (summary.length > 0) return summary;
  return t('pending.summary.skill');
}

/** @param {Function} t @param {unknown} diff */
function TextDiff({ t, diff }) {
  const summary = t('pending.diff.changed', {
    added: formatNumber(diff.added),
    removed: formatNumber(diff.removed),
  });
  return (
    <div className="dm-detail" role="group" aria-label={t('pending.diff.after')}>
      <p className="dm-hint">{t('pending.diff.description')} {summary}</p>
      {diff.lines.length > 0
        ? (
          <div className="dm-diff">
            {diff.lines.map((line, index) => {
              const tone = line.type === 'add' ? 'dm-diffAdd' : line.type === 'remove' ? 'dm-diffRemove' : 'dm-diffSame';
              const prefix = line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' ';
              return (
                <div className={'dm-diffLine ' + tone} key={index}>
                  <span className="dm-diffPrefix" aria-hidden="true">{prefix}</span>
                  <span>{line.text.length > 0 ? line.text : ' '}</span>
                </div>
              );
            })}
          </div>
        )
        : <p className="dm-hint">{t('pending.diff.empty')}</p>}
      {diff.truncated ? <p className="dm-hint">{t('pending.diff.truncated')}</p> : null}
    </div>
  );
}

/** @param {Function} t @param {object} view */
function SkillFile({ t, view }) {
  const label = view.status === 'new' ? t('pending.skill.newFile') : null;
  return (
    <div className="dm-file">
      <p className="dm-filePath">{t('pending.skill.file', { path: view.path })}</p>
      {label !== null ? <p className="dm-hint">{label}</p> : null}
      {view.status === 'unchanged'
        ? <p className="dm-hint">{t('pending.skill.unchanged')}</p>
        : view.status === 'unknown'
          ? <p className="dm-hint">{t('pending.skill.contentUnavailable')}</p>
          : <TextDiff t={t} diff={diffFileContent(view.before, view.after)} />}
    </div>
  );
}

/** @param {{t: Function, record: object}} props */
function PendingDetail({ t, record }) {
  if (record.loading) return <p className="dm-hint" role="status">{t('pending.detail.loading')}</p>;
  if (record.error !== null) {
    return (
      <p className="dm-error" role="alert">
        {t('pending.detail.error', { reason: errorText(t, record.error) })}
      </p>
    );
  }
  const data = record.data;
  if (!isRecord(data)) return null;
  const knownState = data.state === 'pending' || data.state === 'alreadyApplied'
    || data.state === 'conflict' || data.state === 'unavailable';
  const state = knownState ? data.state : 'unavailable';
  const stateClass = state === 'conflict' || state === 'unavailable'
    ? 'dm-state dm-stateError'
    : state === 'alreadyApplied' ? 'dm-state dm-stateWarn' : 'dm-state';
  const storeError = isRecord(data.error) && typeof data.error.code === 'string'
    ? categoryFromStoreCode(data.error.code)
    : null;
  const isSkillDetail = data.kind === 'skill' || isRecord(data.skill);
  const skillViews = skillViewsFromDetail(data);
  return (
    <div className="dm-detail">
      <div className="dm-detailHead">
        <span className={stateClass}>{t('pending.detail.state.' + state)}</span>
        {typeof data.sessionId === 'string' && data.sessionId.length > 0
          ? <span className="dm-meta dm-mono">{t('pending.detail.session', { id: data.sessionId })}</span>
          : null}
      </div>
      {state === 'alreadyApplied' ? <p className="dm-hint">{t('pending.detail.alreadyAppliedHint')}</p> : null}
      {state === 'conflict' ? <p className="dm-hint">{t('pending.detail.conflictHint')}</p> : null}
      {storeError !== null ? <p className="dm-error" role="alert">{errorText(t, storeError)}</p> : null}
      {skillViews.length > 0
        ? skillViews.map((view) => <SkillFile t={t} view={view} key={view.path} />)
        : (
          <TextDiff
            t={t}
            diff={isSkillDetail
              ? diffFileContent(data.before?.text, data.after?.text)
              : diffMemoryEntries(data.before?.text, data.after?.text)}
          />
        )}
    </div>
  );
}

/**
 * @param {{t: Function, api: object, state: object|null}} props
 */
export function PendingPanel({ t, api, state }) {
  const [openId, setOpenId] = useState(null);
  const [detail, setDetail] = useState({ loading: false, data: null, error: null });
  const [busyId, setBusyId] = useState(null);
  const [confirmId, setConfirmId] = useState(null);
  const [rowErrors, setRowErrors] = useState({});
  const [tick, setTick] = useState(0);
  const rows = Array.isArray(state?.pending) ? state.pending : [];

  const refresh = () => {
    void api.refresh({ silent: true });
    setTick((value) => value + 1);
  };

  useEffect(() => {
    const onFocus = () => {
      void api.refresh({ silent: true });
      setTick((value) => value + 1);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') onFocus();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [api]);

  useEffect(() => {
    if (openId === null) return undefined;
    const controller = new AbortController();
    setDetail({ id: openId, loading: true, data: null, error: null });
    api.pendingDetail(openId, { signal: controller.signal }).then(
      (data) => {
        setDetail({ id: openId, loading: false, data, error: null });
      },
      (failure) => {
        if (failure?.category === 'aborted') return;
        setDetail({ id: openId, loading: false, data: null, error: failure?.category ?? 'unknown' });
      },
    );
    return () => { controller.abort(); };
  }, [openId, tick, api]);

  async function decide(row, action) {
    setBusyId(row.id);
    setRowErrors((current) => ({ ...current, [row.id]: null }));
    try {
      await api.decide(action, row.id);
      if (openId === row.id) setOpenId(null);
      setConfirmId(null);
      setTick((value) => value + 1);
    } catch (failure) {
      if (failure?.category === 'aborted') return;
      setRowErrors((current) => ({ ...current, [row.id]: failure?.category ?? 'unknown' }));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="dm-panel" role="region" aria-label={t('tab.pending')}>
      <div className="dm-actions">
        <button type="button" className="dm-secondary" onClick={refresh}>
          {t('pending.refresh')}
        </button>
      </div>
      {rows.length === 0 ? <p className="dm-empty">{t('pending.empty')}</p> : null}
      <ul className="dm-list">
        {rows.map((row) => {
          const expanded = openId === row.id;
          const busy = busyId === row.id;
          const rowError = rowErrors[row.id];
          return (
            <li className="dm-row" key={row.id}>
              <div className="dm-rowHead">
                <span className="dm-chip">{kindLabel(t, row)}</span>
                <span className="dm-rowTarget">{targetLabel(t, row)}</span>
              </div>
              <div className="dm-meta">
                <span>{sourceLabel(t, row)}</span>
                <span aria-hidden="true">·</span>
                {row.createdAt && <time dateTime={row.createdAt}>{relativeTime(t, row.createdAt)}</time>}
              </div>
              <p className="dm-rowSummary">{summaryLabel(t, row)}</p>
              <div className="dm-rowActions">
                <button
                  type="button"
                  className="dm-secondary"
                  aria-expanded={expanded}
                  onClick={() => { setOpenId(expanded ? null : row.id); }}
                >
                  {expanded ? t('pending.collapse') : t('pending.expand')}
                </button>
                <button type="button" className="dm-primary" disabled={busy || row.kind === 'corrupt'} onClick={() => { void decide(row, 'approve'); }}>
                  {busy ? t('pending.busy') : t('pending.approve')}
                </button>
                <button type="button" className="dm-danger" disabled={busy} onClick={() => { setConfirmId(row.id); }}>
                  {t('pending.reject')}
                </button>
              </div>
              {confirmId === row.id
                ? (
                  <div className="dm-confirm" role="group" aria-label={t('pending.rejectConfirm')}>
                    <p className="dm-confirmText">{t('pending.rejectConfirm')}</p>
                    <button
                      type="button"
                      className="dm-danger"
                      disabled={busy}
                      onClick={() => { void decide(row, 'reject'); }}
                    >
                      {t('pending.rejectConfirmAction')}
                    </button>
                    <button type="button" className="dm-secondary" onClick={() => { setConfirmId(null); }}>
                      {t('common.cancel')}
                    </button>
                  </div>
                )
                : null}
              {typeof rowError === 'string' && rowError !== null
                ? (
                  <Alert tone="error" role="alert">
                    {t('pending.actionFailed', { reason: errorText(t, rowError) })}
                    {rowError === 'already-applied' ? ' ' + t('pending.detail.alreadyAppliedHint') : ''}
                    {rowError === 'conflict' ? ' ' + t('pending.detail.conflictHint') : ''}
                  </Alert>
                )
                : null}
              {expanded
                ? (detail.id === row.id
                  ? <PendingDetail t={t} record={detail} />
                  : <p className="dm-hint" role="status">{t('pending.detail.loading')}</p>)
                : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
