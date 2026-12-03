/**
 * Read-only activation facts plus the two volatile settings cards.
 *
 * Activation flags come from the owner state route: changing them needs a
 * plugin reload. Every editable field is committed through the shared
 * ConfigForm with its current revision; a false answer is a refusal, not a
 * success.
 */
import { useEffect, useId, useState } from 'react';
import { errorText } from './api.js';
import {
  BOUNDS, FIELD_LABELS, configGate, inBounds, parseInteger, projectAgentPolicy, projectProfile,
} from './defaults.js';
import { formatNumber } from './format.js';
import { useConfigDraft } from './hooks.js';
import { Alert, NumberField, SavedStatus, SwitchControl } from './primitives.jsx';

/**
 * @param {{t: Function, state: object|null}} props
 */
export function ActivationCard({ t, state }) {
  const titleId = useId();
  const activation = state?.activation ?? {};
  const flag = (value) => (value === true ? t('activation.on') : t('activation.off'));
  const rows = [
    ['activation.root', state?.root ?? t('state.notAvailable'), true],
    ['activation.enabled', flag(activation.enabled), false],
    ['activation.memoryEnabled', flag(activation.memoryEnabled), false],
    ['activation.userEnabled', flag(activation.userEnabled), false],
    ['activation.storageDir', activation.storageDir || t('activation.defaultRoot'), false],
  ];
  return (
    <section className="dm-card" aria-labelledby={titleId}>
      <div className="dm-cardHead">
        <div>
          <h3 className="dm-cardTitle" id={titleId}>{t('activation.title')}</h3>
          <p className="dm-cardHint">{t('activation.restartRequired')}</p>
        </div>
      </div>
      <dl className="dm-kv">
        {rows.map(([key, value, mono]) => (
          <div className="dm-kvRow" key={key}>
            <dt className="dm-kvKey">{t(key)}</dt>
            <dd className={'dm-kvValue' + (mono ? ' dm-mono' : '')}>{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/**
 * @param {{failure: unknown}} props
 * @returns {string|null}
 */
function failureCategory(failure) {
  if (failure === undefined || failure === null) return null;
  if (failure.category === 'aborted') return null;
  return typeof failure.category === 'string' ? failure.category : 'unknown';
}

/**
 * @param {{t: Function, form: object, formSnapshot: object, api: object}} props
 */
export function ProfileSettingsCard({ t, form, formSnapshot, api }) {
  const titleId = useId();
  const gate = configGate(formSnapshot);
  const [draft, setDraft, base, conflict] = useConfigDraft(formSnapshot, projectProfile);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (!saved) return undefined;
    const timer = setTimeout(() => { setSaved(false); }, 4_000);
    return () => { clearTimeout(timer); };
  }, [saved]);

  if (gate !== null || draft === null || base === null) {
    return (
      <section className="dm-card" aria-labelledby={titleId}>
        <h3 className="dm-cardTitle" id={titleId}>{t('profileSettings.title')}</h3>
        <Alert tone="warn">{t(gate ?? 'form.loading')}</Alert>
      </section>
    );
  }

  const bounds = BOUNDS.userCharLimit;
  const parsed = parseInteger(draft.userCharLimit);
  const fieldError = parsed === null || !inBounds(parsed, bounds)
    ? t('form.invalidNumber', {
      field: t(FIELD_LABELS.userCharLimit),
      min: formatNumber(bounds[0]),
      max: formatNumber(bounds[1]),
    })
    : null;
  const dirty = parsed !== base.userCharLimit;

  async function save() {
    if (fieldError !== null || !dirty || busy || conflict) return;
    setBusy(true);
    setError(null);
    try {
      const accepted = await form.mutate(
        [{ op: 'set', path: ['userCharLimit'], value: parsed }],
        formSnapshot.revision,
      );
      if (!accepted) {
        setError('form-refused');
        return;
      }
      setSaved(true);
      void api.refresh({ silent: true, afterMutation: true });
    } catch (failure) {
      const category = failureCategory(failure);
      if (category !== null) setError(category);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="dm-card" aria-labelledby={titleId}>
      <h3 className="dm-cardTitle" id={titleId}>{t('profileSettings.title')}</h3>
      <NumberField
        label={t('profileSettings.charLimit')}
        value={draft.userCharLimit}
        min={bounds[0]}
        max={bounds[1]}
        error={fieldError}
        disabled={busy}
        onChange={(value) => { setDraft({ ...draft, userCharLimit: value }); setSaved(false); }}
      />
      {error !== null ? <p className="dm-error" role="alert">{errorText(t, error)}</p> : null}
      {conflict && <p className="dm-error" role="alert">{t('form.draftConflict')}</p>}
      <div className="dm-actions">
        <button
          type="button"
          className="dm-primary"
          disabled={busy || !dirty || fieldError !== null || conflict}
          onClick={() => { void save(); }}
        >
          {busy ? t('saving') : t('profileSettings.save')}
        </button>
        {conflict && <button type="button" className="dm-secondary" onClick={() => setDraft(null)}>{t('form.discardDraft')}</button>}
        <SavedStatus saved={saved} saving={false} savedText={t('form.saved')} savingText={t('saving')} />
      </div>
    </section>
  );
}

/**
 * @param {{t: Function, form: object, formSnapshot: object, api: object}} props
 */
export function AgentPolicyCard({ t, form, formSnapshot, api }) {
  const titleId = useId();
  const gate = configGate(formSnapshot);
  const [draft, setDraft, base, conflict] = useConfigDraft(formSnapshot, projectAgentPolicy);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (!saved) return undefined;
    const timer = setTimeout(() => { setSaved(false); }, 4_000);
    return () => { clearTimeout(timer); };
  }, [saved]);

  if (gate !== null || draft === null || base === null) {
    return (
      <section className="dm-card" aria-labelledby={titleId}>
        <h3 className="dm-cardTitle" id={titleId}>{t('memorySettings.title')}</h3>
        <Alert tone="warn">{t(gate ?? 'form.loading')}</Alert>
      </section>
    );
  }

  const limitBounds = BOUNDS.memoryCharLimit;
  const queueBounds = BOUNDS.maxPending;
  const limit = parseInteger(draft.memoryCharLimit);
  const queue = parseInteger(draft.maxPending);
  const limitError = limit === null || !inBounds(limit, limitBounds)
    ? t('form.invalidNumber', {
      field: t(FIELD_LABELS.memoryCharLimit),
      min: formatNumber(limitBounds[0]),
      max: formatNumber(limitBounds[1]),
    })
    : null;
  const queueError = queue === null || !inBounds(queue, queueBounds)
    ? t('form.invalidNumber', {
      field: t(FIELD_LABELS.maxPending),
      min: formatNumber(queueBounds[0]),
      max: formatNumber(queueBounds[1]),
    })
    : null;
  const dirty = limit !== base.memoryCharLimit
    || queue !== base.maxPending
    || draft.writeApproval !== base.writeApproval
    || draft.securityScan !== base.securityScan;

  async function save() {
    if (limitError !== null || queueError !== null || !dirty || busy || conflict) return;
    const ops = [];
    if (limit !== base.memoryCharLimit) ops.push({ op: 'set', path: ['memoryCharLimit'], value: limit });
    if (queue !== base.maxPending) ops.push({ op: 'set', path: ['maxPending'], value: queue });
    if (draft.writeApproval !== base.writeApproval) ops.push({ op: 'set', path: ['writeApproval'], value: draft.writeApproval });
    if (draft.securityScan !== base.securityScan) ops.push({ op: 'set', path: ['securityScan'], value: draft.securityScan });
    setBusy(true);
    setError(null);
    try {
      const accepted = await form.mutate(ops, formSnapshot.revision);
      if (!accepted) {
        setError('form-refused');
        return;
      }
      setSaved(true);
      void api.refresh({ silent: true, afterMutation: true });
    } catch (failure) {
      const category = failureCategory(failure);
      if (category !== null) setError(category);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="dm-card" aria-labelledby={titleId}>
      <h3 className="dm-cardTitle" id={titleId}>{t('memorySettings.title')}</h3>
      <div className="dm-fieldGrid">
        <NumberField
          label={t('memorySettings.charLimit')}
          value={draft.memoryCharLimit}
          min={limitBounds[0]}
          max={limitBounds[1]}
          error={limitError}
          disabled={busy}
          onChange={(value) => { setDraft({ ...draft, memoryCharLimit: value }); setSaved(false); }}
        />
        <NumberField
          label={t('memorySettings.maxPending')}
          hint={t('memorySettings.maxPendingHint')}
          value={draft.maxPending}
          min={queueBounds[0]}
          max={queueBounds[1]}
          error={queueError}
          disabled={busy}
          onChange={(value) => { setDraft({ ...draft, maxPending: value }); setSaved(false); }}
        />
      </div>
      <SwitchControl
        label={t('memorySettings.writeApproval')}
        hint={t('memorySettings.writeApprovalHint')}
        checked={draft.writeApproval}
        disabled={busy}
        onChange={(checked) => { setDraft({ ...draft, writeApproval: checked }); setSaved(false); }}
      />
      <SwitchControl
        label={t('memorySettings.securityScan')}
        hint={t('memorySettings.securityScanHint')}
        checked={draft.securityScan}
        disabled={busy}
        onChange={(checked) => { setDraft({ ...draft, securityScan: checked }); setSaved(false); }}
      />
      {error !== null ? <p className="dm-error" role="alert">{errorText(t, error)}</p> : null}
      {conflict && <p className="dm-error" role="alert">{t('form.draftConflict')} <button type="button" className="dm-secondary" onClick={() => setDraft(null)}>{t('form.discardDraft')}</button></p>}
      <div className="dm-actions">
        <button
          type="button"
          className="dm-primary"
          disabled={busy || !dirty || limitError !== null || queueError !== null || conflict}
          onClick={() => { void save(); }}
        >
          {busy ? t('saving') : t('memorySettings.save')}
        </button>
        <SavedStatus saved={saved} saving={false} savedText={t('form.saved')} savingText={t('saving')} />
      </div>
    </section>
  );
}
