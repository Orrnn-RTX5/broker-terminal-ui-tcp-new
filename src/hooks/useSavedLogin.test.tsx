// @vitest-environment jsdom
import { webcrypto } from 'node:crypto';
import { IDBFactory } from 'fake-indexeddb';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { useSavedLogin } from './useSavedLogin';
import { loadSavedLogin, readSavedLoginRevision } from '../services/savedLogins';

vi.mock('../services/savedLogins', async importOriginal => ({
  ...await importOriginal<typeof import('../services/savedLogins')>(),
  supportsSavedLogins: () => true,
  savedLoginScopeKey: (scope: { brokerId: string; serverUrl: string }) => JSON.stringify([scope.brokerId, scope.serverUrl]),
  readSavedLoginRevision: vi.fn(),
  loadSavedLogin: vi.fn(), forgetSavedLogin: vi.fn().mockResolvedValue(undefined), saveLogin: vi.fn(),
}));
const scope = { brokerId: 'Nexa', serverUrl: 'https://broker.test' };
const pending = () => {
  let resolve!: (value: { login: string; password: string } | null) => void;
  const promise = new Promise<{ login: string; password: string } | null>(done => { resolve = done; });
  return { promise, resolve };
};
beforeEach(() => {
  vi.mocked(loadSavedLogin).mockReset().mockResolvedValue(null);
  vi.mocked(readSavedLoginRevision).mockReset().mockResolvedValue('revision');
});

it('does not replace a password entered while saved credentials are loading', async () => {
  const response = pending();
  vi.mocked(loadSavedLogin).mockReturnValue(response.promise);
  const { result } = renderHook(() => useSavedLogin(true, '12345', scope));
  await waitFor(() => expect(loadSavedLogin).toHaveBeenCalledOnce());
  act(() => result.current.setPassword('new-fixture'));
  await act(async () => response.resolve({ login: '12345', password: 'old-fixture' }));
  expect(result.current.password).toBe('new-fixture');
  expect(result.current.savePassword).toBe(false);
});

it('rejects a late restore from the previous account or broker', async () => {
  const response = pending();
  vi.mocked(loadSavedLogin).mockReturnValueOnce(response.promise);
  const { result, rerender } = renderHook(({ broker }) => useSavedLogin(true, '12345', broker), { initialProps: { broker: scope } });
  await waitFor(() => expect(loadSavedLogin).toHaveBeenCalledOnce());
  act(() => result.current.setLogin('54321'));
  rerender({ broker: { ...scope, brokerId: 'Other' } });
  await act(async () => response.resolve({ login: '12345', password: 'old-fixture' }));
  expect(result.current.login).toBe('54321');
  expect(result.current.password).toBe('');
  expect(result.current.savePassword).toBe(false);
});

it('discards a late vault read when the live endpoint changes without a rerender', async () => {
  const response = pending();
  let isCurrent = true;
  vi.mocked(loadSavedLogin).mockReturnValueOnce(response.promise);
  const { result } = renderHook(() => useSavedLogin(true, '12345', scope, { isScopeCurrent: () => isCurrent }));
  await waitFor(() => expect(loadSavedLogin).toHaveBeenCalledOnce());
  isCurrent = false;
  expect(vi.mocked(loadSavedLogin).mock.calls[0][2]?.()).toBe(false);
  await act(async () => response.resolve({ login: '12345', password: 'old-fixture' }));
  expect(result.current.password).toBe('');
  expect(result.current.savePassword).toBe(false);
});

it('rejects a pending restore after closing the dialog', async () => {
  const response = pending();
  vi.mocked(loadSavedLogin).mockReturnValue(response.promise);
  const { result, rerender } = renderHook(({ open }) => useSavedLogin(open, '12345', scope), { initialProps: { open: true } });
  rerender({ open: false });
  await act(async () => response.resolve({ login: '12345', password: 'old-fixture' }));
  expect(result.current.password).toBe('');
});

it('clears the restored password and loads only the new broker scope', async () => {
  vi.mocked(loadSavedLogin).mockResolvedValueOnce({ login: '12345', password: 'fixture' });
  const { result, rerender } = renderHook(({ broker }) => useSavedLogin(true, '12345', broker), { initialProps: { broker: scope } });
  await waitFor(() => expect(result.current.password).toBe('fixture'));
  rerender({ broker: { ...scope, serverUrl: 'https://other.test' } });
  await waitFor(() => expect(result.current.restoring).toBe(false));
  expect(result.current.password).toBe('');
  expect(result.current.savePassword).toBe(false);
  expect(loadSavedLogin).toHaveBeenLastCalledWith({ ...scope, serverUrl: 'https://other.test' }, '12345', expect.any(Function));
});

it('rejects submitting an autofilled password to a different endpoint', async () => {
  vi.mocked(loadSavedLogin).mockResolvedValue({ login: '12345', password: 'fixture' });
  const { result } = renderHook(() => useSavedLogin(true, '12345', scope));
  await waitFor(() => expect(result.current.password).toBe('fixture'));
  const guard = result.current.captureCredentialGuard();
  try {
    await act(async () => {
      await expect(guard.validateSavedPassword?.({ ...scope, serverUrl: 'https://other.test' })).resolves.toBe(false);
    });
    expect(guard.signal.aborted).toBe(true);
    expect(result.current.password).toBe('');
  } finally {
    guard.dispose();
  }
});

it('keeps an empty login blank when restoreEmptyLogin is false and clears restoring when a password is typed', async () => {
  const response = pending();
  vi.mocked(loadSavedLogin).mockReturnValue(response.promise);
  const { result } = renderHook(() => useSavedLogin(true, '', scope, { restoreEmptyLogin: false }));
  expect(loadSavedLogin).not.toHaveBeenCalled();
  expect(result.current.login).toBe('');
  expect(result.current.password).toBe('');
  expect(result.current.restoring).toBe(false);

  act(() => result.current.setLogin('200002'));
  await waitFor(() => expect(loadSavedLogin).toHaveBeenCalledWith(scope, '200002', expect.any(Function)));
  expect(result.current.restoring).toBe(true);

  act(() => result.current.setPassword('TypedPass123'));
  expect(result.current.restoring).toBe(false);
  expect(result.current.password).toBe('TypedPass123');

  await act(async () => response.resolve(null));
});

it('drops the password immediately when editing or clearing a saved account ID', async () => {
  vi.mocked(loadSavedLogin).mockImplementation(async (_scope, requestedLogin = '') => {
    if (!requestedLogin || requestedLogin === '12345') {
      return { login: '12345', password: 'saved-password' };
    }
    if (requestedLogin === '67890') {
      return { login: '67890', password: 'second-password' };
    }
    return null;
  });

  const { result } = renderHook(() => useSavedLogin(true, '', scope));
  await waitFor(() => expect(result.current.login).toBe('12345'));
  expect(result.current.password).toBe('saved-password');
  expect(result.current.savePassword).toBe(true);

  act(() => result.current.setLogin('1234'));
  await waitFor(() => expect(result.current.restoring).toBe(false));
  expect(result.current.login).toBe('1234');
  expect(result.current.password).toBe('');
  expect(result.current.savePassword).toBe(false);

  act(() => result.current.setLogin(''));
  await waitFor(() => expect(result.current.restoring).toBe(false));
  expect(result.current.login).toBe('');
  expect(result.current.password).toBe('');
  expect(result.current.savePassword).toBe(false);

  act(() => result.current.setLogin('67890'));
  await waitFor(() => expect(result.current.password).toBe('second-password'));
  expect(result.current.savePassword).toBe(true);

  act(() => result.current.setLogin(''));
  await waitFor(() => expect(result.current.restoring).toBe(false));
  expect(result.current.login).toBe('');
  expect(result.current.password).toBe('');
  expect(result.current.savePassword).toBe(false);
});

it('keeps a manually typed password when editing or clearing Account ID and does not overwrite it from the vault', async () => {
  vi.mocked(loadSavedLogin).mockImplementation(async (_scope, requestedLogin = '') => {
    if (requestedLogin === '67890') {
      return { login: '67890', password: 'vault-password' };
    }
    return null;
  });

  const { result } = renderHook(() => useSavedLogin(true, '20003', scope));
  await waitFor(() => expect(result.current.restoring).toBe(false));

  act(() => {
    result.current.setPassword('TypedPass123');
    result.current.setSavePassword(true);
  });
  expect(result.current.password).toBe('TypedPass123');
  expect(result.current.savePassword).toBe(true);

  act(() => result.current.setLogin('2000'));
  expect(result.current.login).toBe('2000');
  expect(result.current.password).toBe('TypedPass123');
  expect(result.current.savePassword).toBe(true);

  act(() => result.current.setLogin(''));
  expect(result.current.login).toBe('');
  expect(result.current.password).toBe('TypedPass123');
  expect(result.current.savePassword).toBe(true);

  act(() => result.current.setLogin('67890'));
  await waitFor(() => expect(result.current.restoring).toBe(false));
  expect(result.current.login).toBe('67890');
  expect(result.current.password).toBe('TypedPass123');
  expect(result.current.savePassword).toBe(true);
});

it('keeps Account ID and a manually typed password when switching broker scope while aborting in-flight guards', async () => {
  const { result, rerender } = renderHook(({ broker }) => useSavedLogin(true, '20003', broker), { initialProps: { broker: scope } });
  await waitFor(() => expect(result.current.restoring).toBe(false));

  act(() => {
    result.current.setPassword('TypedPass123');
    result.current.setSavePassword(true);
  });
  const guard = result.current.captureCredentialGuard();
  try {
    rerender({ broker: { ...scope, brokerId: 'Other', serverUrl: 'https://other.test' } });
    expect(result.current.login).toBe('20003');
    expect(result.current.password).toBe('TypedPass123');
    expect(result.current.savePassword).toBe(true);
    expect(guard.signal.aborted).toBe(true);
    expect(guard.isCurrent()).toBe(false);
  } finally {
    guard.dispose();
  }
});

it('invalidates a captured credential when only the opaque broker ID case changes', async () => {
  vi.mocked(loadSavedLogin).mockResolvedValueOnce({ login: '12345', password: 'fixture' });
  const { result, rerender } = renderHook(({ broker }) => useSavedLogin(true, '12345', broker), { initialProps: { broker: scope } });
  await waitFor(() => expect(result.current.password).toBe('fixture'));
  const guard = result.current.captureCredentialGuard();
  rerender({ broker: { ...scope, brokerId: 'nexa' } });
  expect(result.current.password).toBe('');
  expect(guard.isCurrent()).toBe(false);
  expect(guard.signal.aborted).toBe(true);
  guard.dispose();
  await waitFor(() => expect(loadSavedLogin).toHaveBeenLastCalledWith({ ...scope, brokerId: 'nexa' }, '12345', expect.any(Function)));
});

it('ignores a vault result belonging to a different non-empty login', async () => {
  vi.mocked(loadSavedLogin).mockResolvedValue({ login: '54321', password: 'wrong-fixture' });
  const { result } = renderHook(() => useSavedLogin(true, '12345', scope));
  await waitFor(() => expect(result.current.restoring).toBe(false));
  expect(result.current.login).toBe('12345');
  expect(result.current.password).toBe('');
});

it('keeps an SSO operation current through autofill and cancels it when the broker scope changes', async () => {
  const response = pending();
  vi.mocked(loadSavedLogin).mockReturnValueOnce(response.promise);
  const { result, rerender } = renderHook(({ broker }) => useSavedLogin(true, '', broker), { initialProps: { broker: scope } });
  await waitFor(() => expect(loadSavedLogin).toHaveBeenCalledOnce());
  const guard = result.current.captureCredentialGuard(false);

  try {
    await act(async () => response.resolve({ login: '54321', password: 'fixture-password' }));
    expect(result.current.login).toBe('54321');
    expect(guard.signal.aborted).toBe(false);
    expect(guard.isCurrent()).toBe(true);

    rerender({ broker: { ...scope, serverUrl: 'https://other.test' } });
    expect(guard.signal.aborted).toBe(true);
    expect(guard.isCurrent()).toBe(false);
  } finally {
    guard.dispose();
  }
});

it('skips vault prefill when restoreSavedCredentials is false and restores once enabled', async () => {
  vi.mocked(loadSavedLogin).mockResolvedValue({ login: '12345', password: 'fixture-password' });
  const { result, rerender } = renderHook(
    ({ initialLogin, restoreSavedCredentials }) => useSavedLogin(true, initialLogin, scope, { restoreSavedCredentials }),
    { initialProps: { initialLogin: '', restoreSavedCredentials: false } },
  );

  await waitFor(() => expect(result.current.restoring).toBe(false));
  expect(loadSavedLogin).not.toHaveBeenCalled();
  expect(result.current.login).toBe('');
  expect(result.current.password).toBe('');
  const guard = result.current.captureCredentialGuard(false);
  expect(guard.isCurrent()).toBe(true);
  guard.dispose();

  rerender({ initialLogin: '12345', restoreSavedCredentials: true });
  await waitFor(() => expect(result.current.password).toBe('fixture-password'));
  expect(result.current.login).toBe('12345');
  expect(loadSavedLogin).toHaveBeenCalledOnce();
});

it.each([true, false])('clears autofill on a vault event and aborts only when the operation uses the saved password (%s)', async (usesPassword) => {
  vi.mocked(loadSavedLogin).mockResolvedValue({ login: '12345', password: 'fixture-password' });
  const { result } = renderHook(() => useSavedLogin(true, '12345', scope));
  await waitFor(() => expect(result.current.password).toBe('fixture-password'));
  const guard = result.current.captureCredentialGuard(usesPassword);

  act(() => window.dispatchEvent(new Event('rtx5_saved_login_revision')));

  expect(result.current.password).toBe('');
  expect(result.current.savePassword).toBe(false);
  expect(guard.signal.aborted).toBe(usesPassword);
  guard.dispose();
});

it('rejects a saved-password submission when a second runtime wipes the vault before the storage event', async () => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('crypto', webcrypto);
  try {
    const vault = await vi.importActual<typeof import('../services/savedLogins')>('../services/savedLogins');
    vi.mocked(loadSavedLogin).mockImplementation(vault.loadSavedLogin);
    vi.mocked(readSavedLoginRevision).mockImplementation(vault.readSavedLoginRevision);
    await vault.saveLogin(scope, '12345', 'fixture-password');
    const { result } = renderHook(() => useSavedLogin(true, '12345', scope));
    await waitFor(() => expect(result.current.password).toBe('fixture-password'));
    expect(result.current.savePassword).toBe(true);

    vi.resetModules();
    const otherTab = await vi.importActual<typeof import('../services/savedLogins')>('../services/savedLogins');
    const dispatch = window.dispatchEvent.bind(window);
    const eventSpy = vi.spyOn(window, 'dispatchEvent').mockImplementation(event =>
      event.type === 'rtx5_saved_login_revision' ? true : dispatch(event));
    try {
      await otherTab.forgetAllSavedLogins();
    } finally {
      eventSpy.mockRestore();
    }
    expect(result.current.password).toBe('fixture-password');

    const guard = result.current.captureCredentialGuard();
    const login = vi.fn();
    try {
      await act(async () => {
        expect(guard.validateSavedPassword).toBeDefined();
        if (await guard.validateSavedPassword?.(scope)) login();
      });
      expect(login).not.toHaveBeenCalled();
      expect(result.current.password).toBe('');
      expect(result.current.savePassword).toBe(false);
      expect(await vault.loadSavedLogin(scope, '12345')).toBeNull();
    } finally {
      guard.dispose();
    }
  } finally {
    vi.unstubAllGlobals();
  }
});
