"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useDemoReadOnly } from "@/components/(playground)/demo/demo-read-only";
import getMessage from "@/constants/messages";
import Blueprint from "./blueprint";
import DecisionLog from "./decision-log";
import Elevations from "./elevations";
import KillSwitch from "./kill-switch";
import Mandates from "./mandates";
import ModelKeys from "./model-keys";
import Matrix from "./matrix";
import PolicyEditor from "./policy-editor";
import Reviews from "./reviews";
import Simulate from "./simulate";
import StopRecord from "./stop-record";
import OwnerPicker from "./owner-picker";
import { Chip, MUTED, StatusChips, callAuthz, ownerName, when, type DetailView, type OverviewView } from "./shared";

// SHIELD: agent authorization — one agent: its effective permissions, policy
// editor, simulator, decision log, elevation requests, access reviews and the
// mandates people gave it to pay for them.

export default function AgentDetailPanel({ agentId, overview, onBack, onChanged }: { agentId: string; overview: OverviewView; onBack: () => void; onChanged: () => void }) {
	const m = getMessage();
	const demo = useDemoReadOnly();
	const [view, setView] = useState<DetailView | null>(null);
	const [failed, setFailed] = useState<string | null>(null);
	const [as, setAs] = useState("");

	const load = useCallback(async () => {
		setFailed(null);
		try {
			setView(await callAuthz<DetailView>(`/api/agent-authorization/agents/${encodeURIComponent(agentId)}${as ? `?as=${encodeURIComponent(as)}` : ""}`));
		} catch (e) {
			setFailed((e as Error).message || m.AGENT_AUTHZ_LOAD_FAILED);
		}
	}, [agentId, as, m.AGENT_AUTHZ_LOAD_FAILED]);

	useEffect(() => {
		load();
	}, [load]);

	const changed = () => {
		load();
		onChanged();
	};

	const back = (
		<Button size="sm" variant="ghost" className="w-fit" onClick={onBack}>
			← {m.AGENT_AUTHZ_BACK}
		</Button>
	);
	if (failed) {
		return (
			<div className="flex flex-col gap-2">
				{back}
				<div className="flex items-center gap-3 rounded-md border border-red-200 p-4 text-sm text-red-700 dark:border-red-900 dark:text-red-300">
					{failed}
					<Button size="sm" variant="outline" onClick={load}>
						{m.AGENT_AUTHZ_RETRY}
					</Button>
				</div>
			</div>
		);
	}
	if (!view) return <p className={MUTED}>{m.AGENT_AUTHZ_LOADING}</p>;
	const a = view.agent;
	const readOnly = !view.canManage || demo;
	const isOwner = a.profile?.ownerUserId === view.userId;

	return (
		<div className="flex flex-col gap-4">
			{back}
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="flex flex-col gap-1">
					<h2 className="text-base font-semibold text-stone-900 dark:text-stone-100">{a.name}</h2>
					<div className="flex flex-wrap items-center gap-2 text-xs text-stone-600 dark:text-stone-300">
						<StatusChips agent={a} />
						{a.profile && <Chip>{m.AGENT_AUTHZ_RISK_LABELS[a.profile.riskTier]}</Chip>}
						{a.profile && (
							<span>
								{m.AGENT_AUTHZ_COL_OWNER}: {ownerName(view.people, a.profile.ownerUserId, a.ownerOrphaned)}
							</span>
						)}
					</div>
					{a.profile?.purpose && <p className="max-w-3xl text-xs text-stone-700 dark:text-stone-200">{a.profile.purpose}</p>}
					{a.profile?.killedAt && <p className="text-xs text-red-700 dark:text-red-300">{m.AGENT_AUTHZ_KILLED_AT(when(a.profile.killedAt), a.profile.killReason)}</p>}
					{a.ownerOrphaned && (
						<div role="alert" className="flex max-w-3xl flex-col gap-2 rounded-md border border-red-200 bg-red-50 p-3 text-xs text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200">
							<p>{m.AGENT_AUTHZ_ORPHANED_HINT}</p>
							{!readOnly && (
								<OwnerPicker owners={overview.owners} label={m.AGENT_AUTHZ_REASSIGN_OWNER} path={`/api/agent-authorization/agents/${encodeURIComponent(a.id)}/owner`} method="POST" onDone={changed} />
							)}
						</div>
					)}
				</div>
				{view.canManage && <KillSwitch agent={a} onChanged={changed} />}
			</div>
			<Tabs defaultValue="permissions">
				<TabsList className="flex-wrap">
					<TabsTrigger value="permissions">{m.AGENT_AUTHZ_DETAIL_PERMISSIONS}</TabsTrigger>
					<TabsTrigger value="policy">{m.AGENT_AUTHZ_DETAIL_POLICY}</TabsTrigger>
					<TabsTrigger value="blueprint">{m.AGENT_BLUEPRINT_TAB}</TabsTrigger>
					<TabsTrigger value="simulate">{m.AGENT_AUTHZ_DETAIL_SIMULATE}</TabsTrigger>
					<TabsTrigger value="decisions">{m.AGENT_AUTHZ_DETAIL_DECISIONS}</TabsTrigger>
					<TabsTrigger value="elevations">
						{m.AGENT_AUTHZ_DETAIL_ELEVATIONS}
						{a.pendingElevations > 0 && ` (${a.pendingElevations})`}
					</TabsTrigger>
					<TabsTrigger value="reviews">{m.AGENT_AUTHZ_DETAIL_REVIEWS}</TabsTrigger>
					<TabsTrigger value="stops">{m.AGENT_STOP_TAB}</TabsTrigger>
					<TabsTrigger value="mandates">{m.AGENT_MANDATE_TAB}</TabsTrigger>
					<TabsTrigger value="model-keys">{m.AGENT_MODEL_KEYS_TAB}</TabsTrigger>
				</TabsList>
				<TabsContent value="model-keys" className="pt-3">
					<ModelKeys agentId={a.id} readOnly={readOnly || !!a.profile?.killedAt} />
				</TabsContent>
				<TabsContent value="permissions" className="pt-3">
					<Matrix matrix={view.matrix} onAs={setAs} />
				</TabsContent>
				<TabsContent value="policy" className="pt-3">
					<PolicyEditor
						key={a.profile?.updatedAt ?? "new"}
						agentId={a.id}
						profile={a.profile}
						grants={view.matrix.tools}
						owners={overview.owners}
						services={overview.services}
						readOnly={readOnly || !!a.profile?.killedAt}
						onChanged={changed}
					/>
				</TabsContent>
				<TabsContent value="stops" className="pt-3">
					<StopRecord agentId={a.id} readOnly={readOnly} />
				</TabsContent>
				<TabsContent value="blueprint" className="pt-3">
					<Blueprint agentId={a.id} readOnly={readOnly || !!a.profile?.killedAt} />
				</TabsContent>
				<TabsContent value="simulate" className="pt-3">
					<Simulate agentId={a.id} />
				</TabsContent>
				<TabsContent value="decisions" className="pt-3">
					<DecisionLog decisions={view.decisions} people={view.people} />
				</TabsContent>
				<TabsContent value="elevations" className="pt-3">
					<Elevations elevations={view.elevations} people={view.people} canApprove={view.canApprove} onChanged={changed} />
				</TabsContent>
				<TabsContent value="reviews" className="pt-3">
					<Reviews
						agentId={a.id}
						reviews={view.reviews}
						suggestions={view.suggestions}
						people={view.people}
						canReview={view.canReview || isOwner}
						enrolled={!!a.profile && !a.profile.killedAt}
						dueAt={a.reviewDueAt}
						overdue={a.reviewOverdue}
						onChanged={changed}
					/>
				</TabsContent>
				<TabsContent value="mandates" className="pt-3">
					<Mandates agentId={a.id} people={view.people} enrolled={!!a.profile && !a.profile.killedAt && !a.tokenRevoked} />
				</TabsContent>
			</Tabs>
		</div>
	);
}
