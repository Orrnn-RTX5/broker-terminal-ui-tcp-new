/* Copyright (c) 2026 Orrnn */

export type OrrnnSyntaxTokenKind =
  | 'comment'
  | 'keyword'
  | 'string'
  | 'number'
  | 'namespace'
  | 'function'
  | 'param'
  | 'operator'
  | 'plain';

export interface OrrnnSyntaxToken {
  kind: OrrnnSyntaxTokenKind;
  text: string;
}

const ORRNN_KEYWORDS = new Set([
  'indicator',
  'algo',
  'strategy',
  'let',
  'var',
  'const',
  'if',
  'else',
  'for',
  'while',
  'return',
  'fn',
  'function',
  'and',
  'or',
  'not',
  'in',
  'break',
  'continue',
  'switch',
  'case',
  'default',
  'export',
  'import',
  'from',
  'as',
]);

const ORRNN_LITERALS = new Set(['true', 'false', 'na', 'null']);

const ORRNN_NAMESPACES = new Set([
  'input',
  'ta',
  'strategy',
  'trade',
  'position',
  'account',
  'order',
  'draw',
  'color',
  'math',
  'str',
  'array',
  'bar',
  'chart',
  'time',
  'alert',
  'log',
  'syminfo',
  'timeframe',
  'risk',
  'session',
  'runtime',
]);

const DECL_KEYWORDS = new Set(['let', 'var', 'const']);

function isIdentStart(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;
}

function isIdentPart(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return isIdentStart(ch) || (c >= 48 && c <= 57);
}

function isDigit(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return c >= 48 && c <= 57;
}

function isWhitespace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\r';
}

function peekNextNonWs(line: string, start: number): { ch: string; idx: number } {
  let i = start;
  while (i < line.length && isWhitespace(line[i])) {
    i += 1;
  }
  return { ch: i < line.length ? line[i] : '', idx: i };
}

function isSingleAssignAt(line: string, idx: number): boolean {
  if (idx >= line.length || line[idx] !== '=') return false;
  const next = idx + 1 < line.length ? line[idx + 1] : '';
  return next !== '=' && next !== '>';
}

/**
 * Single-pass lightweight tokenizer for OrrnnScript source lines.
 * Preserves exact input characters so overlay <pre> stays pixel-locked to <textarea>.
 */
export function tokenizeOrrnnLines(source: string): OrrnnSyntaxToken[][] {
  const rawLines = source.split('\n');
  const result: OrrnnSyntaxToken[][] = [];
  let inBlockComment = false;

  for (let lineIdx = 0; lineIdx < rawLines.length; lineIdx += 1) {
    const line = rawLines[lineIdx];
    const tokens: OrrnnSyntaxToken[] = [];
    let i = 0;
    let prevSignificantWord = '';
    let prevNonWsChar = '';
    let parenDepth = 0;

    const push = (kind: OrrnnSyntaxTokenKind, text: string) => {
      if (!text) return;
      const last = tokens[tokens.length - 1];
      if (last && last.kind === kind) {
        last.text += text;
      } else {
        tokens.push({ kind, text });
      }
    };

    while (i < line.length) {
      if (inBlockComment) {
        const endIdx = line.indexOf('*/', i);
        if (endIdx === -1) {
          push('comment', line.slice(i));
          i = line.length;
        } else {
          push('comment', line.slice(i, endIdx + 2));
          i = endIdx + 2;
          inBlockComment = false;
        }
        continue;
      }

      const ch = line[i];

      // Whitespace
      if (isWhitespace(ch)) {
        const start = i;
        while (i < line.length && isWhitespace(line[i])) i += 1;
        push('plain', line.slice(start, i));
        continue;
      }

      // Line comment (//... including //@orrnn=1)
      if (ch === '/' && line[i + 1] === '/') {
        push('comment', line.slice(i));
        i = line.length;
        continue;
      }

      // Block comment start (/* ... */)
      if (ch === '/' && line[i + 1] === '*') {
        const endIdx = line.indexOf('*/', i + 2);
        if (endIdx === -1) {
          push('comment', line.slice(i));
          i = line.length;
          inBlockComment = true;
        } else {
          push('comment', line.slice(i, endIdx + 2));
          i = endIdx + 2;
        }
        continue;
      }

      // String literal ("..." or '...')
      if (ch === '"' || ch === "'") {
        const quote = ch;
        const start = i;
        i += 1;
        while (i < line.length) {
          if (line[i] === '\\' && i + 1 < line.length) {
            i += 2;
            continue;
          }
          if (line[i] === quote) {
            i += 1;
            break;
          }
          i += 1;
        }
        push('string', line.slice(start, i));
        prevSignificantWord = '';
        prevNonWsChar = quote;
        continue;
      }

      // Number literal
      if (isDigit(ch) || (ch === '.' && i + 1 < line.length && isDigit(line[i + 1]))) {
        const start = i;
        let seenDot = ch === '.';
        i += 1;
        while (i < line.length) {
          const c = line[i];
          if (isDigit(c) || c === '_') {
            i += 1;
          } else if (c === '.' && !seenDot && i + 1 < line.length && isDigit(line[i + 1])) {
            seenDot = true;
            i += 1;
          } else if ((c === 'e' || c === 'E') && i + 1 < line.length) {
            const sign = line[i + 1];
            if (isDigit(sign)) {
              i += 2;
            } else if ((sign === '+' || sign === '-') && i + 2 < line.length && isDigit(line[i + 2])) {
              i += 3;
            } else {
              break;
            }
          } else {
            break;
          }
        }
        push('number', line.slice(start, i));
        prevSignificantWord = '';
        prevNonWsChar = '0';
        continue;
      }

      // Identifier / keyword / namespace / function / named parameter
      if (isIdentStart(ch)) {
        const start = i;
        i += 1;
        while (i < line.length && isIdentPart(line[i])) i += 1;
        const word = line.slice(start, i);
        const after = peekNextNonWs(line, i);

        let kind: OrrnnSyntaxTokenKind = 'plain';
        if (ORRNN_LITERALS.has(word)) {
          kind = 'number';
        } else if (ORRNN_NAMESPACES.has(word) && after.ch === '.') {
          kind = 'namespace';
        } else if (ORRNN_KEYWORDS.has(word) && prevNonWsChar !== '.') {
          kind = 'keyword';
        } else if (after.ch === '(') {
          kind = 'function';
        } else if (
          parenDepth > 0 &&
          prevNonWsChar !== '.' &&
          !DECL_KEYWORDS.has(prevSignificantWord) &&
          isSingleAssignAt(line, after.idx)
        ) {
          kind = 'param';
        } else if (ORRNN_NAMESPACES.has(word) && prevNonWsChar !== '.') {
          kind = 'namespace';
        }

        push(kind, word);
        prevSignificantWord = word;
        prevNonWsChar = word[word.length - 1];
        continue;
      }

      // Operators and punctuation
      if (ch === '(') parenDepth += 1;
      else if (ch === ')' && parenDepth > 0) parenDepth -= 1;

      const two = line.slice(i, i + 2);
      if (
        two === '==' ||
        two === '!=' ||
        two === '<=' ||
        two === '>=' ||
        two === '&&' ||
        two === '||' ||
        two === '=>' ||
        two === '+=' ||
        two === '-=' ||
        two === '*=' ||
        two === '/='
      ) {
        push('operator', two);
        i += 2;
        prevSignificantWord = '';
        prevNonWsChar = two[1];
        continue;
      }

      if ('=+-*/%<>!?:,.;(){}[]'.includes(ch)) {
        push('operator', ch);
        i += 1;
        prevSignificantWord = '';
        prevNonWsChar = ch;
        continue;
      }

      push('plain', ch);
      i += 1;
      prevSignificantWord = '';
      prevNonWsChar = ch;
    }

    result.push(tokens);
  }

  return result;
}

export function syntaxTokenClassName(kind: OrrnnSyntaxTokenKind): string {
  switch (kind) {
    case 'comment':
      return 'orrnn-tok-comment';
    case 'keyword':
      return 'orrnn-tok-keyword';
    case 'string':
      return 'orrnn-tok-string';
    case 'number':
      return 'orrnn-tok-number';
    case 'namespace':
      return 'orrnn-tok-namespace';
    case 'function':
      return 'orrnn-tok-function';
    case 'param':
      return 'orrnn-tok-param';
    case 'operator':
      return 'orrnn-tok-operator';
    default:
      return 'orrnn-tok-plain';
  }
}
