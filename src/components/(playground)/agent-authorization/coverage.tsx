"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { useDemoReadOnly } from "@/components/(playground)/demo/demo-read-only";
import getMessage from "@/constants/messages";
import type { AgentCoverage, CoverageRow } from "@/lib/platform/agent-authorization/coverage";
import type { Person } from "@/lib/platform/agent-authorization/overview";
import OwnerPicker from "./owner-picker";
import { Chip, MUTED, ROW, TABLE, TD, TH, THEAD, callAuthz, day } from "./shared";

// SHIELD: agent identity coverage — Security → Agent authorization →
// Coverage. Every AI agent seen in the environment with its owner and their
// state, its permissions where the gateway governs them, when it was last
// seen and its flags; an administrator assigns or reassigns owners here.
// Presentation only: the routes check the permission and environment again.

type CoverageView = AgentCoverage & { owners: Person[]; canManage: boolean };

function OwnerCell({ row, people }: { row: CoverageRow; people: Record<string, Person> }) {
	const m = getMessage();
	const { state, userId, text } = row.owner;
	const name = state === "orphaned" ? text || m.AGENT_AUTHZ_FORMER_MEMBER : state === "active" ? (userId && people[userId]?.name) || text : state === "unlinked" ? text : "";
	return (
		<span className="inline-flex flex-wrap items-center gap-1">
			{name && <span>{name}</span>}
			{state !== "active" && (
				<Chip tone={state === "unlinked" ? "neutral" : state === "orphaned" ? "bad" : "warn"} title={state === "unlinked" ? m.AGENT_AUTHZ_OWNER_UNLINKED_HINT : state === "orphaned" ? m.AGENT_AUTHZ_ORPHANED_HINT : undefined}>
					{m.AGENT_AUTHZ_OWNER_STATES[state]}
				</Chip>
			)}
		</span>
	);
}

function Permissions({ row }: { row: CoverageRow }) {
	const m = getMessage();
	const p = row.permissions;
	if (!p.governed) return <span className={MUTED}>{m.AGENT_AUTHZ_COVERAGE_NOT_GOVERNED}</span>;
	return (
		<span className="inline-flex flex-wrap items-center gap-1">
			{m.AGENT_AUTHZ_COVERAGE_GRANTS(p.grants, p.dataAuthorizations)}
			{!p.enrolled && <Chip tone="warn">{m.AGENT_AUTHZ_COVERAGE_NOT_ENROLLED}</Chip>}
		</span>
	);
}

function Flags({ row }: { row: CoverageRow }) {
	const m = getMessage();
	if (!row.overPrivilege.length && !row.reviewOverdue) return <span className={MUTED}>—</span>;
	return (
		<span className="inline-flex flex-wrap gap-1">
			{row.overPrivilege.length > 0 && (
				<Chip tone="warn" title={row.overPrivilege.map((i) => m.AGENT_AUTHZ_ISSUE_LABELS[i] ?? i).join(", ")}>
					{m.AGENT_AUTHZ_FLAG_OVER_PRIVILEGED}
				</Chip>
			)}
			{row.reviewOverdue && <Chip tone="warn">{m.AGENT_AUTHZ_STATUS_OVERDUE}</Chip>}
		</span>
	);
}

export default function Coverage({ onOpenAgent, onChanged }: { onOpenAgent: (id: string) => void; onChanged: () => void }) {
	const m = getMessage();
	const demo = useDemoReadOnly();
	const [view, setView] = useState<CoverageView | null>(null);
	const [failed, setFailed] = useState<string | null>(null);

	const load = useCallback(async () => {
		setFailed(null);
		try {
			setView(await callAuthz<CoverageView>("/api/agent-authorization/coverage"));
		} catch (e) {
			setFailed((e as Error).message || m.AGENT_AUTHZ_COVERAGE_LOAD_FAILED);
		}
	}, [m.AGENT_AUTHZ_COVERAGE_LOAD_FAILED]);

	useEffect(() => {
		load();
	}, [load]);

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
	if (!view) return <p className={MUTED}>{m.AGENT_AUTHZ_COVERAGE_LOADING}</p>;

	const manage = view.canManage && !demo;
	const changed = () => {
		load();
		onChanged();
	};
	const s = view.summary;
	const chips: [string, number, "neutral" | "warn" | "bad"][] = [
		[m.AGENT_AUTHZ_COVERAGE_SUMMARY.agents, s.agents, "neutral"],
		[m.AGENT_AUTHZ_COVERAGE_SUMMARY.owned, s.owned, "neutral"],
		[m.AGENT_AUTHZ_COVERAGE_SUMMARY.ownerless, s.ownerless, s.ownerless ? "warn" : "neutral"],
		[m.AGENT_AUTHZ_COVERAGE_SUMMARY.orphaned, s.orphaned, s.orphaned ? "bad" : "neutral"],
		[m.AGENT_AUTHZ_COVERAGE_SUMMARY.overPrivileged, s.overPrivileged, s.overPrivileged ? "warn" : "neutral"],
		[m.AGENT_AUTHZ_COVERAGE_SUMMARY.reviewOverdue, s.reviewOverdue, s.reviewOverdue ? "warn" : "neutral"],
	];

	const action = (row: CoverageRow) => {
		if (row.agentId && row.permissions.governed && !row.permissions.enrolled) {
			const id = row.agentId;
			return (
				<Button size="sm" variant="outline" className="h-8 px-2 text-xs" onClick={() => onOpenAgent(id)}>
					{m.AGENT_AUTHZ_ENROL_TO_OWN}
				</Button>
			);
		}
		const label = row.owner.state === "none" ? m.AGENT_AUTHZ_ASSIGN_OWNER : m.AGENT_AUTHZ_REASSIGN_OWNER;
		return row.agentId ? (
			<OwnerPicker owners={view.owners} label={label} path={`/api/agent-authorization/agents/${encodeURIComponent(row.agentId)}/owner`} method="POST" onDone={changed} />
		) : (
			<OwnerPicker owners={view.owners} label={label} path="/api/agent-authorization/coverage" method="PUT" body={{ key: row.key }} onDone={changed} />
		);
	};

	return (
		<div className="flex flex-col gap-3">
			<p className={MUTED}>{m.AGENT_AUTHZ_COVERAGE_INTRO}</p>
			{view.unavailable.map((u) => (
				<p key={u} role="status" className="rounded-md border border-amber-200 bg-amber-50 p-2 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200">
					{m.AGENT_AUTHZ_COVERAGE_PARTIAL[u] ?? u}
				</p>
			))}
			<div className="flex flex-wrap gap-2">
				{chips.map(([label, n, tone]) => (
					<Chip key={label} tone={tone}>
						{label}: {n}
					</Chip>
				))}
			</div>
			{!view.rows.length ? (
				<p className={MUTED}>{m.AGENT_AUTHZ_COVERAGE_EMPTY}</p>
			) : (
				<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
					<table className={TABLE}>
						<thead className={THEAD}>
							<tr>
								<th className={TH}>{m.AGENT_AUTHZ_COL_AGENT}</th>
								<th className={TH}>{m.AGENT_AUTHZ_COL_SOURCE}</th>
								<th className={TH}>{m.AGENT_AUTHZ_COL_OWNER}</th>
								<th className={TH}>{m.AGENT_AUTHZ_COL_PERMISSIONS}</th>
								<th className={TH}>{m.AGENT_AUTHZ_COL_LAST_SEEN}</th>
								<th className={TH}>{m.AGENT_AUTHZ_COL_FLAGS}</th>
								{manage && <th className={TH}>{m.AGENT_AUTHZ_ASSIGN_OWNER}</th>}
							</tr>
						</thead>
						<tbody>
							{view.rows.map((row) => (
								<tr key={row.key} className={ROW}>
									<td className={TD}>
										{row.agentId ? (
											<button type="button" className="font-medium text-stone-900 underline-offset-2 hover:underline dark:text-stone-100" onClick={() => onOpenAgent(row.agentId!)}>
												{row.name}
											</button>
										) : (
											<span className="font-medium">{row.name}</span>
										)}
									</td>
									<td className={TD}>{m.AGENT_AUTHZ_COVERAGE_SOURCES[row.source] ?? row.source}</td>
									<td className={TD}>
										<OwnerCell row={row} people={view.people} />
									</td>
									<td className={TD}>
										<Permissions row={row} />
									</td>
									<td className={`${TD} whitespace-nowrap`}>{day(row.lastSeen)}</td>
									<td className={TD}>
										<Flags row={row} />
									</td>
									{manage && <td className={TD}>{action(row)}</td>}
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
		</div>
	);
}
