"use client";

import Link from "next/link";
import getMessage from "@/constants/messages";
import { useCallback, useEffect, useState } from "react";
import {
	AlertTriangle,
	ArrowRight,
	Mail,
	ShieldAlert,
	ShieldCheck,
} from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Panel, Tile } from "@/components/(playground)/compliance/parts";
import { useWorkspaceSetup } from "@/utils/hooks/use-project-database-setup";
import { getPingStatus } from "@/selectors/database-config";
import { useRootStore } from "@/store";
import { getData } from "@/utils/api";

const HEADER_TONE =
	"border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/70 dark:bg-rose-950/40 dark:text-rose-300";

interface EmailStats {
	total: number;
	open: number;
	bySeverity: Record<string, number>;
	byType: Record<string, number>;
}

const THREAT_TYPE_LABELS: Record<string, string> = {
	phishing: "Phishing",
	bec: "Business email compromise",
	social_engineering: "Social engineering",
	credential_harvest: "Credential harvesting",
	impersonation: "Impersonation",
	spoofing: "Spoofing",
};

const SEVERITY_TONE: Record<string, string> = {
	critical: "text-red-600 dark:text-red-400",
	high: "text-orange-600 dark:text-orange-400",
	medium: "text-amber-600 dark:text-amber-400",
	low: "text-stone-600 dark:text-stone-400",
};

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

export default function EmailSecurityPage() {
	const m = getMessage();
	const { hasDbConfig, hasProject, isSetupLoading } = useWorkspaceSetup();
	const ready = !isSetupLoading && hasProject && hasDbConfig;

	const ping = useRootStore(getPingStatus);
	const [stats, setStats] = useState<EmailStats | null>(null);
	const [loading, setLoading] = useState(true);

	const load = useCallback(async () => {
		if (!ready || !ping) return;
		setLoading(true);
		try {
			const res = await getData({ url: "/api/email-security/stats", method: "GET" });
			if (res) setStats(res);
		} finally {
			setLoading(false);
		}
	}, [ready, ping]);

	useEffect(() => { load(); }, [load]);

	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow="Security"
				title={m.EMAIL_SECURITY_TITLE}
				description={m.EMAIL_SECURITY_DESCRIPTION}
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
					) : loading && !stats ? (
						<IntermediateState type="loading" />
					) : stats ? (
						<>
							<div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
								<Tile label={m.EMAIL_SECURITY_TOTAL_THREATS} value={stats.total} />
								<Tile
									label={m.EMAIL_SECURITY_OPEN_THREATS}
									value={stats.open}
									tone={
										(stats.bySeverity.critical || 0) > 0
											? "text-red-600 dark:text-red-400"
											: (stats.bySeverity.high || 0) > 0
												? "text-orange-600 dark:text-orange-400"
												: undefined
									}
									hint={
										(stats.bySeverity.critical || 0) > 0
											? `${stats.bySeverity.critical} critical`
											: (stats.bySeverity.high || 0) > 0
												? `${stats.bySeverity.high} high`
												: undefined
									}
								/>
								<Tile
									label={m.EMAIL_SECURITY_BY_SEVERITY}
									value={Object.values(stats.bySeverity).reduce((a, b) => a + b, 0)}
									hint={Object.entries(stats.bySeverity)
										.filter(([, c]) => c > 0)
										.map(([s, c]) => `${c} ${s}`)
										.join(", ") || "None"}
								/>
								<Tile
									label={m.EMAIL_SECURITY_BY_TYPE}
									value={Object.keys(stats.byType).length}
									hint={`${Object.keys(stats.byType).length} threat type${Object.keys(stats.byType).length !== 1 ? "s" : ""} seen`}
								/>
							</div>

							{stats.open > 0 ? (
								<Panel
									title={m.EMAIL_SECURITY_THREATS}
									actions={<More href="/email-security/threats">View all</More>}
								>
									<div className="space-y-2">
										{Object.entries(stats.byType)
											.filter(([, count]) => count > 0)
											.sort(([, a], [, b]) => b - a)
											.map(([type, count]) => (
												<div
													key={type}
													className="flex items-center justify-between text-sm"
												>
													<span className="flex items-center gap-2">
														<ShieldAlert className="h-3.5 w-3.5 text-rose-500" />
														<span className="text-stone-700 dark:text-stone-300">
															{THREAT_TYPE_LABELS[type] || type.replace(/_/g, " ")}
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
								<Panel title={m.EMAIL_SECURITY_THREATS}>
									<div className="flex items-center gap-2 text-sm text-stone-500 dark:text-stone-400">
										<ShieldCheck className="h-4 w-4 text-emerald-500" />
										No email threats detected.
									</div>
								</Panel>
							)}

							<div className="flex flex-wrap gap-3">
								<More href="/email-security/threats">{m.EMAIL_SECURITY_THREATS}</More>
							</div>
						</>
					) : (
						<div className="flex flex-col items-center gap-3 py-16 text-center">
							<AlertTriangle className="h-10 w-10 text-stone-300 dark:text-stone-600" />
							<p className="text-sm text-stone-500 dark:text-stone-400">
								Could not load email security data.
							</p>
						</div>
					)}
				</div>
			</section>
		</div>
	);
}
