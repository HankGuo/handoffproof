const MAX_CONTRACT_BYTES = 262144;
const MAX_DEPTH = 16;
const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function assertSafeKey(key, lineNum) {
  if (UNSAFE_KEYS.has(key)) {
    throw Error(`Unsafe key "${key}"${lineNum ? ` at line ${lineNum}` : ""}`);
  }
}

function stripInlineComment(raw) {
  let quote = null;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (quote === "'") {
      if (c === "'") {
        if (raw[i + 1] === "'") { i++; continue; }
        quote = null;
      }
      continue;
    }
    if (quote === '"') {
      if (c === "\\") { i++; continue; }
      if (c === '"') quote = null;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      continue;
    }
    if (c === "#" && (i === 0 || raw[i - 1] === " " || raw[i - 1] === "\t")) {
      return raw.slice(0, i).trimEnd();
    }
  }
  return raw.trimEnd();
}

function parseDoubleQuoted(str, start = 0) {
  let out = "";
  let i = start + 1;
  while (i < str.length) {
    const c = str[i];
    if (c === "\\") {
      i++;
      if (i >= str.length) throw Error("Unterminated escape in double-quoted string");
      const esc = str[i];
      if (esc === '"') out += '"';
      else if (esc === "\\") out += "\\";
      else if (esc === "/") out += "/";
      else if (esc === "n") out += "\n";
      else if (esc === "r") out += "\r";
      else if (esc === "t") out += "\t";
      else if (esc === "b") out += "\b";
      else if (esc === "f") out += "\f";
      else if (esc === "u") {
        const hex = str.slice(i + 1, i + 5);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw Error("Invalid unicode escape in string");
        out += String.fromCharCode(parseInt(hex, 16));
        i += 4;
      } else {
        throw Error(`Unsupported escape "\\${esc}" in double-quoted string`);
      }
      i++;
      continue;
    }
    if (c === '"') return { value: out, next: i + 1 };
    out += c;
    i++;
  }
  throw Error("Unterminated double-quoted string");
}

function parseSingleQuoted(str, start = 0) {
  let out = "";
  let i = start + 1;
  while (i < str.length) {
    const c = str[i];
    if (c === "'") {
      if (str[i + 1] === "'") {
        out += "'";
        i += 2;
        continue;
      }
      return { value: out, next: i + 1 };
    }
    out += c;
    i++;
  }
  throw Error("Unterminated single-quoted string");
}

function parseScalar(raw, depth = 0) {
  const s = raw.trim();
  if (!s) return null;
  if (s[0] === '"') {
    const { value, next } = parseDoubleQuoted(s, 0);
    if (s.slice(next).trim()) throw Error(`Unexpected trailing characters after quoted string: ${s}`);
    return value;
  }
  if (s[0] === "'") {
    const { value, next } = parseSingleQuoted(s, 0);
    if (s.slice(next).trim()) throw Error(`Unexpected trailing characters after quoted string: ${s}`);
    return value;
  }
  if (s[0] === "[" || s[0] === "{") {
    return parseFlow(s, depth);
  }
  if (s === "null" || s === "~") return null;
  if (s === "true") return true;
  if (s === "false") return false;
  if (/^-?(?:0|[1-9]\d*)$/.test(s)) {
    const n = Number(s);
    return Number.isSafeInteger(n) ? n : s;
  }
  // Keep fixed-point decimals (e.g. 300.00, 0.01) as exact strings to prevent IEEE-754 precision loss
  return s;
}

function parseFlow(str, depth) {
  if (depth > MAX_DEPTH) throw Error("Contract YAML nesting exceeds maximum depth");
  let i = 0;
  const skipWs = () => {
    while (i < str.length && (str[i] === " " || str[i] === "\t")) i++;
  };

  function readValue(stopChars) {
    skipWs();
    if (i >= str.length) throw Error("Unexpected end of flow collection");
    const c = str[i];
    if (c === "[") return readSeq();
    if (c === "{") return readMap();
    if (c === '"') {
      const r = parseDoubleQuoted(str, i);
      i = r.next;
      return r.value;
    }
    if (c === "'") {
      const r = parseSingleQuoted(str, i);
      i = r.next;
      return r.value;
    }
    const start = i;
    while (i < str.length && !stopChars.includes(str[i])) i++;
    const token = str.slice(start, i).trim();
    if (!token) throw Error("Empty token in flow collection");
    return parseScalar(token, depth + 1);
  }

  function readSeq() {
    i++; // '['
    const arr = [];
    skipWs();
    if (str[i] === "]") { i++; return arr; }
    while (i < str.length) {
      arr.push(readValue(",]"));
      skipWs();
      if (str[i] === ",") { i++; skipWs(); if (str[i] === "]") { i++; return arr; } continue; }
      if (str[i] === "]") { i++; return arr; }
      throw Error("Expected ',' or ']' in flow sequence");
    }
    throw Error("Unterminated flow sequence");
  }

  function readMap() {
    i++; // '{'
    const obj = {};
    skipWs();
    if (str[i] === "}") { i++; return obj; }
    while (i < str.length) {
      skipWs();
      let key;
      if (str[i] === '"') {
        const r = parseDoubleQuoted(str, i);
        key = r.value;
        i = r.next;
      } else if (str[i] === "'") {
        const r = parseSingleQuoted(str, i);
        key = r.value;
        i = r.next;
      } else {
        const start = i;
        while (i < str.length && str[i] !== ":" && str[i] !== "}" && str[i] !== ",") i++;
        key = str.slice(start, i).trim();
      }
      if (!key) throw Error("Empty key in flow mapping");
      assertSafeKey(key);
      if (Object.hasOwn(obj, key)) throw Error(`Duplicate key "${key}" in flow mapping`);
      skipWs();
      if (str[i] !== ":") throw Error(`Expected ':' after key "${key}" in flow mapping`);
      i++;
      obj[key] = readValue(",}");
      skipWs();
      if (str[i] === ",") { i++; skipWs(); if (str[i] === "}") { i++; return obj; } continue; }
      if (str[i] === "}") { i++; return obj; }
      throw Error("Expected ',' or '}' in flow mapping");
    }
    throw Error("Unterminated flow mapping");
  }

  const result = readValue("");
  skipWs();
  if (i < str.length) throw Error(`Unexpected trailing characters in flow syntax: ${str.slice(i)}`);
  return result;
}

function findMappingColon(text) {
  let i = 0;
  if (text[0] === '"') {
    const { value, next } = parseDoubleQuoted(text, 0);
    let j = next;
    while (j < text.length && text[j] === " ") j++;
    if (text[j] === ":" && (j + 1 === text.length || text[j + 1] === " " || text[j + 1] === "\t")) {
      return { key: value, rest: text.slice(j + 1).trim() };
    }
    return null;
  }
  if (text[0] === "'") {
    const { value, next } = parseSingleQuoted(text, 0);
    let j = next;
    while (j < text.length && text[j] === " ") j++;
    if (text[j] === ":" && (j + 1 === text.length || text[j + 1] === " " || text[j + 1] === "\t")) {
      return { key: value, rest: text.slice(j + 1).trim() };
    }
    return null;
  }
  while (i < text.length) {
    const c = text[i];
    if (c === ":" && (i + 1 === text.length || text[i + 1] === " " || text[i + 1] === "\t")) {
      const key = text.slice(0, i).trim();
      if (!key) return null;
      return { key, rest: text.slice(i + 1).trim() };
    }
    if (c === "[" || c === "{" || c === '"' || c === "'") return null;
    i++;
  }
  return null;
}

function isSeqLine(text) {
  return text === "-" || (text[0] === "-" && (text[1] === " " || text[1] === "\t"));
}

export function parseYaml(src) {
  if (typeof src !== "string") throw Error("YAML input must be a string");
  if (new TextEncoder().encode(src).byteLength > MAX_CONTRACT_BYTES) {
    throw Error("Contract exceeds 256 KiB");
  }
  const clean = src.replace(/^\uFEFF/, "");
  const rawLines = clean.split(/\r?\n/);
  const lines = [];

  for (let idx = 0; idx < rawLines.length; idx++) {
    const raw = rawLines[idx];
    const lineNum = idx + 1;
    let indent = 0;
    while (indent < raw.length && raw[indent] === " ") indent++;
    if (raw[indent] === "\t") throw Error(`Tab indentation is not allowed in YAML (line ${lineNum})`);
    const trimmed = stripInlineComment(raw.slice(indent));
    if (!trimmed) continue;
    if (indent === 0 && (trimmed === "---" || trimmed === "...")) continue;
    lines.push({ indent, text: trimmed, lineNum });
  }

  if (!lines.length) throw Error("Empty YAML document");

  let pos = 0;

  function parseNode(minIndent, depth) {
    if (depth > MAX_DEPTH) throw Error("Contract YAML nesting exceeds maximum depth");
    if (pos >= lines.length) return null;
    const cur = lines[pos];
    if (cur.indent < minIndent) return null;
    if (isSeqLine(cur.text)) return parseBlockSeq(cur.indent, depth);
    if (findMappingColon(cur.text)) return parseBlockMap(cur.indent, depth);
    pos++;
    return parseScalar(cur.text, depth);
  }

  function parseBlockSeq(seqIndent, depth) {
    const arr = [];
    while (pos < lines.length) {
      const cur = lines[pos];
      if (cur.indent < seqIndent) break;
      if (cur.indent > seqIndent) throw Error(`Unexpected indentation at line ${cur.lineNum}`);
      if (!isSeqLine(cur.text)) break;
      pos++;
      const afterDash = cur.text.slice(1);
      const leadingSpaces = afterDash.match(/^ */)[0].length;
      const itemText = afterDash.trim();
      const itemIndent = seqIndent + 1 + Math.max(leadingSpaces, 1);

      if (!itemText) {
        if (pos < lines.length && lines[pos].indent > seqIndent) {
          arr.push(parseNode(lines[pos].indent, depth + 1));
        } else {
          arr.push(null);
        }
        continue;
      }

      if (isSeqLine(itemText)) {
        // Inline nested sequence: "- - a"
        lines.splice(pos, 0, { indent: itemIndent, text: itemText, lineNum: cur.lineNum });
        arr.push(parseBlockSeq(itemIndent, depth + 1));
        continue;
      }

      const inlinePair = findMappingColon(itemText);
      if (inlinePair) {
        const obj = {};
        assertSafeKey(inlinePair.key, cur.lineNum);
        if (inlinePair.rest) {
          obj[inlinePair.key] = parseScalar(inlinePair.rest, depth + 1);
        } else if (pos < lines.length && lines[pos].indent > itemIndent) {
          obj[inlinePair.key] = parseNode(lines[pos].indent, depth + 1);
        } else if (pos < lines.length && lines[pos].indent === itemIndent && isSeqLine(lines[pos].text)) {
          obj[inlinePair.key] = parseBlockSeq(itemIndent, depth + 1);
        } else {
          obj[inlinePair.key] = null;
        }
        if (pos < lines.length && lines[pos].indent === itemIndent && !isSeqLine(lines[pos].text)) {
          parseMapEntries(obj, itemIndent, depth + 1);
        }
        arr.push(obj);
        continue;
      }

      arr.push(parseScalar(itemText, depth + 1));
    }
    return arr;
  }

  function parseMapEntries(obj, mapIndent, depth) {
    while (pos < lines.length) {
      const cur = lines[pos];
      if (cur.indent < mapIndent) break;
      if (cur.indent > mapIndent) throw Error(`Unexpected indentation at line ${cur.lineNum}`);
      if (isSeqLine(cur.text)) break;
      const pair = findMappingColon(cur.text);
      if (!pair) throw Error(`Expected "key: value" at line ${cur.lineNum}`);
      assertSafeKey(pair.key, cur.lineNum);
      if (Object.hasOwn(obj, pair.key)) throw Error(`Duplicate key "${pair.key}" at line ${cur.lineNum}`);
      pos++;
      if (pair.rest) {
        obj[pair.key] = parseScalar(pair.rest, depth + 1);
      } else if (pos < lines.length && lines[pos].indent > mapIndent) {
        obj[pair.key] = parseNode(lines[pos].indent, depth + 1);
      } else if (pos < lines.length && lines[pos].indent === mapIndent && isSeqLine(lines[pos].text)) {
        obj[pair.key] = parseBlockSeq(mapIndent, depth + 1);
      } else {
        obj[pair.key] = null;
      }
    }
    return obj;
  }

  function parseBlockMap(mapIndent, depth) {
    return parseMapEntries({}, mapIndent, depth);
  }

  const root = parseNode(lines[0].indent, 0);
  if (pos < lines.length) {
    throw Error(`Unexpected content at line ${lines[pos].lineNum}`);
  }
  return root;
}

const NEED_QUOTE_RE = /^$|^\s|\s$|^[-?:,\[\]{}#&*!|>'"%@`]|^(?:true|false|null|~)$|^-?\d+(?:\.\d+)?$|:\s|:$|\s#|[,[\]{}\r\n\t]/;

function formatYamlScalar(v) {
  if (v === null || v === undefined) return "null";
  if (typeof v === "boolean" || typeof v === "number") return String(v);
  const s = String(v);
  return NEED_QUOTE_RE.test(s) ? JSON.stringify(s) : s;
}

function formatYamlKey(k) {
  return NEED_QUOTE_RE.test(k) || k.includes(":") ? JSON.stringify(k) : k;
}

export function formatYaml(value, indent = 0) {
  const pad = " ".repeat(indent);
  if (Array.isArray(value)) {
    if (!value.length) return "[]";
    return value.map(item => {
      if (item !== null && typeof item === "object" && !Array.isArray(item)) {
        const entries = Object.entries(item);
        if (!entries.length) return `${pad}- {}`;
        const [firstKey, firstVal] = entries[0];
        const firstLine = formatEntry(firstKey, firstVal, indent + 2, `${pad}- `);
        const restLines = entries.slice(1).map(([k, v]) => formatEntry(k, v, indent + 2, `${pad}  `));
        return [firstLine, ...restLines].join("\n");
      }
      if (Array.isArray(item)) {
        if (!item.length) return `${pad}- []`;
        return `${pad}-\n${formatYaml(item, indent + 2)}`;
      }
      return `${pad}- ${formatYamlScalar(item)}`;
    }).join("\n");
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value);
    if (!entries.length) return "{}";
    return entries.map(([k, v]) => formatEntry(k, v, indent, pad)).join("\n");
  }
  return `${pad}${formatYamlScalar(value)}`;
}

function formatEntry(key, val, baseIndent, prefix) {
  const k = formatYamlKey(key);
  if (Array.isArray(val)) {
    if (!val.length) return `${prefix}${k}: []`;
    const allPrimitives = val.every(x => x === null || (typeof x !== "object"));
    if (allPrimitives && val.length <= 6) {
      const inline = `[${val.map(formatYamlScalar).join(", ")}]`;
      if (inline.length <= 64) return `${prefix}${k}: ${inline}`;
    }
    return `${prefix}${k}:\n${formatYaml(val, baseIndent + 2)}`;
  }
  if (val !== null && typeof val === "object") {
    if (!Object.keys(val).length) return `${prefix}${k}: {}`;
    return `${prefix}${k}:\n${formatYaml(val, baseIndent + 2)}`;
  }
  return `${prefix}${k}: ${formatYamlScalar(val)}`;
}

function checkUnsafeKeysDeep(obj, depth = 0) {
  if (depth > MAX_DEPTH || obj === null || typeof obj !== "object") return;
  if (Array.isArray(obj)) {
    for (const item of obj) checkUnsafeKeysDeep(item, depth + 1);
    return;
  }
  for (const k of Object.keys(obj)) {
    assertSafeKey(k);
    checkUnsafeKeysDeep(obj[k], depth + 1);
  }
}

export function parseContractText(src) {
  if (typeof src !== "string") throw Error("Contract source must be a string");
  if (new TextEncoder().encode(src).byteLength > MAX_CONTRACT_BYTES) {
    throw Error("Contract exceeds 256 KiB");
  }
  const clean = src.replace(/^\uFEFF/, "").trim();
  if (!clean) throw Error("Empty contract");
  let parsed;
  if (clean[0] === "{") {
    try {
      parsed = JSON.parse(clean);
    } catch (jsonErr) {
      try {
        parsed = parseYaml(clean);
      } catch {
        throw jsonErr;
      }
    }
  } else {
    parsed = parseYaml(clean);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw Error("Contract must be a YAML or JSON object");
  }
  checkUnsafeKeysDeep(parsed);
  return parsed;
}
