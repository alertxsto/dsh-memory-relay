import { MemoryError } from '../../core/errors.js';
import { redactText } from './redact.js';

const redacted = '[redacted]';
const credentialField = /^(?:.*(?:password|passwd|secret|authorization|cookie)|(?:api|access|refresh|private|client|session)?[_-]?(?:key|token))$/i;
const quotedSecret = /(["']?(?:[\w-]*(?:password|passwd|secret|authorization|cookie)|(?:api|access|refresh|private|client|session)?[_-]?(?:key|token))["']?\s*[:=]\s*)(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`]*`)/gi;
const scrubText = text => redactText(text.replace(quotedSecret, `$1${redacted}`));

function scrub(value) {
  if (typeof value === 'string') return scrubText(value);
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(scrub);
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [scrubText(key),
    typeof item === 'string' && credentialField.test(key) ? redacted : key === 'arguments' && typeof item === 'string' ? scrubArguments(item) : scrub(item)]));
}

function scrubArguments(raw) {
  try {
    const parsed = JSON.parse(raw);
    const clean = scrub(parsed);
    return JSON.stringify(parsed) === JSON.stringify(clean) ? raw : JSON.stringify(clean);
  } catch {
    return scrubText(raw);
  }
}

function scrubMessage(message, omitText) {
  const { content, source, ...fields } = message;
  const cleanSource = { ...source };
  delete cleanSource.replayState;
  if (omitText) {
    delete cleanSource.form;
    delete cleanSource.summary;
    delete cleanSource.sections;
  }
  return {
    ...scrub(fields),
    ...(source && { source: scrub(cleanSource) }),
    content: omitText ? [] : content.map(block => block.type === 'text' || block.type === 'tool-call'
      ? scrub(block) : { type: 'text', text: '[omitted non-text content]' }),
  };
}

function scrubEvent(event) {
  const { data } = event;
  switch (event.type) {
    case 'user/message':
      return { ...event, data: scrubMessage(data, data.source?.form === 'instructions') };
    case 'system/message':
    case 'developer/message':
    case 'assistant/message':
    case 'tool/result': {
      const { message, headerSeq, stream, ...rest } = data;
      return { ...event, data: {
        ...scrub(rest),
        message: scrubMessage(message, event.type === 'system/message' || event.type === 'developer/message'),
        ...(stream && { stream: [] }),
      } };
    }
    case 'assistant/attempt':
      return { ...event, data: scrub({ ...data, stream: [] }) };
    case 'request/header': {
      const { header, ...rest } = data;
      const { tools, ...controls } = header;
      return { ...event, data: scrub({ ...rest, header: controls }) };
    }
    case 'image/offload':
      // The referenced images no longer exist; retain the cut and all later sequence numbers.
      return { ...event, type: 'plugin:memory-review/omitted-image-offload', ignorable: true, data: {} };
    default:
      return { ...event, data: scrub(data) };
  }
}

export async function prepareSeed({ sessionQuery, buildForkSeed, sessionId, boundary, maxBytes, cache = 'safe', signal }) {
  if (!sessionQuery?.observeSession || typeof buildForkSeed !== 'function') {
    throw new MemoryError('SESSION_QUERY_UNAVAILABLE', 'Session history is unavailable.');
  }
  signal?.throwIfAborted();
  using observation = await sessionQuery.observeSession(sessionId, { signal, projectionMode: 'none' });
  signal?.throwIfAborted();
  const events = observation?.events;
  const end = Number.isSafeInteger(boundary) && boundary >= 0 ? events?.[boundary] : undefined;
  if (end?.seq !== boundary || end?.type !== 'turn/end' || end.data.reason?.kind !== 'completed') {
    throw new MemoryError('NO_SEED', 'No completed review boundary was found.');
  }
  const fork = buildForkSeed(events, boundary);
  // warm needs the literal parent prefix for the provider cache; safe redacts.
  const seed = cache === 'warm' ? fork : fork.map(scrubEvent);
  if (seed.length <= boundary) throw new MemoryError('NO_SEED', 'No review seed was found.');
  if (Buffer.byteLength(JSON.stringify(seed)) > maxBytes) {
    throw new MemoryError('SEED_TOO_LARGE', 'The curated review seed exceeds its byte budget.');
  }
  return { seed, inheritedEventCount: boundary + 1 };
}
