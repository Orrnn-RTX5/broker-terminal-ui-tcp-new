export type PasswordChangeType = 'master' | 'investor';
export type PasswordFieldKey = 'current' | 'new' | 'confirm';

export type PasswordErrorCode =
  | 'CURRENT_PASSWORD_REQUIRED'
  | 'NEW_PASSWORD_REQUIRED'
  | 'CONFIRM_PASSWORD_REQUIRED'
  | 'PASSWORD_MISMATCH'
  | 'PASSWORD_UNCHANGED'
  | 'INVALID_CURRENT_PASSWORD'
  | 'INVESTOR_SAME_AS_MASTER'
  | 'PASSWORD_TOO_SHORT'
  | 'PASSWORD_TOO_LONG'
  | 'WEAK_PASSWORD'
  | 'READ_ONLY_SESSION'
  | 'FORBIDDEN'
  | 'ACCOUNT_DISABLED'
  | 'BROKER_MISMATCH'
  | 'SESSION_EXPIRED'
  | 'RATE_LIMITED'
  | 'UNSUPPORTED'
  | 'PASSWORD_CHANGE_FAILED';

export interface PasswordValidationIssue {
  readonly code: PasswordErrorCode;
  readonly field?: PasswordFieldKey;
  readonly message: string;
}

export interface PasswordChangeInput {
  readonly type: PasswordChangeType;
  readonly currentPassword: string;
  readonly newPassword: string;
  readonly confirmPassword: string;
}

export const PASSWORD_MISMATCH_MESSAGE = 'New Password and Confirm Password do not match.';

export const PASSWORD_MISMATCH_ISSUE: PasswordValidationIssue = Object.freeze({
  code: 'PASSWORD_MISMATCH',
  field: 'confirm',
  message: PASSWORD_MISMATCH_MESSAGE,
});

export const PASSWORD_ERROR_ISSUES: Readonly<Record<PasswordErrorCode, PasswordValidationIssue>> = Object.freeze({
  CURRENT_PASSWORD_REQUIRED: Object.freeze({
    code: 'CURRENT_PASSWORD_REQUIRED',
    field: 'current',
    message: 'Current Master Password is required.',
  }),
  NEW_PASSWORD_REQUIRED: Object.freeze({
    code: 'NEW_PASSWORD_REQUIRED',
    field: 'new',
    message: 'New Password is required.',
  }),
  CONFIRM_PASSWORD_REQUIRED: Object.freeze({
    code: 'CONFIRM_PASSWORD_REQUIRED',
    field: 'confirm',
    message: 'Confirm New Password is required.',
  }),
  PASSWORD_MISMATCH: PASSWORD_MISMATCH_ISSUE,
  PASSWORD_UNCHANGED: Object.freeze({
    code: 'PASSWORD_UNCHANGED',
    field: 'new',
    message: 'New Password must be different from your Current Master Password.',
  }),
  INVALID_CURRENT_PASSWORD: Object.freeze({
    code: 'INVALID_CURRENT_PASSWORD',
    field: 'current',
    message: 'Current Master Password is incorrect.',
  }),
  INVESTOR_SAME_AS_MASTER: Object.freeze({
    code: 'INVESTOR_SAME_AS_MASTER',
    field: 'new',
    message: 'Investor Password must be different from your Master Password.',
  }),
  PASSWORD_TOO_SHORT: Object.freeze({
    code: 'PASSWORD_TOO_SHORT',
    field: 'new',
    message: 'New Password is too short.',
  }),
  PASSWORD_TOO_LONG: Object.freeze({
    code: 'PASSWORD_TOO_LONG',
    field: 'new',
    message: 'New Password is too long.',
  }),
  WEAK_PASSWORD: Object.freeze({
    code: 'WEAK_PASSWORD',
    field: 'new',
    message: 'New Password does not meet the password requirements.',
  }),
  READ_ONLY_SESSION: Object.freeze({
    code: 'READ_ONLY_SESSION',
    message: 'Password changes are not allowed while signed in with an Investor (read-only) password.',
  }),
  FORBIDDEN: Object.freeze({
    code: 'FORBIDDEN',
    message: 'You do not have permission to change this password.',
  }),
  ACCOUNT_DISABLED: Object.freeze({
    code: 'ACCOUNT_DISABLED',
    message: 'This account is disabled.',
  }),
  BROKER_MISMATCH: Object.freeze({
    code: 'BROKER_MISMATCH',
    message: 'The account belongs to a different broker.',
  }),
  SESSION_EXPIRED: Object.freeze({
    code: 'SESSION_EXPIRED',
    message: 'Your session has expired. Please log in again.',
  }),
  RATE_LIMITED: Object.freeze({
    code: 'RATE_LIMITED',
    message: 'Too many password change attempts. Please wait a moment and try again.',
  }),
  UNSUPPORTED: Object.freeze({
    code: 'UNSUPPORTED',
    message: 'Password changes are not supported by this broker server.',
  }),
  PASSWORD_CHANGE_FAILED: Object.freeze({
    code: 'PASSWORD_CHANGE_FAILED',
    message: 'Unable to change the password.',
  }),
});

/**
 * Validates the Change Password form inputs in priority order so every failure
 * identifies the exact password field that needs attention.
 */
export function validatePasswordChangeInput({
  type,
  currentPassword,
  newPassword,
  confirmPassword,
}: PasswordChangeInput): PasswordValidationIssue | null {
  if (type === 'master' && !currentPassword) {
    return PASSWORD_ERROR_ISSUES.CURRENT_PASSWORD_REQUIRED;
  }

  if (!newPassword) {
    return PASSWORD_ERROR_ISSUES.NEW_PASSWORD_REQUIRED;
  }

  if (!confirmPassword) {
    return PASSWORD_ERROR_ISSUES.CONFIRM_PASSWORD_REQUIRED;
  }

  if (newPassword !== confirmPassword) {
    return PASSWORD_MISMATCH_ISSUE;
  }

  if (type === 'master' && newPassword === currentPassword) {
    return PASSWORD_ERROR_ISSUES.PASSWORD_UNCHANGED;
  }

  return null;
}

/**
 * Provides immediate mismatch feedback without interrupting the user while
 * typing a matching prefix in the Confirm New Password field.
 */
export function getLiveConfirmPasswordMismatch(
  newPassword: string,
  confirmPassword: string,
  confirmTouched: boolean,
): PasswordValidationIssue | null {
  if (!newPassword || !confirmPassword || newPassword === confirmPassword) {
    return null;
  }
  if (confirmTouched || !newPassword.startsWith(confirmPassword)) {
    return PASSWORD_MISMATCH_ISSUE;
  }
  return null;
}

const SHARED_CODE_MAP: Readonly<Record<string, PasswordValidationIssue>> = Object.freeze({
  TOKEN_EXPIRED: PASSWORD_ERROR_ISSUES.SESSION_EXPIRED,
  SESSION_EXPIRED: PASSWORD_ERROR_ISSUES.SESSION_EXPIRED,
  INVALID_TOKEN: PASSWORD_ERROR_ISSUES.SESSION_EXPIRED,
  EXPIRED_TOKEN: PASSWORD_ERROR_ISSUES.SESSION_EXPIRED,
  MISSING_TOKEN: PASSWORD_ERROR_ISSUES.SESSION_EXPIRED,
  UNAUTHORIZED: PASSWORD_ERROR_ISSUES.SESSION_EXPIRED,
  BROKER_MISMATCH: PASSWORD_ERROR_ISSUES.BROKER_MISMATCH,
  ACCOUNT_DISABLED: PASSWORD_ERROR_ISSUES.ACCOUNT_DISABLED,
  INVESTOR_READ_ONLY: PASSWORD_ERROR_ISSUES.READ_ONLY_SESSION,
  READ_ONLY_SESSION: PASSWORD_ERROR_ISSUES.READ_ONLY_SESSION,
  READ_ONLY_ACCOUNT: PASSWORD_ERROR_ISSUES.READ_ONLY_SESSION,
  INVESTOR_SESSION_READ_ONLY: PASSWORD_ERROR_ISSUES.READ_ONLY_SESSION,
  FORBIDDEN: PASSWORD_ERROR_ISSUES.FORBIDDEN,
  PERMISSION_DENIED: PASSWORD_ERROR_ISSUES.FORBIDDEN,
  ACCOUNT_MISMATCH: PASSWORD_ERROR_ISSUES.FORBIDDEN,
  RATE_LIMITED: PASSWORD_ERROR_ISSUES.RATE_LIMITED,
  TOO_MANY_REQUESTS: PASSWORD_ERROR_ISSUES.RATE_LIMITED,
  NOT_SUPPORTED: PASSWORD_ERROR_ISSUES.UNSUPPORTED,
  UNSUPPORTED: PASSWORD_ERROR_ISSUES.UNSUPPORTED,
  PASSWORD_CHANGE_UNSUPPORTED: PASSWORD_ERROR_ISSUES.UNSUPPORTED,
  PASSWORD_MISMATCH: PASSWORD_MISMATCH_ISSUE,
  PASSWORDS_DO_NOT_MATCH: PASSWORD_MISMATCH_ISSUE,
  CONFIRM_PASSWORD_MISMATCH: PASSWORD_MISMATCH_ISSUE,
  INVALID_CURRENT_PASSWORD: PASSWORD_ERROR_ISSUES.INVALID_CURRENT_PASSWORD,
  WRONG_CURRENT_PASSWORD: PASSWORD_ERROR_ISSUES.INVALID_CURRENT_PASSWORD,
  INCORRECT_CURRENT_PASSWORD: PASSWORD_ERROR_ISSUES.INVALID_CURRENT_PASSWORD,
  CURRENT_PASSWORD_MISMATCH: PASSWORD_ERROR_ISSUES.INVALID_CURRENT_PASSWORD,
  CURRENT_PASSWORD_INCORRECT: PASSWORD_ERROR_ISSUES.INVALID_CURRENT_PASSWORD,
  INVALID_OLD_PASSWORD: PASSWORD_ERROR_ISSUES.INVALID_CURRENT_PASSWORD,
  WRONG_OLD_PASSWORD: PASSWORD_ERROR_ISSUES.INVALID_CURRENT_PASSWORD,
  INCORRECT_OLD_PASSWORD: PASSWORD_ERROR_ISSUES.INVALID_CURRENT_PASSWORD,
  SAME_PASSWORD: PASSWORD_ERROR_ISSUES.PASSWORD_UNCHANGED,
  PASSWORD_UNCHANGED: PASSWORD_ERROR_ISSUES.PASSWORD_UNCHANGED,
  PASSWORD_REUSE: PASSWORD_ERROR_ISSUES.PASSWORD_UNCHANGED,
  NEW_PASSWORD_SAME_AS_CURRENT: PASSWORD_ERROR_ISSUES.PASSWORD_UNCHANGED,
  INVESTOR_SAME_AS_MASTER: PASSWORD_ERROR_ISSUES.INVESTOR_SAME_AS_MASTER,
  INVESTOR_PASSWORD_SAME_AS_MASTER: PASSWORD_ERROR_ISSUES.INVESTOR_SAME_AS_MASTER,
  SAME_AS_MASTER_PASSWORD: PASSWORD_ERROR_ISSUES.INVESTOR_SAME_AS_MASTER,
  PASSWORD_TOO_SHORT: PASSWORD_ERROR_ISSUES.PASSWORD_TOO_SHORT,
  PASSWORD_TOO_LONG: PASSWORD_ERROR_ISSUES.PASSWORD_TOO_LONG,
  WEAK_PASSWORD: PASSWORD_ERROR_ISSUES.WEAK_PASSWORD,
  PASSWORD_TOO_WEAK: PASSWORD_ERROR_ISSUES.WEAK_PASSWORD,
  PASSWORD_POLICY: PASSWORD_ERROR_ISSUES.WEAK_PASSWORD,
  PASSWORD_POLICY_VIOLATION: PASSWORD_ERROR_ISSUES.WEAK_PASSWORD,
  INVALID_NEW_PASSWORD: PASSWORD_ERROR_ISSUES.WEAK_PASSWORD,
  INVALID_PASSWORD_FORMAT: PASSWORD_ERROR_ISSUES.WEAK_PASSWORD,
  CURRENT_PASSWORD_REQUIRED: PASSWORD_ERROR_ISSUES.CURRENT_PASSWORD_REQUIRED,
  NEW_PASSWORD_REQUIRED: PASSWORD_ERROR_ISSUES.NEW_PASSWORD_REQUIRED,
  PASSWORD_REQUIRED: PASSWORD_ERROR_ISSUES.NEW_PASSWORD_REQUIRED,
});

const MASTER_ONLY_CODE_MAP: Readonly<Record<string, PasswordValidationIssue>> = Object.freeze({
  INVALID_PASSWORD: PASSWORD_ERROR_ISSUES.INVALID_CURRENT_PASSWORD,
  WRONG_PASSWORD: PASSWORD_ERROR_ISSUES.INVALID_CURRENT_PASSWORD,
  INCORRECT_PASSWORD: PASSWORD_ERROR_ISSUES.INVALID_CURRENT_PASSWORD,
  INVALID_CREDENTIALS: PASSWORD_ERROR_ISSUES.INVALID_CURRENT_PASSWORD,
});

const PASSWORD_TOO_SHORT_8_WITH_COMPLEXITY_ISSUE: PasswordValidationIssue = Object.freeze({
  code: 'WEAK_PASSWORD',
  field: 'new',
  message: 'New Password must be at least 8 characters and include a letter and a number.',
});

const PASSWORD_TOO_SHORT_8_ISSUE: PasswordValidationIssue = Object.freeze({
  code: 'PASSWORD_TOO_SHORT',
  field: 'new',
  message: 'New Password must be at least 8 characters long.',
});

const PASSWORD_TOO_SHORT_6_ISSUE: PasswordValidationIssue = Object.freeze({
  code: 'PASSWORD_TOO_SHORT',
  field: 'new',
  message: 'New Password must be at least 6 characters long.',
});

const MAX_PHRASE_SCAN_LENGTH = 500;

const normalizeCandidateText = (value: unknown): string => {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, MAX_PHRASE_SCAN_LENGTH);
};

const classifyPasswordErrorText = (
  text: string,
  passwordType: PasswordChangeType,
): PasswordValidationIssue | null => {
  if (!text) return null;

  if (
    /\b(?:token|jwt|bearer|session)\b.*\b(?:expired|invalid|missing|revoked|unauthorized)\b/i.test(text)
    || /\b(?:expired|invalid|missing|revoked)\b.*\b(?:token|jwt|bearer|authorization|session)\b/i.test(text)
    || /^\s*(?:unauthorized|unauthenticated|session expired|expired)\s*\.?\s*$/i.test(text)
  ) {
    return PASSWORD_ERROR_ISSUES.SESSION_EXPIRED;
  }

  if (
    /\bconfirm(?:ation)?\b.*\b(?:not match|mismatch|different)\b/i.test(text)
    || /\bpasswords?\b.*\b(?:do not|don't)\s+match\b/i.test(text)
    || /\bpassword\s+mismatch\b/i.test(text)
  ) {
    return PASSWORD_MISMATCH_ISSUE;
  }

  if (
    /\b(?:current|old|existing|master)\s+password\b.*\b(?:incorrect|invalid|wrong|mismatch|does not match|doesn't match|not match|failed)\b/i.test(text)
    || /\b(?:incorrect|invalid|wrong)\s+(?:current|old|existing|master)\s+password\b/i.test(text)
  ) {
    return PASSWORD_ERROR_ISSUES.INVALID_CURRENT_PASSWORD;
  }

  if (/\b(?:current|old|existing|master)\s+password\b.*\b(?:required|missing|empty)\b/i.test(text)) {
    return PASSWORD_ERROR_ISSUES.CURRENT_PASSWORD_REQUIRED;
  }

  if (
    /\binvestor\b.*\b(?:same as|cannot match|must be different from|cannot be the same as|equals?)\b.*\bmaster\b/i.test(text)
    || /\bmaster\b.*\b(?:same as|cannot match|must be different from|cannot be the same as)\b.*\binvestor\b/i.test(text)
    || (passwordType === 'investor' && /\b(?:same as|cannot match|must be different|cannot be the same)\b.*\bmaster\b/i.test(text))
  ) {
    return PASSWORD_ERROR_ISSUES.INVESTOR_SAME_AS_MASTER;
  }

  if (
    /\b(?:new\s+)?password\b.*\b(?:same as|must be different|cannot be the same|different from|unchanged|previously used|reused)\b/i.test(text)
    || /\b(?:must be different|cannot be the same)\b.*\b(?:current|old)\s+password\b/i.test(text)
  ) {
    return PASSWORD_ERROR_ISSUES.PASSWORD_UNCHANGED;
  }

  if (
    /\b(?:at least|minimum(?:\s+of)?|min(?:imum)?\s+length(?:\s+of)?)\s*8\s*char/i.test(text)
    && /\b(?:letter|number|digit|uppercase|lowercase|special|symbol)\b/i.test(text)
  ) {
    return PASSWORD_TOO_SHORT_8_WITH_COMPLEXITY_ISSUE;
  }

  if (/\b(?:at least|minimum(?:\s+of)?|min(?:imum)?\s+length(?:\s+of)?)\s*8\s*char/i.test(text)) {
    return PASSWORD_TOO_SHORT_8_ISSUE;
  }

  if (/\b(?:at least|minimum(?:\s+of)?|min(?:imum)?\s+length(?:\s+of)?)\s*6\s*char/i.test(text)) {
    return PASSWORD_TOO_SHORT_6_ISSUE;
  }

  if (/\btoo\s+short\b|\bmin(?:imum)?\s+length\b|\bat\s+least\s+\d+\s+char/i.test(text)) {
    return PASSWORD_ERROR_ISSUES.PASSWORD_TOO_SHORT;
  }

  if (/\btoo\s+long\b|\bmax(?:imum)?\s+length\b|\bat\s+most\s+\d+\s+char|\bexceeds?\s+(?:maximum|max)\b/i.test(text)) {
    return PASSWORD_ERROR_ISSUES.PASSWORD_TOO_LONG;
  }

  if (
    /\b(?:too\s+)?weak\b|\bcomplexity\b|\bpassword\s+policy\b/i.test(text)
    || /\b(?:must|should)\s+(?:include|contain)\b.*\b(?:letter|number|digit|uppercase|lowercase|special|symbol|character)\b/i.test(text)
    || /\binvalid\s+(?:new|investor)\s+password\b/i.test(text)
  ) {
    return PASSWORD_ERROR_ISSUES.WEAK_PASSWORD;
  }

  if (/\b(?:new|investor)\s+password\b.*\b(?:required|missing|empty)\b/i.test(text)) {
    return PASSWORD_ERROR_ISSUES.NEW_PASSWORD_REQUIRED;
  }

  if (
    passwordType === 'master'
    && (
      /\b(?:incorrect|wrong|invalid)\s+password\b/i.test(text)
      || /\binvalid\s+credentials\b/i.test(text)
      || /\bpassword\s+(?:is\s+)?(?:incorrect|wrong|invalid)\b/i.test(text)
    )
  ) {
    return PASSWORD_ERROR_ISSUES.INVALID_CURRENT_PASSWORD;
  }

  if (
    /\bread[- ]?only\b/i.test(text)
    || /\binvestor\s+(?:account|session|login|user)s?\s+(?:cannot|can't|not allowed|forbidden)\b/i.test(text)
  ) {
    return PASSWORD_ERROR_ISSUES.READ_ONLY_SESSION;
  }

  if (/\baccount\b.*\bdisabled\b|\bdisabled\b.*\baccount\b/i.test(text)) {
    return PASSWORD_ERROR_ISSUES.ACCOUNT_DISABLED;
  }

  if (/\bnot\s+supported\b|\bunsupported\b|\bnot\s+implemented\b/i.test(text)) {
    return PASSWORD_ERROR_ISSUES.UNSUPPORTED;
  }

  return null;
};

/**
 * Classifies a backend password-change HTTP error into a safe, fixed,
 * user-facing validation issue without echoing raw response text (preventing
 * reflected-secret leakage).
 */
export function classifyPasswordApiError(
  status: number,
  passwordType: PasswordChangeType,
  body: Record<string, unknown> | null,
  plainText = '',
): PasswordValidationIssue {
  const nestedError = body?.error && typeof body.error === 'object' && !Array.isArray(body.error)
    ? (body.error as Record<string, unknown>)
    : null;

  const codeCandidates = [
    body?.code,
    body?.error_code,
    body?.error,
    nestedError?.code,
    nestedError?.error_code,
  ];
  for (const candidate of codeCandidates) {
    if (typeof candidate !== 'string') continue;
    const normalizedCode = candidate.trim().toUpperCase();
    if (!normalizedCode) continue;
    if (Object.hasOwn(SHARED_CODE_MAP, normalizedCode)) {
      return SHARED_CODE_MAP[normalizedCode];
    }
    if (passwordType === 'master' && Object.hasOwn(MASTER_ONLY_CODE_MAP, normalizedCode)) {
      return MASTER_ONLY_CODE_MAP[normalizedCode];
    }
  }

  const textCandidates = [
    normalizeCandidateText(body?.message),
    normalizeCandidateText(body?.error),
    normalizeCandidateText(body?.detail),
    normalizeCandidateText(nestedError?.message),
    normalizeCandidateText(nestedError?.detail),
    normalizeCandidateText(plainText),
  ];

  for (const text of textCandidates) {
    const matched = classifyPasswordErrorText(text, passwordType);
    if (matched) return matched;
  }

  if (status === 401) {
    return passwordType === 'master'
      ? PASSWORD_ERROR_ISSUES.INVALID_CURRENT_PASSWORD
      : PASSWORD_ERROR_ISSUES.SESSION_EXPIRED;
  }

  if (status === 403) {
    return PASSWORD_ERROR_ISSUES.FORBIDDEN;
  }

  if (status === 404 || status === 405 || status === 501) {
    return PASSWORD_ERROR_ISSUES.UNSUPPORTED;
  }

  if (status === 429) {
    return PASSWORD_ERROR_ISSUES.RATE_LIMITED;
  }

  return PASSWORD_ERROR_ISSUES.PASSWORD_CHANGE_FAILED;
}

const VALID_FIELD_KEYS = new Set<PasswordFieldKey>(['current', 'new', 'confirm']);

export function extractPasswordIssueFromError(
  err: unknown,
  passwordType: PasswordChangeType,
): PasswordValidationIssue {
  if (err && typeof err === 'object') {
    const record = err as { status?: unknown; message?: unknown; data?: unknown };
    const data = record.data && typeof record.data === 'object'
      ? (record.data as { code?: unknown; field?: unknown })
      : null;

    if (typeof data?.code === 'string' && Object.hasOwn(PASSWORD_ERROR_ISSUES, data.code)) {
      const code = data.code as PasswordErrorCode;
      const canonical = PASSWORD_ERROR_ISSUES[code];
      const field = typeof data.field === 'string' && VALID_FIELD_KEYS.has(data.field as PasswordFieldKey)
        ? (data.field as PasswordFieldKey)
        : canonical.field;
      const message = typeof record.message === 'string' && record.message.trim()
        ? record.message.trim()
        : canonical.message;
      return { code, field, message };
    }

    if (typeof record.message === 'string' && record.message.trim()) {
      const text = record.message.trim();
      const matched = classifyPasswordErrorText(text, passwordType);
      if (matched) return matched;
      return {
        code: 'PASSWORD_CHANGE_FAILED',
        message: text,
      };
    }
  }

  return {
    code: 'PASSWORD_CHANGE_FAILED',
    message: 'Password changes are unavailable.',
  };
}
