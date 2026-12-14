"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useDemoReadOnly } from "@/components/(playground)/demo/demo-read-only";
import getMessage from "@/constants/messages";
import AgentDetailPanel from "./agent-detail";
import Coverage from "./coverage";
import DecisionLog from "./decision-log";
import Elevations from "./elevations";
// SHIELD: inbound agents — other organisations' agents calling this environment's own APIs.
import InboundAgents from "./inbound-agents";
import KillSwitch from "./kill-switch";
// SHIELD: Shield Protect — the enforcement mode, readiness and the action ledger.
import Protect from "./protect";
// SHIELD: agent request signing — the signer name and the keys this environment's agents sign with.
import RequestSigning from "./request-signing";
import { Chip, MUTED, ROW, StatusChips, TABLE, TD, TH, THEAD, callAuthz, day, ownerName, type OverviewView } from "./shared";

// SHIELD: agent authorization — Security → Agent authorization. The agent
// list (owner, purpose, risk, last review, kill switch), the open elevation
// requests and the decision log; one agent's detail at ?agent=<id>.
// Presentation only: every route checks the caller's permission and
// environment again. Read-only without the manage permission, in the demo and
// for an Auditor.

function Summary({ s }: { s: OverviewView["summary"] }) {
	const m = getMessage();
	const items: [string, number, "neutral" | "warn" | "bad"][] = [
		[m.AGENT_AUTHZ_SUMMARY_AGENTS, s.agents, "neutral"],
		[m.AGENT_AUTHZ_SUMMARY_ENROLLED, s.enrolled, "neutral"],
		[m.AGENT_AUTHZ_SUMMARY_OVERDUE, s.overdue, s.overdue ? "warn" : "neutral"],
		[m.AGENT_AUTHZ_SUMMARY_ORPHANED, s.orphaned ?? 0, s.orphaned ? "bad" : "neutral"],
		[m.AGENT_AUTHZ_SUMMARY_PENDING, s.pending, s.pending ? "warn" : "neutral"],
		[m.AGENT_AUTHZ_SUMMARY_KILLED, s.killed, s.killed ? "bad" : "neutral"],
		[m.AGENT_AUTHZ_SUMMARY_DENIED, s.denied7d, "neutral"],
	];
	return (
		<div className="flex flex-wrap gap-2">
			{items.map(([label, n, tone]) => (
				<Chip key={label} tone={tone}>
					{label}: {n}
				</Chip>
			))}
		</div>
	);
}

export default function AgentAuthorization() {
	const m = getMessage();
	const router = useRouter();
	const params = useSearchParams();
	const selected = params.get("agent");
	// SHIELD: agent identity coverage — ?view=coverage opens the all-agents list (linked from the controls).
	// SHIELD: inbound agents — ?view=inbound opens the Inbound agents tab (linked from the docs and the controls).
	// SHIELD: agent request signing — ?view=signing.
	const VIEWS = ["coverage", "protect", "inbound", "signing"];
	const initialTab = VIEWS.includes(params.get("view") ?? "") ? (params.get("view") as string) : "agents";
	const demo = useDemoReadOnly();
	const [view, setView] = useState<OverviewView | null>(null);
	const [failed, setFailed] = useState<string | null>(null);

	const load = useCallback(async () => {
		setFailed(null);
		try {
			setView(await callAuthz<OverviewView>("/api/agent-authorization"));
		} catch (e) {
			setFailed((e as Error).message || m.AGENT_AUTHZ_LOAD_FAILED);
		}
	}, [m.AGENT_AUTHZ_LOAD_FAILED]);

	useEffect(() => {
		load();
	}, [load]);

	const open = (id: string | null) => router.replace(id ? `/agent-authorization?agent=${encodeURIComponent(id)}` : "/agent-authorization", { scroll: false });

	if (failed) {
		return (
			<div className="flex items-center gap-3 rounded-md border border-red-200 p-4 text-sm text-red-700 dark:border-red-900 dark:text-red-300" role="alert">
				{failed}
				<Button size="sm" variant="outline" onClick={load}>
					{m.AGENT_AUTHZ_RETRY}
				</Button>
			</div>
		);
	}
	if (!view) return <p className={MUTED}>{m.AGENT_AUTHZ_LOADING}</p>;

	const readOnlyBanner = (!view.canManage || demo) && (
		<p className="rounded-md border border-stone-200 bg-stone-50 p-3 text-xs text-stone-600 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300">{m.AGENT_AUTHZ_READ_ONLY}</p>
	);

	if (selected) {
		return (
			<div className="flex flex-col gap-4">
				{readOnlyBanner}
				<AgentDetailPanel agentId={selected} overview={view} onBack={() => open(null)} onChanged={load} />
			</div>
		);
	}

	return (
		<div className="flex flex-col gap-4">
			{readOnlyBanner}
			<Summary s={view.summary} />
			<Tabs defaultValue={initialTab}>
				<TabsList>
					<TabsTrigger value="agents">{m.AGENT_AUTHZ_TAB_AGENTS}</TabsTrigger>
					<TabsTrigger value="coverage">{m.AGENT_AUTHZ_TAB_COVERAGE}</TabsTrigger>
					<TabsTrigger value="elevations">
						{m.AGENT_AUTHZ_TAB_ELEVATIONS}
						{view.summary.pending > 0 && ` (${view.summary.pending})`}
					</TabsTrigger>
					<TabsTrigger value="decisions">{m.AGENT_AUTHZ_TAB_DECISIONS}</TabsTrigger>
					<TabsTrigger value="protect">{m.AGENT_AUTHZ_TAB_PROTECT}</TabsTrigger>
					<TabsTrigger value="inbound">{m.AGENT_AUTHZ_TAB_INBOUND}</TabsTrigger>
					<TabsTrigger value="signing">{m.AGENT_AUTHZ_TAB_SIGNING}</TabsTrigger>
				</TabsList>
				<TabsContent value="signing" className="pt-3">
					<RequestSigning />
				</TabsContent>
				<TabsContent value="inbound" className="pt-3">
					<InboundAgents />
				</TabsContent>
				<TabsContent value="protect" className="pt-3">
					<Protect canManage={view.canManage && !demo} />
				</TabsContent>
				<TabsContent value="agents" className="pt-3">
					{!view.agents.length ? (
						<p className={MUTED}>{m.AGENT_AUTHZ_EMPTY}</p>
					) : (
						<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
							<table className={TABLE}>
								<thead className={THEAD}>
									<tr>
										<th className={TH}>{m.AGENT_AUTHZ_COL_AGENT}</th>
										<th className={TH}>{m.AGENT_AUTHZ_COL_OWNER}</th>
										<th className={TH}>{m.AGENT_AUTHZ_COL_PURPOSE}</th>
										<th className={TH}>{m.AGENT_AUTHZ_COL_RISK}</th>
										<th className={TH}>{m.AGENT_AUTHZ_COL_LAST_REVIEW}</th>
										<th className={TH}>{m.AGENT_AUTHZ_COL_DECISIONS}</th>
										<th className={TH}>{m.AGENT_AUTHZ_COL_STATUS}</th>
										{view.canManage && <th className={TH}>{m.AGENT_AUTHZ_COL_KILL}</th>}
									</tr>
								</thead>
								<tbody>
									{view.agents.map((a) => (
										<tr key={a.id} className={ROW}>
											<td className={TD}>
												<button type="button" className="font-medium text-stone-900 underline-offset-2 hover:underline dark:text-stone-100" onClick={() => open(a.id)}>
													{a.name}
												</button>
											</td>
											<td className={TD}>{a.profile ? ownerName(view.people, a.profile.ownerUserId, a.ownerOrphaned) : "—"}</td>
											<td className={`${TD} max-w-xs`}>{a.profile?.purpose || <span className={MUTED}>{m.AGENT_AUTHZ_STATUS_NOT_ENROLLED}</span>}</td>
											<td className={TD}>{a.profile ? m.AGENT_AUTHZ_RISK_LABELS[a.profile.riskTier] : "—"}</td>
											<td className={`${TD} whitespace-nowrap`}>{a.profile ? day(a.profile.lastReviewedAt) : "—"}</td>
											<td className={TD}>{m.AGENT_AUTHZ_DECISION_COUNTS(a.decisions7d.allow, a.decisions7d.deny, a.decisions7d.needs_approval)}</td>
											<td className={TD}>
												<StatusChips agent={a} />
											</td>
											{view.canManage && (
												<td className={TD}>
													<KillSwitch agent={a} onChanged={load} compact />
												</td>
											)}
										</tr>
									))}
								</tbody>
							</table>
						</div>
					)}
				</TabsContent>
				<TabsContent value="coverage" className="pt-3">
					<Coverage onOpenAgent={open} onChanged={load} />
				</TabsContent>
				<TabsContent value="elevations" className="pt-3">
					<Elevations elevations={view.elevations} people={view.people} canApprove={view.canApprove} showAgent onChanged={load} />
				</TabsContent>
				<TabsContent value="decisions" className="pt-3">
					<DecisionLog decisions={view.decisions} people={view.people} showAgent />
				</TabsContent>
			</Tabs>
		</div>
	);
}
