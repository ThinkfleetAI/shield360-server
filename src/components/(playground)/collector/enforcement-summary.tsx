"use client";

/**
 * SHIELD: central policy — on Settings → Collection & deployment, what this
 * environment enforces, in one card, with links to where each part is edited
 * (Compliance → Policies). Read from the same effective policy devices get.
 */

import { useCallback, useEffect } from "react";
import Link from "next/link";
import { Loader2, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import getMessage from "@/constants/messages";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import { AI_TOOLS_DEFAULT } from "@/lib/platform/collector/ai-guard";
import { POLICIES_PATH, POLICY_LINKS } from "@/lib/platform/collector/policy-links";
import { COLLECTOR_POLICY_SAVED_EVENT } from "@/lib/platform/collector/proxy-setup";

type Summary = {
	aiGuard?: string;
	proxyGuard?: string;
	agentGuard?: string;
	aiTools?: Record<string, string>;
	editPolicy?: { rules?: unknown[] };
	injectionMode?: string;
};

function label(action: string | undefined): string {
	const m = getMessage();
	const labels: Record<string, string> = {
		off: m.COLLECTOR_POLICY_AI_GUARD_OFF,
		warn: m.COLLECTOR_POLICY_AI_GUARD_WARN,
		mask: m.COLLECTOR_POLICY_AI_GUARD_MASK,
		block: m.COLLECTOR_POLICY_AI_GUARD_BLOCK,
		allow: m.COLLECTOR_POLICY_AI_TOOL_ALLOW,
	};
	return labels[action || "off"] || action || "";
}

export default function EnforcementSummary() {
	const m = getMessage();
	const { data, error, isLoading, fireRequest } = useFetchWrapper<Summary>();
	const load = useCallback(() => fireRequest({ requestType: "GET", url: "/api/collector/policy" }), [fireRequest]);
	useEffect(() => {
		load();
		window.addEventListener(COLLECTOR_POLICY_SAVED_EVENT, load);
		return () => window.removeEventListener(COLLECTOR_POLICY_SAVED_EVENT, load);
	}, [load]);

	let body: React.ReactNode;
	if (isLoading && !data) {
		body = (
			<p className="flex items-center gap-2 text-xs text-stone-500 dark:text-stone-400">
				<Loader2 className="size-3.5 animate-spin" aria-hidden />
				{m.CENTRAL_POLICY_SUMMARY_LOADING}
			</p>
		);
	} else if (error && !data) {
		body = (
			<div className="flex items-center justify-between gap-2 text-xs text-red-600 dark:text-red-400">
				<span>{m.CENTRAL_POLICY_SUMMARY_ERROR}</span>
				<Button size="sm" variant="outline" onClick={load}>
					{m.CENTRAL_POLICY_RETRY}
				</Button>
			</div>
		);
	} else if (data) {
		const tools = data.aiTools || {};
		const blocked = Object.entries(tools)
			.filter(([vendor, action]) => vendor !== AI_TOOLS_DEFAULT && action === "block")
			.map(([vendor]) => m.COLLECTOR_POLICY_AI_VENDOR_LABELS[vendor] || vendor);
		const rows = [
			{
				label: m.CENTRAL_POLICY_SUMMARY_SENSITIVE,
				value: m.CENTRAL_POLICY_SUMMARY_SENSITIVE_VALUE(label(data.aiGuard), label(data.proxyGuard ?? data.aiGuard), label(data.agentGuard)),
				href: POLICY_LINKS.sensitiveData,
			},
			{
				label: m.CENTRAL_POLICY_SUMMARY_AI_TOOLS,
				value: `${m.PROXY_SETUP_SETTINGS_TOOLS_DEFAULT(label(tools[AI_TOOLS_DEFAULT] || "allow"))} · ${
					blocked.length ? m.PROXY_SETUP_SETTINGS_BLOCKED(blocked.join(", ")) : m.PROXY_SETUP_SETTINGS_BLOCKED_NONE
				}`,
				href: POLICY_LINKS.aiTools,
			},
			{
				label: m.CENTRAL_POLICY_SUMMARY_CODING,
				value: m.CENTRAL_POLICY_SUMMARY_CODING_VALUE(data.editPolicy?.rules?.length ?? 0, label(data.injectionMode)),
				href: POLICY_LINKS.codingAgents,
			},
		];
		body = (
			<dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-xs sm:grid-cols-[max-content_1fr_max-content] sm:items-baseline">
				{rows.map((row) => (
					<div key={row.label} className="contents">
						<dt className="text-stone-500 dark:text-stone-400">{row.label}</dt>
						<dd className="text-stone-800 dark:text-stone-200">{row.value}</dd>
						<dd>
							<Link href={row.href} className="font-medium text-stone-700 hover:underline dark:text-stone-200">
								{m.PROXY_SETUP_SETTINGS_EDIT}
							</Link>
						</dd>
					</div>
				))}
			</dl>
		);
	}

	return (
		<Card className="w-full max-w-3xl">
			<CardHeader className="pb-3">
				<CardTitle className="flex items-center gap-2 text-base">
					<ShieldCheck className="size-4" aria-hidden />
					{m.CENTRAL_POLICY_SUMMARY_TITLE}
				</CardTitle>
				<p className="text-sm font-normal text-stone-500 dark:text-stone-400">{m.CENTRAL_POLICY_SUMMARY_HINT}</p>
			</CardHeader>
			<CardContent className="space-y-3">
				{body}
				<Button asChild size="sm" variant="outline">
					<Link href={`${POLICIES_PATH}?tab=sensitive-data`}>{m.CENTRAL_POLICY_SUMMARY_EDIT}</Link>
				</Button>
			</CardContent>
		</Card>
	);
}
