/**
 * 极小 JSONC 解析器（带注释的 JSON）。
 *
 * 用途：读取模块接入清单（<Selectable>/<Module>/config/ 下的 .jsonc）与基础接入配置。
 *
 * 支持（**仅此四项**，不扩成 JSON5）：
 *   · `//` 行注释、`/* *\/` 块注释
 *   · 对象与数组的尾逗号
 *   · 文件开头的 BOM（U+FEFF）
 *   · 其余语法**严格按 JSON**：不支持单引号、无引号键、十六进制、多行字符串、NaN/Infinity
 *
 * 安全约束（任务卡数据保护要求）：
 *   配置里可能含凭据，因此**错误绝不回显原始值**。
 *   错误对象只给 `{ file, line, column, kind, maskedContext }`，
 *   其中 maskedContext 把**所有标量值内容**替换为 `***`，只保留结构性字符。
 *
 * 导入零 I/O：不读文件、不建目录、无副作用。调用方传字符串。
 */

/** 错误类型枚举。 */
export const JSONC_ERROR_KINDS = Object.freeze({
  BOM_ONLY: 'bom-only',
  UNTERMINATED_COMMENT: 'unterminated-comment',
  UNTERMINATED_STRING: 'unterminated-string',
  INVALID_ESCAPE: 'invalid-escape',
  INVALID_TOKEN: 'invalid-token',
  UNEXPECTED_EOF: 'unexpected-eof',
  TRAILING_CONTENT: 'trailing-content',
  INVALID_NUMBER: 'invalid-number'
});

const WHITESPACE = new Set([' ', '\t', '\n', '\r']);

/** 构造一个不回显原值的错误。 */
export function jsoncError({ file, text, index, kind }) {
  const { line, column } = positionOf(text, index);
  const error = new Error(`JSONC 解析失败（${file ?? '<memory>'}:${line}:${column} ${kind}）`);
  error.name = 'JsoncParseError';
  error.file = file ?? null;
  error.line = line;
  error.column = column;
  error.kind = kind;
  error.maskedContext = maskedContextAt(text, index);
  return error;
}

function positionOf(text, index) {
  let line = 1;
  let column = 1;
  const end = Math.min(index, text.length);
  for (let i = 0; i < end; i += 1) {
    if (text[i] === '\n') { line += 1; column = 1; } else { column += 1; }
  }
  return { line, column };
}

/**
 * 生成**脱敏**的上下文片段：只保留结构字符与空白，其余（含所有标量内容）一律替换为 `***`。
 * 长度上限 80 字符，绝不返回配置中的真实值。
 */
export function maskedContextAt(text, index, radius = 30) {
  const start = Math.max(0, index - radius);
  const end = Math.min(text.length, index + radius);
  const slice = text.slice(start, end);
  const out = [];
  let inString = false;
  let escaped = false;
  let placeholderWritten = false;
  for (const ch of slice) {
    if (inString) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === '"') { inString = false; placeholderWritten = false; out.push('"'); continue; }
      if (!placeholderWritten) { out.push('***'); placeholderWritten = true; }
      continue;
    }
    if (ch === '"') { inString = true; placeholderWritten = false; out.push('"'); continue; }
    if ('{}[]:,'.includes(ch) || WHITESPACE.has(ch)) { out.push(ch); continue; }
    // 数字 / true / false / null 等**标量值**同样不许回显
    if (!placeholderWritten) { out.push('***'); placeholderWritten = true; }
  }
  const text2 = out.join('').replace(/\s+/g, ' ').trim();
  return text2.length > 80 ? `${text2.slice(0, 80)}…` : text2;
}

class Reader {
  constructor(text, file) {
    this.text = text;
    this.file = file;
    this.i = 0;
  }

  fail(kind, at = this.i) {
    throw jsoncError({ file: this.file, text: this.text, index: at, kind });
  }

  peek() { return this.text[this.i]; }

  eof() { return this.i >= this.text.length; }

  skipTrivia() {
    for (;;) {
      const ch = this.text[this.i];
      if (ch === undefined) return;
      if (WHITESPACE.has(ch)) { this.i += 1; continue; }
      if (ch === '/' && this.text[this.i + 1] === '/') {
        const nl = this.text.indexOf('\n', this.i + 2);
        this.i = nl === -1 ? this.text.length : nl + 1;
        continue;
      }
      if (ch === '/' && this.text[this.i + 1] === '*') {
        const close = this.text.indexOf('*/', this.i + 2);
        if (close === -1) this.fail(JSONC_ERROR_KINDS.UNTERMINATED_COMMENT, this.i);
        this.i = close + 2;
        continue;
      }
      return;
    }
  }

  parseValue() {
    this.skipTrivia();
    if (this.eof()) this.fail(JSONC_ERROR_KINDS.UNEXPECTED_EOF);
    const ch = this.text[this.i];
    if (ch === '{') return this.parseObject();
    if (ch === '[') return this.parseArray();
    if (ch === '"') return this.parseString();
    if (ch === '-' || (ch >= '0' && ch <= '9')) return this.parseNumber();
    if (this.text.startsWith('true', this.i)) { this.i += 4; return true; }
    if (this.text.startsWith('false', this.i)) { this.i += 5; return false; }
    if (this.text.startsWith('null', this.i)) { this.i += 4; return null; }
    return this.fail(JSONC_ERROR_KINDS.INVALID_TOKEN);
  }

  parseObject() {
    // 与 JSON.parse 一致：**自有属性**，不触发原型 setter。
    // 直接用 `obj["__proto__"] = v` 会改掉对象原型（原型污染），
    // 且会让继承出来的字段被当成配置读取。这里用 defineProperty 建普通自有属性。
    const obj = {};
    this.i += 1; // {
    for (;;) {
      this.skipTrivia();
      if (this.eof()) this.fail(JSONC_ERROR_KINDS.UNEXPECTED_EOF);
      if (this.text[this.i] === '}') { this.i += 1; return obj; }
      if (this.text[this.i] !== '"') this.fail(JSONC_ERROR_KINDS.INVALID_TOKEN);
      const key = this.parseString();
      this.skipTrivia();
      if (this.text[this.i] !== ':') this.fail(JSONC_ERROR_KINDS.INVALID_TOKEN);
      this.i += 1;
      Object.defineProperty(obj, key, {
        value: this.parseValue(), writable: true, enumerable: true, configurable: true
      });
      this.skipTrivia();
      if (this.text[this.i] === ',') { this.i += 1; continue; }   // 允许尾逗号
      if (this.text[this.i] === '}') { this.i += 1; return obj; }
      this.fail(JSONC_ERROR_KINDS.INVALID_TOKEN);
    }
  }

  parseArray() {
    const arr = [];
    this.i += 1; // [
    for (;;) {
      this.skipTrivia();
      if (this.eof()) this.fail(JSONC_ERROR_KINDS.UNEXPECTED_EOF);
      if (this.text[this.i] === ']') { this.i += 1; return arr; }
      arr.push(this.parseValue());
      this.skipTrivia();
      if (this.text[this.i] === ',') { this.i += 1; continue; }   // 允许尾逗号
      if (this.text[this.i] === ']') { this.i += 1; return arr; }
      this.fail(JSONC_ERROR_KINDS.INVALID_TOKEN);
    }
  }

  parseString() {
    const start = this.i;
    this.i += 1; // opening quote
    for (;;) {
      if (this.eof()) this.fail(JSONC_ERROR_KINDS.UNTERMINATED_STRING, start);
      const ch = this.text[this.i];
      if (ch === '\\') {
        const next = this.text[this.i + 1];
        if (next === undefined) this.fail(JSONC_ERROR_KINDS.UNTERMINATED_STRING, start);
        if (!'"\\/bfnrtu'.includes(next)) this.fail(JSONC_ERROR_KINDS.INVALID_ESCAPE);
        if (next === 'u') {
          const hex = this.text.slice(this.i + 2, this.i + 6);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) this.fail(JSONC_ERROR_KINDS.INVALID_ESCAPE);
          this.i += 6;
          continue;
        }
        this.i += 2;
        continue;
      }
      if (ch === '"') {
        const raw = this.text.slice(start, this.i + 1);
        this.i += 1;
        try { return JSON.parse(raw); } catch { return this.fail(JSONC_ERROR_KINDS.INVALID_TOKEN, start); }
      }
      if (ch === '\n') this.fail(JSONC_ERROR_KINDS.UNTERMINATED_STRING, start);
      this.i += 1;
    }
  }

  parseNumber() {
    const start = this.i;
    if (this.text[this.i] === '-') this.i += 1;
    // 严格 JSON 数字文法：-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?
    // 不接受前导零（01 / -01）、单独的小数点、单独的指数符号。
    if (this.text[this.i] === '0') {
      this.i += 1;
      // 0 后面紧跟数字 ⇒ 前导零，非法（JSON 不允许 01）
      if (!this.eof() && /[0-9]/.test(this.text[this.i])) this.fail(JSONC_ERROR_KINDS.INVALID_NUMBER, start);
    } else if (!this.eof() && /[1-9]/.test(this.text[this.i])) {
      while (!this.eof() && /[0-9]/.test(this.text[this.i])) this.i += 1;
    } else {
      this.fail(JSONC_ERROR_KINDS.INVALID_NUMBER, start);
    }
    if (this.text[this.i] === '.') {
      this.i += 1;
      const before = this.i;
      while (!this.eof() && /[0-9]/.test(this.text[this.i])) this.i += 1;
      if (this.i === before) this.fail(JSONC_ERROR_KINDS.INVALID_NUMBER, start);
    }
    if (this.text[this.i] === 'e' || this.text[this.i] === 'E') {
      this.i += 1;
      if (this.text[this.i] === '+' || this.text[this.i] === '-') this.i += 1;
      const before = this.i;
      while (!this.eof() && /[0-9]/.test(this.text[this.i])) this.i += 1;
      if (this.i === before) this.fail(JSONC_ERROR_KINDS.INVALID_NUMBER, start);
    }
    const raw = this.text.slice(start, this.i);
    if (raw === '' || raw === '-') this.fail(JSONC_ERROR_KINDS.INVALID_NUMBER, start);
    const value = Number(raw);
    if (!Number.isFinite(value)) this.fail(JSONC_ERROR_KINDS.INVALID_NUMBER, start);
    return value;
  }
}

/**
 * 解析 JSONC 文本。
 * @param {string} text 文本内容（调用方负责读盘；本函数无 I/O）
 * @param {{ file?: string }} [options] file 仅用于错误定位，不参与解析
 * @returns {any} 解析结果
 * @throws 解析失败时抛出带 { file, line, column, kind, maskedContext } 的 Error
 */
export function parseJsonc(text, options = {}) {
  if (typeof text !== 'string') {
    throw jsoncError({ file: options.file, text: '', index: 0, kind: JSONC_ERROR_KINDS.INVALID_TOKEN });
  }
  // 文件开头 BOM：只剥一次
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const reader = new Reader(body, options.file ?? null);
  reader.skipTrivia();
  if (reader.eof()) throw jsoncError({ file: options.file, text: body, index: 0, kind: JSONC_ERROR_KINDS.UNEXPECTED_EOF });
  const value = reader.parseValue();
  reader.skipTrivia();
  if (!reader.eof()) reader.fail(JSONC_ERROR_KINDS.TRAILING_CONTENT);
  return value;
}

export default parseJsonc;
