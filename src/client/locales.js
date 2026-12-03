/**
 * Locale dictionaries bundled from the package's JSON files.
 *
 * The same files are what Plugin Manager reads for package metadata; keeping
 * one source means the two locales cannot drift from the shipped display copy.
 * The `meta` block is package metadata, not a translate key.
 */
import enSource from '../../locale/en.json';
import zhSource from '../../locale/zh.json';

/** @param {Record<string, unknown>} source */
function dictionary({ meta: _meta, ...entries }) {
  return Object.freeze(entries);
}

/** Namespace dictionaries registered with the Client locale service. */
export const dictionaries = Object.freeze({
  en: dictionary(enSource),
  zh: dictionary(zhSource),
});
