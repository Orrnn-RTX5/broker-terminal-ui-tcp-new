/* Copyright (c) 2026 Orrnn */

import { compileOrrnnSource } from '../features/orrnn-editor/orrnnCompilerCore';
import type { CompileOptions, CompileResult } from '../features/orrnn-editor/orrnnTypes';

export interface CompilerWorkerRequest {
  type: 'compile';
  requestId: string;
  source: string;
  options?: CompileOptions;
}

export interface CompilerWorkerResponse {
  type: 'compile_result';
  requestId: string;
  result: CompileResult;
}

export interface CompilerWorkerPortLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent<CompilerWorkerRequest>) => void) | null;
}

export function handleCompilerWorkerRequest(req: CompilerWorkerRequest): CompilerWorkerResponse {
  if (!req || req.type !== 'compile') {
    return {
      type: 'compile_result',
      requestId: req?.requestId ?? '',
      result: {
        ok: false,
        diagnostics: [
          {
            code: 'ORR1003',
            severity: 'error',
            message: `Unknown compiler request type: ${String((req as { type?: unknown })?.type)}`,
            line: 1,
            column: 1,
          },
        ],
        compileTimeMs: 0,
      },
    };
  }

  try {
    const result = compileOrrnnSource(req.source, req.options);
    return {
      type: 'compile_result',
      requestId: req.requestId,
      result,
    };
  } catch (err) {
    return {
      type: 'compile_result',
      requestId: req.requestId,
      result: {
        ok: false,
        diagnostics: [
          {
            code: 'ORR1003',
            severity: 'error',
            message: err instanceof Error ? err.message : String(err),
            line: 1,
            column: 1,
          },
        ],
        compileTimeMs: 0,
      },
    };
  }
}

export function attachCompilerWorkerPort(port: CompilerWorkerPortLike): () => void {
  port.onmessage = (event: MessageEvent<CompilerWorkerRequest>) => {
    const response = handleCompilerWorkerRequest(event.data);
    const bytes = response.result.rx5Bytes;
    const transfer: Transferable[] =
      bytes && bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
        ? [bytes.buffer]
        : [];
    try {
      port.postMessage(response, transfer);
    } catch {
      port.postMessage(response);
    }
  };
  return () => {
    port.onmessage = null;
  };
}

const isDedicatedWorkerScope =
  typeof self !== 'undefined' &&
  typeof (globalThis as { Window?: unknown }).Window === 'undefined' &&
  typeof (self as unknown as { postMessage?: unknown }).postMessage === 'function';

if (isDedicatedWorkerScope) {
  const scope = self as unknown as CompilerWorkerPortLike;
  attachCompilerWorkerPort(scope);
}
