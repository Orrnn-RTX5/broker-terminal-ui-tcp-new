/* Copyright (c) 2026 Orrnn */

import {
  encodeCanonicalCbor,
  encodeRx5Package,
  sha256Bytes,
  sha256Hex,
} from './orrnnRx5Codec';
import type {
  CompileOptions,
  CompileResult,
  OrrnnDiagnostic,
  OrrnnScriptMode,
  Rx5InputType,
  Rx5Manifest,
  Rx5ManifestInput,
  Rx5PlotStyle,
  Rx5VisualSchema,
} from './orrnnTypes';

// ── Bytecode Opcodes (OBC1) ─────────────────────────────────────────────────

export const OBC_MAGIC = 'OBC1';

export const enum Op {
  NOP = 0,
  LOAD_CONST = 1,   // reg, constIdx
  LOAD_INPUT = 2,   // reg, inputNameConstIdx
  LOAD_MARKET = 3,  // reg, marketFieldId
  LOAD_VAR = 4,     // reg, varSlot
  STORE_VAR = 5,    // varSlot, reg
  LOAD_STATE = 6,   // reg, stateSlot
  STORE_STATE = 7,  // stateSlot, reg
  SERIES_PUSH = 8,  // seriesSlot, reg
  SERIES_REF = 9,   // reg, seriesSlot, offsetReg
  LOAD_PROP = 10,   // reg, objReg, propConstIdx
  ADD = 11,
  SUB = 12,
  MUL = 13,
  DIV = 14,
  MOD = 15,
  EQ = 16,
  NEQ = 17,
  LT = 18,
  LTE = 19,
  GT = 20,
  GTE = 21,
  AND = 22,
  OR = 23,
  NEG = 24,
  NOT = 25,
  JMP = 26,         // targetPc
  JMP_FALSE = 27,   // condReg, targetPc
  CALL_BUILTIN = 28,// dstReg, builtinConstIdx, taSlot, argStartReg, argCount
  CALL_USER = 29,   // dstReg, fnIdx, argStartReg, argCount
  RET = 30,         // reg
  HALT = 31,
  MOV = 32,         // dstReg, srcReg
}

export const MARKET_FIELDS: Record<string, number> = {
  open: 0,
  high: 1,
  low: 2,
  close: 3,
  volume: 4,
  time: 5,
  bar_index: 6,
  hl2: 7,
  hlc3: 8,
  ohlc4: 9,
  bid: 10,
  ask: 11,
  spread: 12,
  is_bar_closed: 13,
  is_realtime: 14,
};

export const ACCOUNT_FIELDS: Record<string, number> = {
  'account.balance': 15,
  'account.equity': 16,
  'account.free_margin': 17,
  'account.margin': 18,
  'position.size': 19,
  'position.avg_price': 20,
  'position.pnl': 21,
  'position.count': 22,
};

export interface CompiledFunctionMeta {
  name: string;
  entryPc: number;
  paramCount: number;
  paramSlots: number[];
}

export interface CompiledBytecodeProgram {
  magic: string;
  registerCount: number;
  varCount: number;
  stateCount: number;
  stateInitPc: number;
  initPc: number;
  barPc: number;
  tickPc: number;
  seriesNames: string[];
  stateNames: string[];
  functions: CompiledFunctionMeta[];
  code: number[]; // flat instruction stream encoded 5 ints per instruction or variable-length
  instructions: Array<[number, number, number, number, number, number]>;
}

// ── Lexer ───────────────────────────────────────────────────────────────────

type TokenKind =
  | 'ident'
  | 'number'
  | 'string'
  | 'color'
  | 'op'
  | 'punct'
  | 'eof';

interface Token {
  kind: TokenKind;
  value: string;
  line: number;
  col: number;
}

const MAX_AST_DEPTH = 64;

function isIdentStart(ch: number): boolean {
  return (ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122) || ch === 95;
}

function isIdentPart(ch: number): boolean {
  return isIdentStart(ch) || (ch >= 48 && ch <= 57);
}

function isDigit(ch: number): boolean {
  return ch >= 48 && ch <= 57;
}

function isHexDigit(ch: number): boolean {
  return isDigit(ch) || (ch >= 65 && ch <= 70) || (ch >= 97 && ch <= 102);
}

function tokenize(source: string, diagnostics: OrrnnDiagnostic[]): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  let line = 1;
  let col = 1;
  const n = source.length;

  while (i < n) {
    const ch = source.charCodeAt(i);
    if (ch === 32 || ch === 9 || ch === 13) {
      i++;
      col++;
      continue;
    }
    if (ch === 10) {
      i++;
      line++;
      col = 1;
      continue;
    }
    if (ch === 47 && source.charCodeAt(i + 1) === 47) {
      while (i < n && source.charCodeAt(i) !== 10) i++;
      continue;
    }
    if (ch === 47 && source.charCodeAt(i + 1) === 42) {
      const startLine = line;
      const startCol = col;
      i += 2;
      col += 2;
      let closed = false;
      while (i < n) {
        if (source.charCodeAt(i) === 42 && source.charCodeAt(i + 1) === 47) {
          i += 2;
          col += 2;
          closed = true;
          break;
        }
        if (source.charCodeAt(i) === 10) {
          line++;
          col = 1;
        } else {
          col++;
        }
        i++;
      }
      if (!closed) {
        diagnostics.push({
          code: 'ORR1002',
          severity: 'error',
          message: 'Unterminated block comment',
          line: startLine,
          column: startCol,
        });
      }
      continue;
    }

    // String literal
    if (ch === 34 || ch === 39) {
      const quote = ch;
      const startLine = line;
      const startCol = col;
      i++;
      col++;
      let str = '';
      let closed = false;
      while (i < n) {
        const c = source.charCodeAt(i);
        if (c === quote) {
          i++;
          col++;
          closed = true;
          break;
        }
        if (c === 92 && i + 1 < n) {
          const esc = source[i + 1];
          if (esc === 'n') str += '\n';
          else if (esc === 't') str += '\t';
          else str += esc;
          i += 2;
          col += 2;
          continue;
        }
        if (c === 10) break;
        str += source[i];
        i++;
        col++;
      }
      if (!closed) {
        diagnostics.push({
          code: 'ORR1002',
          severity: 'error',
          message: 'Unterminated string literal',
          line: startLine,
          column: startCol,
        });
      }
      tokens.push({ kind: 'string', value: str, line: startLine, col: startCol });
      continue;
    }

    // User-authored color literal in script source (#...)
    if (ch === 35) {
      const startCol = col;
      let end = i + 1;
      while (end < n && isHexDigit(source.charCodeAt(end))) end++;
      const hex = source.slice(i, end);
      tokens.push({ kind: 'color', value: hex, line, col: startCol });
      col += end - i;
      i = end;
      continue;
    }

    // Numbers
    if (isDigit(ch) || (ch === 46 && i + 1 < n && isDigit(source.charCodeAt(i + 1)))) {
      const startCol = col;
      let end = i;
      let seenDot = false;
      while (end < n) {
        const c = source.charCodeAt(end);
        if (isDigit(c)) {
          end++;
        } else if (c === 46 && !seenDot) {
          seenDot = true;
          end++;
        } else {
          break;
        }
      }
      tokens.push({ kind: 'number', value: source.slice(i, end), line, col: startCol });
      col += end - i;
      i = end;
      continue;
    }

    // Identifiers & keywords
    if (isIdentStart(ch)) {
      const startCol = col;
      let end = i + 1;
      while (end < n && isIdentPart(source.charCodeAt(end))) end++;
      tokens.push({ kind: 'ident', value: source.slice(i, end), line, col: startCol });
      col += end - i;
      i = end;
      continue;
    }

    // Two-char operators
    const two = source.slice(i, i + 2);
    if (
      two === '==' || two === '!=' || two === '<=' || two === '>=' ||
      two === '&&' || two === '||' || two === '+=' || two === '-=' ||
      two === '*=' || two === '/='
    ) {
      tokens.push({ kind: 'op', value: two, line, col });
      i += 2;
      col += 2;
      continue;
    }

    const single = source[i];
    if ('+-*/%<>=!?'.includes(single)) {
      tokens.push({ kind: 'op', value: single, line, col });
      i++;
      col++;
      continue;
    }
    if ('(){}[],.:;'.includes(single)) {
      tokens.push({ kind: 'punct', value: single, line, col });
      i++;
      col++;
      continue;
    }

    diagnostics.push({
      code: 'ORR1002',
      severity: 'error',
      message: `Unexpected character '${single}'`,
      line,
      column: col,
    });
    i++;
    col++;
  }

  tokens.push({ kind: 'eof', value: '', line, col });
  return tokens;
}

// ── AST ─────────────────────────────────────────────────────────────────────

type Expr =
  | { kind: 'lit'; value: number | string | boolean | null; line: number; col: number }
  | { kind: 'ident'; name: string; line: number; col: number }
  | { kind: 'member'; obj: Expr; prop: string; line: number; col: number }
  | { kind: 'index'; target: Expr; index: Expr; line: number; col: number }
  | { kind: 'unary'; op: string; expr: Expr; line: number; col: number }
  | { kind: 'binary'; op: string; left: Expr; right: Expr; line: number; col: number }
  | { kind: 'ternary'; cond: Expr; thenExpr: Expr; elseExpr: Expr; line: number; col: number }
  | { kind: 'call'; callee: Expr; args: Array<{ name?: string; value: Expr }>; line: number; col: number }
  | { kind: 'array'; items: Expr[]; line: number; col: number };

type Stmt =
  | { kind: 'let'; name: string; names?: string[]; init: Expr; line: number; col: number }
  | { kind: 'assign'; name: string; op: string; value: Expr; line: number; col: number }
  | { kind: 'expr'; expr: Expr; line: number; col: number }
  | { kind: 'if'; cond: Expr; thenBody: Stmt[]; elseBody?: Stmt[]; line: number; col: number }
  | { kind: 'for'; varName: string; from: Expr; to: Expr; body: Stmt[]; line: number; col: number }
  | { kind: 'while'; cond: Expr; body: Stmt[]; line: number; col: number }
  | { kind: 'return'; expr?: Expr; line: number; col: number }
  | { kind: 'block'; body: Stmt[]; line: number; col: number };

interface FnDecl {
  name: string;
  params: string[];
  body: Stmt[];
  line: number;
  col: number;
}

interface ParsedProgram {
  mode: OrrnnScriptMode;
  title: string;
  overlay: boolean;
  maxBarsBack: number;
  stateStmts: Stmt[];
  initStmts: Stmt[];
  barStmts: Stmt[];
  tickStmts: Stmt[];
  functions: FnDecl[];
}

// ── Recursive-Descent + Pratt Parser ────────────────────────────────────────

const BIN_PRECEDENCE: Record<string, number> = {
  or: 1,
  '||': 1,
  and: 2,
  '&&': 2,
  '==': 3,
  '!=': 3,
  '<': 4,
  '<=': 4,
  '>': 4,
  '>=': 4,
  '+': 5,
  '-': 5,
  '*': 6,
  '/': 6,
  '%': 6,
};

class Parser {
  private pos = 0;

  constructor(
    private readonly tokens: Token[],
    private readonly diagnostics: OrrnnDiagnostic[],
  ) {}

  private peek(offset = 0): Token {
    return this.tokens[Math.min(this.pos + offset, this.tokens.length - 1)];
  }

  private advance(): Token {
    const tok = this.peek();
    if (this.pos < this.tokens.length - 1) this.pos++;
    return tok;
  }

  private match(kind: TokenKind, value?: string): boolean {
    const t = this.peek();
    if (t.kind !== kind) return false;
    if (value !== undefined && t.value !== value) return false;
    this.advance();
    return true;
  }

  private expect(kind: TokenKind, value?: string, msg?: string): Token {
    const t = this.peek();
    if (t.kind === kind && (value === undefined || t.value === value)) {
      return this.advance();
    }
    this.diagnostics.push({
      code: 'ORR1003',
      severity: 'error',
      message: msg ?? `Expected ${value ?? kind}, got '${t.value || t.kind}'`,
      line: t.line,
      column: t.col,
    });
    return t;
  }

  private errorAt(tok: Token, code: string, message: string): void {
    this.diagnostics.push({
      code,
      severity: 'error',
      message,
      line: tok.line,
      column: tok.col,
    });
  }

  parseProgram(): ParsedProgram {
    let mode: OrrnnScriptMode = 'indicator';
    let title = 'Untitled Orrnn Script';
    let overlay = true;
    let maxBarsBack = 500;
    let headerFound = false;

    const stateStmts: Stmt[] = [];
    const initStmts: Stmt[] = [];
    const barStmts: Stmt[] = [];
    const tickStmts: Stmt[] = [];
    const functions: FnDecl[] = [];
    const pendingInputStmts: Array<{ name: string; stmt: Stmt; isSource: boolean }> = [];

    while (this.peek().kind !== 'eof') {
      const t = this.peek();
      if (t.kind === 'punct' && t.value === ';') {
        this.advance();
        continue;
      }

      if (
        t.kind === 'ident' &&
        (t.value === 'indicator' || t.value === 'strategy' || t.value === 'algo') &&
        this.peek(1).value === '('
      ) {
        headerFound = true;
        mode = t.value as OrrnnScriptMode;
        this.advance();
        const args = this.parseCallArgs(0);
        if (args[0] && args[0].value.kind === 'lit' && typeof args[0].value.value === 'string') {
          title = args[0].value.value;
        }
        for (const arg of args) {
          if (arg.name === 'overlay' && arg.value.kind === 'lit' && typeof arg.value.value === 'boolean') {
            overlay = arg.value.value;
          } else if (arg.name === 'max_bars_back' && arg.value.kind === 'lit' && typeof arg.value.value === 'number') {
            maxBarsBack = Math.max(16, Math.min(50_000, Math.floor(arg.value.value)));
          } else if (arg.name === 'title' && arg.value.kind === 'lit' && typeof arg.value.value === 'string') {
            title = arg.value.value;
          }
        }
        this.match('punct', ';');
        continue;
      }

      if (t.kind === 'ident' && t.value === 'state' && this.peek(1).value === '{') {
        this.advance();
        stateStmts.push(...this.parseBlock(0));
        continue;
      }

      if (t.kind === 'ident' && t.value === 'fn') {
        functions.push(this.parseFnDecl(0));
        continue;
      }

      if (
        t.kind === 'ident' &&
        (t.value === 'on_init' || t.value === 'on_bar' || t.value === 'on_tick') &&
        this.peek(1).value === '('
      ) {
        const hook = this.advance().value;
        this.expect('punct', '(');
        while (this.peek().kind !== 'eof' && this.peek().value !== ')') {
          this.advance();
        }
        this.expect('punct', ')');
        const body = this.parseBlock(0);
        if (hook === 'on_init') initStmts.push(...body);
        else if (hook === 'on_bar') barStmts.push(...body);
        else tickStmts.push(...body);
        continue;
      }

      const stmt = this.parseStmt(0);
      if (stmt) {
        if (stmt.kind === 'let' && isInputCall(stmt.init)) {
          const isSource = isInputSourceCall(stmt.init);
          initStmts.push(stmt);
          pendingInputStmts.push({ name: stmt.name, stmt, isSource });
        } else {
          barStmts.push(stmt);
        }
      }
    }

    for (let i = pendingInputStmts.length - 1; i >= 0; i--) {
      const entry = pendingInputStmts[i];
      if (entry.isSource || stmtAssignsVar(barStmts, entry.name) || stmtAssignsVar(tickStmts, entry.name)) {
        barStmts.unshift(entry.stmt);
      }
    }

    if (!headerFound) {
      this.diagnostics.push({
        code: 'ORR1003',
        severity: 'error',
        message: 'Script must declare indicator(...), strategy(...), or algo(...)',
        line: 1,
        column: 1,
      });
    }

    return {
      mode,
      title,
      overlay,
      maxBarsBack,
      stateStmts,
      initStmts,
      barStmts,
      tickStmts,
      functions,
    };
  }

  private parseFnDecl(depth: number): FnDecl {
    const fnTok = this.expect('ident', 'fn');
    const nameTok = this.expect('ident', undefined, 'Expected function name');
    this.expect('punct', '(');
    const params: string[] = [];
    while (this.peek().kind !== 'eof' && this.peek().value !== ')') {
      const p = this.expect('ident', undefined, 'Expected parameter name');
      params.push(p.value);
      if (!this.match('punct', ',')) break;
    }
    this.expect('punct', ')');
    const body = this.parseBlock(depth + 1);
    return {
      name: nameTok.value,
      params,
      body,
      line: fnTok.line,
      col: fnTok.col,
    };
  }

  private parseBlock(depth: number): Stmt[] {
    if (depth > MAX_AST_DEPTH) {
      this.errorAt(this.peek(), 'ORR1003', 'Maximum AST nesting depth exceeded');
      return [];
    }
    this.expect('punct', '{');
    const stmts: Stmt[] = [];
    while (this.peek().kind !== 'eof' && this.peek().value !== '}') {
      if (this.match('punct', ';')) continue;
      const s = this.parseStmt(depth + 1);
      if (s) stmts.push(s);
      else this.advance();
    }
    this.expect('punct', '}');
    return stmts;
  }

  private parseStmt(depth: number): Stmt | null {
    if (depth > MAX_AST_DEPTH) {
      this.errorAt(this.peek(), 'ORR1003', 'Maximum AST nesting depth exceeded');
      return null;
    }
    const t = this.peek();

    if (t.kind === 'punct' && t.value === '{') {
      return { kind: 'block', body: this.parseBlock(depth + 1), line: t.line, col: t.col };
    }

    if (t.kind === 'ident' && t.value === 'let') {
      this.advance();
      if (this.match('punct', '[')) {
        const names: string[] = [];
        while (this.peek().kind !== 'eof' && this.peek().value !== ']') {
          names.push(this.expect('ident').value);
          if (!this.match('punct', ',')) break;
        }
        this.expect('punct', ']');
        this.expect('op', '=');
        const init = this.parseExpr(0, depth + 1);
        this.match('punct', ';');
        return { kind: 'let', name: names[0] ?? '_tuple', names, init, line: t.line, col: t.col };
      }
      const nameTok = this.expect('ident', undefined, 'Expected variable identifier');
      this.expect('op', '=');
      const init = this.parseExpr(0, depth + 1);
      this.match('punct', ';');
      return { kind: 'let', name: nameTok.value, init, line: t.line, col: t.col };
    }

    if (t.kind === 'ident' && t.value === 'if') {
      return this.parseIf(depth + 1);
    }

    if (t.kind === 'ident' && t.value === 'for') {
      this.advance();
      const varTok = this.expect('ident', undefined, 'Expected loop variable');
      this.expect('op', '=');
      const from = this.parseExpr(0, depth + 1);
      this.expect('ident', 'to', 'Expected "to" in for loop');
      const to = this.parseExpr(0, depth + 1);
      const body = this.parseBlock(depth + 1);
      return { kind: 'for', varName: varTok.value, from, to, body, line: t.line, col: t.col };
    }

    if (t.kind === 'ident' && t.value === 'while') {
      this.advance();
      const cond = this.parseExpr(0, depth + 1);
      const body = this.parseBlock(depth + 1);
      return { kind: 'while', cond, body, line: t.line, col: t.col };
    }

    if (t.kind === 'ident' && t.value === 'return') {
      this.advance();
      const hasExpr = this.peek().kind !== 'eof' && this.peek().value !== ';' && this.peek().value !== '}';
      const expr = hasExpr ? this.parseExpr(0, depth + 1) : undefined;
      this.match('punct', ';');
      return { kind: 'return', expr, line: t.line, col: t.col };
    }

    if (
      t.kind === 'ident' &&
      this.peek(1).kind === 'op' &&
      ['=', '+=', '-=', '*=', '/='].includes(this.peek(1).value)
    ) {
      const nameTok = this.advance();
      const opTok = this.advance();
      const val = this.parseExpr(0, depth + 1);
      this.match('punct', ';');
      return { kind: 'assign', name: nameTok.value, op: opTok.value, value: val, line: t.line, col: t.col };
    }

    const expr = this.parseExpr(0, depth + 1);
    this.match('punct', ';');
    return { kind: 'expr', expr, line: t.line, col: t.col };
  }

  private parseIf(depth: number): Stmt {
    const ifTok = this.advance(); // 'if' or 'elif'
    const cond = this.parseExpr(0, depth + 1);
    const thenBody = this.parseBlock(depth + 1);
    let elseBody: Stmt[] | undefined;
    if (this.peek().kind === 'ident' && this.peek().value === 'elif') {
      elseBody = [this.parseIf(depth + 1)];
    } else if (this.peek().kind === 'ident' && this.peek().value === 'else') {
      this.advance();
      elseBody = this.parseBlock(depth + 1);
    }
    return { kind: 'if', cond, thenBody, elseBody, line: ifTok.line, col: ifTok.col };
  }

  private parseExpr(minPrec: number, depth: number): Expr {
    if (depth > MAX_AST_DEPTH) {
      this.errorAt(this.peek(), 'ORR1003', 'Expression nesting depth exceeded');
      return { kind: 'lit', value: 0, line: 1, col: 1 };
    }
    let left = this.parsePrefix(depth + 1);

    while (true) {
      const tok = this.peek();
      if (tok.kind === 'op' && tok.value === '?' && minPrec === 0) {
        this.advance();
        const thenExpr = this.parseExpr(0, depth + 1);
        this.expect('punct', ':');
        const elseExpr = this.parseExpr(0, depth + 1);
        left = { kind: 'ternary', cond: left, thenExpr, elseExpr, line: tok.line, col: tok.col };
        continue;
      }

      const opKey = (tok.kind === 'op' || (tok.kind === 'ident' && (tok.value === 'and' || tok.value === 'or')))
        ? tok.value
        : '';
      const prec = BIN_PRECEDENCE[opKey];
      if (prec === undefined || prec < minPrec) break;

      this.advance();
      const right = this.parseExpr(prec + 1, depth + 1);
      left = { kind: 'binary', op: opKey, left, right, line: tok.line, col: tok.col };
    }

    return left;
  }

  private parsePrefix(depth: number): Expr {
    const tok = this.peek();
    if (
      (tok.kind === 'op' && (tok.value === '-' || tok.value === '!')) ||
      (tok.kind === 'ident' && tok.value === 'not')
    ) {
      this.advance();
      const expr = this.parsePrefix(depth + 1);
      if (tok.value === '-' && expr.kind === 'lit' && typeof expr.value === 'number') {
        return { kind: 'lit', value: -expr.value, line: tok.line, col: tok.col };
      }
      return { kind: 'unary', op: tok.value === 'not' ? '!' : tok.value, expr, line: tok.line, col: tok.col };
    }

    let expr = this.parsePrimary(depth + 1);
    while (true) {
      const next = this.peek();
      if (next.kind === 'punct' && next.value === '.') {
        this.advance();
        const prop = this.expect('ident', undefined, 'Expected property name after "."');
        expr = { kind: 'member', obj: expr, prop: prop.value, line: next.line, col: next.col };
      } else if (next.kind === 'punct' && next.value === '(') {
        const args = this.parseCallArgs(depth + 1);
        expr = { kind: 'call', callee: expr, args, line: next.line, col: next.col };
      } else if (next.kind === 'punct' && next.value === '[') {
        this.advance();
        const idx = this.parseExpr(0, depth + 1);
        this.expect('punct', ']');
        if (idx.kind === 'lit' && typeof idx.value === 'number' && idx.value < 0) {
          this.diagnostics.push({
            code: 'ORR2002',
            severity: 'error',
            message: `Negative lookback [${idx.value}] is forbidden; OrrnnScript is strictly causal`,
            line: next.line,
            column: next.col,
          });
        }
        expr = { kind: 'index', target: expr, index: idx, line: next.line, col: next.col };
      } else {
        break;
      }
    }
    return expr;
  }

  private parseCallArgs(depth: number): Array<{ name?: string; value: Expr }> {
    this.expect('punct', '(');
    const args: Array<{ name?: string; value: Expr }> = [];
    while (this.peek().kind !== 'eof' && this.peek().value !== ')') {
      if (this.peek().kind === 'ident' && this.peek(1).kind === 'op' && this.peek(1).value === '=') {
        const name = this.advance().value;
        this.advance(); // '='
        const value = this.parseExpr(0, depth + 1);
        args.push({ name, value });
      } else {
        args.push({ value: this.parseExpr(0, depth + 1) });
      }
      if (!this.match('punct', ',')) break;
    }
    this.expect('punct', ')');
    return args;
  }

  private parsePrimary(depth: number): Expr {
    const tok = this.peek();
    if (tok.kind === 'number') {
      this.advance();
      return { kind: 'lit', value: Number(tok.value), line: tok.line, col: tok.col };
    }
    if (tok.kind === 'string' || tok.kind === 'color') {
      this.advance();
      return { kind: 'lit', value: tok.value, line: tok.line, col: tok.col };
    }
    if (tok.kind === 'ident') {
      this.advance();
      if (tok.value === 'true') return { kind: 'lit', value: true, line: tok.line, col: tok.col };
      if (tok.value === 'false') return { kind: 'lit', value: false, line: tok.line, col: tok.col };
      if (tok.value === 'na') return { kind: 'lit', value: Number.NaN, line: tok.line, col: tok.col };
      return { kind: 'ident', name: tok.value, line: tok.line, col: tok.col };
    }
    if (tok.kind === 'punct' && tok.value === '(') {
      this.advance();
      const inner = this.parseExpr(0, depth + 1);
      this.expect('punct', ')');
      return inner;
    }
    if (tok.kind === 'punct' && tok.value === '[') {
      this.advance();
      const items: Expr[] = [];
      while (this.peek().kind !== 'eof' && this.peek().value !== ']') {
        items.push(this.parseExpr(0, depth + 1));
        if (!this.match('punct', ',')) break;
      }
      this.expect('punct', ']');
      return { kind: 'array', items, line: tok.line, col: tok.col };
    }
    this.errorAt(tok, 'ORR1003', `Unexpected token '${tok.value || tok.kind}'`);
    this.advance();
    return { kind: 'lit', value: 0, line: tok.line, col: tok.col };
  }
}

// ── Semantic Analysis & Bytecode Emitter ────────────────────────────────────

function flattenCallee(callee: Expr): string | null {
  if (callee.kind === 'ident') return callee.name;
  if (callee.kind === 'member') {
    const prefix = flattenCallee(callee.obj);
    return prefix ? `${prefix}.${callee.prop}` : null;
  }
  return null;
}

function stmtAssignsVar(stmts: readonly Stmt[], name: string): boolean {
  for (const s of stmts) {
    if (s.kind === 'assign' && s.name === name) return true;
    if (s.kind === 'block' || s.kind === 'for' || s.kind === 'while') {
      if (stmtAssignsVar(s.body, name)) return true;
    } else if (s.kind === 'if') {
      if (stmtAssignsVar(s.thenBody, name) || (s.elseBody && stmtAssignsVar(s.elseBody, name))) return true;
    }
  }
  return false;
}

function isSimpleLeafExpr(expr: Expr): boolean {
  if (expr.kind === 'lit' || expr.kind === 'ident') return true;
  if (expr.kind === 'member') {
    const full = flattenCallee(expr);
    return Boolean(full && KNOWN_COLOR_TOKENS[full]);
  }
  return false;
}

function collectIndexedExprNames(expr: Expr, out: Set<string>): void {
  switch (expr.kind) {
    case 'index':
      if (expr.target.kind === 'ident') out.add(expr.target.name);
      else collectIndexedExprNames(expr.target, out);
      collectIndexedExprNames(expr.index, out);
      break;
    case 'member':
      collectIndexedExprNames(expr.obj, out);
      break;
    case 'unary':
      collectIndexedExprNames(expr.expr, out);
      break;
    case 'binary':
      collectIndexedExprNames(expr.left, out);
      collectIndexedExprNames(expr.right, out);
      break;
    case 'ternary':
      collectIndexedExprNames(expr.cond, out);
      collectIndexedExprNames(expr.thenExpr, out);
      collectIndexedExprNames(expr.elseExpr, out);
      break;
    case 'array':
      for (const item of expr.items) collectIndexedExprNames(item, out);
      break;
    case 'call':
      collectIndexedExprNames(expr.callee, out);
      for (const a of expr.args) collectIndexedExprNames(a.value, out);
      break;
  }
}

function collectIndexedStmtNames(stmts: readonly Stmt[], out: Set<string>): void {
  for (const s of stmts) {
    switch (s.kind) {
      case 'let':
        collectIndexedExprNames(s.init, out);
        break;
      case 'assign':
        collectIndexedExprNames(s.value, out);
        break;
      case 'expr':
        collectIndexedExprNames(s.expr, out);
        break;
      case 'return':
        if (s.expr) collectIndexedExprNames(s.expr, out);
        break;
      case 'block':
        collectIndexedStmtNames(s.body, out);
        break;
      case 'if':
        collectIndexedExprNames(s.cond, out);
        collectIndexedStmtNames(s.thenBody, out);
        if (s.elseBody) collectIndexedStmtNames(s.elseBody, out);
        break;
      case 'for':
        collectIndexedExprNames(s.from, out);
        collectIndexedExprNames(s.to, out);
        collectIndexedStmtNames(s.body, out);
        break;
      case 'while':
        collectIndexedExprNames(s.cond, out);
        collectIndexedStmtNames(s.body, out);
        break;
    }
  }
}

function isInputCall(expr: Expr): boolean {
  const name = expr.kind === 'call' ? flattenCallee(expr.callee) : null;
  return Boolean(name && name.startsWith('input.'));
}

function isInputSourceCall(expr: Expr): boolean {
  const name = expr.kind === 'call' ? flattenCallee(expr.callee) : null;
  return name === 'input.source';
}

const KNOWN_COLOR_TOKENS: Record<string, string> = {
  'color.blue': 'token:tv_blue',
  'color.info': 'token:info',
  'color.green': 'token:tv_green',
  'color.profit': 'token:profit',
  'color.red': 'token:tv_red',
  'color.loss': 'token:loss',
  'color.yellow': 'token:tv_yellow',
  'color.orange': 'token:tv_orange',
  'color.warning': 'token:warning',
  'color.gray': 'token:tv_gray',
  'color.grey': 'token:tv_gray',
  'color.primary': 'token:primary',
  'color.white': 'token:tv_white',
  'color.text': 'token:text',
  'color.black': 'token:tv_black',
  'color.bg': 'token:bg',
  'color.border': 'token:border',
  'color.purple': 'token:tv_purple',
  'color.transparent': 'token:transparent',
  'color.teal': 'token:tv_teal',
  'color.aqua': 'token:tv_aqua',
  'color.lime': 'token:tv_lime',
  'color.maroon': 'token:tv_maroon',
  'color.silver': 'token:tv_silver',
  'color.fuchsia': 'token:tv_fuchsia',
  'color.navy': 'token:tv_navy',
  'color.olive': 'token:tv_olive',
};

const KNOWN_BUILTINS = new Set([
  'ta.sma', 'ta.ema', 'ta.rma', 'ta.wma', 'ta.rsi', 'ta.atr', 'ta.tr',
  'ta.macd', 'ta.bb', 'ta.stoch', 'ta.highest', 'ta.lowest',
  'ta.crossover', 'ta.crossunder', 'ta.cross', 'ta.stdev', 'ta.vwap',
  'math.abs', 'math.max', 'math.min', 'math.sqrt', 'math.pow', 'math.log',
  'math.exp', 'math.round', 'math.floor', 'math.ceil', 'math.sin', 'math.cos',
  'math.clamp', 'math.is_na', 'math.nz', 'nz', 'na',
  'color.new', 'color.rgb',
  'plot', 'hline', 'plot_shape', 'alert',
  'draw.line', 'draw.box', 'draw.label', 'draw.table', 'draw.table_cell',
  'log.info', 'log.warn', 'log.error',
  'input.int', 'input.float', 'input.bool', 'input.string', 'input.color',
  'input.source', 'input.timeframe', 'input.symbol', 'input.enum',
]);

class Emitter {
  readonly instructions: Array<[number, number, number, number, number, number]> = [];
  readonly consts: unknown[] = [];
  private readonly constMap = new Map<string, number>();
  private readonly vars = new Map<string, number>();
  private nextVarSlot = 0;
  private readonly states = new Map<string, number>();
  private readonly seriesMap = new Map<string, number>();
  private readonly userFns = new Map<string, number>();
  private readonly inputs: Rx5ManifestInput[] = [];
  private readonly inputSet = new Set<string>();
  private readonly visualSchema: Rx5VisualSchema = {
    plots: [],
    hlines: [],
    drawings: [],
    alerts: [],
  };
  private nextReg = 0;
  private maxReg = 1;
  private nextTaSlot = 0;
  private plotCounter = 0;
  private hlineCounter = 0;
  private alertCounter = 0;
  private readonly indexedSeriesNames = new Set<string>();

  constructor(
    private readonly mode: OrrnnScriptMode,
    private readonly overlay: boolean,
    private readonly diagnostics: OrrnnDiagnostic[],
    private readonly fnNames: Set<string>,
  ) {}

  internConst(val: unknown): number {
    const key = typeof val === 'number' && Number.isNaN(val) ? 'num:NaN' : `${typeof val}:${JSON.stringify(val)}`;
    const existing = this.constMap.get(key);
    if (existing !== undefined) return existing;
    const idx = this.consts.length;
    this.consts.push(val);
    this.constMap.set(key, idx);
    return idx;
  }

  emit(op: number, a = 0, b = 0, c = 0, d = 0, e = 0): number {
    const pc = this.instructions.length;
    this.instructions.push([op, a, b, c, d, e]);
    return pc;
  }

  patchJump(pc: number, argPos: 0 | 1, targetPc: number): void {
    this.instructions[pc][1 + argPos] = targetPc;
  }

  private allocReg(): number {
    const r = this.nextReg++;
    if (this.nextReg > this.maxReg) this.maxReg = this.nextReg;
    return r;
  }

  private allocFreshVarSlot(name: string): number {
    const slot = this.nextVarSlot++;
    this.vars.set(name, slot);
    return slot;
  }

  private getOrAllocVar(name: string): number {
    const slot = this.vars.get(name);
    if (slot !== undefined) return slot;
    return this.allocFreshVarSlot(name);
  }

  private getOrAllocSeries(name: string): number {
    let slot = this.seriesMap.get(name);
    if (slot === undefined) {
      slot = this.seriesMap.size;
      this.seriesMap.set(name, slot);
    }
    return slot;
  }

  private registerInput(
    id: string,
    callName: string,
    args: Array<{ name?: string; value: Expr }>,
  ): number | boolean | string {
    const typeMap: Record<string, Rx5InputType> = {
      'input.int': 'int',
      'input.float': 'float',
      'input.bool': 'bool',
      'input.string': 'string',
      'input.color': 'color',
      'input.source': 'source',
      'input.timeframe': 'timeframe',
      'input.symbol': 'symbol',
      'input.enum': 'enum',
    };
    const inputType = typeMap[callName] ?? 'float';
    const defArg = args.find((a) => !a.name || a.name === 'defval')?.value;
    let defval: number | boolean | string = inputType === 'bool' ? false : inputType === 'int' || inputType === 'float' ? 0 : '';
    if (defArg?.kind === 'lit' && defArg.value !== null && !Number.isNaN(defArg.value)) {
      defval = defArg.value as number | boolean | string;
    } else if (defArg?.kind === 'ident') {
      defval = defArg.name;
    } else if (defArg) {
      const colorToken = flattenCallee(defArg);
      if (colorToken && KNOWN_COLOR_TOKENS[colorToken]) {
        defval = KNOWN_COLOR_TOKENS[colorToken];
      }
    }

    let title = id;
    let min: number | undefined;
    let max: number | undefined;
    let step: number | undefined;
    let options: string[] | undefined;

    for (const arg of args) {
      if (arg.name === 'title' && arg.value.kind === 'lit' && typeof arg.value.value === 'string') {
        title = arg.value.value;
      } else if (arg.name === 'min' && arg.value.kind === 'lit' && typeof arg.value.value === 'number') {
        min = arg.value.value;
      } else if (arg.name === 'max' && arg.value.kind === 'lit' && typeof arg.value.value === 'number') {
        max = arg.value.value;
      } else if (arg.name === 'step' && arg.value.kind === 'lit' && typeof arg.value.value === 'number') {
        step = arg.value.value;
      } else if (arg.name === 'options' && arg.value.kind === 'array') {
        options = arg.value.items
          .filter((item): item is Extract<Expr, { kind: 'lit' }> => item.kind === 'lit')
          .map((item) => String(item.value));
      }
    }

    if (!this.inputSet.has(id)) {
      this.inputSet.add(id);
      this.inputs.push({
        id,
        title,
        type: inputType,
        defval,
        min,
        max,
        step,
        options,
        optimizable: inputType === 'int' || inputType === 'float',
      });
    }
    return defval;
  }

  compileAll(program: ParsedProgram): CompiledBytecodeProgram {
    this.indexedSeriesNames.clear();
    collectIndexedStmtNames(program.stateStmts, this.indexedSeriesNames);
    collectIndexedStmtNames(program.initStmts, this.indexedSeriesNames);
    collectIndexedStmtNames(program.barStmts, this.indexedSeriesNames);
    collectIndexedStmtNames(program.tickStmts, this.indexedSeriesNames);
    for (const fn of program.functions) {
      collectIndexedStmtNames(fn.body, this.indexedSeriesNames);
    }

    // Pass 1: register state variables
    for (const stmt of program.stateStmts) {
      if (stmt.kind === 'let') {
        if (!this.states.has(stmt.name)) {
          this.states.set(stmt.name, this.states.size);
        }
      }
    }

    // Pass 2: compile functions (skipping until jumped over)
    const functions: CompiledFunctionMeta[] = [];
    for (let idx = 0; idx < program.functions.length; idx++) {
      this.userFns.set(program.functions[idx].name, idx);
    }

    const startJump = this.emit(Op.JMP, 0);
    for (let idx = 0; idx < program.functions.length; idx++) {
      const fn = program.functions[idx];
      const savedVars = new Map(this.vars);
      const paramSlots: number[] = [];
      for (const p of fn.params) {
        const slot = this.allocFreshVarSlot(`__fn_${fn.name}_${p}`);
        this.vars.set(p, slot);
        paramSlots.push(slot);
      }
      const entryPc = this.instructions.length;
      this.compileStmts(fn.body, false);
      const zeroConst = this.internConst(0);
      const retReg = this.allocReg();
      this.emit(Op.LOAD_CONST, retReg, zeroConst);
      this.emit(Op.RET, retReg);
      functions.push({
        name: fn.name,
        entryPc,
        paramCount: fn.params.length,
        paramSlots,
      });
      this.vars.clear();
      savedVars.forEach((v, k) => this.vars.set(k, v));
    }

    const stateInitPc = this.instructions.length;
    this.patchJump(startJump, 0, stateInitPc);
    this.compileStmts(program.stateStmts, true);
    this.emit(Op.HALT);

    const initPc = this.instructions.length;
    this.compileStmts(program.initStmts, false);
    this.emit(Op.HALT);

    const barPc = this.instructions.length;
    this.compileStmts(program.barStmts, false);
    this.emit(Op.HALT);

    const tickPc = this.instructions.length;
    this.compileStmts(program.tickStmts, false);
    this.emit(Op.HALT);

    return {
      magic: OBC_MAGIC,
      registerCount: this.maxReg + 8,
      varCount: this.nextVarSlot,
      stateCount: this.states.size,
      stateInitPc,
      initPc,
      barPc,
      tickPc,
      seriesNames: Array.from(this.seriesMap.keys()),
      stateNames: Array.from(this.states.keys()),
      functions,
      code: [],
      instructions: this.instructions,
    };
  }

  getInputs(): Rx5ManifestInput[] {
    return this.inputs;
  }

  getVisualSchema(): Rx5VisualSchema {
    return this.visualSchema;
  }

  private compileStmts(stmts: Stmt[], isStateBlock: boolean): void {
    for (const stmt of stmts) {
      this.compileStmt(stmt, isStateBlock);
    }
  }

  private compileStmt(stmt: Stmt, isStateBlock: boolean): void {
    const savedReg = this.nextReg;
    switch (stmt.kind) {
      case 'block':
        this.compileStmts(stmt.body, isStateBlock);
        break;

      case 'let': {
        if (isInputCall(stmt.init) && stmt.init.kind === 'call') {
          const callName = flattenCallee(stmt.init.callee)!;
          const defval = this.registerInput(stmt.name, callName, stmt.init.args);
          const slot = this.getOrAllocVar(stmt.name);
          const reg = this.allocReg();
          const defConst = this.internConst(defval);
          const idConst = this.internConst(stmt.name);
          const isSourceFlag = callName === 'input.source' ? 1 : 0;
          this.emit(Op.LOAD_CONST, reg, defConst);
          this.emit(Op.LOAD_INPUT, reg, idConst, isSourceFlag);
          this.emit(Op.STORE_VAR, slot, reg);
          if (this.indexedSeriesNames.has(stmt.name)) {
            const seriesSlot = this.getOrAllocSeries(stmt.name);
            this.emit(Op.SERIES_PUSH, seriesSlot, reg);
          }
          break;
        }
        const valReg = this.compileExpr(stmt.init);
        if (stmt.names && stmt.names.length > 0) {
          for (let i = 0; i < stmt.names.length; i++) {
            const name = stmt.names[i];
            const slot = this.getOrAllocVar(name);
            const propReg = this.allocReg();
            const keyConst = this.internConst(i);
            this.emit(Op.LOAD_PROP, propReg, valReg, keyConst);
            this.emit(Op.STORE_VAR, slot, propReg);
            if (this.indexedSeriesNames.has(name)) {
              const seriesSlot = this.getOrAllocSeries(name);
              this.emit(Op.SERIES_PUSH, seriesSlot, propReg);
            }
          }
          break;
        }
        if (isStateBlock) {
          const stSlot = this.states.get(stmt.name)!;
          this.emit(Op.STORE_STATE, stSlot, valReg);
        } else {
          const slot = this.getOrAllocVar(stmt.name);
          this.emit(Op.STORE_VAR, slot, valReg);
          if (this.indexedSeriesNames.has(stmt.name)) {
            const seriesSlot = this.getOrAllocSeries(stmt.name);
            this.emit(Op.SERIES_PUSH, seriesSlot, valReg);
          }
        }
        break;
      }

      case 'assign': {
        let rhsReg = this.compileExpr(stmt.value);
        const stSlot = this.states.get(stmt.name);
        if (stmt.op !== '=') {
          const lhsReg = this.allocReg();
          if (stSlot !== undefined) {
            this.emit(Op.LOAD_STATE, lhsReg, stSlot);
          } else {
            this.emit(Op.LOAD_VAR, lhsReg, this.getOrAllocVar(stmt.name));
          }
          const outReg = this.allocReg();
          const opMap: Record<string, number> = {
            '+=': Op.ADD,
            '-=': Op.SUB,
            '*=': Op.MUL,
            '/=': Op.DIV,
          };
          this.emit(opMap[stmt.op], outReg, lhsReg, rhsReg);
          rhsReg = outReg;
        }
        if (stSlot !== undefined) {
          this.emit(Op.STORE_STATE, stSlot, rhsReg);
        } else {
          const varSlot = this.getOrAllocVar(stmt.name);
          this.emit(Op.STORE_VAR, varSlot, rhsReg);
          if (this.indexedSeriesNames.has(stmt.name)) {
            const seriesSlot = this.getOrAllocSeries(stmt.name);
            this.emit(Op.SERIES_PUSH, seriesSlot, rhsReg);
          }
        }
        break;
      }

      case 'expr':
        this.compileExpr(stmt.expr);
        break;

      case 'if': {
        const condReg = this.compileExpr(stmt.cond);
        const jmpFalsePc = this.emit(Op.JMP_FALSE, condReg, 0);
        this.compileStmts(stmt.thenBody, isStateBlock);
        if (stmt.elseBody && stmt.elseBody.length > 0) {
          const jmpEndPc = this.emit(Op.JMP, 0);
          this.patchJump(jmpFalsePc, 1, this.instructions.length);
          this.compileStmts(stmt.elseBody, isStateBlock);
          this.patchJump(jmpEndPc, 0, this.instructions.length);
        } else {
          this.patchJump(jmpFalsePc, 1, this.instructions.length);
        }
        break;
      }

      case 'for': {
        const varSlot = this.getOrAllocVar(stmt.varName);
        const fromReg = this.compileExpr(stmt.from);
        const toReg = this.compileExpr(stmt.to);
        this.emit(Op.STORE_VAR, varSlot, fromReg);
        const loopStart = this.instructions.length;
        const curReg = this.allocReg();
        const cmpReg = this.allocReg();
        this.emit(Op.LOAD_VAR, curReg, varSlot);
        this.emit(Op.LTE, cmpReg, curReg, toReg);
        const exitJmp = this.emit(Op.JMP_FALSE, cmpReg, 0);
        this.compileStmts(stmt.body, isStateBlock);
        const oneReg = this.allocReg();
        this.emit(Op.LOAD_CONST, oneReg, this.internConst(1));
        this.emit(Op.LOAD_VAR, curReg, varSlot);
        this.emit(Op.ADD, curReg, curReg, oneReg);
        this.emit(Op.STORE_VAR, varSlot, curReg);
        this.emit(Op.JMP, loopStart);
        this.patchJump(exitJmp, 1, this.instructions.length);
        break;
      }

      case 'while': {
        const loopStart = this.instructions.length;
        const condReg = this.compileExpr(stmt.cond);
        const exitJmp = this.emit(Op.JMP_FALSE, condReg, 0);
        this.compileStmts(stmt.body, isStateBlock);
        this.emit(Op.JMP, loopStart);
        this.patchJump(exitJmp, 1, this.instructions.length);
        break;
      }

      case 'return': {
        const reg = stmt.expr ? this.compileExpr(stmt.expr) : this.allocReg();
        if (!stmt.expr) this.emit(Op.LOAD_CONST, reg, this.internConst(0));
        this.emit(Op.RET, reg);
        break;
      }
    }
    this.nextReg = savedReg;
  }

  private compileExpr(expr: Expr): number {
    switch (expr.kind) {
      case 'lit': {
        const reg = this.allocReg();
        const idx = this.internConst(expr.value);
        this.emit(Op.LOAD_CONST, reg, idx);
        return reg;
      }

      case 'ident': {
        const reg = this.allocReg();
        if (MARKET_FIELDS[expr.name] !== undefined) {
          this.emit(Op.LOAD_MARKET, reg, MARKET_FIELDS[expr.name]);
          return reg;
        }
        const stSlot = this.states.get(expr.name);
        if (stSlot !== undefined) {
          this.emit(Op.LOAD_STATE, reg, stSlot);
          return reg;
        }
        if (this.vars.has(expr.name)) {
          this.emit(Op.LOAD_VAR, reg, this.vars.get(expr.name)!);
          return reg;
        }
        this.diagnostics.push({
          code: 'ORR2003',
          severity: 'error',
          message: `Undefined identifier '${expr.name}'`,
          line: expr.line,
          column: expr.col,
        });
        this.emit(Op.LOAD_CONST, reg, this.internConst(Number.NaN));
        return reg;
      }

      case 'member': {
        const full = flattenCallee(expr);
        if (full && KNOWN_COLOR_TOKENS[full]) {
          const reg = this.allocReg();
          this.emit(Op.LOAD_CONST, reg, this.internConst(KNOWN_COLOR_TOKENS[full]));
          return reg;
        }
        if (full && ACCOUNT_FIELDS[full] !== undefined) {
          const reg = this.allocReg();
          if (this.mode === 'indicator') {
            this.diagnostics.push({
              code: 'ORR2001',
              severity: 'error',
              message: `'${full}' is forbidden in indicator() mode; use strategy() or algo()`,
              line: expr.line,
              column: expr.col,
            });
            this.emit(Op.LOAD_CONST, reg, this.internConst(Number.NaN));
            return reg;
          }
          this.emit(Op.LOAD_MARKET, reg, ACCOUNT_FIELDS[full]);
          return reg;
        }
        const objReg = this.compileExpr(expr.obj);
        const reg = this.allocReg();
        const propConst = this.internConst(expr.prop);
        this.emit(Op.LOAD_PROP, reg, objReg, propConst);
        return reg;
      }

      case 'index': {
        const offReg = this.compileExpr(expr.index);
        if (expr.target.kind === 'ident') {
          if (MARKET_FIELDS[expr.target.name] !== undefined) {
            const sSlot = this.getOrAllocSeries(`__mkt_${expr.target.name}`);
            const reg = this.allocReg();
            this.emit(Op.SERIES_REF, reg, sSlot, offReg);
            return reg;
          }
          const sSlot = this.getOrAllocSeries(expr.target.name);
          const reg = this.allocReg();
          this.emit(Op.SERIES_REF, reg, sSlot, offReg);
          return reg;
        }
        const targetReg = this.compileExpr(expr.target);
        const reg = this.allocReg();
        this.emit(Op.LOAD_PROP, reg, targetReg, offReg);
        return reg;
      }

      case 'unary': {
        const inner = this.compileExpr(expr.expr);
        const reg = this.allocReg();
        this.emit(expr.op === '-' ? Op.NEG : Op.NOT, reg, inner);
        return reg;
      }

      case 'binary': {
        const lReg = this.compileExpr(expr.left);
        const rReg = this.compileExpr(expr.right);
        const reg = this.allocReg();
        const map: Record<string, number> = {
          '+': Op.ADD,
          '-': Op.SUB,
          '*': Op.MUL,
          '/': Op.DIV,
          '%': Op.MOD,
          '==': Op.EQ,
          '!=': Op.NEQ,
          '<': Op.LT,
          '<=': Op.LTE,
          '>': Op.GT,
          '>=': Op.GTE,
          and: Op.AND,
          '&&': Op.AND,
          or: Op.OR,
          '||': Op.OR,
        };
        this.emit(map[expr.op] ?? Op.ADD, reg, lReg, rReg);
        return reg;
      }

      case 'ternary': {
        const outReg = this.allocReg();
        const condReg = this.compileExpr(expr.cond);
        const jmpFalse = this.emit(Op.JMP_FALSE, condReg, 0);
        const tReg = this.compileExpr(expr.thenExpr);
        this.emit(Op.MOV, outReg, tReg);
        const jmpEnd = this.emit(Op.JMP, 0);
        this.patchJump(jmpFalse, 1, this.instructions.length);
        const eReg = this.compileExpr(expr.elseExpr);
        this.emit(Op.MOV, outReg, eReg);
        this.patchJump(jmpEnd, 0, this.instructions.length);
        return outReg;
      }

      case 'array': {
        const reg = this.allocReg();
        const arr = expr.items.map((item) => (item.kind === 'lit' ? item.value : 0));
        this.emit(Op.LOAD_CONST, reg, this.internConst(arr));
        return reg;
      }

      case 'call':
        return this.compileCall(expr);
    }
  }

  private compileCall(expr: Extract<Expr, { kind: 'call' }>): number {
    const name = flattenCallee(expr.callee);
    const dstReg = this.allocReg();

    if (!name) {
      this.diagnostics.push({
        code: 'ORR2003',
        severity: 'error',
        message: 'Dynamic function call target is not supported',
        line: expr.line,
        column: expr.col,
      });
      return dstReg;
    }

    if (name.startsWith('trade.') && this.mode === 'indicator') {
      this.diagnostics.push({
        code: 'ORR2001',
        severity: 'error',
        message: `'${name}' is forbidden in indicator() mode; use strategy() or algo()`,
        line: expr.line,
        column: expr.col,
      });
      return dstReg;
    }

    // Record static visual metadata for Section 0x04 VisualSchema
    this.recordVisualSchemaCall(name, expr.args);

    if (this.fnNames.has(name)) {
      const fnIdx = this.userFns.get(name) ?? 0;
      const argRegs = expr.args.map((a) => this.compileExpr(a.value));
      const startReg = this.nextReg;
      for (let i = 0; i < argRegs.length; i++) {
        const slotReg = this.allocReg();
        this.emit(Op.MOV, slotReg, argRegs[i]);
      }
      this.emit(Op.CALL_USER, dstReg, fnIdx, startReg, argRegs.length);
      return dstReg;
    }

    if (!KNOWN_BUILTINS.has(name) && !name.startsWith('trade.')) {
      this.diagnostics.push({
        code: 'ORR2003',
        severity: 'error',
        message: `Unknown builtin function '${name}'`,
        line: expr.line,
        column: expr.col,
      });
      return dstReg;
    }

    // Pre-compile only non-leaf arguments first so leaf arguments emit directly into contiguous arg slots
    const preCompiledRegs = expr.args.map((arg) =>
      isSimpleLeafExpr(arg.value) ? -1 : this.compileExpr(arg.value),
    );

    const contiguousStart = this.nextReg;
    let packedArgLen = 0;
    for (let i = 0; i < expr.args.length; i++) {
      const arg = expr.args[i];
      if (arg.name) {
        const keyReg = this.allocReg();
        this.emit(Op.LOAD_CONST, keyReg, this.internConst(`__kw:${arg.name}`));
        packedArgLen++;
      }
      const preReg = preCompiledRegs[i];
      if (preReg >= 0) {
        const copyReg = this.allocReg();
        this.emit(Op.MOV, copyReg, preReg);
      } else {
        this.compileExpr(arg.value);
      }
      packedArgLen++;
    }

    const fnConst = this.internConst(name);
    const taSlot = this.nextTaSlot++;
    this.emit(Op.CALL_BUILTIN, dstReg, fnConst, taSlot, contiguousStart, packedArgLen);
    return dstReg;
  }

  private recordVisualSchemaCall(
    name: string,
    args: Array<{ name?: string; value: Expr }>,
  ): void {
    const getLitStr = (key: string, pos?: number): string | undefined => {
      const byName = args.find((a) => a.name === key)?.value;
      const target = byName ?? (pos !== undefined ? args[pos]?.value : undefined);
      if (!target) return undefined;
      if (target.kind === 'lit' && typeof target.value === 'string') return target.value;
      const token = flattenCallee(target);
      return token && KNOWN_COLOR_TOKENS[token] ? KNOWN_COLOR_TOKENS[token] : undefined;
    };
    const getLitNum = (key: string, pos?: number): number | undefined => {
      const byName = args.find((a) => a.name === key)?.value;
      const target = byName ?? (pos !== undefined ? args[pos]?.value : undefined);
      if (target && target.kind === 'lit' && typeof target.value === 'number') return target.value;
      return undefined;
    };

    if (name === 'plot') {
      const idx = this.plotCounter++;
      const style = (getLitStr('style') ?? 'line') as Rx5PlotStyle;
      this.visualSchema.plots.push({
        id: `plot_${idx}`,
        title: getLitStr('title', 1) ?? `Plot ${idx + 1}`,
        style,
        color: getLitStr('color'),
        line_width: getLitNum('linewidth') ?? 2,
        pane: this.overlay ? 0 : 1,
      });
    } else if (name === 'hline') {
      const idx = this.hlineCounter++;
      this.visualSchema.hlines.push({
        id: `hline_${idx}`,
        title: getLitStr('title', 1) ?? `Level ${idx + 1}`,
        price: getLitNum('price', 0) ?? 0,
        color: getLitStr('color'),
        line_style: (getLitStr('linestyle') as 'solid' | 'dashed' | 'dotted' | undefined) ?? 'dashed',
        line_width: getLitNum('linewidth') ?? 1,
      });
    } else if (name === 'alert') {
      const idx = this.alertCounter++;
      this.visualSchema.alerts.push({
        id: `alert_${idx}`,
        title: getLitStr('title', 0) ?? `Alert ${idx + 1}`,
        message: getLitStr('message', 1),
      });
    } else if (name.startsWith('draw.') || name === 'plot_shape') {
      if (!this.visualSchema.drawings.includes(name)) {
        this.visualSchema.drawings.push(name);
      }
    }
  }
}

function slugifyId(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'orrnn_script'
  );
}

export function compileOrrnnSource(source: string, opts: CompileOptions = {}): CompileResult {
  const startMs = performance.now();
  const diagnostics: OrrnnDiagnostic[] = [];

  if (!/^\s*\/\/\s*@orrnn\s*=\s*1\b/.test(source)) {
    diagnostics.push({
      code: 'ORR1001',
      severity: 'error',
      message: 'Missing mandatory header directive "//@orrnn=1" on first non-empty line',
      line: 1,
      column: 1,
    });
  }

  const tokens = tokenize(source, diagnostics);
  const parser = new Parser(tokens, diagnostics);
  const parsed = parser.parseProgram();
  const fnNames = new Set(parsed.functions.map((f) => f.name));
  const emitter = new Emitter(parsed.mode, parsed.overlay, diagnostics, fnNames);
  const bytecode = emitter.compileAll(parsed);

  const hasErrors = diagnostics.some((d) => d.severity === 'error');
  if (hasErrors) {
    return {
      ok: false,
      diagnostics,
      compileTimeMs: performance.now() - startMs,
    };
  }

  const manifest: Rx5Manifest = {
    id: opts.scriptId ?? slugifyId(parsed.title),
    title: parsed.title,
    version: opts.version ?? '1.0.0',
    author_id: opts.authorId ?? 'local-trader',
    engine_kind: 'orrnn-vm-v1',
    mode: parsed.mode,
    overlay: parsed.overlay,
    separate_pane: !parsed.overlay,
    inputs: emitter.getInputs(),
    required_symbols: [],
    required_tfs: [],
    max_bars_back: parsed.maxBarsBack,
    permissions: {
      place_orders: parsed.mode === 'algo',
      modify_orders: parsed.mode === 'algo',
      simulated_orders: parsed.mode === 'strategy' || parsed.mode === 'algo',
      read_account: parsed.mode === 'strategy' || parsed.mode === 'algo',
      request_history: true,
      emit_alerts: true,
      gpu_compute: false,
    },
    gas_limit_per_bar: 250_000,
    max_heap_bytes: 4 * 1024 * 1024,
  };

  const constPool = encodeCanonicalCbor(emitter.consts);
  const compiledPayload = encodeCanonicalCbor(bytecode);
  const visualSchema = emitter.getVisualSchema();
  const srcSha256 = sha256Bytes(new TextEncoder().encode(source));
  const sourceMap = opts.includeSourceMap
    ? new TextEncoder().encode(JSON.stringify({ lines: source.split('\n').length }))
    : undefined;

  const rx5Bytes = encodeRx5Package({
    manifest,
    constPool,
    compiledPayload,
    visualSchema,
    sourceMap,
    srcSha256,
    compiledUtc: opts.compiledUtc,
    authorPubKey: opts.authorPubKey,
    authorSig: opts.authorSig,
    signFn: opts.signFn,
  });

  return {
    ok: true,
    diagnostics,
    rx5Bytes,
    rx5Sha256: sha256Hex(rx5Bytes),
    manifest,
    visualSchema,
    compileTimeMs: performance.now() - startMs,
  };
}
