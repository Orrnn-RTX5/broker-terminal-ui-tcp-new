import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LoginDialog } from './LoginDialog';

const runtime = vi.hoisted(() => ({ login: vi.fn(), persist: vi.fn(), setAuthenticated: vi.fn() }));
vi.mock('../hooks/useUiTranslation', () => ({ useUiTranslation: () => (text: string) => text }));
vi.mock('../api/trade', () => ({ authV2Api: { login: runtime.login } }));
vi.mock('../services/brokerSession', async (importOriginal) => ({
  ...await importOriginal<typeof import('../services/brokerSession')>(),
  persistBrokerSessionDiscovery: runtime.persist,
}));
vi.mock('../store/useAppStore', () => ({ useAppStore: { getState: () => ({ accountId: '', setAuthenticated: runtime.setAuthenticated }) } }));
vi.mock('../config/api', async importOriginal => ({
  ...await importOriginal<typeof import('../config/api')>(),
  BROKER_DISCOVERY_URL: 'https://directory.test',
  normalizeBrokerServerUrl: (url: string) => url,
  toLocalDevProxyUrl: (url: string) => url,
  updateDynamicUrls: vi.fn(),
}));
vi.mock('../config/backendTarget.js', async importOriginal => ({
  ...await importOriginal<typeof import('../config/backendTarget.js')>(),
  isDesktopBackendTarget: () => true,
  getBackendTarget: () => String((window as typeof runtimeWindow).__RTX_RUNTIME_CONFIG__?.API_HOST || 'https://desktop-backend.test'),
  normalizeBrokerInfoForTarget: (broker: unknown) => broker,
  resolveBrokerBackendUrl: () => 'https://wrong-environment.test',
  resolveBrokerExtApiUrl: () => 'https://wrong-environment.test',
}));
vi.mock('./WelcomeTerminal', () => ({ pickDiscoveryBroker: (rows: unknown[]) => rows[0] }));

const brokers = [
  { broker_id: 'achiever', broker_name: 'Achiever Financials', server_url: 'https://achiever.test' },
  { broker_id: 'nexa-routing', broker_name: 'Nexa', server_url: 'https://nexa.test' },
  { broker_id: 'disabled', broker_name: 'Disabled Broker', server_url: 'https://disabled.test', enabled: false },
];
const fetchMock = vi.fn();
const runtimeWindow = window as Window & { __RTX_RUNTIME_CONFIG__?: Record<string, unknown> };
beforeEach(() => {
  runtimeWindow.__RTX_RUNTIME_CONFIG__ = { BACKEND_TARGET: 'desktop' };
  vi.clearAllMocks();
  localStorage.clear();
  fetchMock.mockImplementation(async (url: string) => new Response(JSON.stringify(url.endsWith('/broker/servers') ? brokers : { status: 'ok' })));
  vi.stubGlobal('fetch', fetchMock);
  runtime.login.mockRejectedValue(new Error('Test authentication rejected'));
});
afterEach(() => {
  delete runtimeWindow.__RTX_RUNTIME_CONFIG__;
  vi.unstubAllGlobals();
});

it('lets the user continue viewing from trade login without showing the trade notice', async () => {
  const close = vi.fn();
  render(<LoginDialog isOpen onClose={close} reason="trade" />);
  const dialog = screen.getByRole('dialog', { name: 'RTX5 Terminal 64-Bit' });
  expect(dialog).toHaveAttribute('aria-modal', 'true');
  expect(dialog).not.toHaveTextContent('Log in to your trading account to place an order.');
  expect(dialog).not.toHaveTextContent('No order has been placed.');
  await waitFor(() => expect(screen.getByRole('button', { name: 'Log in' })).toBeEnabled());
  expect(screen.getByRole('dialog', { name: 'Sign in to Achiever Financials' })).toBeInTheDocument();
  expect(screen.queryByText('Server online')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Continue viewing' }));
  expect(close).toHaveBeenCalledOnce();
  expect(runtime.login).not.toHaveBeenCalled();
});

it('keeps the configured branding on an unnamed broker and shows the refreshed heading logo after reselecting it', async () => {
  const broker = brokers[0];
  Object.assign(runtimeWindow.__RTX_RUNTIME_CONFIG__!, {
    BROKER_ID: broker.broker_id, BROKER_NAME: broker.broker_name,
    API_HOST: broker.server_url, WS_HOST: 'wss://achiever.test',
  });
  const originalLogo = 'https://assets.example.test/original.svg';
  const updatedLogo = 'https://assets.example.test/updated.svg';
  let logo = originalLogo;
  let name = '';
  fetchMock.mockImplementation(async (url: string) => new Response(JSON.stringify(url.endsWith('/broker/servers')
    ? [{ ...broker, broker_name: name, logo_url: logo }, brokers[1]]
    : {})));

  render(<LoginDialog isOpen onClose={vi.fn()} />);
  const login = screen.getByRole('button', { name: 'Log in' });
  await waitFor(() => expect(login).toBeEnabled());
  const dialog = screen.getByRole('dialog', { name: 'Sign in to Achiever Financials' });
  const headingLogo = () => dialog.querySelector('[data-rtx-login-title-brand] img');
  expect(headingLogo()).toHaveAttribute('src', originalLogo);

  const picker = screen.getByRole('combobox', { name: 'Broker Server' });
  const password = screen.getByPlaceholderText('Password');
  await userEvent.setup().type(password, 'test-password');
  logo = updatedLogo;
  name = 'Updated Markets';
  fireEvent.focus(picker);
  await screen.findByRole('option', { name });
  expect(headingLogo()).toHaveAttribute('src', originalLogo);
  expect(picker).toHaveValue(broker.broker_id);
  expect(login).toBeEnabled();
  expect(password).toHaveValue('test-password');

  fireEvent.change(picker, { target: { value: brokers[1].broker_id } });
  fireEvent.change(picker, { target: { value: broker.broker_id } });
  await screen.findByRole('dialog', { name: 'Sign in to Updated Markets' });
  expect(headingLogo()).toHaveAttribute('src', updatedLogo);
});

it('keeps a locked Add-account login on the pinned address when a differently cased directory id points elsewhere', async () => {
  const pinnedId = 'broker-a';
  const pinnedAddress = '192.0.2.15:4443';
  const discovered = {
    broker_id: 'BROKER-A', broker_name: 'Broker A Markets',
    server_url: 'https://broker-b.test', tcp_addr: '192.0.2.17:4443',
  };
  const pinnedUrl = 'https://broker-a.test';
  Object.assign(runtimeWindow.__RTX_RUNTIME_CONFIG__!, {
    BROKER_ID: pinnedId, API_HOST: pinnedUrl, WS_HOST: 'wss://broker-a.test',
    TCP_SERVER_ADDR: pinnedAddress, CONFIGURED_BROKER_ID: pinnedId, CONFIGURED_BROKER_TCP_ADDR: pinnedAddress,
  });
  let targetTcp = pinnedAddress;
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/broker/servers')) return new Response(JSON.stringify([discovered]));
    if (url.endsWith('/switch-broker')) {
      targetTcp = JSON.parse(String(init?.body)).tcp_addr;
      return new Response('{}');
    }
    return new Response('{}', { status: url === `${pinnedUrl}/health` && targetTcp === pinnedAddress ? 200 : 503 });
  });

  render(<LoginDialog isOpen onClose={vi.fn()} reason="add-account" lockedBrokerId={pinnedId} />);
  const login = screen.getByRole('button', { name: 'Log in' });
  await waitFor(() => expect(login).toBeEnabled());
  const picker = screen.getByRole('combobox', { name: 'Broker Server' });
  expect(picker).toBeDisabled();
  expect(picker).toHaveValue(pinnedId);
  expect(fetchMock).toHaveBeenCalledWith(`${pinnedUrl}/health`, expect.anything());
  expect(fetchMock).not.toHaveBeenCalledWith(`${discovered.server_url}/health`, expect.anything());

  fireEvent.change(screen.getByPlaceholderText('Account ID'), { target: { value: '12345' } });
  fireEvent.change(screen.getByPlaceholderText('Password'), { target: { value: 'test-password' } });
  fireEvent.click(login);
  await waitFor(() => expect(runtime.login).toHaveBeenCalledWith(
    expect.objectContaining({ broker_id: pinnedId }),
    expect.objectContaining({ baseUrl: `${pinnedUrl}/api/v2`, skipDynamicUrl: true }),
  ));
  await screen.findByText('Test authentication rejected');
  expect(targetTcp).toBe(pinnedAddress);
  expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/switch-broker'))).toBe(false);
});

it('lists all servers before credentials, clears the password, and logs in to the selected directory endpoint', async () => {
  render(<LoginDialog isOpen onClose={vi.fn()} />);
  const server = screen.getByRole('combobox', { name: 'Broker Server' });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Log in' })).toBeEnabled());
  expect(screen.getByRole('option', { name: 'Achiever Financials' })).toBeInTheDocument();
  expect(screen.getByRole('option', { name: 'Nexa' })).toBeInTheDocument();
  expect(screen.queryByRole('option', { name: 'Grow Trading Academy' })).not.toBeInTheDocument();
  expect(screen.queryByRole('option', { name: 'MyProp' })).not.toBeInTheDocument();
  expect(screen.getByRole('option', { name: 'Disabled Broker (Unavailable)' })).toBeDisabled();
  const account = screen.getByPlaceholderText('Account ID');
  const password = screen.getByPlaceholderText('Password');
  expect(screen.getByLabelText('Account ID', { exact: true })).toBe(account);
  expect(screen.getByLabelText('Password', { exact: true })).toBe(password);
  expect(server.compareDocumentPosition(account) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.change(password, { target: { value: 'old-password' } });
  fireEvent.change(server, { target: { value: 'nexa-routing' } });
  expect(password).toHaveValue('');
  await waitFor(() => expect(screen.getByRole('button', { name: 'Log in' })).toBeEnabled());
  expect(fetchMock).toHaveBeenCalledWith('https://nexa.test/health', expect.anything());
  fireEvent.change(account, { target: { value: '12345' } });
  fireEvent.change(password, { target: { value: 'new-password' } });
  fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
  await waitFor(() => expect(runtime.login).toHaveBeenCalledWith(
    { username: '12345', password: 'new-password', broker_id: 'nexa-routing' },
    expect.objectContaining({ baseUrl: 'https://nexa.test/api/v2', skipDynamicUrl: true }),
  ));
  await screen.findByText('Test authentication rejected');
});

it('blocks credentials and login when the selected server is offline', async () => {
  let resolveHealth!: (response: Response) => void;
  const healthResponse = new Promise<Response>(resolve => {
    resolveHealth = resolve;
  });
  fetchMock.mockImplementation((url: string) => {
    if (url.endsWith('/health')) return healthResponse;
    return Promise.resolve(new Response(JSON.stringify(url.endsWith('/broker/servers') ? brokers : {})));
  });
  render(<LoginDialog isOpen onClose={vi.fn()} />);
  await waitFor(() => expect(screen.getByRole('combobox', { name: 'Broker Server' })).toBeEnabled());
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('https://achiever.test/health', expect.anything()));
  expect(screen.getByPlaceholderText('Account ID')).toBeDisabled();
  expect(screen.getByPlaceholderText('Password')).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Log in' })).toBeDisabled();
  expect(screen.queryByText('Checking server...')).not.toBeInTheDocument();
  expect(screen.queryByText('Server online')).not.toBeInTheDocument();
  expect(screen.queryByText('Server unavailable')).not.toBeInTheDocument();
  await act(async () => {
    resolveHealth(new Response(JSON.stringify({}), { status: 503 }));
  });
  expect(screen.queryByText('Server online')).not.toBeInTheDocument();
  expect(screen.queryByText('Server unavailable')).not.toBeInTheDocument();
  expect(screen.getByPlaceholderText('Account ID')).toBeDisabled();
  expect(screen.getByPlaceholderText('Password')).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Log in' })).toBeDisabled();
  fireEvent.submit(screen.getByRole('button', { name: 'Log in' }).closest('form')!);
  expect(await screen.findByRole('alert')).toHaveTextContent('Select an available broker server and wait for the server check.');
  expect(runtime.login).not.toHaveBeenCalled();
});

it.each([
  [403, 'This account has been disabled', 'This account has been disabled'],
  [403, 'Account on nexa-routing is suspended; contact support.', 'Account on Nexa is suspended; contact support.'],
  [401, "Broker 'nexa-routing' not found", 'Broker temporarily unavailable'],
])('preserves actionable messages and replaces only routing handles on LoginDialog failure %s (%s)', async (status, message, expected) => {
  runtime.login.mockRejectedValueOnce(Object.assign(new Error(message), { status }));
  render(<LoginDialog isOpen onClose={vi.fn()} />);
  const server = screen.getByRole('combobox', { name: 'Broker Server' });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Log in' })).toBeEnabled());
  fireEvent.change(server, { target: { value: 'nexa-routing' } });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Log in' })).toBeEnabled());
  fireEvent.change(screen.getByPlaceholderText('Account ID'), { target: { value: '12345' } });
  fireEvent.change(screen.getByPlaceholderText('Password'), { target: { value: 'new-password' } });
  fireEvent.click(screen.getByRole('button', { name: 'Log in' }));

  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(expected);
  expect(alert).not.toHaveTextContent('nexa-routing');
});
