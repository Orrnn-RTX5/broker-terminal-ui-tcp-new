/* Copyright (c) 2026 Orrnn */

import {
  RX5_FLAG_PROTECTED,
  RX5_FLAG_SERVER_ONLY,
  encodeCanonicalCbor,
  encodeRx5Package,
  sha256Bytes,
  sha256Hex,
} from './orrnnRx5Codec';
import {
  HOST_MAX_GAS_PER_BAR,
  HOST_MAX_HEAP_BYTES,
  MAX_TA_RING_LEN,
  type CompileOptions,
  type CompileResult,
  type OrrnnDiagnostic,
  type OrrnnScriptMode,
  type Rx5InputType,
  type Rx5Manifest,
  type Rx5ManifestInput,
  type Rx5PlotStyle,
  type Rx5VisualSchema,
} from './orrnnTypes';

// ── Bytecode Opcodes (OBC1 v2) ──────────────────────────────────────────────

export const OBC_MAGIC = 'OBC1';

export const Op = {
  NOP: 0,
  LOAD_CONST: 1,         // reg, constIdx
  LOAD_INPUT: 2,         // reg, inputNameConstIdx, isSourceFlag
  LOAD_MARKET: 3,        // reg, marketFieldId
  LOAD_VAR: 4,           // reg, varSlot
  STORE_VAR: 5,          // varSlot, reg
  LOAD_STATE: 6,         // reg, stateSlot
  STORE_STATE: 7,        // stateSlot, reg
  SERIES_PUSH: 8,        // seriesSlot, reg
  SERIES_REF: 9,         // reg, seriesSlot, offsetReg
  LOAD_PROP: 10,         // reg, objReg, propConstIdx
  ADD: 11,
  SUB: 12,
  MUL: 13,
  DIV: 14,
  MOD: 15,
  EQ: 16,
  NEQ: 17,
  LT: 18,
  LTE: 19,
  GT: 20,
  GTE: 21,
  AND: 22,
  OR: 23,
  NEG: 24,
  NOT: 25,
  JMP: 26,               // targetPc
  JMP_FALSE: 27,         // condReg, targetPc
  CALL_BUILTIN: 28,      // dstReg, builtinConstIdx, taSlot, argStartReg, argCount
  CALL_USER: 29,         // dstReg, fnIdx, argStartReg, argCount
  RET: 30,               // reg
  HALT: 31,
  MOV: 32,               // dstReg, srcReg
  INDEX_GET: 33,         // dstReg, objReg, idxReg
  INDEX_SET: 34,         // objReg, idxReg, valReg
  MAKE_TUPLE: 35,        // dstReg, startReg, count
  TUPLE_GET: 36,         // dstReg, tupleReg, idxLiteral
  RESERVED_STORE_PROP: 37,
} as const;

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
  deinitPc: number;
  timerPc: number;
  tradePc: number;
  seriesNames: string[];
  stateNames: string[];
  functions: CompiledFunctionMeta[];
  code: number[];
  instructions: Array<[number, number, number, number, number, number]>;
}

// ── Static Type Representation ──────────────────────────────────────────────

type StaticType =
  | 'int'
  | 'float'
  | 'bool'
  | 'string'
  | 'color'
  | 'array'
  | 'map'
  | 'matrix'
  | 'tuple'
  | 'box'
  | 'line'
  | 'label'
  | 'table'
  | 'polyline'
  | 'plot'
  | 'void'
  | 'unknown';

function normalizeTypeAnnot(raw: string): StaticType {
  const base = raw.trim().toLowerCase();
  switch (base) {
    case 'int': return 'int';
    case 'float':
    case 'number':
    case 'series': return 'float';
    case 'bool':
    case 'boolean': return 'bool';
    case 'string':
    case 'str': return 'string';
    case 'color': return 'color';
    case 'array': return 'array';
    case 'map': return 'map';
    case 'matrix': return 'matrix';
    case 'tuple': return 'tuple';
    case 'box': return 'box';
    case 'line': return 'line';
    case 'label': return 'label';
    case 'table': return 'table';
    case 'polyline': return 'polyline';
    case 'plot': return 'plot';
    case 'void': return 'void';
    default: return 'unknown';
  }
}

function isCollectionLikeType(t: StaticType): boolean {
  return t === 'array' || t === 'map' || t === 'tuple' || t === 'string';
}

function isNumericType(t: StaticType): boolean {
  return t === 'int' || t === 'float';
}

function checkTypeCompatibility(
  expected: StaticType,
  actual: StaticType,
): 'ok' | 'warn' | 'error' {
  if (expected === 'unknown' || actual === 'unknown' || expected === actual) return 'ok';
  if (expected === 'float' && actual === 'int') return 'ok';
  if (expected === 'int' && actual === 'float') return 'warn';
  if (expected === 'color' && actual === 'string') return 'ok';
  if (expected === 'string' && actual === 'color') return 'ok';
  if ((expected === 'box' || expected === 'line' || expected === 'label' || expected === 'table' || expected === 'polyline' || expected === 'plot') && actual === 'string') {
    return 'ok';
  }
  if (expected === 'bool' && (actual === 'int' || actual === 'float')) return 'warn';
  if (expected === 'int' && actual === 'bool') return 'error';
  if (expected === 'float' && actual === 'bool') return 'error';
  if (isNumericType(expected) && !isNumericType(actual)) return 'error';
  if (!isNumericType(expected) && isNumericType(actual)) return 'error';
  if (
    (expected === 'array' || expected === 'map' || expected === 'matrix' || expected === 'tuple' || expected === 'string' || expected === 'bool') &&
    expected !== actual
  ) {
    return 'error';
  }
  return 'ok';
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
      if (end < n && (source.charCodeAt(end) === 101 || source.charCodeAt(end) === 69)) {
        const next1 = source.charCodeAt(end + 1);
        const next2 = source.charCodeAt(end + 2);
        if (isDigit(next1) || ((next1 === 43 || next1 === 45) && isDigit(next2))) {
          end += isDigit(next1) ? 2 : 3;
          while (end < n && isDigit(source.charCodeAt(end))) end++;
        }
      }
      tokens.push({ kind: 'number', value: source.slice(i, end), line, col: startCol });
      col += end - i;
      i = end;
      continue;
    }

    if (isIdentStart(ch)) {
      const startCol = col;
      let end = i + 1;
      while (end < n && isIdentPart(source.charCodeAt(end))) end++;
      tokens.push({ kind: 'ident', value: source.slice(i, end), line, col: startCol });
      col += end - i;
      i = end;
      continue;
    }

    const two = source.slice(i, i + 2);
    if (
      two === '==' || two === '!=' || two === '<=' || two === '>=' ||
      two === '&&' || two === '||' || two === '+=' || two === '-=' ||
      two === '*=' || two === '/=' || two === '->'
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
  | { kind: 'lit'; value: number | string | boolean | null; isFloatLit?: boolean; line: number; col: number }
  | { kind: 'ident'; name: string; line: number; col: number }
  | { kind: 'member'; obj: Expr; prop: string; line: number; col: number }
  | { kind: 'index'; target: Expr; index: Expr; line: number; col: number }
  | { kind: 'unary'; op: string; expr: Expr; line: number; col: number }
  | { kind: 'binary'; op: string; left: Expr; right: Expr; line: number; col: number }
  | { kind: 'ternary'; cond: Expr; thenExpr: Expr; elseExpr: Expr; line: number; col: number }
  | { kind: 'call'; callee: Expr; args: Array<{ name?: string; value: Expr }>; line: number; col: number }
  | { kind: 'array'; items: Expr[]; line: number; col: number };

interface SwitchCase {
  values: Expr[]; // empty for default
  isDefault: boolean;
  body: Stmt[];
  line: number;
  col: number;
}

type Stmt =
  | {
      kind: 'let';
      name: string;
      names?: string[];
      typeAnnot?: StaticType;
      isConst?: boolean;
      init: Expr;
      line: number;
      col: number;
    }
  | { kind: 'assign'; name: string; op: string; value: Expr; line: number; col: number }
  | { kind: 'index_assign'; target: Expr; index: Expr; op: string; value: Expr; line: number; col: number }
  | { kind: 'expr'; expr: Expr; line: number; col: number }
  | { kind: 'if'; cond: Expr; thenBody: Stmt[]; elseBody?: Stmt[]; line: number; col: number }
  | { kind: 'switch'; subject?: Expr; cases: SwitchCase[]; line: number; col: number }
  | { kind: 'for'; varName: string; from: Expr; to: Expr; body: Stmt[]; line: number; col: number }
  | { kind: 'for_in'; varName: string; iterable: Expr; body: Stmt[]; line: number; col: number }
  | { kind: 'while'; cond: Expr; body: Stmt[]; line: number; col: number }
  | { kind: 'break'; line: number; col: number }
  | { kind: 'continue'; line: number; col: number }
  | { kind: 'return'; expr?: Expr; line: number; col: number }
  | { kind: 'block'; body: Stmt[]; line: number; col: number };

interface FnParam {
  name: string;
  typeAnnot?: StaticType;
  defaultExpr?: Expr;
}

interface FnDecl {
  name: string;
  params: FnParam[];
  returnType?: StaticType;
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
  deinitStmts: Stmt[];
  timerStmts: Stmt[];
  tradeStmts: Stmt[];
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

const HOOK_NAMES = new Set(['on_init', 'on_bar', 'on_tick', 'on_deinit', 'on_timer', 'on_trade']);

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

  private parseOptionalTypeAnnot(): StaticType | undefined {
    if (!this.match('punct', ':')) return undefined;
    const tok = this.expect('ident', undefined, 'Expected type annotation');
    const base = normalizeTypeAnnot(tok.value);
    if (this.peek().kind === 'op' && this.peek().value === '<') {
      let depth = 0;
      while (this.peek().kind !== 'eof') {
        const cur = this.peek();
        if (cur.kind === 'op' && cur.value === '<') {
          depth++;
          this.advance();
        } else if (cur.kind === 'op' && cur.value === '>') {
          depth--;
          this.advance();
          if (depth <= 0) break;
        } else {
          this.advance();
        }
      }
    }
    return base;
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
    const deinitStmts: Stmt[] = [];
    const timerStmts: Stmt[] = [];
    const tradeStmts: Stmt[] = [];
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
            maxBarsBack = Math.max(16, Math.min(MAX_TA_RING_LEN, Math.floor(arg.value.value)));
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
        HOOK_NAMES.has(t.value) &&
        (this.peek(1).value === '(' || this.peek(1).value === '{')
      ) {
        const hook = this.advance().value;
        if (this.peek().value === '(') {
          this.expect('punct', '(');
          while (this.peek().kind !== 'eof' && this.peek().value !== ')') {
            this.advance();
          }
          this.expect('punct', ')');
        }
        const body = this.parseBlock(0);
        if (hook === 'on_init') initStmts.push(...body);
        else if (hook === 'on_bar') barStmts.push(...body);
        else if (hook === 'on_tick') tickStmts.push(...body);
        else if (hook === 'on_deinit') deinitStmts.push(...body);
        else if (hook === 'on_timer') timerStmts.push(...body);
        else tradeStmts.push(...body);
        continue;
      }

      const stmt = this.parseStmt(0);
      if (stmt) {
        if (stmt.kind === 'let' && isInputCall(stmt.init)) {
          const isSource = isInputSourceCall(stmt.init);
          initStmts.push(stmt);
          pendingInputStmts.push({ name: stmt.name, stmt, isSource });
        } else if (stmt.kind === 'let' && stmt.isConst && isPureInitExpr(stmt.init)) {
          initStmts.push(stmt);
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
      deinitStmts,
      timerStmts,
      tradeStmts,
      functions,
    };
  }

  private parseFnDecl(depth: number): FnDecl {
    const fnTok = this.expect('ident', 'fn');
    const nameTok = this.expect('ident', undefined, 'Expected function name');
    this.expect('punct', '(');
    const params: FnParam[] = [];
    const seenParamNames = new Set<string>();
    let seenDefault = false;
    while (this.peek().kind !== 'eof' && this.peek().value !== ')') {
      const p = this.expect('ident', undefined, 'Expected parameter name');
      if (seenParamNames.has(p.value)) {
        this.errorAt(p, 'ORR1003', `Duplicate parameter '${p.value}' in function '${nameTok.value}'`);
      }
      seenParamNames.add(p.value);
      const typeAnnot = this.parseOptionalTypeAnnot();
      let defaultExpr: Expr | undefined;
      if (this.match('op', '=')) {
        defaultExpr = this.parseExpr(0, depth + 1);
        seenDefault = true;
      } else if (seenDefault) {
        this.errorAt(p, 'ORR1003', `Required parameter '${p.value}' cannot follow a defaulted parameter`);
      }
      params.push({ name: p.value, typeAnnot, defaultExpr });
      if (!this.match('punct', ',')) break;
    }
    this.expect('punct', ')');
    let returnType: StaticType | undefined;
    if (this.match('op', '->')) {
      const rTok = this.expect('ident', undefined, 'Expected return type after "->"');
      returnType = normalizeTypeAnnot(rTok.value);
    }
    const body = this.parseBlock(depth + 1);
    return {
      name: nameTok.value,
      params,
      returnType,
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

    if (t.kind === 'ident' && (t.value === 'let' || t.value === 'const')) {
      const isConst = t.value === 'const';
      this.advance();
      if (!isConst && this.match('punct', '[')) {
        const names: string[] = [];
        while (this.peek().kind !== 'eof' && this.peek().value !== ']') {
          names.push(this.expect('ident').value);
          if (!this.match('punct', ',')) break;
        }
        this.expect('punct', ']');
        const typeAnnot = this.parseOptionalTypeAnnot();
        this.expect('op', '=');
        const init = this.parseExpr(0, depth + 1);
        this.match('punct', ';');
        return { kind: 'let', name: names[0] ?? '_tuple', names, typeAnnot, init, line: t.line, col: t.col };
      }
      const nameTok = this.expect('ident', undefined, 'Expected variable identifier');
      const typeAnnot = this.parseOptionalTypeAnnot();
      this.expect('op', '=');
      const init = this.parseExpr(0, depth + 1);
      this.match('punct', ';');
      return { kind: 'let', name: nameTok.value, typeAnnot, isConst, init, line: t.line, col: t.col };
    }

    if (t.kind === 'ident' && t.value === 'if') {
      return this.parseIf(depth + 1);
    }

    if (t.kind === 'ident' && t.value === 'switch') {
      return this.parseSwitch(depth + 1);
    }

    if (t.kind === 'ident' && t.value === 'for') {
      this.advance();
      const varTok = this.expect('ident', undefined, 'Expected loop variable');
      if (this.match('ident', 'in')) {
        const iterable = this.parseExpr(0, depth + 1);
        const body = this.parseBlock(depth + 1);
        return { kind: 'for_in', varName: varTok.value, iterable, body, line: t.line, col: t.col };
      }
      this.expect('op', '=');
      const from = this.parseExpr(0, depth + 1);
      this.expect('ident', 'to', 'Expected "to" or "in" in for loop');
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

    if (t.kind === 'ident' && t.value === 'break') {
      this.advance();
      this.match('punct', ';');
      return { kind: 'break', line: t.line, col: t.col };
    }

    if (t.kind === 'ident' && t.value === 'continue') {
      this.advance();
      this.match('punct', ';');
      return { kind: 'continue', line: t.line, col: t.col };
    }

    if (t.kind === 'ident' && t.value === 'return') {
      this.advance();
      const hasExpr = this.peek().kind !== 'eof' && this.peek().value !== ';' && this.peek().value !== '}';
      const expr = hasExpr ? this.parseExpr(0, depth + 1) : undefined;
      this.match('punct', ';');
      return { kind: 'return', expr, line: t.line, col: t.col };
    }

    const lhs = this.parseExpr(0, depth + 1);
    const opTok = this.peek();
    if (opTok.kind === 'op' && ['=', '+=', '-=', '*=', '/='].includes(opTok.value)) {
      this.advance();
      const value = this.parseExpr(0, depth + 1);
      this.match('punct', ';');
      if (lhs.kind === 'ident') {
        return { kind: 'assign', name: lhs.name, op: opTok.value, value, line: t.line, col: t.col };
      }
      if (lhs.kind === 'index') {
        return {
          kind: 'index_assign',
          target: lhs.target,
          index: lhs.index,
          op: opTok.value,
          value,
          line: t.line,
          col: t.col,
        };
      }
      this.errorAt(opTok, 'ORR1003', 'Invalid assignment target');
      return { kind: 'expr', expr: value, line: t.line, col: t.col };
    }

    this.match('punct', ';');
    return { kind: 'expr', expr: lhs, line: t.line, col: t.col };
  }

  private parseIf(depth: number): Stmt {
    const ifTok = this.advance();
    const cond = this.parseExpr(0, depth + 1);
    const thenBody = this.parseBlock(depth + 1);
    let elseBody: Stmt[] | undefined;
    if (this.peek().kind === 'ident' && this.peek().value === 'elif') {
      elseBody = [this.parseIf(depth + 1)];
    } else if (this.peek().kind === 'ident' && this.peek().value === 'else') {
      this.advance();
      if (this.peek().kind === 'ident' && this.peek().value === 'if') {
        elseBody = [this.parseIf(depth + 1)];
      } else {
        elseBody = this.parseBlock(depth + 1);
      }
    }
    return { kind: 'if', cond, thenBody, elseBody, line: ifTok.line, col: ifTok.col };
  }

  private parseSwitch(depth: number): Stmt {
    if (depth > MAX_AST_DEPTH) {
      this.errorAt(this.peek(), 'ORR1003', 'Maximum AST nesting depth exceeded');
      return { kind: 'switch', cases: [], line: this.peek().line, col: this.peek().col };
    }
    const swTok = this.advance();
    let subject: Expr | undefined;
    if (!(this.peek().kind === 'punct' && this.peek().value === '{')) {
      subject = this.parseExpr(0, depth + 1);
    }
    this.expect('punct', '{');
    const cases: SwitchCase[] = [];
    while (this.peek().kind !== 'eof' && this.peek().value !== '}') {
      if (this.match('punct', ';')) continue;
      const cTok = this.peek();
      if (cTok.kind === 'ident' && cTok.value === 'case') {
        this.advance();
        const values: Expr[] = [];
        while (this.peek().kind !== 'eof' && this.peek().value !== ':') {
          values.push(this.parseExpr(0, depth + 1));
          if (!this.match('punct', ',')) break;
        }
        this.expect('punct', ':');
        const body = this.parseSwitchArmBody(depth + 1);
        cases.push({ values, isDefault: false, body, line: cTok.line, col: cTok.col });
      } else if (cTok.kind === 'ident' && cTok.value === 'default') {
        this.advance();
        this.expect('punct', ':');
        const body = this.parseSwitchArmBody(depth + 1);
        cases.push({ values: [], isDefault: true, body, line: cTok.line, col: cTok.col });
      } else {
        this.errorAt(cTok, 'ORR1003', `Expected 'case' or 'default' in switch, got '${cTok.value || cTok.kind}'`);
        this.advance();
      }
    }
    this.expect('punct', '}');
    return { kind: 'switch', subject, cases, line: swTok.line, col: swTok.col };
  }

  private parseSwitchArmBody(depth: number): Stmt[] {
    if (this.peek().kind === 'punct' && this.peek().value === '{') {
      return this.parseBlock(depth + 1);
    }
    const body: Stmt[] = [];
    while (this.peek().kind !== 'eof') {
      const p = this.peek();
      if (p.kind === 'punct' && p.value === '}') break;
      if (p.kind === 'ident' && (p.value === 'case' || p.value === 'default')) break;
      if (this.match('punct', ';')) continue;
      const st = this.parseStmt(depth + 1);
      if (st) body.push(st);
      else this.advance();
    }
    return body;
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
        return { kind: 'lit', value: -expr.value, isFloatLit: expr.isFloatLit, line: tok.line, col: tok.col };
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
        this.advance();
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
      const isFloatLit = tok.value.includes('.') || tok.value.includes('e') || tok.value.includes('E');
      return { kind: 'lit', value: Number(tok.value), isFloatLit, line: tok.line, col: tok.col };
    }
    if (tok.kind === 'string' || tok.kind === 'color') {
      this.advance();
      return { kind: 'lit', value: tok.value, line: tok.line, col: tok.col };
    }
    if (tok.kind === 'ident') {
      this.advance();
      if (tok.value === 'true') return { kind: 'lit', value: true, line: tok.line, col: tok.col };
      if (tok.value === 'false') return { kind: 'lit', value: false, line: tok.line, col: tok.col };
      if (tok.value === 'na' && this.peek().value !== '(') {
        return { kind: 'lit', value: Number.NaN, line: tok.line, col: tok.col };
      }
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

// ── Semantic Helpers & Builtin Specs ────────────────────────────────────────

function flattenCallee(callee: Expr): string | null {
  if (callee.kind === 'ident') return callee.name;
  if (callee.kind === 'member') {
    const prefix = flattenCallee(callee.obj);
    return prefix ? `${prefix}.${callee.prop}` : null;
  }
  return null;
}

function isPureInitExpr(expr: Expr): boolean {
  switch (expr.kind) {
    case 'lit':
      return true;
    case 'ident':
      return MARKET_FIELDS[expr.name] === undefined;
    case 'member': {
      const full = flattenCallee(expr);
      if (full && ACCOUNT_FIELDS[full] !== undefined) return false;
      return isPureInitExpr(expr.obj);
    }
    case 'unary':
      return isPureInitExpr(expr.expr);
    case 'binary':
      return isPureInitExpr(expr.left) && isPureInitExpr(expr.right);
    case 'ternary':
      return isPureInitExpr(expr.cond) && isPureInitExpr(expr.thenExpr) && isPureInitExpr(expr.elseExpr);
    case 'array':
      return expr.items.every(isPureInitExpr);
    case 'call': {
      const name = flattenCallee(expr.callee);
      if (!name) return false;
      if (
        name === 'input.source' ||
        name.startsWith('ta.') ||
        name.startsWith('trade.') ||
        name.startsWith('request.') ||
        name.startsWith('symbol.') ||
        name.startsWith('syminfo.') ||
        name.startsWith('timeframe.') ||
        name.startsWith('time.') ||
        name.startsWith('session.') ||
        name.startsWith('position.') ||
        name.startsWith('order.') ||
        name.startsWith('account.') ||
        name.startsWith('timer.')
      ) {
        return false;
      }
      if (name === 'plot' || name === 'plot_shape' || name === 'plotshape' || name === 'hline' || name === 'fill' || name === 'bgcolor' || name === 'barcolor' || name === 'alert' || name.startsWith('draw.') || name.startsWith('box.') || name.startsWith('line.') || name.startsWith('label.') || name.startsWith('table.') || name.startsWith('polyline.')) {
        return false;
      }
      return expr.args.every((a) => isPureInitExpr(a.value));
    }
    case 'index':
      return false;
  }
}

function stmtAssignsVar(stmts: readonly Stmt[], name: string): boolean {
  for (const s of stmts) {
    if (s.kind === 'assign' && s.name === name) return true;
    if (s.kind === 'block' || s.kind === 'for' || s.kind === 'for_in' || s.kind === 'while') {
      if (stmtAssignsVar(s.body, name)) return true;
    } else if (s.kind === 'if') {
      if (stmtAssignsVar(s.thenBody, name)) return true;
      if (s.elseBody && stmtAssignsVar(s.elseBody, name)) return true;
    } else if (s.kind === 'switch') {
      for (const c of s.cases) {
        if (stmtAssignsVar(c.body, name)) return true;
      }
    }
  }
  return false;
}

function isSimpleLeafExpr(expr: Expr): boolean {
  if (expr.kind === 'lit' || expr.kind === 'ident') return true;
  if (expr.kind === 'member') {
    const full = flattenCallee(expr);
    return Boolean(full && (KNOWN_COLOR_TOKENS[full] || ACCOUNT_FIELDS[full] !== undefined));
  }
  return false;
}

function isInputCall(expr: Expr): boolean {
  const name = expr.kind === 'call' ? flattenCallee(expr.callee) : null;
  return Boolean(name && name.startsWith('input.'));
}

function isInputSourceCall(expr: Expr): boolean {
  const name = expr.kind === 'call' ? flattenCallee(expr.callee) : null;
  return name === 'input.source';
}

export function normalizeTimeframe(raw: string): string {
  const s = raw.trim();
  if (!s) return '1m';
  const exact: Record<string, string> = {
    '1': '1m', '3': '3m', '5': '5m', '15': '15m', '30': '30m', '45': '45m',
    '60': '1h', '120': '2h', '240': '4h', '360': '6h', '720': '12h',
    '1M': '1M', '1mo': '1M',
  };
  if (exact[s]) return exact[s];

  const up = s.toUpperCase();
  const upMap: Record<string, string> = {
    M1: '1m', M3: '3m', M5: '5m', M15: '15m', M30: '30m', M45: '45m',
    H1: '1h', H2: '2h', H4: '4h', H6: '6h', H12: '12h',
    D: '1d', D1: '1d', '1D': '1d',
    W: '1w', W1: '1w', '1W': '1w',
    M: '1M', MN: '1M', MN1: '1M', '1MO': '1M',
  };
  if (upMap[up]) return upMap[up];

  const lower = s.toLowerCase();
  if (/^\d+[mhdw]$/.test(lower)) return lower;
  const mt5Match = /^([MHDW])(\d+)$/.exec(up);
  if (mt5Match) {
    return `${mt5Match[2]}${mt5Match[1].toLowerCase()}`;
  }
  return s;
}

export function timeframeToSeconds(tf: string): number {
  const norm = normalizeTimeframe(tf);
  if (norm === '1M') return 2_592_000;
  const m = /^(\d+)([mhdwM])$/.exec(norm);
  if (!m) return 60;
  const n = Math.max(1, Number(m[1]));
  switch (m[2]) {
    case 'm': return n * 60;
    case 'h': return n * 3600;
    case 'd': return n * 86400;
    case 'w': return n * 604800;
    case 'M': return n * 2_592_000;
    default: return 60;
  }
}

const READONLY_RUNTIME_PROPS: Record<string, { builtin: string; retType: StaticType }> = {
  'syminfo.ticker': { builtin: 'symbol.name', retType: 'string' },
  'syminfo.basecurrency': { builtin: 'symbol.base_currency', retType: 'string' },
  'syminfo.currency': { builtin: 'symbol.quote_currency', retType: 'string' },
  'syminfo.mintick': { builtin: 'symbol.tick_size', retType: 'float' },
  'syminfo.pointvalue': { builtin: 'symbol.contract_size', retType: 'float' },
  'timeframe.period': { builtin: 'timeframe.current', retType: 'string' },
};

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

interface BuiltinSpec {
  minArgs: number;
  maxArgs: number;
  retType: StaticType;
}

const BUILTIN_SPECS: Record<string, BuiltinSpec> = {
  // Collections: array.* (33)
  'array.new': { minArgs: 0, maxArgs: 2, retType: 'array' },
  'array.new_float': { minArgs: 0, maxArgs: 2, retType: 'array' },
  'array.new_int': { minArgs: 0, maxArgs: 2, retType: 'array' },
  'array.new_bool': { minArgs: 0, maxArgs: 2, retType: 'array' },
  'array.new_string': { minArgs: 0, maxArgs: 2, retType: 'array' },
  'array.new_box': { minArgs: 0, maxArgs: 2, retType: 'array' },
  'array.new_line': { minArgs: 0, maxArgs: 2, retType: 'array' },
  'array.new_label': { minArgs: 0, maxArgs: 2, retType: 'array' },
  'array.from': { minArgs: 0, maxArgs: 64, retType: 'array' },
  'array.size': { minArgs: 1, maxArgs: 1, retType: 'int' },
  'array.get': { minArgs: 2, maxArgs: 2, retType: 'unknown' },
  'array.set': { minArgs: 3, maxArgs: 3, retType: 'unknown' },
  'array.push': { minArgs: 2, maxArgs: 2, retType: 'int' },
  'array.pop': { minArgs: 1, maxArgs: 1, retType: 'unknown' },
  'array.shift': { minArgs: 1, maxArgs: 1, retType: 'unknown' },
  'array.unshift': { minArgs: 2, maxArgs: 2, retType: 'int' },
  'array.insert': { minArgs: 3, maxArgs: 3, retType: 'void' },
  'array.remove': { minArgs: 2, maxArgs: 2, retType: 'unknown' },
  'array.resize': { minArgs: 2, maxArgs: 3, retType: 'int' },
  'array.clear': { minArgs: 1, maxArgs: 1, retType: 'void' },
  'array.copy': { minArgs: 1, maxArgs: 1, retType: 'array' },
  'array.slice': { minArgs: 2, maxArgs: 3, retType: 'array' },
  'array.reverse': { minArgs: 1, maxArgs: 1, retType: 'array' },
  'array.sort': { minArgs: 1, maxArgs: 2, retType: 'array' },
  'array.includes': { minArgs: 2, maxArgs: 2, retType: 'bool' },
  'array.indexof': { minArgs: 2, maxArgs: 2, retType: 'int' },
  'array.min': { minArgs: 1, maxArgs: 2, retType: 'float' },
  'array.max': { minArgs: 1, maxArgs: 2, retType: 'float' },
  'array.sum': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'array.avg': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'array.median': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'array.stdev': { minArgs: 1, maxArgs: 2, retType: 'float' },
  'array.percentile': { minArgs: 2, maxArgs: 2, retType: 'float' },

  // Collections: map.* (10)
  'map.new': { minArgs: 0, maxArgs: 0, retType: 'map' },
  'map.put': { minArgs: 3, maxArgs: 3, retType: 'unknown' },
  'map.get': { minArgs: 2, maxArgs: 2, retType: 'unknown' },
  'map.remove': { minArgs: 2, maxArgs: 2, retType: 'unknown' },
  'map.contains': { minArgs: 2, maxArgs: 2, retType: 'bool' },
  'map.keys': { minArgs: 1, maxArgs: 1, retType: 'array' },
  'map.values': { minArgs: 1, maxArgs: 1, retType: 'array' },
  'map.size': { minArgs: 1, maxArgs: 1, retType: 'int' },
  'map.clear': { minArgs: 1, maxArgs: 1, retType: 'void' },
  'map.copy': { minArgs: 1, maxArgs: 1, retType: 'map' },

  // Collections: matrix.* (11)
  'matrix.new': { minArgs: 0, maxArgs: 3, retType: 'matrix' },
  'matrix.rows': { minArgs: 1, maxArgs: 1, retType: 'int' },
  'matrix.columns': { minArgs: 1, maxArgs: 1, retType: 'int' },
  'matrix.get': { minArgs: 3, maxArgs: 3, retType: 'float' },
  'matrix.set': { minArgs: 4, maxArgs: 4, retType: 'float' },
  'matrix.fill': { minArgs: 2, maxArgs: 6, retType: 'void' },
  'matrix.copy': { minArgs: 1, maxArgs: 1, retType: 'matrix' },
  'matrix.transpose': { minArgs: 1, maxArgs: 1, retType: 'matrix' },
  'matrix.mult': { minArgs: 2, maxArgs: 2, retType: 'matrix' },
  'matrix.sum': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'matrix.avg': { minArgs: 1, maxArgs: 1, retType: 'float' },

  // Technical Analysis: existing 17
  'ta.sma': { minArgs: 1, maxArgs: 2, retType: 'float' },
  'ta.ema': { minArgs: 1, maxArgs: 2, retType: 'float' },
  'ta.rma': { minArgs: 1, maxArgs: 2, retType: 'float' },
  'ta.wma': { minArgs: 1, maxArgs: 2, retType: 'float' },
  'ta.rsi': { minArgs: 1, maxArgs: 2, retType: 'float' },
  'ta.atr': { minArgs: 0, maxArgs: 1, retType: 'float' },
  'ta.tr': { minArgs: 0, maxArgs: 1, retType: 'float' },
  'ta.macd': { minArgs: 1, maxArgs: 4, retType: 'tuple' },
  'ta.bb': { minArgs: 1, maxArgs: 3, retType: 'tuple' },
  'ta.stoch': { minArgs: 0, maxArgs: 5, retType: 'tuple' },
  'ta.highest': { minArgs: 1, maxArgs: 2, retType: 'float' },
  'ta.lowest': { minArgs: 1, maxArgs: 2, retType: 'float' },
  'ta.crossover': { minArgs: 2, maxArgs: 2, retType: 'bool' },
  'ta.crossunder': { minArgs: 2, maxArgs: 2, retType: 'bool' },
  'ta.cross': { minArgs: 2, maxArgs: 2, retType: 'bool' },
  'ta.stdev': { minArgs: 1, maxArgs: 3, retType: 'float' },
  'ta.vwap': { minArgs: 0, maxArgs: 1, retType: 'float' },

  // Technical Analysis: 37 new (54 total)
  'ta.pivothigh': { minArgs: 2, maxArgs: 3, retType: 'float' },
  'ta.pivotlow': { minArgs: 2, maxArgs: 3, retType: 'float' },
  'ta.supertrend': { minArgs: 0, maxArgs: 2, retType: 'tuple' },
  'ta.dmi': { minArgs: 0, maxArgs: 2, retType: 'tuple' },
  'ta.adx': { minArgs: 0, maxArgs: 1, retType: 'float' },
  'ta.sar': { minArgs: 0, maxArgs: 3, retType: 'float' },
  'ta.ichimoku': { minArgs: 0, maxArgs: 4, retType: 'tuple' },
  'ta.cci': { minArgs: 1, maxArgs: 2, retType: 'float' },
  'ta.wpr': { minArgs: 0, maxArgs: 1, retType: 'float' },
  'ta.mfi': { minArgs: 1, maxArgs: 2, retType: 'float' },
  'ta.obv': { minArgs: 0, maxArgs: 0, retType: 'float' },
  'ta.roc': { minArgs: 1, maxArgs: 2, retType: 'float' },
  'ta.mom': { minArgs: 1, maxArgs: 2, retType: 'float' },
  'ta.hma': { minArgs: 1, maxArgs: 2, retType: 'float' },
  'ta.dema': { minArgs: 1, maxArgs: 2, retType: 'float' },
  'ta.tema': { minArgs: 1, maxArgs: 2, retType: 'float' },
  'ta.vwma': { minArgs: 1, maxArgs: 2, retType: 'float' },
  'ta.kc': { minArgs: 1, maxArgs: 4, retType: 'tuple' },
  'ta.dc': { minArgs: 0, maxArgs: 1, retType: 'tuple' },
  'ta.change': { minArgs: 1, maxArgs: 2, retType: 'float' },
  'ta.rising': { minArgs: 2, maxArgs: 2, retType: 'bool' },
  'ta.falling': { minArgs: 2, maxArgs: 2, retType: 'bool' },
  'ta.barssince': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'ta.valuewhen': { minArgs: 2, maxArgs: 3, retType: 'float' },
  'ta.cum': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'ta.highestbars': { minArgs: 1, maxArgs: 2, retType: 'int' },
  'ta.lowestbars': { minArgs: 1, maxArgs: 2, retType: 'int' },
  'ta.linreg': { minArgs: 2, maxArgs: 3, retType: 'float' },
  'ta.stochrsi': { minArgs: 1, maxArgs: 5, retType: 'tuple' },
  'ta.ao': { minArgs: 0, maxArgs: 0, retType: 'float' },
  'ta.trix': { minArgs: 1, maxArgs: 2, retType: 'float' },
  'ta.cmo': { minArgs: 1, maxArgs: 2, retType: 'float' },
  'ta.ppo': { minArgs: 1, maxArgs: 4, retType: 'tuple' },
  'ta.cmf': { minArgs: 0, maxArgs: 1, retType: 'float' },
  'ta.adl': { minArgs: 0, maxArgs: 0, retType: 'float' },
  'ta.pvt': { minArgs: 0, maxArgs: 0, retType: 'float' },
  'ta.bop': { minArgs: 0, maxArgs: 0, retType: 'float' },

  // Math & NaN helpers
  'math.abs': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'math.max': { minArgs: 1, maxArgs: 32, retType: 'float' },
  'math.min': { minArgs: 1, maxArgs: 32, retType: 'float' },
  'math.sqrt': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'math.pow': { minArgs: 2, maxArgs: 2, retType: 'float' },
  'math.log': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'math.log10': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'math.exp': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'math.round': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'math.floor': { minArgs: 1, maxArgs: 1, retType: 'int' },
  'math.ceil': { minArgs: 1, maxArgs: 1, retType: 'int' },
  'math.sin': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'math.cos': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'math.tan': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'math.asin': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'math.acos': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'math.atan': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'math.sign': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'math.avg': { minArgs: 1, maxArgs: 32, retType: 'float' },
  'math.sum': { minArgs: 1, maxArgs: 32, retType: 'float' },
  'math.clamp': { minArgs: 3, maxArgs: 3, retType: 'float' },
  'math.is_na': { minArgs: 1, maxArgs: 1, retType: 'bool' },
  'math.nz': { minArgs: 1, maxArgs: 2, retType: 'float' },
  na: { minArgs: 1, maxArgs: 1, retType: 'bool' },
  nz: { minArgs: 1, maxArgs: 2, retType: 'unknown' },
  fixnan: { minArgs: 1, maxArgs: 1, retType: 'float' },

  // String
  'str.tostring': { minArgs: 1, maxArgs: 2, retType: 'string' },
  'str.format': { minArgs: 1, maxArgs: 16, retType: 'string' },
  'str.length': { minArgs: 1, maxArgs: 1, retType: 'int' },
  'str.contains': { minArgs: 2, maxArgs: 2, retType: 'bool' },
  'str.upper': { minArgs: 1, maxArgs: 1, retType: 'string' },
  'str.lower': { minArgs: 1, maxArgs: 1, retType: 'string' },
  'str.split': { minArgs: 2, maxArgs: 2, retType: 'array' },
  'str.replace': { minArgs: 3, maxArgs: 4, retType: 'string' },

  // Color
  'color.new': { minArgs: 1, maxArgs: 2, retType: 'color' },
  'color.rgb': { minArgs: 3, maxArgs: 4, retType: 'color' },

  // Visuals & Drawings
  plot: { minArgs: 1, maxArgs: 8, retType: 'plot' },
  hline: { minArgs: 1, maxArgs: 8, retType: 'string' },
  plot_shape: { minArgs: 1, maxArgs: 8, retType: 'bool' },
  plotshape: { minArgs: 1, maxArgs: 8, retType: 'bool' },
  fill: { minArgs: 2, maxArgs: 6, retType: 'void' },
  bgcolor: { minArgs: 1, maxArgs: 3, retType: 'void' },
  barcolor: { minArgs: 1, maxArgs: 3, retType: 'void' },
  alert: { minArgs: 1, maxArgs: 4, retType: 'bool' },

  'draw.box': { minArgs: 0, maxArgs: 18, retType: 'box' },
  'box.new': { minArgs: 0, maxArgs: 18, retType: 'box' },
  'box.delete': { minArgs: 1, maxArgs: 1, retType: 'void' },
  'box.copy': { minArgs: 1, maxArgs: 1, retType: 'box' },
  'box.set_left': { minArgs: 2, maxArgs: 2, retType: 'void' },
  'box.set_right': { minArgs: 2, maxArgs: 2, retType: 'void' },
  'box.set_top': { minArgs: 2, maxArgs: 2, retType: 'void' },
  'box.set_bottom': { minArgs: 2, maxArgs: 2, retType: 'void' },
  'box.set_lefttop': { minArgs: 3, maxArgs: 3, retType: 'void' },
  'box.set_rightbottom': { minArgs: 3, maxArgs: 3, retType: 'void' },
  'box.set_bgcolor': { minArgs: 2, maxArgs: 2, retType: 'void' },
  'box.set_border_color': { minArgs: 2, maxArgs: 2, retType: 'void' },
  'box.set_border_width': { minArgs: 2, maxArgs: 2, retType: 'void' },
  'box.set_border_style': { minArgs: 2, maxArgs: 2, retType: 'void' },
  'box.set_extend': { minArgs: 2, maxArgs: 2, retType: 'void' },
  'box.set_text': { minArgs: 2, maxArgs: 2, retType: 'void' },
  'box.set_text_color': { minArgs: 2, maxArgs: 2, retType: 'void' },
  'box.get_top': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'box.get_bottom': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'box.get_left': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'box.get_right': { minArgs: 1, maxArgs: 1, retType: 'float' },

  'draw.line': { minArgs: 0, maxArgs: 12, retType: 'line' },
  'line.new': { minArgs: 0, maxArgs: 12, retType: 'line' },
  'line.delete': { minArgs: 1, maxArgs: 1, retType: 'void' },
  'line.copy': { minArgs: 1, maxArgs: 1, retType: 'line' },
  'line.set_xy1': { minArgs: 3, maxArgs: 3, retType: 'void' },
  'line.set_xy2': { minArgs: 3, maxArgs: 3, retType: 'void' },
  'line.set_x1': { minArgs: 2, maxArgs: 2, retType: 'void' },
  'line.set_y1': { minArgs: 2, maxArgs: 2, retType: 'void' },
  'line.set_x2': { minArgs: 2, maxArgs: 2, retType: 'void' },
  'line.set_y2': { minArgs: 2, maxArgs: 2, retType: 'void' },
  'line.set_color': { minArgs: 2, maxArgs: 2, retType: 'void' },
  'line.set_width': { minArgs: 2, maxArgs: 2, retType: 'void' },
  'line.set_style': { minArgs: 2, maxArgs: 2, retType: 'void' },
  'line.set_extend': { minArgs: 2, maxArgs: 2, retType: 'void' },
  'line.get_x1': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'line.get_y1': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'line.get_x2': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'line.get_y2': { minArgs: 1, maxArgs: 1, retType: 'float' },

  'draw.label': { minArgs: 0, maxArgs: 12, retType: 'label' },
  'label.new': { minArgs: 0, maxArgs: 12, retType: 'label' },
  'label.delete': { minArgs: 1, maxArgs: 1, retType: 'void' },
  'label.copy': { minArgs: 1, maxArgs: 1, retType: 'label' },
  'label.set_xy': { minArgs: 3, maxArgs: 3, retType: 'void' },
  'label.set_x': { minArgs: 2, maxArgs: 2, retType: 'void' },
  'label.set_y': { minArgs: 2, maxArgs: 2, retType: 'void' },
  'label.set_text': { minArgs: 2, maxArgs: 2, retType: 'void' },
  'label.set_color': { minArgs: 2, maxArgs: 2, retType: 'void' },
  'label.set_textcolor': { minArgs: 2, maxArgs: 2, retType: 'void' },
  'label.set_text_color': { minArgs: 2, maxArgs: 2, retType: 'void' },
  'label.set_style': { minArgs: 2, maxArgs: 2, retType: 'void' },
  'label.set_size': { minArgs: 2, maxArgs: 2, retType: 'void' },
  'label.get_x': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'label.get_y': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'label.get_text': { minArgs: 1, maxArgs: 1, retType: 'string' },

  'draw.table': { minArgs: 0, maxArgs: 10, retType: 'table' },
  'table.new': { minArgs: 0, maxArgs: 10, retType: 'table' },
  'table.delete': { minArgs: 1, maxArgs: 1, retType: 'void' },
  'draw.table_cell': { minArgs: 4, maxArgs: 10, retType: 'table' },
  'table.cell': { minArgs: 4, maxArgs: 10, retType: 'table' },

  'draw.polyline': { minArgs: 1, maxArgs: 10, retType: 'polyline' },
  'polyline.new': { minArgs: 1, maxArgs: 10, retType: 'polyline' },
  'polyline.delete': { minArgs: 1, maxArgs: 1, retType: 'void' },
  'chart.point.new': { minArgs: 2, maxArgs: 2, retType: 'unknown' },
  'chart.point.from_time': { minArgs: 2, maxArgs: 2, retType: 'unknown' },

  'draw.delete': { minArgs: 1, maxArgs: 1, retType: 'void' },
  'draw.delete_all': { minArgs: 0, maxArgs: 1, retType: 'void' },
  'draw.copy': { minArgs: 1, maxArgs: 1, retType: 'unknown' },

  'log.info': { minArgs: 1, maxArgs: 8, retType: 'void' },
  'log.warn': { minArgs: 1, maxArgs: 8, retType: 'void' },
  'log.error': { minArgs: 1, maxArgs: 8, retType: 'void' },

  // M3: Multi-Symbol / Multi-Timeframe Data & Metadata
  'request.security': { minArgs: 3, maxArgs: 4, retType: 'float' },
  'request.bars': { minArgs: 3, maxArgs: 4, retType: 'float' },
  'request.tick': { minArgs: 1, maxArgs: 2, retType: 'float' },

  'syminfo.ticker': { minArgs: 0, maxArgs: 0, retType: 'string' },
  'symbol.name': { minArgs: 0, maxArgs: 0, retType: 'string' },
  'syminfo.basecurrency': { minArgs: 0, maxArgs: 0, retType: 'string' },
  'symbol.base_currency': { minArgs: 0, maxArgs: 0, retType: 'string' },
  'syminfo.currency': { minArgs: 0, maxArgs: 0, retType: 'string' },
  'symbol.quote_currency': { minArgs: 0, maxArgs: 0, retType: 'string' },
  'syminfo.mintick': { minArgs: 0, maxArgs: 0, retType: 'float' },
  'symbol.tick_size': { minArgs: 0, maxArgs: 0, retType: 'float' },
  'syminfo.pointvalue': { minArgs: 0, maxArgs: 0, retType: 'float' },
  'symbol.contract_size': { minArgs: 0, maxArgs: 0, retType: 'float' },
  'symbol.digits': { minArgs: 0, maxArgs: 0, retType: 'int' },
  'symbol.min_lot': { minArgs: 0, maxArgs: 0, retType: 'float' },
  'symbol.max_lot': { minArgs: 0, maxArgs: 0, retType: 'float' },
  'symbol.lot_step': { minArgs: 0, maxArgs: 0, retType: 'float' },
  'symbol.spread': { minArgs: 0, maxArgs: 0, retType: 'float' },
  'symbol.point': { minArgs: 0, maxArgs: 0, retType: 'float' },
  'symbol.tick_value': { minArgs: 0, maxArgs: 0, retType: 'float' },
  'symbol.stops_level': { minArgs: 0, maxArgs: 0, retType: 'int' },
  'symbol.freeze_level': { minArgs: 0, maxArgs: 0, retType: 'int' },
  'symbol.volume_limit': { minArgs: 0, maxArgs: 0, retType: 'float' },
  'symbol.margin_currency': { minArgs: 0, maxArgs: 0, retType: 'string' },
  'symbol.calc_mode': { minArgs: 0, maxArgs: 0, retType: 'string' },
  'symbol.swap_long': { minArgs: 0, maxArgs: 0, retType: 'float' },
  'symbol.swap_short': { minArgs: 0, maxArgs: 0, retType: 'float' },
  'symbol.commission_per_lot': { minArgs: 0, maxArgs: 0, retType: 'float' },
  'symbol.normalize_price': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'symbol.normalize_volume': { minArgs: 1, maxArgs: 1, retType: 'float' },

  'timeframe.period': { minArgs: 0, maxArgs: 0, retType: 'string' },
  'timeframe.current': { minArgs: 0, maxArgs: 0, retType: 'string' },
  'timeframe.in_seconds': { minArgs: 0, maxArgs: 1, retType: 'int' },
  'timeframe.isintraday': { minArgs: 0, maxArgs: 1, retType: 'bool' },
  'timeframe.isdaily': { minArgs: 0, maxArgs: 1, retType: 'bool' },
  'timeframe.isweekly': { minArgs: 0, maxArgs: 1, retType: 'bool' },
  'timeframe.ismonthly': { minArgs: 0, maxArgs: 1, retType: 'bool' },

  'time.year': { minArgs: 0, maxArgs: 1, retType: 'int' },
  'time.month': { minArgs: 0, maxArgs: 1, retType: 'int' },
  'time.day': { minArgs: 0, maxArgs: 1, retType: 'int' },
  'time.dayofweek': { minArgs: 0, maxArgs: 1, retType: 'int' },
  'time.hour': { minArgs: 0, maxArgs: 1, retType: 'int' },
  'time.minute': { minArgs: 0, maxArgs: 1, retType: 'int' },
  'time.second': { minArgs: 0, maxArgs: 1, retType: 'int' },
  'session.in_range': { minArgs: 1, maxArgs: 3, retType: 'bool' },
  'timer.now': { minArgs: 0, maxArgs: 0, retType: 'int' },

  // M4: Full EA Ticket Enumeration, Account Metadata & Trade Events
  'position.total': { minArgs: 0, maxArgs: 1, retType: 'int' },
  'position.list': { minArgs: 0, maxArgs: 3, retType: 'array' },
  'position.ticket': { minArgs: 1, maxArgs: 2, retType: 'int' },
  'position.ticket_id': { minArgs: 1, maxArgs: 2, retType: 'string' },
  'position.ticket_str': { minArgs: 1, maxArgs: 2, retType: 'string' },
  'position.select_by_index': { minArgs: 1, maxArgs: 2, retType: 'int' },
  'position.symbol': { minArgs: 1, maxArgs: 1, retType: 'string' },
  'position.side': { minArgs: 1, maxArgs: 1, retType: 'string' },
  'position.volume': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'position.open_price': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'position.current_price': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'position.sl': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'position.tp': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'position.profit': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'position.swap': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'position.commission': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'position.magic': { minArgs: 1, maxArgs: 1, retType: 'int' },
  'position.comment': { minArgs: 1, maxArgs: 1, retType: 'string' },
  'position.open_time': { minArgs: 1, maxArgs: 1, retType: 'int' },
  'position.is_owned': { minArgs: 1, maxArgs: 1, retType: 'bool' },
  'position.version': { minArgs: 0, maxArgs: 0, retType: 'int' },
  'position.snapshot_age_ms': { minArgs: 0, maxArgs: 0, retType: 'float' },

  'basket.count': { minArgs: 1, maxArgs: 3, retType: 'int' },
  'basket.volume': { minArgs: 1, maxArgs: 3, retType: 'float' },
  'basket.profit': { minArgs: 1, maxArgs: 3, retType: 'float' },
  'basket.net_profit': { minArgs: 1, maxArgs: 3, retType: 'float' },
  'basket.avg_price': { minArgs: 1, maxArgs: 3, retType: 'float' },
  'basket.highest_price': { minArgs: 1, maxArgs: 3, retType: 'float' },
  'basket.lowest_price': { minArgs: 1, maxArgs: 3, retType: 'float' },
  'basket.gross_volume': { minArgs: 0, maxArgs: 2, retType: 'float' },
  'basket.net_volume': { minArgs: 0, maxArgs: 2, retType: 'float' },
  'basket.oldest_ticket': { minArgs: 1, maxArgs: 3, retType: 'string' },
  'basket.worst_loss_ticket': { minArgs: 1, maxArgs: 3, retType: 'string' },

  'order.total': { minArgs: 0, maxArgs: 1, retType: 'int' },
  'order.list': { minArgs: 0, maxArgs: 3, retType: 'array' },
  'order.ticket': { minArgs: 1, maxArgs: 2, retType: 'int' },
  'order.ticket_id': { minArgs: 1, maxArgs: 2, retType: 'string' },
  'order.ticket_str': { minArgs: 1, maxArgs: 2, retType: 'string' },
  'order.symbol': { minArgs: 1, maxArgs: 1, retType: 'string' },
  'order.type': { minArgs: 1, maxArgs: 1, retType: 'string' },
  'order.volume': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'order.price': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'order.sl': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'order.tp': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'order.magic': { minArgs: 1, maxArgs: 1, retType: 'int' },
  'order.comment': { minArgs: 1, maxArgs: 1, retType: 'string' },
  'order.setup_time': { minArgs: 1, maxArgs: 1, retType: 'int' },
  'order.expiration': { minArgs: 1, maxArgs: 1, retType: 'int' },

  'account.currency': { minArgs: 0, maxArgs: 0, retType: 'string' },
  'account.leverage': { minArgs: 0, maxArgs: 0, retType: 'float' },
  'account.margin_level': { minArgs: 0, maxArgs: 0, retType: 'float' },
  'account.stop_out_level': { minArgs: 0, maxArgs: 0, retType: 'float' },
  'account.is_demo': { minArgs: 0, maxArgs: 0, retType: 'bool' },
  'account.is_hedging': { minArgs: 0, maxArgs: 0, retType: 'bool' },
  'account.trade_allowed': { minArgs: 0, maxArgs: 0, retType: 'bool' },
  'account.algo_allowed': { minArgs: 0, maxArgs: 0, retType: 'bool' },

  'trade.event_type': { minArgs: 0, maxArgs: 0, retType: 'string' },
  'trade.event_ticket': { minArgs: 0, maxArgs: 0, retType: 'int' },
  'trade.event_symbol': { minArgs: 0, maxArgs: 0, retType: 'string' },
  'trade.event_volume': { minArgs: 0, maxArgs: 0, retType: 'float' },
  'trade.event_price': { minArgs: 0, maxArgs: 0, retType: 'float' },
  'trade.event_profit': { minArgs: 0, maxArgs: 0, retType: 'float' },
  'trade.event_comment': { minArgs: 0, maxArgs: 0, retType: 'string' },

  // OBC1 v2.2 Trading API 2.0: Execution Results, History & Instrument Calc
  'trade.last_intent_id': { minArgs: 0, maxArgs: 0, retType: 'string' },
  'trade.result_status': { minArgs: 1, maxArgs: 1, retType: 'string' },
  'trade.result_ticket': { minArgs: 1, maxArgs: 1, retType: 'string' },
  'trade.result_deal_ticket': { minArgs: 1, maxArgs: 1, retType: 'string' },
  'trade.result_filled_volume': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'trade.result_remaining_volume': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'trade.result_price': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'trade.result_reject_code': { minArgs: 1, maxArgs: 1, retType: 'string' },
  'trade.result_reject_reason': { minArgs: 1, maxArgs: 1, retType: 'string' },
  'trade.result_latency_ms': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'trade.calc_margin': { minArgs: 2, maxArgs: 3, retType: 'float' },
  'trade.calc_profit': { minArgs: 4, maxArgs: 4, retType: 'float' },
  'trade.calc_lots_by_risk': { minArgs: 2, maxArgs: 3, retType: 'float' },

  'history.order_total': { minArgs: 0, maxArgs: 1, retType: 'int' },
  'history.order_ticket': { minArgs: 1, maxArgs: 2, retType: 'string' },
  'history.order_by_coid': { minArgs: 1, maxArgs: 1, retType: 'string' },
  'history.order_status': { minArgs: 1, maxArgs: 1, retType: 'string' },
  'history.order_filled_volume': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'history.order_remaining_volume': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'history.order_price': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'history.order_reject_code': { minArgs: 1, maxArgs: 1, retType: 'string' },
  'history.order_reject_reason': { minArgs: 1, maxArgs: 1, retType: 'string' },

  'history.deal_total': { minArgs: 0, maxArgs: 1, retType: 'int' },
  'history.deal_ticket': { minArgs: 1, maxArgs: 2, retType: 'string' },
  'history.deal_symbol': { minArgs: 1, maxArgs: 1, retType: 'string' },
  'history.deal_side': { minArgs: 1, maxArgs: 1, retType: 'string' },
  'history.deal_volume': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'history.deal_price': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'history.deal_profit': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'history.deal_commission': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'history.deal_swap': { minArgs: 1, maxArgs: 1, retType: 'float' },
  'history.deal_time': { minArgs: 1, maxArgs: 1, retType: 'int' },
  'history.deal_magic': { minArgs: 1, maxArgs: 1, retType: 'int' },
};

const INPUT_TYPE_TO_STATIC: Record<string, StaticType> = {
  'input.int': 'int',
  'input.float': 'float',
  'input.bool': 'bool',
  'input.string': 'string',
  'input.color': 'color',
  'input.source': 'float',
  'input.timeframe': 'string',
  'input.symbol': 'string',
  'input.enum': 'string',
};

const KNOWN_TRADE_BUILTINS = new Set([
  'trade.buy', 'trade.sell',
  'trade.buy_limit', 'trade.sell_limit',
  'trade.buy_stop', 'trade.sell_stop',
  'trade.buy_stop_limit', 'trade.sell_stop_limit',
  'trade.modify', 'trade.modify_position', 'trade.modify_order', 'trade.modify_ticket',
  'trade.close', 'trade.close_ticket', 'trade.close_partial', 'trade.close_side', 'trade.close_by', 'trade.close_all',
  'trade.cancel', 'trade.cancel_order', 'trade.cancel_ticket', 'trade.cancel_all',
  'trade.trail_stop', 'trade.break_even',
]);

interface ControlTarget {
  kind: 'loop' | 'switch';
  breakJumps: number[];
  continueJumps: number[];
}

interface DeclaredVarMeta {
  name: string;
  line: number;
  col: number;
  isConst: boolean;
  isState: boolean;
}

function slugifyInputId(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

class Emitter {
  readonly instructions: Array<[number, number, number, number, number, number]> = [];
  readonly consts: unknown[] = [];
  private readonly constMap = new Map<string, number>();
  private readonly vars = new Map<string, number>();
  private nextVarSlot = 0;
  private readonly states = new Map<string, number>();
  private readonly seriesMap = new Map<string, number>();
  private readonly userFns = new Map<string, { idx: number; decl: FnDecl }>();
  private readonly inputs: Rx5ManifestInput[] = [];
  private readonly inputSet = new Set<string>();
  private readonly resolvedInputIds = new WeakMap<Expr, string>();
  private anonInputCounter = 0;
  private tempCounter = 0;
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
  private readonly knownCollectionVars = new Set<string>();
  private readonly currentFnParamVars = new Set<string>();
  private currentFnDecl: FnDecl | null = null;
  private readonly varTypes = new Map<string, StaticType>();
  private readonly stateTypes = new Map<string, StaticType>();
  private readonly constVars = new Set<string>();
  private readonly declaredVars: DeclaredVarMeta[] = [];
  private readonly readVars = new Set<string>();
  private readonly controlStack: ControlTarget[] = [];
  private readonly constStringValues = new Map<string, string>();
  readonly requiredSymbols: string[] = [];
  readonly requiredTfs: string[] = [];
  private readonly requiredSymbolSet = new Set<string>();
  private readonly requiredTfSet = new Set<string>();
  private readonly fnUsesSecurity = new Set<string>();
  private securityNestingDepth = 0;
  requestsHistory = false;

  constructor(
    private readonly mode: OrrnnScriptMode,
    private readonly overlay: boolean,
    private readonly diagnostics: OrrnnDiagnostic[],
    private readonly fnDecls: FnDecl[],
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
    const existing = this.vars.get(name);
    if (existing !== undefined) return existing;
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

  private inferExprType(expr: Expr): StaticType {
    switch (expr.kind) {
      case 'lit': {
        if (typeof expr.value === 'boolean') return 'bool';
        if (typeof expr.value === 'string') return expr.value.startsWith('#') ? 'color' : 'string';
        if (typeof expr.value === 'number') {
          if (Number.isNaN(expr.value)) return 'float';
          return !expr.isFloatLit && Number.isSafeInteger(expr.value) ? 'int' : 'float';
        }
        return 'unknown';
      }
      case 'ident': {
        if (MARKET_FIELDS[expr.name] !== undefined) {
          return expr.name === 'bar_index' || expr.name === 'time' ? 'int' : expr.name === 'is_bar_closed' || expr.name === 'is_realtime' ? 'bool' : 'float';
        }
        if (this.stateTypes.has(expr.name)) return this.stateTypes.get(expr.name)!;
        if (this.varTypes.has(expr.name)) return this.varTypes.get(expr.name)!;
        return 'unknown';
      }
      case 'member': {
        const full = flattenCallee(expr);
        if (full && KNOWN_COLOR_TOKENS[full]) return 'color';
        if (full && ACCOUNT_FIELDS[full] !== undefined) {
          return full === 'position.count' ? 'int' : 'float';
        }
        if (full && READONLY_RUNTIME_PROPS[full]) return READONLY_RUNTIME_PROPS[full].retType;
        return 'unknown';
      }
      case 'unary':
        return expr.op === '!' ? 'bool' : this.inferExprType(expr.expr);
      case 'binary': {
        if (['==', '!=', '<', '<=', '>', '>=', 'and', '&&', 'or', '||'].includes(expr.op)) return 'bool';
        const lt = this.inferExprType(expr.left);
        const rt = this.inferExprType(expr.right);
        if (expr.op === '+' && (lt === 'string' || rt === 'string')) return 'string';
        if (lt === 'int' && rt === 'int' && expr.op !== '/') return 'int';
        if (isNumericType(lt) || isNumericType(rt)) return 'float';
        return 'unknown';
      }
      case 'ternary': {
        const tt = this.inferExprType(expr.thenExpr);
        const et = this.inferExprType(expr.elseExpr);
        if (tt === et) return tt;
        if (isNumericType(tt) && isNumericType(et)) return 'float';
        return 'unknown';
      }
      case 'array':
        return 'tuple';
      case 'index': {
        const tt = this.inferExprType(expr.target);
        if (tt === 'string') return 'string';
        if (tt === 'array' || tt === 'map' || tt === 'tuple') return 'unknown';
        return tt;
      }
      case 'call': {
        const name = flattenCallee(expr.callee);
        if (!name) return 'unknown';
        if (INPUT_TYPE_TO_STATIC[name]) return INPUT_TYPE_TO_STATIC[name];
        const fnEntry = this.userFns.get(name);
        if (fnEntry?.decl.returnType) return fnEntry.decl.returnType;
        const spec = BUILTIN_SPECS[name];
        if (spec) return spec.retType;
        if (KNOWN_TRADE_BUILTINS.has(name)) return 'string';
        return 'unknown';
      }
    }
  }

  private preScanVarTypes(stmts: readonly Stmt[]): void {
    for (const s of stmts) {
      switch (s.kind) {
        case 'let': {
          if (s.names && s.names.length > 0) {
            for (const n of s.names) {
              if (!this.varTypes.has(n)) this.varTypes.set(n, 'unknown');
            }
          } else {
            const inferred = s.typeAnnot ?? this.inferExprType(s.init);
            if (isCollectionLikeType(inferred) || inferred === 'matrix') {
              this.knownCollectionVars.add(s.name);
            }
            if (!this.varTypes.has(s.name)) this.varTypes.set(s.name, inferred);
          }
          break;
        }
        case 'block':
        case 'for':
        case 'for_in':
        case 'while':
          this.preScanVarTypes(s.body);
          break;
        case 'if':
          this.preScanVarTypes(s.thenBody);
          if (s.elseBody) this.preScanVarTypes(s.elseBody);
          break;
        case 'switch':
          for (const c of s.cases) this.preScanVarTypes(c.body);
          break;
      }
    }
  }

  private collectIndexedExprNames(expr: Expr, out: Set<string>, paramSet: Set<string>): void {
    switch (expr.kind) {
      case 'index':
        if (
          expr.target.kind === 'ident' &&
          !this.knownCollectionVars.has(expr.target.name) &&
          !paramSet.has(expr.target.name)
        ) {
          out.add(expr.target.name);
        }
        this.collectIndexedExprNames(expr.target, out, paramSet);
        this.collectIndexedExprNames(expr.index, out, paramSet);
        break;
      case 'member':
        this.collectIndexedExprNames(expr.obj, out, paramSet);
        break;
      case 'unary':
        this.collectIndexedExprNames(expr.expr, out, paramSet);
        break;
      case 'binary':
        this.collectIndexedExprNames(expr.left, out, paramSet);
        this.collectIndexedExprNames(expr.right, out, paramSet);
        break;
      case 'ternary':
        this.collectIndexedExprNames(expr.cond, out, paramSet);
        this.collectIndexedExprNames(expr.thenExpr, out, paramSet);
        this.collectIndexedExprNames(expr.elseExpr, out, paramSet);
        break;
      case 'call':
        this.collectIndexedExprNames(expr.callee, out, paramSet);
        for (const a of expr.args) this.collectIndexedExprNames(a.value, out, paramSet);
        break;
      case 'array':
        for (const item of expr.items) this.collectIndexedExprNames(item, out, paramSet);
        break;
    }
  }

  private collectIndexedStmtNames(stmts: readonly Stmt[], out: Set<string>, paramSet: Set<string>): void {
    for (const s of stmts) {
      switch (s.kind) {
        case 'let':
          this.collectIndexedExprNames(s.init, out, paramSet);
          break;
        case 'assign':
          this.collectIndexedExprNames(s.value, out, paramSet);
          break;
        case 'index_assign':
          this.collectIndexedExprNames(s.target, out, paramSet);
          this.collectIndexedExprNames(s.index, out, paramSet);
          this.collectIndexedExprNames(s.value, out, paramSet);
          break;
        case 'expr':
          this.collectIndexedExprNames(s.expr, out, paramSet);
          break;
        case 'return':
          if (s.expr) this.collectIndexedExprNames(s.expr, out, paramSet);
          break;
        case 'block':
          this.collectIndexedStmtNames(s.body, out, paramSet);
          break;
        case 'if':
          this.collectIndexedExprNames(s.cond, out, paramSet);
          this.collectIndexedStmtNames(s.thenBody, out, paramSet);
          if (s.elseBody) this.collectIndexedStmtNames(s.elseBody, out, paramSet);
          break;
        case 'switch':
          if (s.subject) this.collectIndexedExprNames(s.subject, out, paramSet);
          for (const c of s.cases) {
            for (const v of c.values) this.collectIndexedExprNames(v, out, paramSet);
            this.collectIndexedStmtNames(c.body, out, paramSet);
          }
          break;
        case 'for':
          this.collectIndexedExprNames(s.from, out, paramSet);
          this.collectIndexedExprNames(s.to, out, paramSet);
          this.collectIndexedStmtNames(s.body, out, paramSet);
          break;
        case 'for_in':
          this.collectIndexedExprNames(s.iterable, out, paramSet);
          this.collectIndexedStmtNames(s.body, out, paramSet);
          break;
        case 'while':
          this.collectIndexedExprNames(s.cond, out, paramSet);
          this.collectIndexedStmtNames(s.body, out, paramSet);
          break;
      }
    }
  }

  private resolveInputId(
    expr: Expr,
    args: Array<{ name?: string; value: Expr }>,
    preferredVarName?: string,
  ): string {
    const cached = this.resolvedInputIds.get(expr);
    if (cached !== undefined) return cached;

    let candidate: string | undefined;
    const idArg = args.find((a) => a.name === 'id')?.value;
    if (idArg?.kind === 'lit' && typeof idArg.value === 'string' && idArg.value.trim().length > 0) {
      candidate = idArg.value.trim();
    } else if (preferredVarName) {
      candidate = preferredVarName;
    } else {
      const titleArg = args.find((a) => a.name === 'title')?.value;
      if (titleArg?.kind === 'lit' && typeof titleArg.value === 'string') {
        const slug = slugifyInputId(titleArg.value);
        if (slug.length > 0) candidate = slug;
      }
    }

    let finalId = candidate ?? `input_${++this.anonInputCounter}`;
    while (this.inputSet.has(finalId)) {
      finalId = `${candidate ?? 'input'}_${++this.anonInputCounter}`;
    }
    this.resolvedInputIds.set(expr, finalId);
    return finalId;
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
    const extractNumLit = (e: Expr): number | undefined => {
      if (e.kind === 'lit' && typeof e.value === 'number' && !Number.isNaN(e.value)) {
        return e.value;
      }
      if (e.kind === 'unary' && e.expr.kind === 'lit' && typeof e.expr.value === 'number' && !Number.isNaN(e.expr.value)) {
        if (e.op === '-') return -e.expr.value;
        if (e.op === '+') return e.expr.value;
      }
      return undefined;
    };

    const defArg = args.find((a) => !a.name || a.name === 'defval')?.value;
    let defval: number | boolean | string = inputType === 'bool' ? false : inputType === 'int' || inputType === 'float' ? 0 : '';
    if (defArg?.kind === 'lit' && defArg.value !== null && !Number.isNaN(defArg.value)) {
      defval = defArg.value as number | boolean | string;
    } else if (defArg) {
      const numLit = extractNumLit(defArg);
      if (numLit !== undefined) {
        defval = numLit;
      } else if (defArg.kind === 'ident') {
        defval = defArg.name;
      } else {
        const colorToken = flattenCallee(defArg);
        if (colorToken && KNOWN_COLOR_TOKENS[colorToken]) {
          defval = KNOWN_COLOR_TOKENS[colorToken];
        }
      }
    }

    let title = id;
    let hasNamedTitle = false;
    let min: number | undefined;
    let max: number | undefined;
    let step: number | undefined;
    let options: string[] | undefined;
    let group: string | undefined;
    let tooltip: string | undefined;
    let unit: string | undefined;

    for (let ai = 0; ai < args.length; ai++) {
      const arg = args[ai];
      if (arg.name === 'title' && arg.value.kind === 'lit' && typeof arg.value.value === 'string') {
        title = arg.value.value;
        hasNamedTitle = true;
      } else if (!arg.name && ai === 1 && arg.value.kind === 'lit' && typeof arg.value.value === 'string') {
        if (!hasNamedTitle) title = arg.value.value;
      } else if (!arg.name && ai === 1 && arg.value.kind === 'array' && inputType === 'enum') {
        options = arg.value.items
          .filter((item): item is Extract<Expr, { kind: 'lit' }> => item.kind === 'lit')
          .map((item) => String(item.value));
      } else if (arg.name === 'min' || arg.name === 'minval') {
        const n = extractNumLit(arg.value);
        if (n !== undefined) min = n;
      } else if (arg.name === 'max' || arg.name === 'maxval') {
        const n = extractNumLit(arg.value);
        if (n !== undefined) max = n;
      } else if (arg.name === 'step') {
        const n = extractNumLit(arg.value);
        if (n !== undefined) step = n;
      } else if (arg.name === 'options' && arg.value.kind === 'array') {
        options = arg.value.items
          .filter((item): item is Extract<Expr, { kind: 'lit' }> => item.kind === 'lit')
          .map((item) => String(item.value));
      } else if (arg.name === 'group' && arg.value.kind === 'lit' && typeof arg.value.value === 'string') {
        const trimmed = arg.value.value.trim();
        if (trimmed.length > 0) group = trimmed;
      } else if (arg.name === 'tooltip' && arg.value.kind === 'lit' && typeof arg.value.value === 'string') {
        const trimmed = arg.value.value.trim();
        if (trimmed.length > 0) tooltip = trimmed;
      } else if (arg.name === 'description' && arg.value.kind === 'lit' && typeof arg.value.value === 'string') {
        const trimmed = arg.value.value.trim();
        if (trimmed.length > 0 && tooltip === undefined) tooltip = trimmed;
      } else if (arg.name === 'unit' && arg.value.kind === 'lit' && typeof arg.value.value === 'string') {
        const trimmed = arg.value.value.trim();
        if (trimmed.length > 0) unit = trimmed;
      }
    }

    if (!this.inputSet.has(id)) {
      this.inputSet.add(id);
      const entry: Rx5ManifestInput = {
        id,
        title,
        type: inputType,
        defval,
        min,
        max,
        step,
        options,
        optimizable: inputType === 'int' || inputType === 'float',
      };
      if (group !== undefined) entry.group = group;
      if (tooltip !== undefined) entry.tooltip = tooltip;
      if (unit !== undefined) entry.unit = unit;
      this.inputs.push(entry);
    }
    return defval;
  }

  private emitInputExpr(
    expr: Extract<Expr, { kind: 'call' }>,
    callName: string,
    dstReg: number,
    preferredVarName?: string,
  ): number {
    const inputId = this.resolveInputId(expr, expr.args, preferredVarName);
    const defval = this.registerInput(inputId, callName, expr.args);
    const defConst = this.internConst(defval);
    const idConst = this.internConst(inputId);
    const isSourceFlag = callName === 'input.source' ? 1 : 0;
    this.emit(Op.LOAD_CONST, dstReg, defConst);
    this.emit(Op.LOAD_INPUT, dstReg, idConst, isSourceFlag);
    return dstReg;
  }

  compileAll(program: ParsedProgram): CompiledBytecodeProgram {
    for (let idx = 0; idx < this.fnDecls.length; idx++) {
      this.userFns.set(this.fnDecls[idx].name, { idx, decl: this.fnDecls[idx] });
    }

    // Pre-scan variable types so collection variables never accidentally bind as SERIES_REF
    this.preScanVarTypes(program.stateStmts);
    this.preScanVarTypes(program.initStmts);
    this.preScanVarTypes(program.barStmts);
    this.preScanVarTypes(program.tickStmts);
    this.preScanVarTypes(program.deinitStmts);
    this.preScanVarTypes(program.timerStmts);
    this.preScanVarTypes(program.tradeStmts);

    this.indexedSeriesNames.clear();
    const emptyParams = new Set<string>();
    this.collectIndexedStmtNames(program.stateStmts, this.indexedSeriesNames, emptyParams);
    this.collectIndexedStmtNames(program.initStmts, this.indexedSeriesNames, emptyParams);
    this.collectIndexedStmtNames(program.barStmts, this.indexedSeriesNames, emptyParams);
    this.collectIndexedStmtNames(program.tickStmts, this.indexedSeriesNames, emptyParams);
    this.collectIndexedStmtNames(program.deinitStmts, this.indexedSeriesNames, emptyParams);
    this.collectIndexedStmtNames(program.timerStmts, this.indexedSeriesNames, emptyParams);
    this.collectIndexedStmtNames(program.tradeStmts, this.indexedSeriesNames, emptyParams);
    for (const fn of program.functions) {
      const pSet = new Set(fn.params.map((p) => p.name));
      this.collectIndexedStmtNames(fn.body, this.indexedSeriesNames, pSet);
    }

    // Pass 1: register state variables
    for (const stmt of program.stateStmts) {
      if (stmt.kind === 'let') {
        if (!this.states.has(stmt.name)) {
          this.states.set(stmt.name, this.states.size);
        }
        const inferred = stmt.typeAnnot ?? this.inferExprType(stmt.init);
        this.stateTypes.set(stmt.name, inferred);
        if (isCollectionLikeType(inferred) || inferred === 'matrix') {
          this.knownCollectionVars.add(stmt.name);
        }
        if (stmt.isConst) this.constVars.add(stmt.name);
      }
    }

    // Pass 1b: pre-register top-level constants and inputs so user functions can reference them
    for (const stmt of program.initStmts) {
      if (stmt.kind === 'let') {
        this.getOrAllocVar(stmt.name);
        const inferred =
          stmt.typeAnnot ??
          (isInputCall(stmt.init) && stmt.init.kind === 'call'
            ? (INPUT_TYPE_TO_STATIC[flattenCallee(stmt.init.callee) ?? ''] ?? 'unknown')
            : this.inferExprType(stmt.init));
        this.varTypes.set(stmt.name, inferred);
        if (stmt.isConst) {
          this.constVars.add(stmt.name);
          if (stmt.init.kind === 'lit' && typeof stmt.init.value === 'string') {
            this.constStringValues.set(stmt.name, stmt.init.value);
          }
        }
      }
    }

    let changedSec = true;
    while (changedSec) {
      changedSec = false;
      for (const fn of program.functions) {
        if (!this.fnUsesSecurity.has(fn.name) && stmtsUseSecurityRequest(fn.body, this.fnUsesSecurity)) {
          this.fnUsesSecurity.add(fn.name);
          changedSec = true;
        }
      }
    }

    // Pass 2: compile functions (binding parameter names cleanly in isolated slots)
    const functions: CompiledFunctionMeta[] = [];
    const startJump = this.emit(Op.JMP, 0);
    for (let idx = 0; idx < program.functions.length; idx++) {
      const fn = program.functions[idx];
      const savedVars = new Map(this.vars);
      const savedVarTypes = new Map(this.varTypes);
      const savedParams = new Set(this.currentFnParamVars);
      const savedFn = this.currentFnDecl;

      this.currentFnDecl = fn;
      this.currentFnParamVars.clear();
      const paramSlots: number[] = [];
      for (const p of fn.params) {
        const slot = this.allocFreshVarSlot(`__fn_${fn.name}_${p.name}`);
        this.vars.set(p.name, slot);
        this.varTypes.set(p.name, p.typeAnnot ?? 'unknown');
        this.currentFnParamVars.add(p.name);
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
      this.varTypes.clear();
      savedVarTypes.forEach((v, k) => this.varTypes.set(k, v));
      this.currentFnParamVars.clear();
      savedParams.forEach((p) => this.currentFnParamVars.add(p));
      this.currentFnDecl = savedFn;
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

    let deinitPc = -1;
    if (program.deinitStmts.length > 0) {
      deinitPc = this.instructions.length;
      this.compileStmts(program.deinitStmts, false);
      this.emit(Op.HALT);
    }

    let timerPc = -1;
    if (program.timerStmts.length > 0) {
      timerPc = this.instructions.length;
      this.compileStmts(program.timerStmts, false);
      this.emit(Op.HALT);
    }

    let tradePc = -1;
    if (program.tradeStmts.length > 0) {
      tradePc = this.instructions.length;
      this.compileStmts(program.tradeStmts, false);
      this.emit(Op.HALT);
    }

    // Unused variable warnings (skip _-prefixed discards)
    for (const decl of this.declaredVars) {
      if (!decl.name.startsWith('_') && !this.readVars.has(decl.name)) {
        this.diagnostics.push({
          code: 'ORR2101',
          severity: 'warning',
          message: `Unused ${decl.isConst ? 'constant' : 'variable'} '${decl.name}'`,
          line: decl.line,
          column: decl.col,
        });
      }
    }

    return {
      magic: OBC_MAGIC,
      registerCount: this.maxReg + 8,
      varCount: this.nextVarSlot,
      stateCount: this.states.size,
      stateInitPc,
      initPc,
      barPc,
      tickPc,
      deinitPc,
      timerPc,
      tradePc,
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

  private checkAssignedType(
    expected: StaticType | undefined,
    actualExpr: Expr,
    line: number,
    col: number,
    contextLabel: string,
  ): void {
    if (!expected || expected === 'unknown') return;
    const actual = this.inferExprType(actualExpr);
    const compat = checkTypeCompatibility(expected, actual);
    if (compat === 'error') {
      this.diagnostics.push({
        code: 'ORR2007',
        severity: 'error',
        message: `Type mismatch in ${contextLabel}: expected '${expected}', got '${actual}'`,
        line,
        column: col,
      });
    } else if (compat === 'warn') {
      this.diagnostics.push({
        code: 'ORR2103',
        severity: 'warning',
        message: `Implicit narrowing/conversion in ${contextLabel}: '${actual}' assigned to '${expected}'`,
        line,
        column: col,
      });
    }
  }

  private compileStmts(stmts: Stmt[], isStateBlock: boolean): void {
    let terminated = false;
    let warnedUnreachable = false;
    for (const stmt of stmts) {
      if (terminated && !warnedUnreachable) {
        warnedUnreachable = true;
        this.diagnostics.push({
          code: 'ORR2102',
          severity: 'warning',
          message: 'Unreachable code after control-flow exit',
          line: stmt.line,
          column: stmt.col,
        });
      }
      this.compileStmt(stmt, isStateBlock);
      if (stmt.kind === 'return' || stmt.kind === 'break' || stmt.kind === 'continue') {
        terminated = true;
      }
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
          const slot = this.getOrAllocVar(stmt.name);
          const reg = this.allocReg();
          this.emitInputExpr(stmt.init, callName, reg, stmt.name);
          this.emit(Op.STORE_VAR, slot, reg);
          const inferred = stmt.typeAnnot ?? INPUT_TYPE_TO_STATIC[callName] ?? 'unknown';
          this.varTypes.set(stmt.name, inferred);
          if (stmt.isConst) this.constVars.add(stmt.name);
          this.declaredVars.push({
            name: stmt.name,
            line: stmt.line,
            col: stmt.col,
            isConst: Boolean(stmt.isConst),
            isState: isStateBlock,
          });
          if (this.indexedSeriesNames.has(stmt.name)) {
            const seriesSlot = this.getOrAllocSeries(stmt.name);
            this.emit(Op.SERIES_PUSH, seriesSlot, reg);
          }
          break;
        }

        if (stmt.typeAnnot) {
          this.checkAssignedType(stmt.typeAnnot, stmt.init, stmt.line, stmt.col, `declaration of '${stmt.name}'`);
        }

        const valReg = this.compileExpr(stmt.init);
        if (stmt.names && stmt.names.length > 0) {
          for (let i = 0; i < stmt.names.length; i++) {
            const name = stmt.names[i];
            const slot = this.getOrAllocVar(name);
            const propReg = this.allocReg();
            this.emit(Op.TUPLE_GET, propReg, valReg, i);
            this.emit(Op.STORE_VAR, slot, propReg);
            this.varTypes.set(name, 'unknown');
            this.declaredVars.push({
              name,
              line: stmt.line,
              col: stmt.col,
              isConst: false,
              isState: isStateBlock,
            });
            if (this.indexedSeriesNames.has(name)) {
              const seriesSlot = this.getOrAllocSeries(name);
              this.emit(Op.SERIES_PUSH, seriesSlot, propReg);
            }
          }
          break;
        }

        const resolvedType = stmt.typeAnnot ?? this.inferExprType(stmt.init);
        if (isCollectionLikeType(resolvedType) || resolvedType === 'matrix') {
          this.knownCollectionVars.add(stmt.name);
        }
        if (stmt.isConst) {
          this.constVars.add(stmt.name);
        }
        this.declaredVars.push({
          name: stmt.name,
          line: stmt.line,
          col: stmt.col,
          isConst: Boolean(stmt.isConst),
          isState: isStateBlock,
        });

        if (isStateBlock) {
          const stSlot = this.states.get(stmt.name)!;
          this.stateTypes.set(stmt.name, resolvedType);
          this.emit(Op.STORE_STATE, stSlot, valReg);
        } else {
          const slot = this.getOrAllocVar(stmt.name);
          this.varTypes.set(stmt.name, resolvedType);
          this.emit(Op.STORE_VAR, slot, valReg);
          if (this.indexedSeriesNames.has(stmt.name)) {
            const seriesSlot = this.getOrAllocSeries(stmt.name);
            this.emit(Op.SERIES_PUSH, seriesSlot, valReg);
          }
        }
        break;
      }

      case 'assign': {
        if (this.constVars.has(stmt.name)) {
          this.diagnostics.push({
            code: 'ORR2004',
            severity: 'error',
            message: `Cannot reassign constant '${stmt.name}'`,
            line: stmt.line,
            column: stmt.col,
          });
        }
        const targetType = this.stateTypes.get(stmt.name) ?? this.varTypes.get(stmt.name);
        if (stmt.op === '=' && targetType) {
          this.checkAssignedType(targetType, stmt.value, stmt.line, stmt.col, `assignment to '${stmt.name}'`);
        }

        let rhsReg = this.compileExpr(stmt.value);
        const stSlot = this.states.get(stmt.name);
        if (stmt.op !== '=') {
          this.readVars.add(stmt.name);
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
          if (!isStateBlock && this.indexedSeriesNames.has(stmt.name)) {
            const seriesSlot = this.getOrAllocSeries(stmt.name);
            this.emit(Op.SERIES_PUSH, seriesSlot, rhsReg);
          }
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

      case 'index_assign': {
        const objReg = this.compileExpr(stmt.target);
        const idxReg = this.compileExpr(stmt.index);
        let valReg = this.compileExpr(stmt.value);
        if (stmt.op !== '=') {
          const curReg = this.allocReg();
          this.emit(Op.INDEX_GET, curReg, objReg, idxReg);
          const outReg = this.allocReg();
          const opMap: Record<string, number> = {
            '+=': Op.ADD,
            '-=': Op.SUB,
            '*=': Op.MUL,
            '/=': Op.DIV,
          };
          this.emit(opMap[stmt.op], outReg, curReg, valReg);
          valReg = outReg;
        }
        this.emit(Op.INDEX_SET, objReg, idxReg, valReg);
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

      case 'switch': {
        const subjReg = stmt.subject ? this.compileExpr(stmt.subject) : -1;
        const switchCtrl: ControlTarget = { kind: 'switch', breakJumps: [], continueJumps: [] };
        this.controlStack.push(switchCtrl);

        const armBodyStartPcs: number[] = [];
        const testJumpPcs: Array<{ jmpTrueBodyPc: number; armIdx: number }> = [];
        let defaultArmIdx = -1;

        for (let i = 0; i < stmt.cases.length; i++) {
          const arm = stmt.cases[i];
          if (arm.isDefault) {
            defaultArmIdx = i;
            continue;
          }
          for (const valExpr of arm.values) {
            const vReg = this.compileExpr(valExpr);
            let condReg = vReg;
            if (subjReg >= 0) {
              condReg = this.allocReg();
              this.emit(Op.EQ, condReg, subjReg, vReg);
            }
            const skipNext = this.emit(Op.JMP_FALSE, condReg, 0);
            const jumpArm = this.emit(Op.JMP, 0);
            testJumpPcs.push({ jmpTrueBodyPc: jumpArm, armIdx: i });
            this.patchJump(skipNext, 1, this.instructions.length);
          }
        }

        const jumpDefaultOrEnd = this.emit(Op.JMP, 0);

        const endArmJumps: number[] = [];
        for (let i = 0; i < stmt.cases.length; i++) {
          armBodyStartPcs[i] = this.instructions.length;
          this.compileStmts(stmt.cases[i].body, isStateBlock);
          endArmJumps.push(this.emit(Op.JMP, 0));
        }

        const switchEndPc = this.instructions.length;
        for (const tj of testJumpPcs) {
          this.patchJump(tj.jmpTrueBodyPc, 0, armBodyStartPcs[tj.armIdx]);
        }
        this.patchJump(
          jumpDefaultOrEnd,
          0,
          defaultArmIdx >= 0 ? armBodyStartPcs[defaultArmIdx] : switchEndPc,
        );
        for (const ej of endArmJumps) {
          this.patchJump(ej, 0, switchEndPc);
        }
        for (const bj of switchCtrl.breakJumps) {
          this.patchJump(bj, 0, switchEndPc);
        }
        this.controlStack.pop();
        break;
      }

      case 'for': {
        const varSlot = this.getOrAllocVar(stmt.varName);
        this.varTypes.set(stmt.varName, 'int');
        this.readVars.add(stmt.varName);
        const fromReg = this.compileExpr(stmt.from);
        const toReg = this.compileExpr(stmt.to);
        this.emit(Op.STORE_VAR, varSlot, fromReg);

        const loopStart = this.instructions.length;
        const curReg = this.allocReg();
        const cmpReg = this.allocReg();
        this.emit(Op.LOAD_VAR, curReg, varSlot);
        this.emit(Op.LTE, cmpReg, curReg, toReg);
        const exitJmp = this.emit(Op.JMP_FALSE, cmpReg, 0);

        const loopCtrl: ControlTarget = { kind: 'loop', breakJumps: [], continueJumps: [] };
        this.controlStack.push(loopCtrl);
        this.compileStmts(stmt.body, isStateBlock);
        this.controlStack.pop();

        const stepPc = this.instructions.length;
        const oneReg = this.allocReg();
        this.emit(Op.LOAD_CONST, oneReg, this.internConst(1));
        this.emit(Op.LOAD_VAR, curReg, varSlot);
        this.emit(Op.ADD, curReg, curReg, oneReg);
        this.emit(Op.STORE_VAR, varSlot, curReg);
        this.emit(Op.JMP, loopStart);

        const loopEnd = this.instructions.length;
        this.patchJump(exitJmp, 1, loopEnd);
        for (const cj of loopCtrl.continueJumps) this.patchJump(cj, 0, stepPc);
        for (const bj of loopCtrl.breakJumps) this.patchJump(bj, 0, loopEnd);
        break;
      }

      case 'for_in': {
        const iterReg = this.compileExpr(stmt.iterable);
        const idxSlot = this.allocFreshVarSlot(`__forin_idx_${++this.tempCounter}`);
        const zeroReg = this.allocReg();
        this.emit(Op.LOAD_CONST, zeroReg, this.internConst(0));
        this.emit(Op.STORE_VAR, idxSlot, zeroReg);

        const sizeReg = this.allocReg();
        const sizeArgReg = this.allocReg();
        this.emit(Op.MOV, sizeArgReg, iterReg);
        const sizeFnConst = this.internConst('array.size');
        const sizeSlot = this.nextTaSlot++;
        this.emit(Op.CALL_BUILTIN, sizeReg, sizeFnConst, sizeSlot, sizeArgReg, 1);

        const itemSlot = this.getOrAllocVar(stmt.varName);
        this.readVars.add(stmt.varName);
        if (!this.varTypes.has(stmt.varName)) {
          this.varTypes.set(stmt.varName, 'unknown');
        }

        const loopStart = this.instructions.length;
        const idxReg = this.allocReg();
        const cmpReg = this.allocReg();
        this.emit(Op.LOAD_VAR, idxReg, idxSlot);
        this.emit(Op.LT, cmpReg, idxReg, sizeReg);
        const exitJmp = this.emit(Op.JMP_FALSE, cmpReg, 0);

        const itemReg = this.allocReg();
        this.emit(Op.INDEX_GET, itemReg, iterReg, idxReg);
        this.emit(Op.STORE_VAR, itemSlot, itemReg);

        const loopCtrl: ControlTarget = { kind: 'loop', breakJumps: [], continueJumps: [] };
        this.controlStack.push(loopCtrl);
        this.compileStmts(stmt.body, isStateBlock);
        this.controlStack.pop();

        const stepPc = this.instructions.length;
        const oneReg = this.allocReg();
        this.emit(Op.LOAD_CONST, oneReg, this.internConst(1));
        this.emit(Op.LOAD_VAR, idxReg, idxSlot);
        this.emit(Op.ADD, idxReg, idxReg, oneReg);
        this.emit(Op.STORE_VAR, idxSlot, idxReg);
        this.emit(Op.JMP, loopStart);

        const loopEnd = this.instructions.length;
        this.patchJump(exitJmp, 1, loopEnd);
        for (const cj of loopCtrl.continueJumps) this.patchJump(cj, 0, stepPc);
        for (const bj of loopCtrl.breakJumps) this.patchJump(bj, 0, loopEnd);
        break;
      }

      case 'while': {
        const loopStart = this.instructions.length;
        const condReg = this.compileExpr(stmt.cond);
        const exitJmp = this.emit(Op.JMP_FALSE, condReg, 0);

        const loopCtrl: ControlTarget = { kind: 'loop', breakJumps: [], continueJumps: [] };
        this.controlStack.push(loopCtrl);
        this.compileStmts(stmt.body, isStateBlock);
        this.controlStack.pop();

        this.emit(Op.JMP, loopStart);
        const loopEnd = this.instructions.length;
        this.patchJump(exitJmp, 1, loopEnd);
        for (const cj of loopCtrl.continueJumps) this.patchJump(cj, 0, loopStart);
        for (const bj of loopCtrl.breakJumps) this.patchJump(bj, 0, loopEnd);
        break;
      }

      case 'break': {
        const target = this.controlStack.length > 0 ? this.controlStack[this.controlStack.length - 1] : undefined;
        if (!target) {
          this.diagnostics.push({
            code: 'ORR2006',
            severity: 'error',
            message: `'break' used outside of a loop or switch statement`,
            line: stmt.line,
            column: stmt.col,
          });
          break;
        }
        target.breakJumps.push(this.emit(Op.JMP, 0));
        break;
      }

      case 'continue': {
        let loopTarget: ControlTarget | undefined;
        for (let i = this.controlStack.length - 1; i >= 0; i--) {
          if (this.controlStack[i].kind === 'loop') {
            loopTarget = this.controlStack[i];
            break;
          }
        }
        if (!loopTarget) {
          this.diagnostics.push({
            code: 'ORR2006',
            severity: 'error',
            message: `'continue' used outside of a loop`,
            line: stmt.line,
            column: stmt.col,
          });
          break;
        }
        loopTarget.continueJumps.push(this.emit(Op.JMP, 0));
        break;
      }

      case 'return': {
        if (this.currentFnDecl?.returnType && this.currentFnDecl.returnType !== 'void' && stmt.expr) {
          this.checkAssignedType(
            this.currentFnDecl.returnType,
            stmt.expr,
            stmt.line,
            stmt.col,
            `return value of '${this.currentFnDecl.name}'`,
          );
        }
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
          this.readVars.add(expr.name);
          this.emit(Op.LOAD_STATE, reg, stSlot);
          return reg;
        }
        if (this.vars.has(expr.name)) {
          this.readVars.add(expr.name);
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
        if (full && READONLY_RUNTIME_PROPS[full]) {
          const propSpec = READONLY_RUNTIME_PROPS[full];
          const reg = this.allocReg();
          const fnConst = this.internConst(propSpec.builtin);
          const slot = this.nextTaSlot++;
          this.emit(Op.CALL_BUILTIN, reg, fnConst, slot, 0, 0);
          return reg;
        }
        const objReg = this.compileExpr(expr.obj);
        const reg = this.allocReg();
        const propConst = this.internConst(expr.prop);
        this.emit(Op.LOAD_PROP, reg, objReg, propConst);
        return reg;
      }

      case 'index': {
        if (expr.target.kind === 'ident') {
          const name = expr.target.name;
          const targetType = this.stateTypes.get(name) ?? this.varTypes.get(name) ?? 'unknown';
          const isCollectionIndex =
            MARKET_FIELDS[name] === undefined &&
            (isCollectionLikeType(targetType) ||
              this.knownCollectionVars.has(name) ||
              this.currentFnParamVars.has(name));

          if (isCollectionIndex) {
            const targetReg = this.compileExpr(expr.target);
            const idxReg = this.compileExpr(expr.index);
            const reg = this.allocReg();
            this.emit(Op.INDEX_GET, reg, targetReg, idxReg);
            return reg;
          }

          if (expr.index.kind === 'lit' && typeof expr.index.value === 'number' && expr.index.value < 0) {
            this.diagnostics.push({
              code: 'ORR2002',
              severity: 'error',
              message: `Negative lookback [${expr.index.value}] is forbidden; OrrnnScript is strictly causal`,
              line: expr.line,
              column: expr.col,
            });
          }

          const offReg = this.compileExpr(expr.index);
          if (MARKET_FIELDS[name] !== undefined) {
            const sSlot = this.getOrAllocSeries(`__mkt_${name}`);
            const reg = this.allocReg();
            this.emit(Op.SERIES_REF, reg, sSlot, offReg);
            return reg;
          }
          this.readVars.add(name);
          const sSlot = this.getOrAllocSeries(name);
          const reg = this.allocReg();
          this.emit(Op.SERIES_REF, reg, sSlot, offReg);
          return reg;
        }

        const targetReg = this.compileExpr(expr.target);
        const idxReg = this.compileExpr(expr.index);
        const reg = this.allocReg();
        this.emit(Op.INDEX_GET, reg, targetReg, idxReg);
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
        const elemRegs = expr.items.map((item) => this.compileExpr(item));
        const startReg = this.nextReg;
        for (let i = 0; i < elemRegs.length; i++) {
          const slotReg = this.allocReg();
          this.emit(Op.MOV, slotReg, elemRegs[i]);
        }
        const dstReg = this.allocReg();
        this.emit(Op.MAKE_TUPLE, dstReg, startReg, elemRegs.length);
        return dstReg;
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

    // ERR-001: Nested input.* calls inside ANY expression auto-register and emit Op.LOAD_INPUT
    if (INPUT_TYPE_TO_STATIC[name]) {
      return this.emitInputExpr(expr, name, dstReg);
    }

    if (
      this.mode === 'indicator' &&
      (name.startsWith('trade.') ||
        name.startsWith('position.') ||
        name.startsWith('basket.') ||
        name.startsWith('order.') ||
        name.startsWith('history.') ||
        name.startsWith('account.'))
    ) {
      this.diagnostics.push({
        code: 'ORR2001',
        severity: 'error',
        message: `'${name}' is forbidden in indicator() mode; use strategy() or algo()`,
        line: expr.line,
        column: expr.col,
      });
      return dstReg;
    }

    const isSecurityRequest =
      name === 'request.security' || name === 'request.bars' || name === 'request.tick';

    if (this.securityNestingDepth > 0 && (isSecurityRequest || this.fnUsesSecurity.has(name))) {
      this.diagnostics.push({
        code: 'ORR2006',
        severity: 'error',
        message: `Nested or cyclic security call '${name}' inside request.security/bars is forbidden`,
        line: expr.line,
        column: expr.col,
      });
    }

    if (isSecurityRequest) {
      this.recordSecurityMetadata(name, expr.args);
      const offArg =
        expr.args.find((a) => a.name === 'offset')?.value ??
        (name === 'request.bars' ? expr.args[3]?.value : expr.args[4]?.value);
      if (offArg) {
        let litOff: number | undefined;
        if (offArg.kind === 'lit' && typeof offArg.value === 'number') litOff = offArg.value;
        else if (
          offArg.kind === 'unary'
          && offArg.op === '-'
          && offArg.expr.kind === 'lit'
          && typeof offArg.expr.value === 'number'
        ) {
          litOff = -offArg.expr.value;
        }
        if (litOff !== undefined && litOff < 0) {
          this.diagnostics.push({
            code: 'ORR2002',
            severity: 'error',
            message: `Negative historical bar offset ${litOff} in '${name}' is forbidden (anti-lookahead)`,
            line: expr.line,
            column: expr.col,
          });
        }
      }
    }

    this.recordVisualSchemaCall(name, expr.args);

    const userFn = this.userFns.get(name);
    if (userFn) {
      const { idx: fnIdx, decl } = userFn;
      const boundExprs: Array<Expr | undefined> = new Array(decl.params.length).fill(undefined);
      let posCursor = 0;
      for (const arg of expr.args) {
        if (arg.name) {
          const pIdx = decl.params.findIndex((p) => p.name === arg.name);
          if (pIdx < 0) {
            this.diagnostics.push({
              code: 'ORR2005',
              severity: 'error',
              message: `Unknown named argument '${arg.name}' in call to '${name}'`,
              line: expr.line,
              column: expr.col,
            });
          } else if (boundExprs[pIdx] !== undefined) {
            this.diagnostics.push({
              code: 'ORR2005',
              severity: 'error',
              message: `Duplicate argument '${arg.name}' in call to '${name}'`,
              line: expr.line,
              column: expr.col,
            });
          } else {
            boundExprs[pIdx] = arg.value;
          }
        } else {
          while (posCursor < boundExprs.length && boundExprs[posCursor] !== undefined) posCursor++;
          if (posCursor >= boundExprs.length) {
            this.diagnostics.push({
              code: 'ORR2005',
              severity: 'error',
              message: `Function '${name}' expects at most ${decl.params.length} arguments, got ${expr.args.length}`,
              line: expr.line,
              column: expr.col,
            });
          } else {
            boundExprs[posCursor++] = arg.value;
          }
        }
      }

      const evalRegs: number[] = new Array(decl.params.length);
      for (let i = 0; i < decl.params.length; i++) {
        const param = decl.params[i];
        const argExpr = boundExprs[i];
        if (argExpr) {
          if (param.typeAnnot) {
            this.checkAssignedType(
              param.typeAnnot,
              argExpr,
              expr.line,
              expr.col,
              `argument '${param.name}' of '${name}'`,
            );
          }
          evalRegs[i] = this.compileExpr(argExpr);
        } else if (param.defaultExpr) {
          evalRegs[i] = this.compileExpr(param.defaultExpr);
        } else {
          this.diagnostics.push({
            code: 'ORR2005',
            severity: 'error',
            message: `Missing required argument '${param.name}' in call to '${name}'`,
            line: expr.line,
            column: expr.col,
          });
          const nanReg = this.allocReg();
          this.emit(Op.LOAD_CONST, nanReg, this.internConst(Number.NaN));
          evalRegs[i] = nanReg;
        }
      }

      const startReg = this.nextReg;
      for (let i = 0; i < evalRegs.length; i++) {
        const slotReg = this.allocReg();
        this.emit(Op.MOV, slotReg, evalRegs[i]);
      }
      this.emit(Op.CALL_USER, dstReg, fnIdx, startReg, evalRegs.length);
      return dstReg;
    }

    const spec = BUILTIN_SPECS[name];
    const isTrade = KNOWN_TRADE_BUILTINS.has(name);
    if (!spec && !isTrade) {
      this.diagnostics.push({
        code: 'ORR2003',
        severity: 'error',
        message: `Unknown builtin function '${name}'`,
        line: expr.line,
        column: expr.col,
      });
      return dstReg;
    }

    if (spec) {
      if (expr.args.length < spec.minArgs || expr.args.length > spec.maxArgs) {
        this.diagnostics.push({
          code: 'ORR2005',
          severity: 'error',
          message: `Builtin '${name}' expects ${spec.minArgs === spec.maxArgs ? spec.minArgs : `${spec.minArgs}..${spec.maxArgs}`} arguments, got ${expr.args.length}`,
          line: expr.line,
          column: expr.col,
        });
      }
    }

    const fieldArgIdx =
      name === 'request.security' || name === 'request.bars'
        ? 2
        : name === 'request.tick'
          ? expr.args.length >= 2
            ? 1
            : 0
          : -1;

    const compileCallArg = (argValue: Expr, argPos: number): number => {
      if (
        isSecurityRequest &&
        argPos === fieldArgIdx &&
        argValue.kind === 'ident' &&
        (MARKET_FIELDS[argValue.name] !== undefined || argValue.name === 'mid') &&
        !this.vars.has(argValue.name) &&
        !this.states.has(argValue.name)
      ) {
        const reg = this.allocReg();
        this.emit(Op.LOAD_CONST, reg, this.internConst(argValue.name));
        return reg;
      }
      return this.compileExpr(argValue);
    };

    if (isSecurityRequest) this.securityNestingDepth++;
    let preCompiledRegs: number[];
    try {
      preCompiledRegs = expr.args.map((arg, i) =>
        isSimpleLeafExpr(arg.value) && !(isSecurityRequest && i === fieldArgIdx && arg.value.kind === 'ident')
          ? -1
          : compileCallArg(arg.value, i),
      );
    } finally {
      if (isSecurityRequest) this.securityNestingDepth--;
    }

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
    } else if (
      name.startsWith('draw.') ||
      name === 'plot_shape' ||
      name === 'plotshape' ||
      name === 'fill' ||
      name === 'bgcolor' ||
      name === 'barcolor' ||
      name.startsWith('box.') ||
      name.startsWith('line.') ||
      name.startsWith('label.') ||
      name.startsWith('table.') ||
      name.startsWith('polyline.')
    ) {
      if (!this.visualSchema.drawings.includes(name)) {
        this.visualSchema.drawings.push(name);
      }
    }
  }

  private resolveStaticString(expr: Expr | undefined): string | undefined {
    if (!expr) return undefined;
    if (expr.kind === 'lit' && typeof expr.value === 'string') return expr.value;
    if (expr.kind === 'ident') return this.constStringValues.get(expr.name);
    return undefined;
  }

  private recordSecurityMetadata(
    name: string,
    args: Array<{ name?: string; value: Expr }>,
  ): void {
    this.requestsHistory = true;
    if (name === 'request.tick') {
      if (args.length >= 2) {
        const symExpr = args.find((a) => a.name === 'symbol')?.value ?? args[0]?.value;
        const sym = this.resolveStaticString(symExpr)?.trim();
        if (sym && !this.requiredSymbolSet.has(sym)) {
          this.requiredSymbolSet.add(sym);
          this.requiredSymbols.push(sym);
        }
      }
      return;
    }

    const symExpr = args.find((a) => a.name === 'symbol')?.value ?? args[0]?.value;
    const tfExpr = args.find((a) => a.name === 'timeframe')?.value ?? args[1]?.value;
    const sym = this.resolveStaticString(symExpr)?.trim();
    const rawTf = this.resolveStaticString(tfExpr)?.trim();
    if (sym && !this.requiredSymbolSet.has(sym)) {
      this.requiredSymbolSet.add(sym);
      this.requiredSymbols.push(sym);
    }
    if (rawTf) {
      const normTf = normalizeTimeframe(rawTf);
      if (!this.requiredTfSet.has(normTf)) {
        this.requiredTfSet.add(normTf);
        this.requiredTfs.push(normTf);
      }
    }
  }
}

function exprUsesSecurityRequest(expr: Expr, knownSecurityFns: ReadonlySet<string>): boolean {
  switch (expr.kind) {
    case 'lit':
    case 'ident':
      return false;
    case 'member':
      return exprUsesSecurityRequest(expr.obj, knownSecurityFns);
    case 'unary':
      return exprUsesSecurityRequest(expr.expr, knownSecurityFns);
    case 'binary':
      return exprUsesSecurityRequest(expr.left, knownSecurityFns) || exprUsesSecurityRequest(expr.right, knownSecurityFns);
    case 'ternary':
      return (
        exprUsesSecurityRequest(expr.cond, knownSecurityFns) ||
        exprUsesSecurityRequest(expr.thenExpr, knownSecurityFns) ||
        exprUsesSecurityRequest(expr.elseExpr, knownSecurityFns)
      );
    case 'array':
      return expr.items.some((it) => exprUsesSecurityRequest(it, knownSecurityFns));
    case 'index':
      return exprUsesSecurityRequest(expr.target, knownSecurityFns) || exprUsesSecurityRequest(expr.index, knownSecurityFns);
    case 'call': {
      const name = flattenCallee(expr.callee);
      if (
        name === 'request.security' ||
        name === 'request.bars' ||
        name === 'request.tick' ||
        (name && knownSecurityFns.has(name))
      ) {
        return true;
      }
      return expr.args.some((a) => exprUsesSecurityRequest(a.value, knownSecurityFns));
    }
  }
}

function stmtsUseSecurityRequest(stmts: readonly Stmt[], knownSecurityFns: ReadonlySet<string>): boolean {
  for (const s of stmts) {
    switch (s.kind) {
      case 'let':
        if (exprUsesSecurityRequest(s.init, knownSecurityFns)) return true;
        break;
      case 'assign':
        if (exprUsesSecurityRequest(s.value, knownSecurityFns)) return true;
        break;
      case 'index_assign':
        if (
          exprUsesSecurityRequest(s.target, knownSecurityFns) ||
          exprUsesSecurityRequest(s.index, knownSecurityFns) ||
          exprUsesSecurityRequest(s.value, knownSecurityFns)
        ) {
          return true;
        }
        break;
      case 'expr':
        if (exprUsesSecurityRequest(s.expr, knownSecurityFns)) return true;
        break;
      case 'return':
        if (s.expr && exprUsesSecurityRequest(s.expr, knownSecurityFns)) return true;
        break;
      case 'if':
        if (
          exprUsesSecurityRequest(s.cond, knownSecurityFns) ||
          stmtsUseSecurityRequest(s.thenBody, knownSecurityFns) ||
          (s.elseBody ? stmtsUseSecurityRequest(s.elseBody, knownSecurityFns) : false)
        ) {
          return true;
        }
        break;
      case 'while':
        if (exprUsesSecurityRequest(s.cond, knownSecurityFns) || stmtsUseSecurityRequest(s.body, knownSecurityFns)) {
          return true;
        }
        break;
      case 'for':
        if (
          exprUsesSecurityRequest(s.from, knownSecurityFns) ||
          exprUsesSecurityRequest(s.to, knownSecurityFns) ||
          stmtsUseSecurityRequest(s.body, knownSecurityFns)
        ) {
          return true;
        }
        break;
      case 'for_in':
        if (exprUsesSecurityRequest(s.iterable, knownSecurityFns) || stmtsUseSecurityRequest(s.body, knownSecurityFns)) {
          return true;
        }
        break;
      case 'block':
        if (stmtsUseSecurityRequest(s.body, knownSecurityFns)) return true;
        break;
      case 'switch':
        if (s.subject && exprUsesSecurityRequest(s.subject, knownSecurityFns)) return true;
        for (const c of s.cases) {
          if (
            c.values.some((v) => exprUsesSecurityRequest(v, knownSecurityFns)) ||
            stmtsUseSecurityRequest(c.body, knownSecurityFns)
          ) {
            return true;
          }
        }
        break;
    }
  }
  return false;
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
  const emitter = new Emitter(parsed.mode, parsed.overlay, diagnostics, parsed.functions);
  const bytecode = emitter.compileAll(parsed);

  const hasErrors = diagnostics.some((d) => d.severity === 'error');
  if (hasErrors) {
    return {
      ok: false,
      diagnostics,
      compileTimeMs: performance.now() - startMs,
    };
  }

  const requestedGas = opts.gasLimitPerBar ?? 250_000;
  const requestedHeap = opts.maxHeapBytes ?? 4 * 1024 * 1024;
  const gasLimitPerBar = Math.max(1, Math.min(requestedGas, HOST_MAX_GAS_PER_BAR));
  const maxHeapBytes = Math.max(1, Math.min(requestedHeap, HOST_MAX_HEAP_BYTES));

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
    required_symbols: emitter.requiredSymbols,
    required_tfs: emitter.requiredTfs,
    max_bars_back: parsed.maxBarsBack,
    permissions: {
      place_orders: parsed.mode === 'algo',
      modify_orders: parsed.mode === 'algo',
      simulated_orders: parsed.mode === 'strategy' || parsed.mode === 'algo',
      read_account: parsed.mode === 'strategy' || parsed.mode === 'algo',
      request_history: emitter.requestsHistory || true,
      emit_alerts: true,
      gpu_compute: false,
    },
    gas_limit_per_bar: gasLimitPerBar,
    max_heap_bytes: maxHeapBytes,
  };

  let flags = opts.flags ?? 0;
  if (opts.serverOnly) {
    flags |= RX5_FLAG_PROTECTED | RX5_FLAG_SERVER_ONLY;
  }

  const constPool = encodeCanonicalCbor(emitter.consts);
  const compiledPayload = encodeCanonicalCbor(bytecode);
  const visualSchema = emitter.getVisualSchema();
  const srcSha256 = sha256Bytes(new TextEncoder().encode(source));
  const sourceMap =
    opts.includeSourceMap && (flags & RX5_FLAG_PROTECTED) === 0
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
    flags,
    authorPubKey: opts.authorPubKey,
    authorPrivKey: opts.authorPrivKey ?? opts.signingPrivateKey,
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
