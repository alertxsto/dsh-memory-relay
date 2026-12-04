/**
 * Review opt-in, route consent, limits, manual run, and recent outcomes.
 *
 * Consent and the route are submitted as one revision-fenced ConfigForm
 * mutation. The Run action only reads saved values, never the draft, and is
 * enabled solely from the owner state's eligibility report.
 */
import { useEffect, useId, useState } from 'react';
import { errorText } from './api.js';
import {
  BOUNDS, FIELD_LABELS, cacheChoices, configGate, inBounds, parseExcludedIds, parseInteger, projectReview,
  reviewConsentVersion, savedReviewRoute,
} from './defaults.js';
import { formatDateTime, formatNumber, relativeTime, reviewTotals } from './format.js';
import { useConfigDraft } from './hooks.js';
import { Alert, CheckRow, NumberField, RadioGroup, SavedStatus, SwitchControl } from './primitives.jsx';

const REVIEW_NUMBERS = Object.freeze([
  'reviewMemoryNudgeTurns',
  'reviewSkillNudgeTurns',
  'reviewMaxToolCalls',
  'reviewMaxSteps',
  'reviewMaxSeedBytes',
  'reviewMaxOutputTokens',
  'reviewTimeoutMs',
  'reviewCooldownTurns',
]);

const REVIEW_ERROR_KEYS = Object.freeze({
  AUTH: 'review.error.AUTH',
  RATE_LIMIT: 'review.error.RATE_LIMIT',
  TIMEOUT: 'review.error.TIMEOUT',
  NO_ADAPTER: 'review.error.NO_ADAPTER',
  CANCELLED: 'review.error.CANCELLED',
  INVALID_OUTPUT: 'review.error.INVALID_OUTPUT',
  UNAVAILABLE: 'review.error.UNAVAILABLE',
  NO_ROUTE: 'review.error.NO_ROUTE',
  NO_SEED: 'review.error.NO_SEED',
  SEED_TOO_LARGE: 'review.error.SEED_TOO_LARGE',
  CREATE_FAILED: 'review.error.CREATE_FAILED',
  SESSION_QUERY_UNAVAILABLE: 'review.error.SESSION_QUERY_UNAVAILABLE',
  AGENTS_UNAVAILABLE: 'review.error.AGENTS_UNAVAILABLE',
  ROUTE_CHANGED: 'review.error.ROUTE_CHANGED',
});

/** @param {Function} t @param {string} code */
function reviewErrorLabel(t, code) {
  return t(REVIEW_ERROR_KEYS[code] ?? 'review.error.OTHER', { code });
}

/** @param {Function} t @param {string|null|undefined} status */
function statusLabel(t, status) {
  if (status === 'ok' || status === 'partial' || status === 'failed' || status === 'skipped') {
    return t('review.status.' + status);
  }
  return t('review.status.unknown');
}

/**
 * @param {{label: string, value: string, placeholder?: string, onChange: (value: string) => void, disabled?: boolean, error?: string, invalid?: boolean}} props
 */
function TextField({ label, value, placeholder, onChange, disabled = false, error, invalid = false }) {
  const id = useId();
  const errorId = useId();
  return (
    <div className="dm-field">
      <label className="dm-fieldLabel" htmlFor={id}>{label}</label>
      <input
        id={id}
        className="dm-input"
        type="text"
        value={value}
        placeholder={placeholder}
        disabled={disabled}
        spellCheck={false}
        autoComplete="off"
        aria-invalid={invalid || error ? 'true' : undefined}
        aria-describedby={error ? errorId : undefined}
        onChange={(event) => { onChange(event.target.value); }}
      />
      {error ? <span className="dm-error" id={errorId}>{error}</span> : null}
    </div>
  );
}

/**
 * @param {{t: Function, api: object, form: object, formSnapshot: object, state: object|null}} props
 */
export function ReviewPanel({ t, api, form, formSnapshot, state }) {
  const gate = configGate(formSnapshot);
  const [draft, setDraft, base, conflict] = useConfigDraft(formSnapshot, projectReview);
  const [consentFor, setConsentFor] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [saved, setSaved] = useState(false);
  const [queued, setQueued] = useState(false);
  const [runBusy, setRunBusy] = useState(false);
  const [runError, setRunError] = useState(null);
  const [selected, setSelected] = useState('');
  const sessionSelectId = useId();
  const excludedId = useId();
  const excludedHintId = useId();
  const reviewState = state !== null && state !== undefined && state.review !== null && typeof state.review === 'object'
    ? state.review
    : null;
  const eligible = reviewState !== null && Array.isArray(reviewState.eligible) ? reviewState.eligible : [];
  const progress = reviewState?.progress;
  const active = reviewState?.active === true || progress != null;
  const route = savedReviewRoute(formSnapshot?.value);
  const pollMs = active || queued ? 1_000
    : route.reviewEnabled && route.reviewMode === 'automatic' && reviewState?.available ? 5_000 : 0;
  const eligibleKey = eligible.map((entry) => entry.sessionId + ':' + String(entry.turn)).join('|');

  useEffect(() => {
    if (eligibleKey.length === 0) {
      if (selected !== '') setSelected('');
      return;
    }
    const stillListed = eligible.some((entry) => entry.sessionId === selected);
    if (!stillListed) setSelected(eligible[0].sessionId);
  }, [eligibleKey]);

  useEffect(() => {
    if (!saved) return undefined;
    const timer = setTimeout(() => { setSaved(false); }, 4_000);
    return () => { clearTimeout(timer); };
  }, [saved]);

  useEffect(() => {
    if (!queued) return undefined;
    const timer = setTimeout(() => { setQueued(false); }, 3_000);
    return () => { clearTimeout(timer); };
  }, [queued]);

  useEffect(() => {
    if (!pollMs) return undefined;
    const timer = setInterval(() => { void api.refresh({ silent: true }); }, pollMs);
    return () => { clearInterval(timer); };
  }, [pollMs, api]);

  if (gate !== null || draft === null || base === null) {
    return (
      <div className="dm-panel">
        <Alert tone="warn">{t(gate ?? 'form.loading')}</Alert>
      </div>
    );
  }

  const provider = draft.reviewProvider.trim();
  const model = draft.reviewModel.trim();
  const fixed = draft.reviewRoute === 'fixed';
  const destination = fixed
    ? (provider && model ? `${provider}/${model}` : t('review.routeEmpty'))
    : t('review.route.session');

  const errors = {};
  const parsedNumbers = {};
  for (const field of REVIEW_NUMBERS) {
    const bounds = BOUNDS[field];
    const parsed = parseInteger(draft[field]);
    parsedNumbers[field] = parsed;
    if (parsed === null || !inBounds(parsed, bounds)) {
      errors[field] = t('form.invalidNumber', {
        field: t(FIELD_LABELS[field]),
        min: formatNumber(bounds[0]),
        max: formatNumber(bounds[1]),
      });
    }
  }
  const exclusions = parseExcludedIds(draft.reviewExcludedText);
  if (exclusions.error) errors.reviewExcludedSessionIds = t('review.invalid.ids');
  if (draft.reviewEnabled && fixed && (!provider || !model)) {
    errors.reviewProvider = t('review.invalid.route');
    errors.reviewModel = t('review.invalid.route');
  }

  const baseExclusions = parseExcludedIds(base.reviewExcludedText);
  const ops = [];
  const addOp = (field, value) => { ops.push({ op: 'set', path: [field], value }); };
  if (draft.reviewEnabled !== base.reviewEnabled) addOp('reviewEnabled', draft.reviewEnabled);
  if (draft.reviewMode !== base.reviewMode || (draft.reviewEnabled && draft.reviewMode !== route.reviewMode)) {
    addOp('reviewMode', draft.reviewMode);
  }
  if (draft.reviewRoute !== base.reviewRoute
    || (draft.reviewEnabled && formSnapshot.value.reviewRouteChosen !== true)) {
    addOp('reviewRoute', draft.reviewRoute);
    addOp('reviewRouteChosen', true);
  }
  if (draft.reviewCache !== base.reviewCache) addOp('reviewCache', draft.reviewCache);
  if (provider !== base.reviewProvider.trim()) addOp('reviewProvider', provider);
  if (model !== base.reviewModel.trim()) addOp('reviewModel', model);
  if (draft.reviewReasoningEffort.trim() !== base.reviewReasoningEffort.trim()) {
    addOp('reviewReasoningEffort', draft.reviewReasoningEffort.trim());
  }
  for (const field of REVIEW_NUMBERS) {
    if (parsedNumbers[field] !== parseInteger(base[field])) addOp(field, parsedNumbers[field]);
  }
  if (JSON.stringify(exclusions.ids) !== JSON.stringify(baseExclusions.ids)) {
    addOp('reviewExcludedSessionIds', exclusions.ids);
  }
  if (draft.reviewSkillsEnabled !== base.reviewSkillsEnabled) {
    addOp('reviewSkillsEnabled', draft.reviewSkillsEnabled);
  }
  if (draft.reviewNotify !== base.reviewNotify) addOp('reviewNotify', draft.reviewNotify);

  const consentVersion = reviewConsentVersion(draft.reviewCache);
  const consentCurrent = (formSnapshot.value.reviewConsentVersion ?? '') === consentVersion;
  const needsConsent = (draft.reviewEnabled || draft.reviewCache === 'warm')
    && (!consentCurrent
      || draft.reviewCache !== route.reviewCache
      || draft.reviewRoute !== route.reviewRoute
      || (draft.reviewEnabled && !route.reviewEnabled)
      || (fixed && (provider !== route.reviewProvider || model !== route.reviewModel)));
  const consentKey = JSON.stringify([draft.reviewCache, draft.reviewRoute, fixed ? provider : '', fixed ? model : '']);
  if (needsConsent) addOp('reviewConsentVersion', consentVersion);
  const consentOk = !needsConsent || consentFor === consentKey;
  const invalid = Object.keys(errors).length > 0;
  const dirty = ops.length > 0;

  const runReasons = [];
  if (route.reviewEnabled !== true) runReasons.push('review.runDisabled.reviewOff');
  if (route.reviewRoute === 'fixed' && (!route.reviewProvider || !route.reviewModel)) {
    runReasons.push('review.runDisabled.routeMissing');
  }
  if (reviewState === null || reviewState.available !== true) runReasons.push('review.runDisabled.unavailable');
  if (eligible.length === 0) runReasons.push('review.runDisabled.noEligible');
  if (active || queued) runReasons.push('review.runDisabled.busy');
  const canRun = runReasons.length === 0 && !runBusy;
  const effectiveSession = eligible.some((entry) => entry.sessionId === selected)
    ? selected
    : (eligible[0]?.sessionId ?? '');

  async function saveReview() {
    if (!dirty || invalid || busy || !consentOk || conflict) return;
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const accepted = await form.mutate(ops, formSnapshot.revision);
      if (!accepted) {
        setError('form-refused');
        return;
      }
      setSaved(true);
      setConsentFor(null);
      void api.refresh({ silent: true, afterMutation: true });
    } catch (failure) {
      if (failure?.category === 'aborted') return;
      setError(failure?.category ?? 'unknown');
    } finally {
      setBusy(false);
    }
  }

  async function runReview() {
    if (!canRun || effectiveSession.length === 0) return;
    setRunBusy(true);
    setRunError(null);
    setQueued(false);
    try {
      await api.runReview(effectiveSession);
      setQueued(true);
    } catch (failure) {
      if (failure?.category === 'aborted') return;
      setRunError(failure?.category ?? 'unknown');
    } finally {
      setRunBusy(false);
    }
  }

  const modeOptions = [
    { value: 'manual', label: t('review.mode.manual'), hint: draft.reviewMode === 'manual' ? t('review.mode.manualHint') : undefined },
    { value: 'automatic', label: t('review.mode.automatic'), hint: draft.reviewMode === 'automatic' ? t('review.mode.automaticHint') : undefined },
  ];
  const notifyOptions = ['off', 'on', 'verbose'].map((value) => ({
    value,
    label: t('review.notify.' + value),
    hint: draft.reviewNotify === value ? t('review.notify.' + value + 'Hint') : undefined,
  }));
  const recent = reviewState !== null && Array.isArray(reviewState.recent) ? reviewState.recent : [];
  const debug = Object.entries(reviewState?.debug ?? {});

  return (
    <div className="dm-panel">
      {!route.reviewEnabled && <Alert tone="info">{t('review.intro')}</Alert>}

      <section className="dm-card">
        <SwitchControl
          label={t('review.enabled')}
          hint={t('review.enabledHint')}
          checked={draft.reviewEnabled}
          disabled={busy}
          onChange={(checked) => { setDraft({ ...draft, reviewEnabled: checked }); setSaved(false); }}
        />

        <RadioGroup
          legend={t('review.route')}
          value={draft.reviewRoute}
          options={['session', 'fixed'].map((value) => ({ value, label: t('review.route.' + value) }))}
          disabled={busy}
          onChange={(value) => {
            setDraft({ ...draft, reviewRoute: value, reviewCache: value === 'fixed' ? 'safe' : draft.reviewCache });
            setConsentFor(null);
            setSaved(false);
          }}
        />

        <RadioGroup
          legend={t('review.cache')}
          value={draft.reviewCache}
          options={cacheChoices(draft.reviewRoute).map((choice) => ({
            value: choice.value,
            label: t('review.cache.' + choice.value),
            hint: draft.reviewCache === choice.value ? t('review.cache.' + choice.value + 'Hint') : undefined,
            disabled: choice.disabled,
          }))}
          disabled={busy}
          onChange={(value) => { setDraft({ ...draft, reviewCache: value }); setConsentFor(null); setSaved(false); }}
        />
        {fixed ? <p className="dm-hint">{t('review.cache.warmFixed')}</p> : null}
        {fixed && <>
        <div className="dm-fieldGrid">
          <TextField
            label={t('review.provider')}
            value={draft.reviewProvider}
            placeholder={t('review.providerPlaceholder')}
            disabled={busy}
            error={errors.reviewProvider}
            invalid={errors.reviewProvider !== undefined}
            onChange={(value) => { setDraft({ ...draft, reviewProvider: value }); setSaved(false); }}
          />
          <TextField
            label={t('review.model')}
            value={draft.reviewModel}
            placeholder={t('review.modelPlaceholder')}
            disabled={busy}
            error={errors.reviewModel}
            invalid={errors.reviewModel !== undefined}
            onChange={(value) => { setDraft({ ...draft, reviewModel: value }); setSaved(false); }}
          />
        </div>
        <p className="dm-hint">{t('review.destination', { destination })}</p>
        <TextField
          label={t('review.reasoningEffort')}
          value={draft.reviewReasoningEffort}
          placeholder={t('review.reasoningEffortPlaceholder')}
          disabled={busy}
          onChange={(value) => { setDraft({ ...draft, reviewReasoningEffort: value }); setSaved(false); }}
        />
        <p className="dm-hint">{t('review.reasoningEffortHint')}</p>
        </>}

        <RadioGroup
          legend={t('review.mode')}
          value={draft.reviewMode}
          options={modeOptions}
          disabled={busy}
          onChange={(value) => { setDraft({ ...draft, reviewMode: value }); setSaved(false); }}
        />

        <SwitchControl
          label={t('review.skills')}
          hint={t('review.skills.hint')}
          checked={draft.reviewSkillsEnabled}
          disabled={busy}
          onChange={(checked) => { setDraft({ ...draft, reviewSkillsEnabled: checked }); setSaved(false); }}
        />
        <p className="dm-sharedNotice">{t('review.skills.proposalOnly')}</p>

        <RadioGroup
          legend={t('review.notify')}
          hint={t('review.notify.hint')}
          value={draft.reviewNotify}
          options={notifyOptions}
          disabled={busy}
          onChange={(value) => { setDraft({ ...draft, reviewNotify: value }); setSaved(false); }}
        />
      </section>

      <section className="dm-card">
        <h3 className="dm-cardTitle">{t('review.privacy.title')}</h3>
        <p className="dm-hint">{t('review.privacyConsent', { destination })}</p>
        {draft.reviewCache === 'warm'
          ? (
            <>
              <ul className="dm-plainList">
                <li>{t('review.privacy.warmTranscript')}</li>
                <li>{t('review.privacy.warmSecrets')}</li>
              </ul>
              <p className="dm-hint">{t('review.privacy.warmPersisted')}</p>
            </>
          )
          : (
            <>
              <ul className="dm-plainList">
                <li>{t('review.privacy.transcript')}</li>
                <li>{t('review.privacy.memory')}</li>
                <li>{t('review.privacy.catalog')}</li>
              </ul>
              <p className="dm-hint">{t('review.privacy.omitted')}</p>
              <p className="dm-hint">{t('review.privacy.persisted')}</p>
            </>
          )}
        <p className="dm-hint">{t('review.privacy.retention')}</p>
        <p className="dm-hint">{t('review.privacy.redaction')}</p>
        <p className="dm-hint">{t('review.privacy.remote')}</p>
        <p className="dm-hint">{t('review.privacy.skills')}</p>
        {needsConsent
          ? (
            <CheckRow
              checked={consentFor === consentKey}
              disabled={busy}
              onChange={(checked) => { setConsentFor(checked ? consentKey : null); }}
            >
              {draft.reviewCache === 'warm'
                ? t('review.consent.warmCheckbox', { destination })
                : t('review.consent.checkbox', { destination })}
            </CheckRow>
          )
          : null}
        {needsConsent
          ? <p className="dm-hint">{t(draft.reviewCache === 'warm' ? 'review.consent.warmRequired' : 'review.consent.required')}</p>
          : null}
      </section>

      <section className="dm-card">
        <div className="dm-field">
          <label className="dm-fieldLabel" htmlFor={excludedId}>
            {t('review.excluded')}
          </label>
          <textarea
            id={excludedId}
            className="dm-editor dm-textarea-small"
            rows={4}
            value={draft.reviewExcludedText}
            placeholder={t('review.excludedPlaceholder')}
            disabled={busy}
            spellCheck={false}
            aria-invalid={errors.reviewExcludedSessionIds ? 'true' : undefined}
            aria-describedby={excludedHintId}
            onChange={(event) => { setDraft({ ...draft, reviewExcludedText: event.target.value }); setSaved(false); }}
          />
          <span className="dm-hint" id={excludedHintId}>{t('review.excludedHint')}</span>
          {errors.reviewExcludedSessionIds
            ? <span className="dm-error" role="alert">{errors.reviewExcludedSessionIds}</span>
            : null}
        </div>
      </section>

      <section className="dm-card">
        <h3 className="dm-cardTitle">{t('review.limits')}</h3>
        <p className="dm-hint">{t('review.cadenceHint')}</p>
        <div className="dm-fieldGrid">
          {REVIEW_NUMBERS.map((field) => (
            <NumberField
              key={field}
              label={t(FIELD_LABELS[field])}
              value={draft[field]}
              min={BOUNDS[field][0]}
              max={BOUNDS[field][1]}
              error={errors[field]}
              disabled={busy}
              onChange={(value) => { setDraft({ ...draft, [field]: value }); setSaved(false); }}
            />
          ))}
        </div>
        <p className="dm-hint">{t('review.limitsHint')}</p>
      </section>

      <div className="dm-actions">
        <button
          type="button"
          className="dm-primary"
          disabled={busy || !dirty || invalid || !consentOk || conflict}
          onClick={() => { void saveReview(); }}
        >
          {busy ? t('review.saving') : t('review.save')}
        </button>
        <SavedStatus saved={saved} saving={false} savedText={t('review.saved')} savingText={t('review.saving')} />
        {conflict && <button type="button" className="dm-secondary" onClick={() => { setDraft(null); setConsentFor(null); }}>{t('form.discardDraft')}</button>}
      </div>
      {conflict && <p className="dm-error" role="alert">{t('form.draftConflict')}</p>}
      {error !== null
        ? (
          <Alert tone="error" role="alert">
            {error === 'form-refused' ? t('review.refused') : errorText(t, error)}
          </Alert>
        )
        : null}

      <section className="dm-card">
        <h3 className="dm-cardTitle">{t('review.eligible')}</h3>
        {route.reviewEnabled && route.reviewMode === 'manual'
          && <Alert tone="info">{t('review.manualBanner', {
            destination: route.reviewRoute === 'session' ? t('review.route.session') : `${route.reviewProvider}/${route.reviewModel}`,
          })}</Alert>}
        {reviewState?.available === false && reviewState.availableReason
          && <p className="dm-hint">{reviewErrorLabel(t, reviewState.availableReason)}</p>}
        {progress && <p className="dm-meta" role="status">{t('review.progress', {
          id: progress.jobId,
          phase: progress.phase === 'creating' || progress.phase === 'running' ? t('review.phase.' + progress.phase) : progress.phase,
          calls: formatNumber(progress.toolCalls),
          budget: formatNumber(progress.budget),
        })}</p>}
        {debug.length > 0 && <p className="dm-hint">{t('review.debug', {
          counts: debug.map(([key, count]) => t('review.skip.' + key) + ': ' + formatNumber(count)).join(' · '),
        })}</p>}
        {eligible.length > 1
          ? (
            <div className="dm-field">
              <label className="dm-fieldLabel" htmlFor={sessionSelectId}>{t('review.selectSession')}</label>
              <select
                id={sessionSelectId}
                className="dm-select"
                value={effectiveSession}
                onChange={(event) => { setSelected(event.target.value); }}
              >
                {eligible.map((entry) => (
                  <option key={entry.sessionId + ':' + String(entry.turn)} value={entry.sessionId}>
                    {t('review.sessionAt', {
                      id: entry.sessionId,
                      turn: formatNumber(entry.turn),
                      time: relativeTime(t, entry.at),
                    })}
                  </option>
                ))}
              </select>
            </div>
          )
          : eligible.length === 1
            ? (
              <p className="dm-hint">
                {t('review.sessionAt', {
                  id: eligible[0].sessionId,
                  turn: formatNumber(eligible[0].turn),
                  time: relativeTime(t, eligible[0].at),
                })}
              </p>
            )
            : <p className="dm-hint">{t('review.noEligible')}</p>}
        <div className="dm-actions">
          <button
            type="button"
            className="dm-primary"
            disabled={!canRun || active}
            onClick={() => { void runReview(); }}
          >
            {runBusy || active ? t('review.running') : t('review.run')}
          </button>
          {queued ? <span className="dm-success" role="status">{t('review.queued')}</span> : null}
        </div>
        {runReasons.length > 0
          ? (
            <ul className="dm-plainList">
              {[...new Set(runReasons)].map((reason) => <li key={reason}>{t(reason)}</li>)}
            </ul>
          )
          : null}
        {runError !== null
          ? (
            <Alert tone="error" role="alert">
              {t('review.queueFailed', { reason: errorText(t, runError) })}
            </Alert>
          )
          : null}
      </section>

      <section className="dm-card">
        <h3 className="dm-cardTitle">{t('review.recent')}</h3>
        {recent.length === 0 ? <p className="dm-empty">{t('review.none')}</p> : null}
        <ul className="dm-list">
          {recent.map((record, index) => {
            const totals = reviewTotals(record);
            const cacheReadTokens = Number.isSafeInteger(record.cacheReadTokens) ? record.cacheReadTokens : 0;
            const cacheLabel = record.cacheMiss === true
              ? t('review.cacheMiss')
              : cacheReadTokens > 0 ? t('review.cacheRead', { tokens: formatNumber(cacheReadTokens) }) : null;
            return (
              <li className="dm-row" key={(record.jobId ?? record.ts ?? 'record') + ':' + String(index)}>
                <div className="dm-rowHead">
                  <span className="dm-chip">{statusLabel(t, record.status)}</span>
                  {record.result !== null && <span className="dm-meta">{t('review.result.' + record.result)}</span>}
                  {record.ts !== null
                    ? <time className="dm-meta" dateTime={record.ts}>{formatDateTime(record.ts)}</time>
                    : null}
                  {record.model !== null && record.model.provider.length > 0
                    ? <span className="dm-meta dm-mono">{record.model.provider}/{record.model.model}</span>
                    : null}
                </div>
                <div className="dm-meta">
                  <span>{t('review.applied', { n: formatNumber(totals.applied) })}</span>
                  <span aria-hidden="true">·</span>
                  <span>{t('review.staged', { n: formatNumber(totals.staged) })}</span>
                  {record.toolCalls !== null && <>
                    <span aria-hidden="true">·</span>
                    <span>{t('review.toolCalls', { n: formatNumber(record.toolCalls) })}</span>
                  </>}
                  {record.durationMs !== null
                    ? (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{t('review.duration', { ms: formatNumber(record.durationMs) })}</span>
                      </>
                    )
                    : null}
                  {cacheLabel !== null
                    ? (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{cacheLabel}</span>
                      </>
                    )
                    : null}
                </div>
                {(record.error ?? record.reason) !== null
                  ? <p className="dm-meta">{reviewErrorLabel(t, record.error ?? record.reason)}</p>
                  : null}
              </li>
            );
          })}
        </ul>
        <p className="dm-hint">{t('review.recentHint')}</p>
      </section>
    </div>
  );
}
