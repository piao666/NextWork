/**
 * 和 Python 原型逐字一致要用的小工具。
 *
 * 为什么要有这一层：对话缓存的键是请求体（含提示词全文）的哈希，提示词里拼进了 Python 的报错原文、列表的 repr、
 * 按码点截断的正文；TS 版要按同样的规则生成，才能和原型发出的请求逐字一致。
 * - 字符串长度、截断、比较一律按 Unicode 码点（Python 的 str），不按 JS 的 UTF-16 码元。
 * - 空白字符按 Python 的 str.isspace / re 的 \s（比 JS 的 \s 多 \x1c-\x1f、\x85，少 U+FEFF）。
 * - json.dumps(ensure_ascii=False, sort_keys=True) 的序列化格式（分隔符 ", " 和 ": "）。
 * - json.loads 的报错文本（"Expecting ',' delimiter: line 1 column 34 (char 33)" 这类，位置按码点算），照 CPython 3.11 的 _json.c。
 * - int()、obj[key]、obj.get()、for x in obj 出错时的报错文本（chat_json 重试时会拼进提示词）。
 */

// ---------------------------------------------------------------- 空白、码点
/** Python str.isspace() 为真的字符，写成正则字符类的内容。 */
export const PY_WS = "\\t\\n\\v\\f\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const STRIP_RE = new RegExp(`^[${PY_WS}]+|[${PY_WS}]+$`, "gu");

/** Python 的 s.strip()（不带参数）。 */
export function pyStrip(s: string): string {
  return s.replace(STRIP_RE, "");
}

/** Python 的 s[:n]（按码点）。 */
export function cpSlice(s: string, n: number): string {
  if (s.length <= n) return s; // UTF-16 长度不超过 n，码点数一定不超过 n
  let count = 0;
  let i = 0;
  while (i < s.length && count < n) {
    const c = s.charCodeAt(i);
    i += c >= 0xd800 && c <= 0xdbff && i + 1 < s.length && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00 ? 2 : 1;
    count++;
  }
  return s.slice(0, i);
}

/** Python 字符串比较（按码点）。返回负数、0、正数。 */
export function cpCompare(a: string, b: string): number {
  if (a === b) return 0;
  const ia = a[Symbol.iterator]();
  const ib = b[Symbol.iterator]();
  for (;;) {
    const x = ia.next();
    const y = ib.next();
    if (x.done) return y.done ? 0 : -1;
    if (y.done) return 1;
    const cx = x.value.codePointAt(0)!;
    const cy = y.value.codePointAt(0)!;
    if (cx !== cy) return cx - cy;
  }
}

/** Python 的 Path(name).suffix（3.11）：最后一个点及之后；点在开头或结尾时为空。 */
export function pySuffix(name: string): string {
  const i = name.lastIndexOf(".");
  return i > 0 && i < name.length - 1 ? name.slice(i) : "";
}

/** Python 的 Path(name).stem。 */
export function pyStem(name: string): string {
  const suf = pySuffix(name);
  return suf ? name.slice(0, name.length - suf.length) : name;
}

// ---------------------------------------------------------------- repr / str
const NON_PRINTABLE = /^[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Zs}]$/u;

function hex(n: number, w: number): string {
  return n.toString(16).padStart(w, "0");
}

/** Python repr(str)。 */
export function pyStrRepr(s: string): string {
  const q = s.includes("'") && !s.includes('"') ? '"' : "'";
  let out = q;
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (ch === q || ch === "\\") out += "\\" + ch;
    else if (ch === "\t") out += "\\t";
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (c < 0x20 || c === 0x7f) out += "\\x" + hex(c, 2);
    else if (ch !== " " && NON_PRINTABLE.test(ch)) {
      out += c < 0x100 ? "\\x" + hex(c, 2) : c < 0x10000 ? "\\u" + hex(c, 4) : "\\U" + hex(c, 8);
    } else out += ch;
  }
  return out + q;
}

/** Python repr(float)（非整数值）。整数值的数字按 int 处理：JSON 里的 3.0 解析后分不出是 float，这是已知的细小差别。 */
function pyFloatRepr(x: number): string {
  if (Number.isNaN(x)) return "nan";
  if (!Number.isFinite(x)) return x > 0 ? "inf" : "-inf";
  const [mant, expStr] = x.toExponential().split("e");
  const exp = Number(expStr);
  const neg = mant.startsWith("-");
  const digits = mant.replace("-", "").replace(".", "");
  let body: string;
  if (exp < -4 || exp >= 16) {
    const m = digits.length > 1 ? digits[0] + "." + digits.slice(1) : digits;
    body = m + "e" + (exp < 0 ? "-" : "+") + String(Math.abs(exp)).padStart(2, "0");
  } else if (exp < 0) {
    body = "0." + "0".repeat(-exp - 1) + digits;
  } else if (digits.length <= exp + 1) {
    body = digits + "0".repeat(exp + 1 - digits.length) + ".0";
  } else {
    body = digits.slice(0, exp + 1) + "." + digits.slice(exp + 1);
  }
  return (neg ? "-" : "") + body;
}

/** Python repr()，覆盖 JSON 解析出来的几种值。 */
export function pyRepr(v: unknown): string {
  if (v === null || v === undefined) return "None";
  if (typeof v === "boolean") return v ? "True" : "False";
  if (typeof v === "number") return Number.isInteger(v) ? String(v) : pyFloatRepr(v);
  if (typeof v === "string") return pyStrRepr(v);
  if (Array.isArray(v)) return "[" + v.map(pyRepr).join(", ") + "]";
  if (typeof v === "object") {
    return "{" + Object.entries(v as Record<string, unknown>).map(([k, x]) => pyStrRepr(k) + ": " + pyRepr(x)).join(", ") + "}";
  }
  return String(v);
}

/** Python f"{x}" / str(x)。 */
export function pyStr(v: unknown): string {
  return typeof v === "string" ? v : pyRepr(v);
}

/** Python 的真值（用于 `a or b`）。 */
export function pyTruthy(v: unknown): boolean {
  if (v === null || v === undefined || v === false || v === 0 || v === "") return false;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === "object") return Object.keys(v as object).length > 0;
  return true; // 非零数字（含 NaN）、非空字符串
}

export function pyTypeName(v: unknown): string {
  if (v === null || v === undefined) return "NoneType";
  if (typeof v === "boolean") return "bool";
  if (typeof v === "number") return Number.isInteger(v) ? "int" : "float";
  if (typeof v === "string") return "str";
  if (Array.isArray(v)) return "list";
  return "dict";
}

// ---------------------------------------------------------------- 异常
/** 模拟 Python 异常：message 就是 str(e)。 */
export class PyError extends Error {
  readonly pyType: string;
  constructor(pyType: string, message: string) {
    super(message);
    this.pyType = pyType;
    this.name = pyType;
  }
}

export const valueError = (m: string): PyError => new PyError("ValueError", m);
export const typeError = (m: string): PyError => new PyError("TypeError", m);

function isDict(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Python 的 obj[key]（key 是字符串）。 */
export function getItem(obj: unknown, key: string): unknown {
  if (isDict(obj)) {
    if (Object.prototype.hasOwnProperty.call(obj, key)) return obj[key];
    throw new PyError("KeyError", pyRepr(key));
  }
  if (Array.isArray(obj)) throw typeError("list indices must be integers or slices, not str");
  if (typeof obj === "string") throw typeError("string indices must be integers, not 'str'");
  throw typeError(`'${pyTypeName(obj)}' object is not subscriptable`);
}

/** Python 的 obj.get(key, default)。 */
export function getOr(obj: unknown, key: string, dflt: unknown): unknown {
  if (isDict(obj)) return Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : dflt;
  throw new PyError("AttributeError", `'${pyTypeName(obj)}' object has no attribute 'get'`);
}

/** Python 的 for x in obj。 */
export function pyIter(v: unknown): unknown[] {
  if (Array.isArray(v)) return v;
  if (typeof v === "string") return Array.from(v);
  if (isDict(v)) return Object.keys(v);
  throw typeError(`'${pyTypeName(v)}' object is not iterable`);
}

const INT_RE = new RegExp(`^[${PY_WS}]*[+-]?[0-9]+(?:_[0-9]+)*[${PY_WS}]*$`, "u");

/** Python 的 int(x)。 */
export function pyInt(v: unknown): number {
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "number") {
    if (Number.isNaN(v)) throw valueError("cannot convert float NaN to integer");
    if (!Number.isFinite(v)) throw new PyError("OverflowError", "cannot convert float infinity to integer");
    return Math.trunc(v);
  }
  if (typeof v === "string") {
    if (!INT_RE.test(v)) throw valueError(`invalid literal for int() with base 10: ${pyStrRepr(v)}`);
    return Number(pyStrip(v).replace(/_/g, ""));
  }
  throw typeError(`int() argument must be a string, a bytes-like object or a real number, not '${pyTypeName(v)}'`);
}

/** Python 的 str(e)。 */
export function pyErrStr(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}

// ---------------------------------------------------------------- json.dumps
/** Python json.dumps(v, ensure_ascii=False, sort_keys=sortKeys)，默认分隔符。字符串的转义和 JSON.stringify 相同（都只转义 " \ 和 0x00–0x1f）。 */
export function pyJsonDumps(v: unknown, sortKeys = true): string {
  if (v === null || v === undefined) return "null";
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "number") {
    if (Number.isNaN(v)) return "NaN";
    if (!Number.isFinite(v)) return v > 0 ? "Infinity" : "-Infinity";
    return Number.isInteger(v) ? String(v) : pyFloatRepr(v);
  }
  if (typeof v === "string") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map((x) => pyJsonDumps(x, sortKeys)).join(", ") + "]";
  const keys = Object.keys(v as object);
  if (sortKeys) keys.sort(cpCompare);
  return "{" + keys.map((k) => JSON.stringify(k) + ": " + pyJsonDumps((v as Record<string, unknown>)[k], sortKeys)).join(", ") + "}";
}

// ---------------------------------------------------------------- json.loads（照 CPython 3.11 _json.c）
class StopIter {
  readonly value: number;
  constructor(value: number) {
    this.value = value;
  }
}

function decodeError(msg: string, doc: string[], pos: number): PyError {
  let lineno = 1;
  let last = -1;
  for (let i = 0; i < pos && i < doc.length; i++) {
    if (doc[i] === "\n") {
      lineno++;
      last = i;
    }
  }
  return new PyError("JSONDecodeError", `${msg}: line ${lineno} column ${pos - last} (char ${pos})`);
}

const HEXV: Record<string, number> = {};
for (const [i, c] of Array.from("0123456789abcdef").entries()) {
  HEXV[c] = i;
  HEXV[c.toUpperCase()] = i;
}

/** Python json.loads(s)。报错的类型和文本与 Python 一致（JSONDecodeError，位置按码点）。 */
export function pyJsonLoads(text: string): unknown {
  const s = Array.from(text);
  const n = s.length;
  const isWs = (c: string | undefined) => c === " " || c === "\t" || c === "\n" || c === "\r";

  function setKey(o: Record<string, unknown>, k: string, v: unknown) {
    if (k === "__proto__") Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true });
    else o[k] = v;
  }

  function scanString(end: number): [string, number] {
    const begin = end - 1;
    let out = "";
    for (;;) {
      let next = end;
      let c = "";
      for (; next < n; next++) {
        c = s[next];
        if (c === '"' || c === "\\") break;
        if (c.codePointAt(0)! <= 0x1f) throw decodeError("Invalid control character at", s, next);
      }
      if (next >= n) c = "";
      if (c !== '"' && c !== "\\") throw decodeError("Unterminated string starting at", s, begin);
      if (next !== end) out += s.slice(end, next).join("");
      next++;
      if (c === '"') return [out, next];
      if (next === n) throw decodeError("Unterminated string starting at", s, begin);
      c = s[next];
      if (c !== "u") {
        end = next + 1;
        const map: Record<string, string> = { '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };
        if (!(c in map)) throw decodeError("Invalid \\escape", s, end - 2);
        out += map[c];
      } else {
        let code = 0;
        next++;
        end = next + 4;
        if (end >= n) throw decodeError("Invalid \\uXXXX escape", s, next - 1);
        for (; next < end; next++) {
          const d = HEXV[s[next]];
          if (d === undefined) throw decodeError("Invalid \\uXXXX escape", s, end - 5);
          code = (code << 4) | d;
        }
        if (code >= 0xd800 && code <= 0xdbff && end + 6 < n && s[next++] === "\\" && s[next++] === "u") {
          let c2 = 0;
          end += 6;
          for (; next < end; next++) {
            const d = HEXV[s[next]];
            if (d === undefined) throw decodeError("Invalid \\uXXXX escape", s, end - 5);
            c2 = (c2 << 4) | d;
          }
          if (c2 >= 0xdc00 && c2 <= 0xdfff) code = 0x10000 + ((code - 0xd800) << 10) + (c2 - 0xdc00);
          else end -= 6;
        }
        out += String.fromCodePoint(code);
      }
    }
  }

  function matchNumber(start: number): [number, number] {
    let idx = start;
    const end = n - 1;
    const isDigit = (c: string | undefined) => c !== undefined && c >= "0" && c <= "9";
    if (s[idx] === "-") {
      idx++;
      if (idx > end) throw new StopIter(start);
    }
    if (s[idx] >= "1" && s[idx] <= "9") {
      idx++;
      while (idx <= end && isDigit(s[idx])) idx++;
    } else if (s[idx] === "0") idx++;
    else throw new StopIter(start);
    if (idx < end && s[idx] === "." && isDigit(s[idx + 1])) {
      idx += 2;
      while (idx <= end && isDigit(s[idx])) idx++;
    }
    if (idx < end && (s[idx] === "e" || s[idx] === "E")) {
      const eStart = idx;
      idx++;
      if (idx < end && (s[idx] === "-" || s[idx] === "+")) idx++;
      while (idx <= end && isDigit(s[idx])) idx++;
      if (!isDigit(s[idx - 1])) idx = eStart;
    }
    return [Number(s.slice(start, idx).join("")), idx];
  }

  function startsWith(idx: number, word: string): boolean {
    for (let i = 0; i < word.length; i++) if (s[idx + i] !== word[i]) return false;
    return true;
  }

  function parseObject(idx: number): [Record<string, unknown>, number] {
    const obj: Record<string, unknown> = {};
    const end = n - 1;
    while (idx <= end && isWs(s[idx])) idx++;
    if (idx > end || s[idx] !== "}") {
      for (;;) {
        if (idx > end || s[idx] !== '"') throw decodeError("Expecting property name enclosed in double quotes", s, idx);
        const [key, afterKey] = scanString(idx + 1);
        idx = afterKey;
        while (idx <= end && isWs(s[idx])) idx++;
        if (idx > end || s[idx] !== ":") throw decodeError("Expecting ':' delimiter", s, idx);
        idx++;
        while (idx <= end && isWs(s[idx])) idx++;
        const [val, afterVal] = scanOnce(idx);
        setKey(obj, key, val);
        idx = afterVal;
        while (idx <= end && isWs(s[idx])) idx++;
        if (idx <= end && s[idx] === "}") break;
        if (idx > end || s[idx] !== ",") throw decodeError("Expecting ',' delimiter", s, idx);
        idx++;
        while (idx <= end && isWs(s[idx])) idx++;
      }
    }
    return [obj, idx + 1];
  }

  function parseArray(idx: number): [unknown[], number] {
    const arr: unknown[] = [];
    const end = n - 1;
    while (idx <= end && isWs(s[idx])) idx++;
    if (idx > end || s[idx] !== "]") {
      for (;;) {
        const [val, afterVal] = scanOnce(idx);
        arr.push(val);
        idx = afterVal;
        while (idx <= end && isWs(s[idx])) idx++;
        if (idx <= end && s[idx] === "]") break;
        if (idx > end || s[idx] !== ",") throw decodeError("Expecting ',' delimiter", s, idx);
        idx++;
        while (idx <= end && isWs(s[idx])) idx++;
      }
    }
    return [arr, idx + 1];
  }

  function scanOnce(idx: number): [unknown, number] {
    if (idx >= n) throw new StopIter(idx);
    const c = s[idx];
    if (c === '"') return scanString(idx + 1);
    if (c === "{") return parseObject(idx + 1);
    if (c === "[") return parseArray(idx + 1);
    if (c === "n" && startsWith(idx, "null")) return [null, idx + 4];
    if (c === "t" && startsWith(idx, "true")) return [true, idx + 4];
    if (c === "f" && startsWith(idx, "false")) return [false, idx + 5];
    if (c === "N" && startsWith(idx, "NaN")) return [NaN, idx + 3];
    if (c === "I" && startsWith(idx, "Infinity")) return [Infinity, idx + 8];
    if (c === "-" && startsWith(idx, "-Infinity")) return [-Infinity, idx + 9];
    return matchNumber(idx);
  }

  let idx = 0;
  while (idx < n && isWs(s[idx])) idx++;
  let obj: unknown;
  let end: number;
  try {
    [obj, end] = scanOnce(idx);
  } catch (e) {
    if (e instanceof StopIter) throw decodeError("Expecting value", s, e.value);
    throw e;
  }
  while (end < n && isWs(s[end])) end++;
  if (end !== n) throw decodeError("Extra data", s, end);
  return obj;
}
