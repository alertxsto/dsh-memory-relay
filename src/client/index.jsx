/**
 * Client entry for the Memory settings section and its review toast.
 *
 * The Host injects this package for the Web platform. The slot registrations
 * own their effects, the locale dictionaries are disposed with the plugin, and
 * the shared ConfigForm for the exact `dsh-memory` namespace is bound here so
 * no component has to reach into the Client context.
 */
import { createMemoryApi } from './api.js';
import { dictionaries } from './locales.js';
import { MemorySection } from './MemorySection.jsx';
import { MemoryToast } from './MemoryToast.jsx';
import styles from './styles.css';

/** Locale namespace shared by the section, toast, and Host metadata. */
const NS = 'settings.memory';

/** Required Client services; the package's only cross-plugin dependencies. */
export const inject = ['slots', 'locale', 'configForms'];

/**
 * Register the section and the toast once their slots are declared.
 * @param {object} ctx - Client plugin context.
 */
export function apply(ctx) {
  ctx.effect(() => ctx.locale.register(NS, dictionaries), 'dsh-memory: dictionaries');

  // The stylesheet is a plugin resource, not a component resource: the toast
  // must stay styled while Settings is closed. One effect owns its lifetime.
  ctx.effect(() => {
    if (typeof document === 'undefined') return undefined;
    const element = document.createElement('style');
    element.setAttribute('data-dsh-memory', '');
    element.textContent = styles;
    document.head.appendChild(element);
    return () => { element.remove(); };
  }, 'dsh-memory: styles');

  const t = ctx.locale.bind(NS);
  const form = ctx.configForms.get('dsh-memory');
  const api = createMemoryApi();
  ctx.effect(() => () => { api.dispose(); }, 'dsh-memory: requests');

  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'memory',
    order: 40,
    label: () => t('nav'),
    locale: NS,
    inject: () => ({ t, api, form }),
  }, MemorySection));

  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay',
    id: 'memory.toast',
    order: 30,
    inject: () => ({ t, api }),
  }, MemoryToast));
}
