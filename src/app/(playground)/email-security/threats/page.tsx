"use client";

import getMessage from "@/constants/messages";
import { useCallback, useEffect, useState } from "react";
import {
	AlertTriangle,
	CheckCircle,
	Eye,
	Mail,
	ShieldAlert,
	XCircle,
} from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { useWorkspaceSetup } from "@/utils/hooks/use-project-database-setup";
import { getPingStatus } from "@/selectors/database-config";
import { useRootStore } from "@/store";
import { getData } from "@/utils/api";

const HEADER_TONE =
	"border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/70 dark:bg-rose-950/40 dark:text-rose-300";

const SEVERITY_TONE: Record<string, string> = {
	critical: "bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300",
	high: "bg-orange-100 text-orange-700 dark:bg-orange-900/40 dark:text-orange-300",
	medium: "bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300",
	low: "bg-stone-100 text-stone-600 dark:bg-stone-800 dark:text-stone-400",
};

const THREAT_TYPE_LABELS: Record<string, string> = {
	phishing: "Phishing",
	bec: "BEC",
	social_engineering: "Social engineering",
	credential_harvest: "Credential harvest",
	impersonation: "Impersonation",
	spoofing: "Spoofing",
};

interface Threat {
	threat_id: string;
	detected_at: string;
	sender_address: string;
	sender_display_name: string;
	recipient_address: string;
	sender_domain: string;
	threat_type: string;
	severity: string;
	confidence: number;
	status: string;
	spf_result: string;
	dkim_result: string;
	dmarc_result: string;
	link_count: number;
	suspicious_link_count: number;
	signals: string;
}

function SeverityBadge({ severity }: { severity: string }) {
	return (
		<span className={`inline-block rounded px-1.5 py-0.5 text-xs font-medium capitalize ${SEVERITY_TONE[severity] || SEVERITY_TONE.low}`}>
			{severity}
		</span>
	);
}

function StatusBadge({ status }: { status: string }) {
	const tones: Record<string, string> = {
		open: "bg-red-50 text-red-600 dark:bg-red-950/40 dark:text-red-400",
		acknowledged: "bg-amber-50 text-amber-600 dark:bg-amber-950/40 dark:text-amber-400",
		resolved: "bg-emerald-50 text-emerald-600 dark:bg-emerald-950/40 dark:text-emerald-400",
		false_positive: "bg-stone-100 text-stone-500 dark:bg-stone-800 dark:text-stone-400",
		quarantined: "bg-purple-50 text-purple-600 dark:bg-purple-950/40 dark:text-purple-400",
	};
	return (
		<span className={`inline-block rounded px-1.5 py-0.5 text-xs font-medium capitalize ${tones[status] || tones.open}`}>
			{status.replace(/_/g, " ")}
		</span>
	);
}

export default function EmailThreatsPage() {
	const m = getMessage();
	const { hasDbConfig, hasProject, isSetupLoading } = useWorkspaceSetup();
	const ready = !isSetupLoading && hasProject && hasDbConfig;

	const ping = useRootStore(getPingStatus);
	const [threats, setThreats] = useState<Threat[]>([]);
	const [loading, setLoading] = useState(true);

	const load = useCallback(async () => {
		if (!ready || !ping) return;
		setLoading(true);
		try {
			const res = await getData({
				url: "/api/email-security/threats",
				method: "POST",
				body: JSON.stringify({ limit: 200 }),
			});
			if (res?.data) setThreats(Array.isArray(res.data) ? res.data : []);
		} finally {
			setLoading(false);
		}
	}, [ready, ping]);

	useEffect(() => { load(); }, [load]);

	const resolve = useCallback(async (threatId: string, status: string) => {
		await getData({
			url: "/api/email-security/threats",
			method: "PATCH",
			body: JSON.stringify({ threatId, status }),
		});
		load();
	}, [load]);

	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow="Security"
				title={m.EMAIL_SECURITY_THREATS}
				description="All detected email threats across your organization."
				icon={<Mail className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			<section className="flex min-h-0 flex-1 flex-col overflow-hidden">
				<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
					{!ready ? (
						isSetupLoading ? null : (
							<div className="flex flex-col items-center gap-3 py-16 text-center">
								<Mail className="h-10 w-10 text-stone-300 dark:text-stone-600" />
								<p className="text-sm text-stone-500 dark:text-stone-400">
									{m.EMAIL_SECURITY_EMPTY_DESCRIPTION}
								</p>
							</div>
						)
					) : loading && !threats.length ? (
						<IntermediateState type="loading" />
					) : threats.length > 0 ? (
						<div className="overflow-x-auto rounded-lg border border-stone-200 dark:border-stone-700">
							<table className="w-full text-sm">
								<thead>
									<tr className="border-b border-stone-200 bg-stone-50 text-left text-xs font-medium text-stone-500 dark:border-stone-700 dark:bg-stone-800/50 dark:text-stone-400">
										<th className="px-3 py-2">{m.EMAIL_SECURITY_DETECTED}</th>
										<th className="px-3 py-2">{m.EMAIL_SECURITY_SENDER}</th>
										<th className="px-3 py-2">{m.EMAIL_SECURITY_RECIPIENT}</th>
										<th className="px-3 py-2">{m.EMAIL_SECURITY_THREAT_TYPE}</th>
										<th className="px-3 py-2">Severity</th>
										<th className="px-3 py-2">{m.EMAIL_SECURITY_CONFIDENCE}</th>
										<th className="px-3 py-2">{m.EMAIL_SECURITY_AUTH_RESULTS}</th>
										<th className="px-3 py-2">Status</th>
										<th className="px-3 py-2">Actions</th>
									</tr>
								</thead>
								<tbody className="divide-y divide-stone-100 dark:divide-stone-800">
									{threats.map((t) => (
										<tr key={t.threat_id} className="hover:bg-stone-50/50 dark:hover:bg-stone-800/30">
											<td className="whitespace-nowrap px-3 py-2 text-xs text-stone-500 dark:text-stone-400">
												{new Date(t.detected_at).toLocaleString()}
											</td>
											<td className="px-3 py-2">
												<div className="text-stone-700 dark:text-stone-300">{t.sender_display_name || t.sender_address}</div>
												{t.sender_display_name && (
													<div className="text-xs text-stone-400 dark:text-stone-500">{t.sender_address}</div>
												)}
											</td>
											<td className="px-3 py-2 text-stone-600 dark:text-stone-400">{t.recipient_address}</td>
											<td className="px-3 py-2">
												<span className="text-stone-700 dark:text-stone-300">
													{THREAT_TYPE_LABELS[t.threat_type] || t.threat_type}
												</span>
											</td>
											<td className="px-3 py-2"><SeverityBadge severity={t.severity} /></td>
											<td className="px-3 py-2 tabular-nums text-stone-600 dark:text-stone-400">
												{Math.round(t.confidence * 100)}%
											</td>
											<td className="px-3 py-2">
												<div className="flex gap-1 text-xs">
													<span className={t.spf_result === "pass" ? "text-emerald-600" : "text-red-500"}>SPF:{t.spf_result}</span>
													<span className={t.dkim_result === "pass" ? "text-emerald-600" : "text-red-500"}>DKIM:{t.dkim_result}</span>
													<span className={t.dmarc_result === "pass" ? "text-emerald-600" : "text-red-500"}>DMARC:{t.dmarc_result}</span>
												</div>
											</td>
											<td className="px-3 py-2"><StatusBadge status={t.status} /></td>
											<td className="px-3 py-2">
												{t.status === "open" && (
													<div className="flex gap-1">
														<button
															onClick={() => resolve(t.threat_id, "acknowledged")}
															className="rounded p-1 text-stone-400 hover:bg-amber-50 hover:text-amber-600 dark:hover:bg-amber-950/40 dark:hover:text-amber-400"
															title={m.EMAIL_SECURITY_ACKNOWLEDGE}
														>
															<Eye className="h-3.5 w-3.5" />
														</button>
														<button
															onClick={() => resolve(t.threat_id, "resolved")}
															className="rounded p-1 text-stone-400 hover:bg-emerald-50 hover:text-emerald-600 dark:hover:bg-emerald-950/40 dark:hover:text-emerald-400"
															title={m.EMAIL_SECURITY_RESOLVE}
														>
															<CheckCircle className="h-3.5 w-3.5" />
														</button>
														<button
															onClick={() => resolve(t.threat_id, "false_positive")}
															className="rounded p-1 text-stone-400 hover:bg-stone-100 hover:text-stone-600 dark:hover:bg-stone-800 dark:hover:text-stone-400"
															title={m.EMAIL_SECURITY_FALSE_POSITIVE}
														>
															<XCircle className="h-3.5 w-3.5" />
														</button>
													</div>
												)}
											</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					) : (
						<div className="flex flex-col items-center gap-3 py-16 text-center">
							<ShieldAlert className="h-10 w-10 text-stone-300 dark:text-stone-600" />
							<p className="text-sm text-stone-500 dark:text-stone-400">
								No email threats detected yet.
							</p>
						</div>
					)}
				</div>
			</section>
		</div>
	);
}
