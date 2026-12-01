import { describe, expect, it } from 'vitest';
import {
  classifyPasswordApiError,
  extractPasswordIssueFromError,
  getLiveConfirmPasswordMismatch,
  PASSWORD_MISMATCH_MESSAGE,
  validatePasswordChangeInput,
} from './passwordValidation';

describe('validatePasswordChangeInput', () => {
  it('returns field-specific errors for missing fields in Master Password mode', () => {
    expect(validatePasswordChangeInput({
      type: 'master',
      currentPassword: '',
      newPassword: 'NewPass@101',
      confirmPassword: 'NewPass@101',
    })).toEqual({
      code: 'CURRENT_PASSWORD_REQUIRED',
      field: 'current',
      message: 'Current Master Password is required.',
    });

    expect(validatePasswordChangeInput({
      type: 'master',
      currentPassword: 'YoForex@101',
      newPassword: '',
      confirmPassword: 'NewPass@101',
    })).toEqual({
      code: 'NEW_PASSWORD_REQUIRED',
      field: 'new',
      message: 'New Password is required.',
    });

    expect(validatePasswordChangeInput({
      type: 'master',
      currentPassword: 'YoForex@101',
      newPassword: 'NewPass@101',
      confirmPassword: '',
    })).toEqual({
      code: 'CONFIRM_PASSWORD_REQUIRED',
      field: 'confirm',
      message: 'Confirm New Password is required.',
    });
  });

  it('reports exact mismatch message when New Password and Confirm Password do not match', () => {
    expect(validatePasswordChangeInput({
      type: 'master',
      currentPassword: 'YoForex@101',
      newPassword: 'Raj@101',
      confirmPassword: 'TechYoForex@101',
    })).toEqual({
      code: 'PASSWORD_MISMATCH',
      field: 'confirm',
      message: PASSWORD_MISMATCH_MESSAGE,
    });

    expect(validatePasswordChangeInput({
      type: 'master',
      currentPassword: 'YoForex@101',
      newPassword: 'NewPass@101 ',
      confirmPassword: 'NewPass@101',
    })).toEqual({
      code: 'PASSWORD_MISMATCH',
      field: 'confirm',
      message: 'New Password and Confirm Password do not match.',
    });
  });

  it('rejects reusing the Current Master Password as the New Password', () => {
    expect(validatePasswordChangeInput({
      type: 'master',
      currentPassword: 'YoForex@101',
      newPassword: 'YoForex@101',
      confirmPassword: 'YoForex@101',
    })).toEqual({
      code: 'PASSWORD_UNCHANGED',
      field: 'new',
      message: 'New Password must be different from your Current Master Password.',
    });
  });

  it('validates Investor Password mode without requiring Current Password', () => {
    expect(validatePasswordChangeInput({
      type: 'investor',
      currentPassword: '',
      newPassword: '',
      confirmPassword: '',
    })).toEqual({
      code: 'NEW_PASSWORD_REQUIRED',
      field: 'new',
      message: 'New Password is required.',
    });

    expect(validatePasswordChangeInput({
      type: 'investor',
      currentPassword: '',
      newPassword: 'Investor@101',
      confirmPassword: 'Other@101',
    })).toEqual({
      code: 'PASSWORD_MISMATCH',
      field: 'confirm',
      message: 'New Password and Confirm Password do not match.',
    });

    expect(validatePasswordChangeInput({
      type: 'investor',
      currentPassword: '',
      newPassword: 'Investor@101',
      confirmPassword: 'Investor@101',
    })).toBeNull();
  });
});

describe('getLiveConfirmPasswordMismatch', () => {
  it('waits while typing a matching prefix until blurred, and flags immediate divergence', () => {
    expect(getLiveConfirmPasswordMismatch('Raj@101', 'Raj', false)).toBeNull();
    expect(getLiveConfirmPasswordMismatch('Raj@101', 'Raj', true)?.message)
      .toBe('New Password and Confirm Password do not match.');
    expect(getLiveConfirmPasswordMismatch('Raj@101', 'TechYoForex@101', false)?.message)
      .toBe('New Password and Confirm Password do not match.');
    expect(getLiveConfirmPasswordMismatch('Raj@101', 'Raj@101', true)).toBeNull();
    expect(getLiveConfirmPasswordMismatch('Raj@101', '', true)).toBeNull();
  });
});

describe('classifyPasswordApiError', () => {
  it('distinguishes wrong Current Master Password from New Password and session errors', () => {
    expect(classifyPasswordApiError(400, 'master', { code: 'INVALID_CURRENT_PASSWORD' })).toEqual({
      code: 'INVALID_CURRENT_PASSWORD',
      field: 'current',
      message: 'Current Master Password is incorrect.',
    });

    expect(classifyPasswordApiError(401, 'master', { error: 'current password is incorrect' })).toEqual({
      code: 'INVALID_CURRENT_PASSWORD',
      field: 'current',
      message: 'Current Master Password is incorrect.',
    });

    expect(classifyPasswordApiError(401, 'master', null, 'Invalid old password')).toEqual({
      code: 'INVALID_CURRENT_PASSWORD',
      field: 'current',
      message: 'Current Master Password is incorrect.',
    });

    expect(classifyPasswordApiError(401, 'master', { error: { code: 'WRONG_PASSWORD', message: 'Wrong password' } })).toEqual({
      code: 'INVALID_CURRENT_PASSWORD',
      field: 'current',
      message: 'Current Master Password is incorrect.',
    });

    expect(classifyPasswordApiError(401, 'master', null)).toEqual({
      code: 'INVALID_CURRENT_PASSWORD',
      field: 'current',
      message: 'Current Master Password is incorrect.',
    });
  });

  it('classifies New Password policy, length, and reuse errors specifically against the new field', () => {
    expect(classifyPasswordApiError(400, 'master', {
      error: 'new password must be at least 8 characters and include a letter and a number',
    })).toEqual({
      code: 'WEAK_PASSWORD',
      field: 'new',
      message: 'New Password must be at least 8 characters and include a letter and a number.',
    });

    expect(classifyPasswordApiError(400, 'master', {
      error: 'new password must be at least 8 characters',
    })).toEqual({
      code: 'PASSWORD_TOO_SHORT',
      field: 'new',
      message: 'New Password must be at least 8 characters long.',
    });

    expect(classifyPasswordApiError(400, 'master', {
      error: 'new password must be at least 6 characters',
    })).toEqual({
      code: 'PASSWORD_TOO_SHORT',
      field: 'new',
      message: 'New Password must be at least 6 characters long.',
    });

    expect(classifyPasswordApiError(400, 'master', { code: 'WEAK_PASSWORD' })).toEqual({
      code: 'WEAK_PASSWORD',
      field: 'new',
      message: 'New Password does not meet the password requirements.',
    });

    expect(classifyPasswordApiError(400, 'master', {
      message: 'New password cannot be the same as current password',
    })).toEqual({
      code: 'PASSWORD_UNCHANGED',
      field: 'new',
      message: 'New Password must be different from your Current Master Password.',
    });

    expect(classifyPasswordApiError(400, 'investor', {
      error: 'investor password cannot be the same as master password',
    })).toEqual({
      code: 'INVESTOR_SAME_AS_MASTER',
      field: 'new',
      message: 'Investor Password must be different from your Master Password.',
    });
  });

  it('handles session expiry, read-only permissions, broker mismatch, rate limits, and secret redaction', () => {
    expect(classifyPasswordApiError(401, 'master', { code: 'TOKEN_EXPIRED' })).toEqual({
      code: 'SESSION_EXPIRED',
      message: 'Your session has expired. Please log in again.',
    });

    expect(classifyPasswordApiError(401, 'investor', null)).toEqual({
      code: 'SESSION_EXPIRED',
      message: 'Your session has expired. Please log in again.',
    });

    expect(classifyPasswordApiError(403, 'master', { error: 'read-only investor session' })).toEqual({
      code: 'READ_ONLY_SESSION',
      message: 'Password changes are not allowed while signed in with an Investor (read-only) password.',
    });

    expect(classifyPasswordApiError(403, 'master', { code: 'BROKER_MISMATCH' })).toEqual({
      code: 'BROKER_MISMATCH',
      message: 'The account belongs to a different broker.',
    });

    expect(classifyPasswordApiError(429, 'master', null)).toEqual({
      code: 'RATE_LIMITED',
      message: 'Too many password change attempts. Please wait a moment and try again.',
    });

    // Redaction: arbitrary echoed passwords must fall back to the generic message.
    const leaked = 'investor-fixture-password';
    expect(classifyPasswordApiError(400, 'investor', { message: leaked, error: leaked, password: leaked })).toEqual({
      code: 'PASSWORD_CHANGE_FAILED',
      message: 'Unable to change the password.',
    });

    // Investor endpoint must not misclassify INVALID_PASSWORD as Current Master Password.
    expect(classifyPasswordApiError(400, 'investor', { code: 'INVALID_PASSWORD' })).toEqual({
      code: 'PASSWORD_CHANGE_FAILED',
      message: 'Unable to change the password.',
    });
  });

  it('extracts structured password issues from ApiError instances and plain Error objects', () => {
    expect(extractPasswordIssueFromError({
      status: 401,
      message: 'Current Master Password is incorrect.',
      data: { code: 'INVALID_CURRENT_PASSWORD', field: 'current' },
    }, 'master')).toEqual({
      code: 'INVALID_CURRENT_PASSWORD',
      field: 'current',
      message: 'Current Master Password is incorrect.',
    });

    expect(extractPasswordIssueFromError(new Error('Current password is incorrect'), 'master')).toEqual({
      code: 'INVALID_CURRENT_PASSWORD',
      field: 'current',
      message: 'Current Master Password is incorrect.',
    });
  });
});
