// @vitest-environment jsdom

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { authV2Api } from '../../api/trade';
import { useAppStore } from '../../store/useAppStore';
import { TwoFactorAuthDialog } from './TwoFactorAuthDialog';

vi.mock('../../api/trade', () => ({
  authV2Api: {
    enrollTwoFactor: vi.fn(),
    verifyTwoFactor: vi.fn(),
    disableTwoFactor: vi.fn(),
  },
}));

describe('TwoFactorAuthDialog (Wave UI-9)', () => {
  beforeEach(() => {
    useAppStore.getState().reset();
    useAppStore.getState().setAuthenticated(true, '9003', 'master-token');
    vi.mocked(authV2Api.enrollTwoFactor).mockReset();
    vi.mocked(authV2Api.verifyTwoFactor).mockReset();
    vi.mocked(authV2Api.disableTwoFactor).mockReset();
  });

  it('enrolls, displays secret and recovery codes, verifies 6-digit code, and disables 2FA', async () => {
    vi.mocked(authV2Api.enrollTwoFactor).mockResolvedValue({
      enrolled: true,
      enabled: false,
      secret: 'JBSWY3DPEHPK3PXP',
      otpauth_uri: 'otpauth://totp/RTX5:9003?secret=JBSWY3DPEHPK3PXP',
      recovery_codes: ['REC-1111', 'REC-2222'],
    });
    vi.mocked(authV2Api.verifyTwoFactor).mockResolvedValue({ verified: true, enabled: true });
    vi.mocked(authV2Api.disableTwoFactor).mockResolvedValue({ disabled: true });

    render(<TwoFactorAuthDialog isOpen onClose={vi.fn()} accountLogin="9003" />);

    fireEvent.click(screen.getByRole('button', { name: 'Generate Secret' }));
    expect(await screen.findByText('JBSWY3DPEHPK3PXP')).toBeInTheDocument();
    expect(screen.getByText('REC-1111')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('2. Verify Authenticator Code'), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify & Enable' }));

    await waitFor(() => expect(authV2Api.verifyTwoFactor).toHaveBeenCalledWith('123456'));
    expect(await screen.findByText('Enabled')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Disable 2FA'), { target: { value: 'REC-1111' } });
    fireEvent.click(screen.getByRole('button', { name: 'Disable' }));

    await waitFor(() => expect(authV2Api.disableTwoFactor).toHaveBeenCalledWith('REC-1111'));
    expect(await screen.findByText('Not Enabled / Disabled')).toBeInTheDocument();
  });

  it('locks 2FA actions during an investor read-only session', () => {
    useAppStore.getState().setInvestorSession(true);
    render(<TwoFactorAuthDialog isOpen onClose={vi.fn()} accountLogin="9003" />);

    expect(screen.getByText(/disabled during an Investor read-only session/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Generate Secret' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Verify & Enable' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Disable' })).toBeDisabled();
  });
});
