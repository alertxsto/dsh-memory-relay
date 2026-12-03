/** Decode JSON without accepting duplicate keys, excessive depth, or non-finite numbers. */
export function strictJSON(text) {
  const invalid = () => { throw new SyntaxError('Invalid JSON.'); };
  if (typeof text !== 'string') return invalid();
  let index = 0;
  const whitespace = () => {
    while (index < text.length && (text[index]===' ' || text[index]==='\t' || text[index]==='\n' || text[index]==='\r')) index++;
  };
  function string() {
    const start = index++;
    while (index < text.length) {
      const char = text[index++];
      if (char === '\\') { index++; continue; }
      if (char === '"') {
        try {
          const decoded = JSON.parse(text.slice(start,index));
          if (!decoded.isWellFormed()) return invalid();
          return decoded;
        } catch { return invalid(); }
      }
    }
    return invalid();
  }
  const number = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y;
  function value(depth) {
    if (depth > 32) return invalid();
    whitespace();
    const next = text[index];
    if (next === '"') return string();
    if (next === '{' || next === '[') {
      const object = next === '{', end = object ? '}' : ']';
      const result = object ? Object.create(null) : [];
      index++;
      whitespace();
      if (text[index] === end) { index++; return result; }
      while (index < text.length) {
        if (object) {
          if (text[index] !== '"') return invalid();
          const key = string();
          if (Object.hasOwn(result,key)) return invalid();
          whitespace();
          if (text[index++] !== ':') return invalid();
          result[key] = value(depth+1);
        } else {
          result.push(value(depth+1));
        }
        whitespace();
        if (text[index] === end) { index++; return result; }
        if (text[index++] !== ',') return invalid();
        whitespace();
      }
      return invalid();
    }
    for (const [literal,parsed] of [['true',true],['false',false],['null',null]]) {
      if (text.startsWith(literal,index)) { index += literal.length; return parsed; }
    }
    number.lastIndex = index;
    const match = number.exec(text);
    if (!match) return invalid();
    index = number.lastIndex;
    const result = Number(match[0]);
    return Number.isFinite(result) ? result : invalid();
  }
  const result = value(0);
  whitespace();
  if (index !== text.length) return invalid();
  return result;
}
