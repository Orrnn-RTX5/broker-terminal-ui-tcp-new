import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { consumeLegacyPasswordReentryNotice, migrateLegacyAccountSessionPasswords } from '../services/accountSessionCache';
import { captureBrokerLoginOperation } from '../services/desktopBrokerRouting';
import { forgetSavedLogin, hasLegacySavedLogin, loadSavedLogin, prepareSavedLoginWrite, readSavedLoginRevision, removeLegacySavedLogins, runAtSavedLoginRevision, SavedLoginOpenError, savedLoginScopeKey, subscribeToSavedLoginRevision, supportsSavedLogins, type SavedLoginScope } from '../services/savedLogins';

export interface UseSavedLoginOptions {
  /** When false, an empty login stays blank instead of restoring the last-used saved account. */
  restoreEmptyLogin?: boolean;
  /** When false, saved credentials are not restored or prefilled (e.g. during an SSO handoff). */
  restoreSavedCredentials?: boolean;
  isScopeCurrent?: () => boolean;
}

export function useSavedLogin(
  open: boolean,
  initialLogin: string,
  scope: SavedLoginScope | null,
  options: UseSavedLoginOptions = {},
) {
  const restoreEmptyLogin = options.restoreEmptyLogin !== false;
  const restoreSavedCredentials = options.restoreSavedCredentials !== false;
  const [login, updateLogin] = useState(initialLogin);
  const [credential, updatePassword] = useState<{ value: string; owner: string; revision?: string; enteredManually?: boolean } | null>(null);
  const [savePassword, updateSavePassword] = useState(false);
  const consentRevision = useRef<Promise<string> | null>(null);
  const savePasswordFromVault = useRef(false);
  const [restoring, setRestoring] = useState(false);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [reentryNoticeOwner, setReentryNoticeOwner] = useState('');
  const available = supportsSavedLogins();
  const edits = useRef(0);
  const restoreGeneration = useRef(0);
  const pendingOperation = useRef<{ controller: AbortController; usesPassword: boolean; usesAutofill: boolean } | null>(null);
  const cancelCredentialOperation = useCallback(() => pendingOperation.current?.controller.abort(), []);
  const invalidateVaultForm = useCallback(() => {
    if (pendingOperation.current?.usesAutofill) pendingOperation.current.controller.abort();
    restoreGeneration.current += 1;
    consentRevision.current = null;
    savePasswordFromVault.current = false;
    updatePassword(current => current?.revision === undefined ? current : null);
    updateSavePassword(false);
    setRestoring(false);
  }, []);
  const userEditedLogin = useRef(false);
  let scopeKey = '';
  try {
    if (scope?.brokerId && scope.serverUrl) scopeKey = savedLoginScopeKey(scope);
  } catch {
    // The selected server is still unverified.
  }
  const sessionOwner = JSON.stringify([open, initialLogin]);
  const owner = JSON.stringify([open, initialLogin, scopeKey, login.trim()]);
  const isManualCredential = Boolean(
    credential
    && credential.enteredManually === true
    && credential.revision === undefined
    && credential.owner === sessionOwner,
  );
  const isVaultCredential = Boolean(
    credential
    && !isManualCredential
    && credential.owner === owner,
  );
  const password = (isManualCredential || isVaultCredential) ? credential!.value : '';
  const passwordRevision = isVaultCredential ? credential!.revision : undefined;
  const hasManualPassword = isManualCredential && credential!.value.length > 0;
  const hasVaultRevision = Boolean(credential && credential.revision !== undefined);
  const renderedOwner = useRef(owner);
  const renderedSessionOwner = useRef(sessionOwner);
  const hasManualPasswordRef = useRef(hasManualPassword);
  const hasVaultRevisionRef = useRef(hasVaultRevision);
  const currentScopeCheck = useRef(options.isScopeCurrent);
  const initialInputs = JSON.stringify([open, initialLogin, scopeKey]);
  useLayoutEffect(() => {
    currentScopeCheck.current = options.isScopeCurrent;
  }, [options.isScopeCurrent]);
  useLayoutEffect(() => {
    renderedOwner.current = owner;
    renderedSessionOwner.current = sessionOwner;
    hasManualPasswordRef.current = hasManualPassword;
    hasVaultRevisionRef.current = hasVaultRevision;
  }, [owner, sessionOwner, hasManualPassword, hasVaultRevision]);
  useLayoutEffect(() => {
    return () => {
      const pending = pendingOperation.current;
      if (pending?.usesPassword) pending.controller.abort();
    };
  }, [owner]);
  // A vault restore can change the username during SSO. The broker scope and
  // form lifetime still apply to both kinds of sign-in.
  useLayoutEffect(() => cancelCredentialOperation, [cancelCredentialOperation, initialInputs]);

  const previousInputs = useRef(initialInputs);
  const previousSessionOwner = useRef(sessionOwner);
  useLayoutEffect(() => {
    if (previousInputs.current === initialInputs) return;
    previousInputs.current = initialInputs;
    const sameSession = previousSessionOwner.current === sessionOwner;
    previousSessionOwner.current = sessionOwner;
    edits.current += 1;
    // Keep manually typed passwords across broker switches within the same open
    // dialog session; clear vault-restored credentials so saved passwords never
    // leak to a different broker endpoint.
    updatePassword(current => (
      sameSession && current && current.enteredManually === true && current.revision === undefined && current.owner === sessionOwner
        ? current
        : null
    ));
    if (!sameSession || savePasswordFromVault.current || hasVaultRevisionRef.current) {
      consentRevision.current = null;
      savePasswordFromVault.current = false;
      updateSavePassword(false);
    }
    setReentryNoticeOwner('');
  }, [initialInputs, sessionOwner]);

  useEffect(() => {
    edits.current += 1;
    consentRevision.current = null;
    savePasswordFromVault.current = false;
    userEditedLogin.current = false;
    hasManualPasswordRef.current = false;
    hasVaultRevisionRef.current = false;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- resets form credentials and edit guards synchronously when dialog open, initialLogin, or restoreEmptyLogin inputs change before the restore effect runs
    updateLogin(initialLogin);
    updatePassword(null);
    updateSavePassword(false);
    setStorageError(null);
  }, [open, initialLogin, restoreEmptyLogin]);

  useEffect(() => {
    if (open) return subscribeToSavedLoginRevision(invalidateVaultForm);
  }, [open, invalidateVaultForm]);

  useEffect(() => {
    let cancelled = false;
    const account = login.trim();
    if (
      !open
      || !restoreSavedCredentials
      || !scopeKey
      || hasManualPasswordRef.current
      || (!account && (!available || !restoreEmptyLogin || userEditedLogin.current))
    ) {
      setRestoring(false);
      return;
    }
    const version = edits.current;
    const generation = restoreGeneration.current;
    const isRestoreCurrent = () => !cancelled && edits.current === version && restoreGeneration.current === generation
      && currentScopeCheck.current?.() !== false;
    setRestoring(true);
    const [brokerId, serverUrl, routing] = JSON.parse(scopeKey) as [string, string, Omit<SavedLoginScope, 'brokerId' | 'serverUrl'>?];
    void migrateLegacyAccountSessionPasswords().then(async () => {
      if (!isRestoreCurrent() || !available) return null;
      const revision = await readSavedLoginRevision();
      if (!isRestoreCurrent()) return null;
      const saved = await loadSavedLogin({ brokerId, serverUrl, ...routing }, login, isRestoreCurrent);
      return saved && { ...saved, revision };
    }).then(async saved => {
      if (!isRestoreCurrent()) return;
      // The encrypted vault is the only source of a saved password (the session cache holds none).
      if (saved && (!login.trim() || saved.login === login.trim())) {
        consumeLegacyPasswordReentryNotice(brokerId, saved.login, true);
        updateLogin(saved.login);
        updatePassword({ value: saved.password, owner: JSON.stringify([open, initialLogin, scopeKey, saved.login]), revision: saved.revision });
        consentRevision.current = Promise.resolve(saved.revision);
        savePasswordFromVault.current = true;
        updateSavePassword(true);
      } else if (account) {
        if (consumeLegacyPasswordReentryNotice(brokerId, account, false)) {
          setReentryNoticeOwner(owner);
          return;
        }
        const hasLegacyRecord = await hasLegacySavedLogin(brokerId, account);
        if (isRestoreCurrent() && consumeLegacyPasswordReentryNotice(brokerId, account, false, hasLegacyRecord)) {
          setReentryNoticeOwner(owner);
        }
      }
    }).catch(() => {
      if (isRestoreCurrent()) setStorageError('Unable to restore the saved password. Enter it again.');
    }).finally(() => { if (!cancelled) setRestoring(false); });
    return () => { cancelled = true; };
  }, [open, restoreSavedCredentials, scopeKey, login, available, restoreEmptyLogin, initialLogin, owner]);

  const setLogin = useCallback((value: string) => {
    cancelCredentialOperation();
    edits.current += 1;
    userEditedLogin.current = true;
    const sessionAtEdit = renderedSessionOwner.current;
    updatePassword(current => (
      current && current.enteredManually === true && current.revision === undefined && current.owner === sessionAtEdit
        ? current
        : null
    ));
    if (savePasswordFromVault.current || hasVaultRevisionRef.current) {
      consentRevision.current = null;
      savePasswordFromVault.current = false;
      updateSavePassword(false);
    }
    updateLogin(value);
    setStorageError(null);
    setReentryNoticeOwner('');
  }, [cancelCredentialOperation]);
  const setPassword = useCallback((value: string) => {
    cancelCredentialOperation();
    edits.current += 1;
    setRestoring(false);
    const ownerAtEdit = renderedOwner.current;
    const sessionAtEdit = renderedSessionOwner.current;
    updatePassword(current => {
      const sameVaultCredential = Boolean(
        value
        && current
        && current.revision !== undefined
        && current.owner === ownerAtEdit,
      );
      if (sameVaultCredential) {
        return {
          value,
          owner: ownerAtEdit,
          enteredManually: true,
          revision: current!.revision,
        };
      }
      return {
        value,
        owner: sessionAtEdit,
        enteredManually: true,
        revision: undefined,
      };
    });
    setStorageError(null);
  }, [cancelCredentialOperation]);
  const setSavePassword = (value: boolean) => {
    cancelCredentialOperation();
    edits.current += 1;
    const version = edits.current;
    const revision = value && available
      ? (passwordRevision === undefined ? readSavedLoginRevision() : Promise.resolve(passwordRevision))
      : null;
    consentRevision.current = revision;
    savePasswordFromVault.current = false;
    void revision?.catch(() => undefined);
    updateSavePassword(value);
    setStorageError(null);
    if (!value && scope) void forgetSavedLogin(scope, login, true).catch(() => {
      if (edits.current === version) setStorageError('Unable to remove the saved password. Try again.');
    });
  };
  const preparePasswordPersistence = (submitScope: SavedLoginScope, account: string, allowSave = true) => {
    const revision = consentRevision.current;
    const enteredManually = isManualCredential || (isVaultCredential && credential?.enteredManually === true);
    const optedIn = allowSave && savePassword;
    const write = optedIn && available && revision && submitScope.serverUrl && savedLoginScopeKey(submitScope) === scopeKey
      ? prepareSavedLoginWrite(submitScope, account, false, !/^\d+$/.test(account), revision, enteredManually)
      : undefined;
    return async (password: string, canonicalLogin: string, stillCurrent: () => boolean) => {
      if (!optedIn) {
        if (enteredManually && stillCurrent()) return (isCommitCurrent: () => boolean) =>
          removeLegacySavedLogins(submitScope.brokerId, canonicalLogin, isCommitCurrent).catch(() => undefined);
        return;
      }
      if (!available && stillCurrent()) throw new SavedLoginOpenError('Saved password storage is unavailable.');
      const hasLegacy = enteredManually && await hasLegacySavedLogin(submitScope.brokerId, canonicalLogin).catch(() => false);
      if (!stillCurrent()) return;
      if (!hasLegacy) {
        await write?.(password, canonicalLogin, stillCurrent);
        return;
      }
      // Legacy entries are retired only after login preparation succeeds.
      return async (isCommitCurrent: () => boolean) => {
        if (write) await write(password, canonicalLogin, isCommitCurrent);
        else throw new Error('The old saved password could not be replaced.');
      };
    };
  };
  const captureCredentialGuard = (usesPassword = true) => {
    cancelCredentialOperation();
    const form = new AbortController();
    const revisionAtCapture = usesPassword ? passwordRevision : undefined;
    pendingOperation.current = { controller: form, usesPassword, usesAutofill: revisionAtCapture !== undefined };
    const operation = captureBrokerLoginOperation();
    const version = edits.current;
    const isFormCurrent = () => !form.signal.aborted && open && edits.current === version
      && (!usesPassword || renderedOwner.current === owner);
    const isCurrent = () => isFormCurrent() && operation.isCurrent();
    return {
      isFormCurrent,
      isCurrent,
      validateSavedPassword: revisionAtCapture === undefined ? undefined : async (submitScope: SavedLoginScope, isScopeCurrent = () => true) => {
        if (!submitScope.serverUrl || savedLoginScopeKey(submitScope) !== scopeKey) {
          if (isFormCurrent()) invalidateVaultForm();
          return false;
        }
        const revision = await readSavedLoginRevision();
        if (revision === revisionAtCapture && isScopeCurrent()) return isCurrent();
        if (isFormCurrent()) invalidateVaultForm();
        return false;
      },
      commitSavedPassword: revisionAtCapture === undefined ? undefined : async (isCommitCurrent: () => boolean, commit: () => void) => {
        const applied = await runAtSavedLoginRevision(revisionAtCapture, () => {
          if (!isCommitCurrent()) return false;
          commit();
          return true;
        });
        if (!applied && isFormCurrent()) invalidateVaultForm();
        return applied;
      },
      retryDesktopRoute: async () => isFormCurrent() && await operation.retryDesktopRoute() && isFormCurrent(),
      signal: AbortSignal.any([form.signal, operation.signal]),
      dispose: () => {
        operation.dispose();
        if (pendingOperation.current?.controller === form) pendingOperation.current = null;
      },
    };
  };
  const needsPasswordReentry = reentryNoticeOwner === owner;
  return { login, password, captureCredentialGuard, cancelCredentialOperation, setLogin, setPassword, savePassword, setSavePassword, available, restoring, storageError, needsPasswordReentry, preparePasswordPersistence };
}
