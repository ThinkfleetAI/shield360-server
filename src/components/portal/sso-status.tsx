"use client";

import getMessage from "@/constants/messages";
import { usePortalData } from "@/components/portal/api";
import { PortalFailed, PortalLoading, PortalPanel } from "@/components/portal/states";
import type { PortalSsoStatusView } from "@/lib/portal/sso/types";

// SHIELD: customer portal SSO — the Team page's single sign-on panel, for
// owners: whether SSO is on and enforced, and which domains count. View only;
// Shield360 support changes the configuration in this phase. The API checks
// the owner role itself (/api/portal/sso/status).

function Row({ label, value }: { label: string; value: string }) {
	return (
		<div className="flex flex-wrap justify-between gap-2 py-1.5 text-sm">
			<dt className="text-stone-600 dark:text-stone-400">{label}</dt>
			<dd className="font-medium text-stone-900 dark:text-stone-100">{value}</dd>
		</div>
	);
}

export default function PortalSsoStatus() {
	const m = getMessage();
	const [load, reload] = usePortalData<PortalSsoStatusView>("/api/portal/sso/status");
	return (
		<PortalPanel title={m.PORTAL_SSO_TITLE}>
			{load.state === "loading" ? (
				<PortalLoading />
			) : load.state === "error" ? (
				<PortalFailed message={load.message} onRetry={reload} />
			) : !load.data.configured ? (
				<p className="text-sm text-stone-600 dark:text-stone-400">{m.PORTAL_SSO_NOT_CONFIGURED}</p>
			) : (
				<div className="flex flex-col gap-3">
					<dl className="divide-y divide-stone-100 dark:divide-stone-800">
						<Row label={m.PORTAL_SSO_STATUS_LABEL} value={load.data.enabled ? m.PORTAL_SSO_STATUS_ON(load.data.protocol === "oidc" ? m.PORTAL_SSO_PROTOCOL_OIDC : m.PORTAL_SSO_PROTOCOL_SAML) : m.PORTAL_SSO_STATUS_OFF} />
						<Row label={m.PORTAL_SSO_ENFORCED_LABEL} value={load.data.enforced ? m.PORTAL_YES : m.PORTAL_NO} />
						<Row label={m.PORTAL_SSO_JIT_LABEL} value={load.data.jitProvisioning ? m.PORTAL_YES : m.PORTAL_NO} />
					</dl>
					{load.data.breakGlassSelf ? <p className="text-xs text-stone-600 dark:text-stone-400">{m.PORTAL_SSO_BREAK_GLASS_SELF}</p> : null}
					<div>
						<h3 className="mb-1 text-xs font-medium text-stone-700 dark:text-stone-300">{m.PORTAL_SSO_DOMAINS}</h3>
						{!load.data.domains.length ? (
							<p className="text-sm text-stone-500 dark:text-stone-400">{m.PORTAL_SSO_DOMAINS_EMPTY}</p>
						) : (
							<ul className="flex flex-col gap-1 text-sm">
								{load.data.domains.map((domain) => (
									<li key={domain.domain} className="flex justify-between gap-2">
										<span className="font-mono text-xs text-stone-800 dark:text-stone-200">{domain.domain}</span>
										<span className="text-xs text-stone-500 dark:text-stone-400">{domain.verified ? m.PORTAL_SSO_DOMAIN_VERIFIED : m.PORTAL_SSO_DOMAIN_PENDING}</span>
									</li>
								))}
							</ul>
						)}
					</div>
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.PORTAL_SSO_CHANGE_HELP}</p>
				</div>
			)}
		</PortalPanel>
	);
}
