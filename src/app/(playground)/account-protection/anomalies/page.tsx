"use client";

import getMessage from "@/constants/messages";
import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Fingerprint, RefreshCw, Search, ShieldCheck } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useWorkspaceSetup } from "@/utils/hooks/use-project-database-setup";
import { getPingStatus } from "@/selectors/database-config";
import { useRootStore } from "@/store";
import { formatDateTime } from "@/utils/date";
import { toast } from "sonner";
import { getData, getRequestHeaders } from "@/utils/api";

const HEADER_TONE =
	"border-orange-200 bg-orange-50 text-orange-700 dark:border-orange-900/70 dark:bg-orange-950/40 dark:text-orange-300";

interface Anomaly {
	anomaly_id: string;
	detected_at: string;
	upn: string;
	is_service_account: number;
	anomaly_type: string;
	severity: string;
	ip_address: string;
	country: string;
	description: string;
	status: string;
	resolved_by: string;
	resolved_at: string;
}

const SEVERITY_BADGE: Record<string, string> = {
	critical: "bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300",
	high: "bg-orange-100 text-orange-700 dark:bg-orange-900/40 dark:text-orange-300",
	medium: "bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300",
	low: "bg-stone-100 text-stone-600 dark:bg-stone-800 dark:text-stone-400",
};

const STATUS_BADGE: Record<string, string> = {
	open: "bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300",
	acknowledged: "bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300",
	false_positive: "bg-stone-100 text-stone-600 dark:bg-stone-800 dark:text-stone-400",
	resolved: "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300",
};

const ANOMALY_LABEL: Record<string, string> = {
	new_ip: "New IP",
	new_country: "New country",
	new_device: "New device",
	unusual_time: "Unusual time",
	impossible_travel: "Impossible travel",
	brute_force: "Brute force",
	lockout_storm: "Lockout storm",
	velocity_spike: "Velocity spike",
	service_account_deviation: "Service account deviation",
};

export default function AnomaliesPage() {
	const m = getMessage();
	const { hasDbConfig, hasProject, isSetupLoading } = useWorkspaceSetup();
	const ready = !isSetupLoading && hasProject && hasDbConfig;
	const ping = useRootStore(getPingStatus);
	const [rows, setRows] = useState<Anomaly[]>([]);
	const [loading, setLoading] = useState(true);
	const [filter, setFilter] = useState("");

	const load = useCallback(async () => {
		if (!ready || !ping) return;
		setLoading(true);
		try {
			const res = await getData({
				url: "/api/account-protection/anomalies",
				method: "POST",
				body: JSON.stringify({ limit: 200 }),
			});
			if (res?.data) setRows(res.data);
		} finally {
			setLoading(false);
		}
	}, [ready, ping]);

	useEffect(() => { load(); }, [load]);

	const resolve = useCallback(
		async (anomalyId: string, status: string) => {
			try {
				const res = await fetch("/api/account-protection/anomalies", {
					method: "PATCH",
					headers: getRequestHeaders({ "Content-Type": "application/json" }),
					body: JSON.stringify({ anomalyId, status }),
				});
				if (!res.ok) throw new Error(String(res.status));
				toast.success("Anomaly updated.");
				load();
			} catch {
				toast.error("Could not update anomaly.");
			}
		},
		[load],
	);

	const filtered = filter
		? rows.filter(
				(r) =>
					r.upn.toLowerCase().includes(filter.toLowerCase()) ||
					r.anomaly_type.toLowerCase().includes(filter.toLowerCase()),
			)
		: rows;

	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow="Security"
				title={m.ACCOUNT_PROTECTION_ANOMALIES}
				description="Behavioral deviations and compromise indicators across all monitored accounts."
				icon={<Fingerprint className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			<section className="flex min-h-0 flex-1 flex-col overflow-hidden">
				<div className="flex items-center gap-2 border-b border-stone-200 px-4 py-2 dark:border-stone-800">
					<div className="relative flex-1">
						<Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-stone-400" />
						<Input
							className="h-8 pl-8 text-sm"
							placeholder="Filter by account or type…"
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
						<div className="flex flex-col items-center gap-3 px-4 py-16 text-center">
							<ShieldCheck className="h-10 w-10 text-emerald-400" />
							<p className="text-sm text-stone-500 dark:text-stone-400">
								{rows.length === 0 ? "No anomalies detected." : "No anomalies match your filter."}
							</p>
						</div>
					) : (
						<table className="w-full text-sm">
							<thead className="sticky top-0 z-10 bg-white dark:bg-stone-950">
								<tr className="border-b border-stone-200 text-left text-xs font-medium uppercase tracking-wider text-stone-500 dark:border-stone-800 dark:text-stone-400">
									<th className="px-4 py-2">When</th>
									<th className="px-4 py-2">Account</th>
									<th className="px-4 py-2">Type</th>
									<th className="px-4 py-2">Severity</th>
									<th className="px-4 py-2">Detail</th>
									<th className="px-4 py-2">Status</th>
									<th className="px-4 py-2">Actions</th>
								</tr>
							</thead>
							<tbody className="divide-y divide-stone-100 dark:divide-stone-800">
								{filtered.map((a) => (
									<tr key={a.anomaly_id} className="hover:bg-stone-50 dark:hover:bg-stone-900">
										<td className="whitespace-nowrap px-4 py-2 text-stone-500 dark:text-stone-400">
											{formatDateTime(a.detected_at)}
										</td>
										<td className="px-4 py-2">
											<span className="font-medium text-stone-900 dark:text-stone-100">
												{a.upn}
											</span>
											{a.is_service_account ? (
												<span className="ml-2 rounded bg-purple-100 px-1.5 py-0.5 text-[10px] font-medium text-purple-700 dark:bg-purple-900/40 dark:text-purple-300">
													SVC
												</span>
											) : null}
										</td>
										<td className="px-4 py-2 text-stone-700 dark:text-stone-300">
											{ANOMALY_LABEL[a.anomaly_type] || a.anomaly_type}
										</td>
										<td className="px-4 py-2">
											<span className={`rounded-full px-2 py-0.5 text-xs font-medium capitalize ${SEVERITY_BADGE[a.severity] || ""}`}>
												{a.severity}
											</span>
										</td>
										<td className="max-w-xs truncate px-4 py-2 text-stone-600 dark:text-stone-400">
											{a.description}
										</td>
										<td className="px-4 py-2">
											<span className={`rounded-full px-2 py-0.5 text-xs font-medium capitalize ${STATUS_BADGE[a.status] || ""}`}>
												{a.status.replace(/_/g, " ")}
											</span>
										</td>
										<td className="whitespace-nowrap px-4 py-2">
											{a.status === "open" ? (
												<div className="flex gap-1">
													<Button
														size="sm"
														variant="outline"
														className="h-6 px-2 text-xs"
														onClick={() => resolve(a.anomaly_id, "acknowledged")}
													>
														Ack
													</Button>
													<Button
														size="sm"
														variant="outline"
														className="h-6 px-2 text-xs"
														onClick={() => resolve(a.anomaly_id, "resolved")}
													>
														Resolve
													</Button>
													<Button
														size="sm"
														variant="ghost"
														className="h-6 px-2 text-xs text-stone-400"
														onClick={() => resolve(a.anomaly_id, "false_positive")}
													>
														FP
													</Button>
												</div>
											) : a.status === "acknowledged" ? (
												<Button
													size="sm"
													variant="outline"
													className="h-6 px-2 text-xs"
													onClick={() => resolve(a.anomaly_id, "resolved")}
												>
													Resolve
												</Button>
											) : (
												<span className="text-xs text-stone-400">—</span>
											)}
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
