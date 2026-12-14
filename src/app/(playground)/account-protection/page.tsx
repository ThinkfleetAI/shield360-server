"use client";

import Link from "next/link";
import getMessage from "@/constants/messages";
import { useCallback, useEffect, useState } from "react";
import {
	AlertTriangle,
	ArrowRight,
	Fingerprint,
	ShieldAlert,
	ShieldCheck,
	Users,
} from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Panel, Tile } from "@/components/(playground)/compliance/parts";
import { useWorkspaceSetup } from "@/utils/hooks/use-project-database-setup";
import { getFilterParamsForDashboard } from "@/helpers/client/filter";
import { getFilterDetails } from "@/selectors/filter";
import { getPingStatus } from "@/selectors/database-config";
import { useRootStore } from "@/store";
import { getData } from "@/utils/api";

const HEADER_TONE =
	"border-orange-200 bg-orange-50 text-orange-700 dark:border-orange-900/70 dark:bg-orange-950/40 dark:text-orange-300";

interface ProtectionSummary {
	totalAccounts: number;
	serviceAccounts: number;
	activeBaselines: number;
	learningBaselines: number;
	openAnomalies: number;
	criticalAnomalies: number;
	highAnomalies: number;
	recentSignIns: number;
	byType: Record<string, number>;
	bySeverity: Record<string, number>;
}

const SEVERITY_TONE: Record<string, string> = {
	critical: "text-red-600 dark:text-red-400",
	high: "text-orange-600 dark:text-orange-400",
	medium: "text-amber-600 dark:text-amber-400",
	low: "text-stone-600 dark:text-stone-400",
};

function SeverityBadge({ severity }: { severity: string }) {
	return (
		<span className={`text-xs font-medium capitalize ${SEVERITY_TONE[severity] || ""}`}>
			{severity}
		</span>
	);
}

function More({ href, children }: { href: string; children: React.ReactNode }) {
	return (
		<Link
			href={href}
			className="inline-flex items-center gap-1 text-xs text-sky-700 hover:underline dark:text-sky-400"
		>
			{children}
			<ArrowRight className="h-3 w-3" />
		</Link>
	);
}

export default function AccountProtectionPage() {
	const m = getMessage();
	const { hasDbConfig, hasProject, isSetupLoading } = useWorkspaceSetup();
	const ready = !isSetupLoading && hasProject && hasDbConfig;

	const filter = useRootStore(getFilterDetails);
	const ping = useRootStore(getPingStatus);
	const [data, setData] = useState<ProtectionSummary | null>(null);
	const [loading, setLoading] = useState(true);

	const load = useCallback(async () => {
		if (!ready || !ping) return;
		setLoading(true);
		try {
			const res = await getData({
				url: "/api/account-protection/summary",
				method: "POST",
				body: JSON.stringify(getFilterParamsForDashboard(filter)),
			});
			if (res?.data) setData(res.data);
		} finally {
			setLoading(false);
		}
	}, [ready, ping, filter]);

	useEffect(() => { load(); }, [load]);

	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow="Security"
				title={m.ACCOUNT_PROTECTION_TITLE}
				description={m.ACCOUNT_PROTECTION_DESCRIPTION}
				icon={<Fingerprint className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			<section className="flex min-h-0 flex-1 flex-col overflow-hidden">
				<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
					{!ready ? (
						isSetupLoading ? null : (
							<div className="flex flex-col items-center gap-3 py-16 text-center">
								<ShieldCheck className="h-10 w-10 text-stone-300 dark:text-stone-600" />
								<p className="text-sm text-stone-500 dark:text-stone-400">
									{m.ACCOUNT_PROTECTION_EMPTY_DESCRIPTION}
								</p>
							</div>
						)
					) : loading && !data ? (
						<IntermediateState type="loading" />
					) : data ? (
						<>
							<div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
								<Tile
									label={m.ACCOUNT_PROTECTION_MONITORED_ACCOUNTS}
									value={data.totalAccounts}
									hint={
										data.serviceAccounts > 0
											? `${data.serviceAccounts} service account${data.serviceAccounts !== 1 ? "s" : ""}`
											: undefined
									}
								/>
								<Tile
									label={m.ACCOUNT_PROTECTION_BASELINES}
									value={data.activeBaselines}
									hint={
										data.learningBaselines > 0
											? `${data.learningBaselines} still learning`
											: undefined
									}
								/>
								<Tile
									label={m.ACCOUNT_PROTECTION_OPEN_ANOMALIES}
									value={data.openAnomalies}
									tone={
										data.criticalAnomalies > 0
											? "text-red-600 dark:text-red-400"
											: data.highAnomalies > 0
												? "text-orange-600 dark:text-orange-400"
												: undefined
									}
									hint={
										data.criticalAnomalies > 0
											? `${data.criticalAnomalies} critical`
											: data.highAnomalies > 0
												? `${data.highAnomalies} high`
												: undefined
									}
								/>
								<Tile
									label={m.ACCOUNT_PROTECTION_SIGN_INS}
									value={data.recentSignIns}
									hint="In this period"
								/>
							</div>

							{data.openAnomalies > 0 ? (
								<Panel
									title={m.ACCOUNT_PROTECTION_ANOMALIES}
									actions={<More href="/account-protection/anomalies">View all</More>}
								>
									<div className="space-y-2">
										{Object.entries(data.byType)
											.filter(([, count]) => count > 0)
											.sort(([, a], [, b]) => b - a)
											.map(([type, count]) => (
												<div
													key={type}
													className="flex items-center justify-between text-sm"
												>
													<span className="flex items-center gap-2">
														<ShieldAlert className="h-3.5 w-3.5 text-orange-500" />
														<span className="capitalize text-stone-700 dark:text-stone-300">
															{type.replace(/_/g, " ")}
														</span>
													</span>
													<span className="tabular-nums text-stone-500 dark:text-stone-400">
														{count}
													</span>
												</div>
											))}
									</div>
								</Panel>
							) : (
								<Panel title={m.ACCOUNT_PROTECTION_ANOMALIES}>
									<div className="flex items-center gap-2 text-sm text-stone-500 dark:text-stone-400">
										<ShieldCheck className="h-4 w-4 text-emerald-500" />
										No anomalies detected in this period.
									</div>
								</Panel>
							)}

							<div className="flex flex-wrap gap-3">
								<More href="/account-protection/baselines">
									{m.ACCOUNT_PROTECTION_BASELINES}
								</More>
								<More href="/account-protection/sign-ins">
									{m.ACCOUNT_PROTECTION_SIGN_INS}
								</More>
							</div>
						</>
					) : (
						<div className="flex flex-col items-center gap-3 py-16 text-center">
							<AlertTriangle className="h-10 w-10 text-stone-300 dark:text-stone-600" />
							<p className="text-sm text-stone-500 dark:text-stone-400">
								Could not load account protection data.
							</p>
						</div>
					)}
				</div>
			</section>
		</div>
	);
}
