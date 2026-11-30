import { savedLoginScopeKey, type SavedLoginScope } from './savedLogins.1.2.20';

export const legacyLoginKey = (scope: SavedLoginScope, login: string) =>
  `login:${JSON.stringify([savedLoginScopeKey(scope), login])}`;

export function failVaultOpen(mode: 'unavailable' | 'blocked'): IDBOpenDBRequest {
  if (mode === 'unavailable') throw new DOMException('Storage unavailable', 'SecurityError');
  const request = {} as IDBOpenDBRequest;
  queueMicrotask(() => request.onblocked?.call(request, new Event('blocked') as IDBVersionChangeEvent));
  return request;
}

export async function readVaultKeys(): Promise<IDBValidKey[]> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('rtx-saved-logins-v1', 1);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise<IDBValidKey[]>((resolve, reject) => {
      const request = db.transaction('vault').objectStore('vault').getAllKeys();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}
