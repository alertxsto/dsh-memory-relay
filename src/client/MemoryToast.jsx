/**
 * Frame-wide notification toast for the Memory review.
 *
 * The component polls the bounded `GET /last` route every 12 seconds while
 * mounted. It starts from the current sequence (never replaying old notices),
 * keeps a per-store high-water mark in sessionStorage, and shows counts only:
 * entry text, file content, and model summaries never enter the DOM.
 */
import { useEffect, useRef, useState } from 'react';
import { countOf, formatNumber, verboseDetails } from './format.js';

const STORAGE_PREFIX = 'dsh-memory:last:';
const POLL_MS = 12_000;
const DISMISS_MS = 6_000;

/**
 * @param {{t: Function, api: object}} props
 */
export function MemoryToast({ t, api }) {
  const [notice, setNotice] = useState(null);
  const seqRef = useRef(undefined);
  const identityRef = useRef(null);

  useEffect(() => {
    let disposed = false;
    let polling = false;
    let timer;

    const storageKey = (identity) => STORAGE_PREFIX + (identity === null ? 'unavailable' : identity);
    const readHigh = (identity) => {
      try {
        const raw = window.sessionStorage.getItem(storageKey(identity));
        if (raw === null) return null;
        const number = Number(raw);
        return Number.isSafeInteger(number) && number >= 0 ? number : null;
      } catch {
        return null;
      }
    };
    const writeHigh = (identity, seq) => {
      try {
        window.sessionStorage.setItem(storageKey(identity), String(seq));
      } catch {
        // A blocked storage area must not stop the toast.
      }
    };
    const applyEvent = (event, mode) => {
      if (mode === 'off') return;
      const applied = countOf(event?.applied);
      const staged = countOf(event?.staged);
      if (applied === 0 && staged === 0) return;
      setNotice({ mode, applied, staged, event, seq: seqRef.current });
    };
    const tick = async () => {
      if (disposed || polling) return;
      polling = true;
      try {
        if (seqRef.current === undefined) {
          const current = await api.pollLast(null);
          if (disposed) return;
          identityRef.current = current.identity;
          const persisted = readHigh(current.identity);
          seqRef.current = Math.max(current.seq, persisted === null ? 0 : persisted);
          writeHigh(current.identity, seqRef.current);
          return;
        }
        const result = await api.pollLast(seqRef.current);
        if (disposed) return;
        if (result.identity !== identityRef.current) {
          identityRef.current = result.identity;
          const persisted = readHigh(result.identity);
          seqRef.current = Math.max(result.seq, persisted === null ? 0 : persisted);
          writeHigh(result.identity, seqRef.current);
          return;
        }
        if (result.seq > seqRef.current) {
          seqRef.current = result.seq;
          writeHigh(result.identity, result.seq);
          if (result.event !== null && result.event !== undefined) applyEvent(result.event, result.mode);
        } else if (result.seq < seqRef.current) {
          seqRef.current = result.seq;
          writeHigh(result.identity, result.seq);
        }
      } catch {
        // Polling is best-effort; keep the last high-water mark.
      } finally {
        polling = false;
      }
    };

    void tick();
    timer = setInterval(() => { void tick(); }, POLL_MS);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [api]);

  useEffect(() => {
    if (notice === null) return undefined;
    const timer = setTimeout(() => { setNotice(null); }, DISMISS_MS);
    return () => { clearTimeout(timer); };
  }, [notice]);

  if (notice === null) return null;

  const lines = [];
  if (notice.mode === 'verbose') {
    lines.push(t('toast.verbose', {
      applied: formatNumber(notice.applied),
      staged: formatNumber(notice.staged),
    }));
    const details = verboseDetails(t, notice.event);
    if (details.length > 0) lines.push(details.join(' · '));
  } else {
    if (notice.applied > 0) lines.push(t('toast.applied', { n: formatNumber(notice.applied) }));
    if (notice.staged > 0) lines.push(t('toast.staged', { n: formatNumber(notice.staged) }));
  }
  if (lines.length === 0) return null;

  return (
    <div className="dm-toast" role="status" aria-live="polite">
      <div className="dm-toastBody">
        {lines.map((line, index) => <p className="dm-toastLine" key={index}>{line}</p>)}
      </div>
      <button
        type="button"
        className="dm-toastClose"
        aria-label={t('common.close')}
        onClick={() => { setNotice(null); }}
      >
        ×
      </button>
    </div>
  );
}
