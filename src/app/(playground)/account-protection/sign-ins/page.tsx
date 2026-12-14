"use client";

import getMessage from "@/constants/messages";
import { useCallback, useEffect, useState } from "react";
import { Fingerprint, RefreshCw, Search } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useWorkspaceSetup } from "@/utils/hooks/use-project-database-setup";
import { getPingStatus } from "@/selectors/database-config";
import { useRootStore } from "@/store";
import { formatDateTime } from "@/utils/date";
import { getData } from "@/utils/api";

const HEADER_TONE =
	"border-orange-200 bg-orange-50 text-orange-700 dark:border-orange-900/70 dark:bg-orange-950/40 dark:text-orange-300";

interface SignInEvent {
	event_id: string;
	timestamp: string;
	upn: string;
	email: string;
	outcome: string;
	failure_reason: string;
	ip_address: string;
	country: string;
	city: string;
	os: string;
	browser: string;
	is_service_account: number;
	mfa_satisfied: number;
	source: string;
}

const OUTCOME_BADGE: Record<string, string> = {
	success: "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300",
	failure: "bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300",
	lockout: "bg-orange-100 text-orange-700 dark:bg-orange-900/40 dark:text-orange-300",
	unknown: "bg-stone-100 text-stone-600 dark:bg-stone-800 dark:text-stone-400",
};

export default function SignInsPage() {
	const m = getMessage();
	const { hasDbConfig, hasProject, isSetupLoading } = useWorkspaceSetup();
	const ready = !isSetupLoading && hasProject && hasDbConfig;
	const ping = useRootStore(getPingStatus);
	const [rows, setRows] = useState<SignInEvent[]>([]);
	const [loading, setLoading] = useState(true);
	const [filter, setFilter] = useState("");

	const load = useCallback(async () => {
		if (!ready || !ping) return;
		setLoading(true);
		try {
			const res = await getData({
				url: "/api/account-protection/sign-ins",
				method: "POST",
				body: JSON.stringify({ limit: 200 }),
			});
			if (res?.data) setRows(res.data);
		} finally {
			setLoading(false);
		}
	}, [ready, ping]);

	useEffect(() => { load(); }, [load]);

	const filtered = filter
		? rows.filter(
				(r) =>
					r.upn.toLowerCase().includes(filter.toLowerCase()) ||
					r.ip_address.includes(filter) ||
					(r.country || "").toLowerCase().includes(filter.toLowerCase()),
			)
		: rows;

	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow="Security"
				title={m.ACCOUNT_PROTECTION_SIGN_INS}
				description="Every sign-in event collected from connected identity providers and local authentication."
				icon={<Fingerprint className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			<section className="flex min-h-0 flex-1 flex-col overflow-hidden">
				<div className="flex items-center gap-2 border-b border-stone-200 px-4 py-2 dark:border-stone-800">
					<div className="relative flex-1">
						<Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-stone-400" />
						<Input
							className="h-8 pl-8 text-sm"
							placeholder="Filter by account, IP, or country…"
							value={filter}
							onChange={(e) => setFilter(e.target.value)}
						/>
					</div>
					<Button size="sm" variant="outline" onClick={load} disabled={loading}>
						<RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
						Refresh
					</Button>
				</div>
				<div className="min-h-0 flex-1 overflow-y-auto">
					{!ready || (loading && !rows.length) ? (
						<IntermediateState type="loading" />
					) : filtered.length === 0 ? (
						<div className="px-4 py-10 text-center text-sm text-stone-500 dark:text-stone-400">
							{rows.length === 0 ? m.ACCOUNT_PROTECTION_EMPTY_DESCRIPTION : "No events match your filter."}
						</div>
					) : (
						<table className="w-full text-sm">
							<thead className="sticky top-0 z-10 bg-white dark:bg-stone-950">
								<tr className="border-b border-stone-200 text-left text-xs font-medium uppercase tracking-wider text-stone-500 dark:border-stone-800 dark:text-stone-400">
									<th className="px-4 py-2">Time</th>
									<th className="px-4 py-2">Account</th>
									<th className="px-4 py-2">Outcome</th>
									<th className="px-4 py-2">IP</th>
									<th className="px-4 py-2">Location</th>
									<th className="px-4 py-2">Device</th>
									<th className="px-4 py-2">MFA</th>
									<th className="px-4 py-2">Source</th>
								</tr>
							</thead>
							<tbody className="divide-y divide-stone-100 dark:divide-stone-800">
								{filtered.map((e) => (
									<tr key={e.event_id} className="hover:bg-stone-50 dark:hover:bg-stone-900">
										<td className="whitespace-nowrap px-4 py-2 text-stone-500 dark:text-stone-400">
											{formatDateTime(e.timestamp)}
										</td>
										<td className="px-4 py-2">
											<span className="font-medium text-stone-900 dark:text-stone-100">
												{e.upn}
											</span>
											{e.is_service_account ? (
												<span className="ml-2 rounded bg-purple-100 px-1.5 py-0.5 text-[10px] font-medium text-purple-700 dark:bg-purple-900/40 dark:text-purple-300">
													SVC
												</span>
											) : null}
										</td>
										<td className="px-4 py-2">
											<span className={`rounded-full px-2 py-0.5 text-xs font-medium capitalize ${OUTCOME_BADGE[e.outcome] || OUTCOME_BADGE.unknown}`}>
												{e.outcome}
											</span>
											{e.failure_reason ? (
												<span className="ml-1 text-xs text-stone-400">{e.failure_reason}</span>
											) : null}
										</td>
										<td className="px-4 py-2 font-mono text-xs text-stone-600 dark:text-stone-400">
											{e.ip_address}
										</td>
										<td className="px-4 py-2 text-stone-600 dark:text-stone-400">
											{[e.city, e.country].filter(Boolean).join(", ") || "—"}
										</td>
										<td className="px-4 py-2 text-stone-600 dark:text-stone-400">
											{[e.browser, e.os].filter(Boolean).join(" / ") || "—"}
										</td>
										<td className="px-4 py-2">
											{e.mfa_satisfied ? (
												<span className="text-emerald-600 dark:text-emerald-400">Yes</span>
											) : (
												<span className="text-stone-400">No</span>
											)}
										</td>
										<td className="px-4 py-2 text-xs text-stone-400">
											{e.source}
										</td>
									</tr>
								))}
							</tbody>
						</table>
					)}
				</div>
			</section>
		</div>
	);
}
