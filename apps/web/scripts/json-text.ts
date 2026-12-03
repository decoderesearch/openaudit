// JSON text with the positions of its parts, so that an edit can keep the rest of a file as it is.

export type JsonNode = {
  start: number;
  end: number;
  members?: { key: string; keyStart: number; value: JsonNode }[];
  items?: JsonNode[];
};

/** Parses JSON text into nodes with their positions in the text. */
export function jsonNodes(s: string): JsonNode {
  let i = 0;
  const ws = () => {
    while (/\s/.test(s[i] ?? '')) i++;
  };
  const str = () => {
    const start = i++;
    while (s[i] !== '"') i += s[i] === '\\' ? 2 : 1;
    i++;
    return JSON.parse(s.slice(start, i)) as string;
  };
  const value = (): JsonNode => {
    ws();
    const start = i;
    if (s[i] === '{' || s[i] === '[') {
      const object = s[i++] === '{';
      const node: JsonNode = { start, end: 0, ...(object ? { members: [] } : { items: [] }) };
      for (;;) {
        ws();
        if (s[i] === '}' || s[i] === ']') break;
        if (object) {
          const keyStart = i;
          const key = str();
          ws();
          i++;
          node.members!.push({ key, keyStart, value: value() });
        } else node.items!.push(value());
        ws();
        if (s[i] === ',') i++;
      }
      node.end = ++i;
      return node;
    }
    if (s[i] === '"') str();
    else while (i < s.length && !/[\s,\]}]/.test(s[i])) i++;
    return { start, end: i };
  };
  return value();
}
