/** A stable public failure. Messages and details must not contain rejected content or paths. */
export class MemoryError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'MemoryError';
    this.code = code;
    this.details = details;
  }
}

export function publicError(error) {
  return error instanceof MemoryError ? error : new MemoryError('memory/io', 'Could not access the requested memory data.');
}
