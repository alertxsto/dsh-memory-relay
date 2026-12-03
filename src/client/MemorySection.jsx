/**
 * Settings → Memory section.
 *
 * The section owns its own two-column tab layout inside the Host settings
 * column: Profile and Agent memory editors, the pending approval queue, and
 * review consent/controls. Header state, root, and activation facts are
 * read-only; editable values go through ConfigForm.
 */
import { useEffect, useId, useRef, useState } from 'react';
import { errorText } from './api.js';
import { DEFAULTS } from './defaults.js';
import { formatNumber } from './format.js';
import { useApiSnapshot, useFormSnapshot } from './hooks.js';
import { Alert, AlertWithActions } from './primitives.jsx';
import { PendingPanel } from './PendingPanel.jsx';
import { ReviewPanel } from './ReviewPanel.jsx';
import { ActivationCard, AgentPolicyCard, ProfileSettingsCard } from './SettingsCards.jsx';
import { StoreEditor } from './StoreEditor.jsx';

const TABS = Object.freeze(['profile', 'memory', 'pending', 'review']);

/**
 * @param {{t: Function, api: object, form: object}} props
 */
export function MemorySection({ t, api, form }) {
  const snapshot = useApiSnapshot(api);
  const formSnapshot = useFormSnapshot(form);
  const [active, setActive] = useState('profile');
  const baseId = useId();
  const tabRefs = useRef({});
  const state = snapshot.state;
  const pendingCount = state !== null && Array.isArray(state.pending) ? state.pending.length : 0;

  useEffect(() => {
    void api.refresh({ silent: true });
  }, [api]);

  useEffect(() => {
    const onFocus = () => { void api.refresh({ silent: true }); };
    window.addEventListener('focus', onFocus);
    return () => { window.removeEventListener('focus', onFocus); };
  }, [api]);

  const tabId = (id) => baseId + '-tab-' + id;
  const panelId = (id) => baseId + '-panel-' + id;

  const onTabKeyDown = (event, index) => {
    const key = event.key;
    if (key !== 'ArrowDown' && key !== 'ArrowRight' && key !== 'ArrowUp'
      && key !== 'ArrowLeft' && key !== 'Home' && key !== 'End') return;
    event.preventDefault();
    const last = TABS.length - 1;
    let next = index;
    if (key === 'ArrowDown' || key === 'ArrowRight') next = index === last ? 0 : index + 1;
    else if (key === 'ArrowUp' || key === 'ArrowLeft') next = index === 0 ? last : index - 1;
    else if (key === 'Home') next = 0;
    else next = last;
    setActive(TABS[next]);
    const node = tabRefs.current[TABS[next]];
    if (node !== undefined) node.focus();
  };

  const value = formSnapshot !== undefined && formSnapshot.value !== null
    && typeof formSnapshot.value === 'object' && !Array.isArray(formSnapshot.value)
    ? formSnapshot.value
    : {};
  const userLimit = Number.isSafeInteger(value.userCharLimit) ? value.userCharLimit : DEFAULTS.userCharLimit;
  const memoryLimit = Number.isSafeInteger(value.memoryCharLimit) ? value.memoryCharLimit : DEFAULTS.memoryCharLimit;
  const refresh = () => { void api.refresh({ silent: false }); };

  return (
    <div className="dm-section">
      <header className="dm-header">
        <h2 className="dm-title">{t('title')}</h2>
        <p className="dm-subtitle">{t('subtitle')}</p>
      </header>

      <div className="dm-status">
        <span className="dm-statusLabel">{t('state.root')}</span>
        {state !== null && typeof state.root === 'string'
          ? <span className="dm-root">{state.root}</span>
          : <span>{t('state.notAvailable')}</span>}
        {snapshot.refreshing ? <span role="status">{t('state.refreshing')}</span> : null}
      </div>

      {snapshot.status === 'loading' && state === null
        ? <Alert tone="info" role="status">{t('state.loading')}</Alert>
        : null}

      {snapshot.error !== null && state === null
        ? (
          <AlertWithActions
            tone="error"
            actions={(
              <button type="button" className="dm-secondary" onClick={refresh}>
                {t('common.retry')}
              </button>
            )}
          >
            {errorText(t, snapshot.error)}
          </AlertWithActions>
        )
        : null}

      {snapshot.error !== null && state !== null
        ? (
          <AlertWithActions
            tone="error"
            actions={(
              <button type="button" className="dm-secondary" onClick={refresh}>
                {t('common.retry')}
              </button>
            )}
          >
            {t('state.refreshFailed', { reason: errorText(t, snapshot.error) })}
          </AlertWithActions>
        )
        : null}

      {state !== null && state.available !== true
        ? <Alert tone="warn">{t('state.unavailable')} {t('state.unavailableHint')}</Alert>
        : null}

      <div className="dm-layout">
        <div className="dm-tabs" role="tablist" aria-label={t('tablist.label')} aria-orientation="vertical">
          {TABS.map((tab, index) => {
            const selected = tab === active;
            return (
              <button
                key={tab}
                ref={(node) => { tabRefs.current[tab] = node; }}
                type="button"
                role="tab"
                id={tabId(tab)}
                aria-selected={selected}
                aria-controls={panelId(tab)}
                aria-label={tab === 'pending'
                  ? t('tab.pendingCount', { n: formatNumber(pendingCount) })
                  : undefined}
                tabIndex={selected ? 0 : -1}
                className="dm-tab"
                onClick={() => { setActive(tab); }}
                onKeyDown={(event) => { onTabKeyDown(event, index); }}
              >
                <span className="dm-tabLabel">{t('tab.' + tab)}</span>
                {tab === 'pending'
                  ? <span className="dm-badge" aria-hidden="true">{formatNumber(pendingCount)}</span>
                  : null}
              </button>
            );
          })}
        </div>

        <div
          className="dm-panel"
          role="tabpanel"
          id={panelId(active)}
          aria-labelledby={tabId(active)}
          tabIndex={0}
        >
          {active === 'profile'
            ? (
              <>
                <StoreEditor
                  t={t}
                  api={api}
                  target="user"
                  store={state?.stores?.user ?? null}
                  limitFallback={userLimit}
                />
                <ProfileSettingsCard t={t} form={form} formSnapshot={formSnapshot} api={api} />
                <ActivationCard t={t} state={state} />
              </>
            )
            : null}

          {active === 'memory'
            ? (
              <>
                <StoreEditor
                  t={t}
                  api={api}
                  target="memory"
                  store={state?.stores?.memory ?? null}
                  limitFallback={memoryLimit}
                />
                <AgentPolicyCard t={t} form={form} formSnapshot={formSnapshot} api={api} />
              </>
            )
            : null}

          {active === 'pending'
            ? <PendingPanel t={t} api={api} state={state} />
            : null}

          {active === 'review'
            ? <ReviewPanel t={t} api={api} form={form} formSnapshot={formSnapshot} state={state} />
            : null}
        </div>
      </div>
    </div>
  );
}
