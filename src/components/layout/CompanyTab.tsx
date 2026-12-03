import { useCallback, useEffect, useMemo, useState } from 'react';
import { Building2, ExternalLink, Globe, RefreshCw, ShieldCheck } from 'lucide-react';
import { DEFAULT_COMPANY_URL, sanitizeCompanyUrl } from './companyRuntime';
import { getRuntimeBrokerConfiguration } from '../../config/backendTarget.js';
import { BROKER_CHROME_EVENT, getBrokerChrome, isPlaceholderBrokerLogoUrl } from '../../services/brokerPresentation';
import { isBrokerName } from '../../services/brokerDisplayName';
import { useAppStore } from '../../store/useAppStore';
import { useUiTranslation } from '../../hooks/useUiTranslation';
import './company-tab.css';

export { DEFAULT_COMPANY_URL };

export interface CompanyTabProps {
    active?: boolean;
    url?: string;
}

const resolveSafeLogoUrl = (rawLogo: string): string | null => {
    const trimmed = String(rawLogo || '').trim();
    if (!trimmed || isPlaceholderBrokerLogoUrl(trimmed)) return null;
    if (trimmed.startsWith('/') || trimmed.startsWith('./')) return trimmed;
    return sanitizeCompanyUrl(trimmed);
};

export function CompanyTab({ url = DEFAULT_COMPANY_URL }: CompanyTabProps) {
    const tr = useUiTranslation();
    const resolvedUrl = useMemo(() => sanitizeCompanyUrl(url), [url]);
    const [chrome, setChrome] = useState(() => getBrokerChrome());
    const [logoFailed, setLogoFailed] = useState(false);

    const isAuthenticated = useAppStore((state) => state.isAuthenticated);
    const accountId = useAppStore((state) => state.accountId);
    const account = useAppStore((state) => state.account);

    const syncChrome = useCallback(() => {
        setChrome(getBrokerChrome());
        setLogoFailed(false);
    }, []);

    useEffect(() => {
        if (typeof window === 'undefined') return undefined;
        window.addEventListener(BROKER_CHROME_EVENT, syncChrome);
        return () => window.removeEventListener(BROKER_CHROME_EVENT, syncChrome);
    }, [syncChrome]);

    const runtimeConfig = useMemo(() => getRuntimeBrokerConfiguration(), []);

    const hostLabel = useMemo(() => {
        if (!resolvedUrl) return '';
        try {
            return new URL(resolvedUrl).hostname;
        } catch {
            return resolvedUrl;
        }
    }, [resolvedUrl]);

    const companyName = useMemo(() => {
        const candidates = [
            chrome.brokerName,
            runtimeConfig.brokerName,
            runtimeConfig.explicitBrokerName,
            runtimeConfig.defaultMt5Server,
        ];
        const valid = candidates.find((candidate) => isBrokerName(candidate));
        return valid ? String(valid).trim() : (hostLabel || tr('Broker'));
    }, [chrome.brokerName, hostLabel, runtimeConfig.brokerName, runtimeConfig.defaultMt5Server, runtimeConfig.explicitBrokerName, tr]);

    const logoUrl = useMemo(() => resolveSafeLogoUrl(chrome.logoUrl), [chrome.logoUrl]);
    const showLogo = Boolean(logoUrl) && !logoFailed;

    const serverLabel = useMemo(() => {
        const raw = runtimeConfig.defaultMt5Server || runtimeConfig.brokerId || chrome.brokerId;
        return String(raw || '').trim() || '—';
    }, [chrome.brokerId, runtimeConfig.brokerId, runtimeConfig.defaultMt5Server]);

    const sessionLabel = isAuthenticated
        ? (accountId ? `${tr('Account')} #${accountId}` : tr('Connected'))
        : tr('Guest');

    return (
        <div className="rtx-company-tab" data-testid="company-tab">
            <div className="rtx-trade-view-bar rtx-company-toolbar">
                <div className="rtx-trade-view-tabs">
                    <span className="rtx-trade-tab rtx-trade-tab--active rtx-company-tab-label">{tr('Company')}</span>
                </div>
                <div className="rtx-company-toolbar__meta">
                    {resolvedUrl && (
                        <a
                            className="rtx-company-btn rtx-company-link"
                            data-testid="company-toolbar-link"
                            href={resolvedUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            title={resolvedUrl}
                        >
                            <span>{tr('Open website')}</span>
                            <ExternalLink size={12} aria-hidden="true" />
                        </a>
                    )}
                    <button
                        type="button"
                        className="rtx-company-btn"
                        aria-label={tr('Refresh')}
                        title={tr('Refresh')}
                        onClick={syncChrome}
                    >
                        <RefreshCw size={12} aria-hidden="true" />
                        <span>{tr('Refresh')}</span>
                    </button>
                </div>
            </div>

            <div className="rtx-company-body mw-scrollbar">
                {!resolvedUrl ? (
                    <div className="rtx-company-state" role="status">
                        {tr('Broker company information is unavailable.')}
                    </div>
                ) : (
                    <section className="rtx-company-card" data-testid="company-card" aria-label={tr('Company')}>
                        <div className="rtx-company-card__header">
                            <div className="rtx-company-card__identity">
                                <div className="rtx-company-card__avatar" aria-hidden="true">
                                    {showLogo ? (
                                        <img
                                            src={logoUrl!}
                                            alt=""
                                            className="rtx-company-card__logo"
                                            onError={() => setLogoFailed(true)}
                                        />
                                    ) : (
                                        <Building2 size={18} />
                                    )}
                                </div>
                                <div className="rtx-company-card__titles">
                                    <h3 className="rtx-company-card__name">{companyName}</h3>
                                    <div className="rtx-company-card__subtitle">
                                        <Globe size={12} aria-hidden="true" />
                                        <span>{hostLabel}</span>
                                    </div>
                                </div>
                            </div>
                            <a
                                className="rtx-company-cta"
                                data-testid="company-external-link"
                                href={resolvedUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                            >
                                <span>{tr('Visit Broker Portal')}</span>
                                <ExternalLink size={13} aria-hidden="true" />
                            </a>
                        </div>

                        <dl className="rtx-company-card__grid">
                            <div className="rtx-company-card__item">
                                <dt>{tr('Website')}</dt>
                                <dd>
                                    <a
                                        href={resolvedUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="rtx-company-card__inline-link"
                                    >
                                        {hostLabel || resolvedUrl}
                                    </a>
                                </dd>
                            </div>
                            <div className="rtx-company-card__item">
                                <dt>{tr('Server')}</dt>
                                <dd>{serverLabel}</dd>
                            </div>
                            <div className="rtx-company-card__item">
                                <dt>{tr('Session')}</dt>
                                <dd className="rtx-company-card__status-cell">
                                    <ShieldCheck size={13} aria-hidden="true" />
                                    <span>{sessionLabel}</span>
                                </dd>
                            </div>
                            {account?.currency && (
                                <div className="rtx-company-card__item">
                                    <dt>{tr('Account Terms')}</dt>
                                    <dd>
                                        {account.currency}
                                        {Number.isFinite(account.leverage) && account.leverage > 0 ? ` · 1:${account.leverage}` : ''}
                                    </dd>
                                </div>
                            )}
                        </dl>
                    </section>
                )}
            </div>
        </div>
    );
}
