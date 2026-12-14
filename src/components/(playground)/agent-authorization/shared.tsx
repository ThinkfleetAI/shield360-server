"use client";

import getMessage from "@/constants/messages";
import type { AgentDetail, AgentListRow, Person } from "@/lib/platform/agent-authorization/overview";
import type { ElevationView } from "@/lib/platform/agent-authorization/elevation";
import type { DecisionRow } from "@/lib/platform/agent-authorization/log";
import { Chip } from "@/components/(playground)/data-gateway/shared";

// SHIELD: agent authorization — what the page's parts share. Presentation
// only: every route checks the caller's permission and environment again.

export { Chip, MUTED, SECTION_CLASSES, SELECT_CLASSES } from "@/components/(playground)/data-gateway/shared";

export type Service = { id: string; name: string; slug: string };

export type OverviewView = {
	agents: AgentListRow[];
	summary: { agents: number; enrolled: number; overdue: number; orphaned: number; pending: number; killed: number; denied7d: number };
	people: Record<string, Person>;
	elevations: ElevationView[];
	decisions: DecisionRow[];
	owners: Person[];
	services: Service[];
	userId: string;
	canManage: boolean;
	canReview: boolean;
	canApprove: boolean;
};

export type DetailView = AgentDetail & { userId: string; canManage: boolean; canReview: boolean; canApprove: boolean };

export const TABLE = "w-full text-left text-xs";
export const THEAD = "bg-stone-50 text-stone-600 dark:bg-stone-900 dark:text-stone-300";
export const TH = "px-2 py-1 font-medium";
export const TD = "px-2 py-1 align-top text-stone-800 dark:text-stone-100";
export const ROW = "border-t border-stone-100 dark:border-stone-800";
export const INPUT =
	"h-9 w-full rounded-md border border-stone-200 bg-white px-2 text-sm text-stone-900 dark:border-stone-800 dark:bg-stone-950 dark:text-stone-100";

export const when = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString() : getMessage().AGENT_AUTHZ_NEVER);
export const day = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString() : getMessage().AGENT_AUTHZ_NEVER);

export function personName(people: Record<string, Person>, id: string | null | undefined): string {
	if (!id) return getMessage().AGENT_AUTHZ_NOBODY;
	return people[id]?.name ?? id;
}

/** SHIELD: agent identity coverage — an owner by name; one who left the organisation is no longer named. */
export function ownerName(people: Record<string, Person>, id: string | null | undefined, orphaned: boolean): string {
	return orphaned ? getMessage().AGENT_AUTHZ_FORMER_MEMBER : personName(people, id);
}

export function OutcomeChip({ outcome }: { outcome: string }) {
	const m = getMessage();
	return <Chip tone={outcome === "allow" ? "ok" : outcome === "deny" ? "bad" : "warn"}>{m.AGENT_AUTHZ_OUTCOME_LABELS[outcome] ?? outcome}</Chip>;
}

export function StatusChips({ agent }: { agent: AgentListRow }) {
	const m = getMessage();
	return (
		<span className="inline-flex flex-wrap gap-1">
			{agent.profile?.killedAt ? (
				<Chip tone="bad">{m.AGENT_AUTHZ_STATUS_KILLED}</Chip>
			) : agent.tokenRevoked ? (
				<Chip tone="bad">{m.AGENT_AUTHZ_STATUS_REVOKED}</Chip>
			) : agent.profile ? (
				<Chip tone="ok">{m.AGENT_AUTHZ_STATUS_ENROLLED}</Chip>
			) : (
				<Chip tone="warn" title={m.AGENT_AUTHZ_NOT_ENROLLED_HINT}>
					{m.AGENT_AUTHZ_STATUS_NOT_ENROLLED}
				</Chip>
			)}
			{agent.reviewOverdue && <Chip tone="warn">{m.AGENT_AUTHZ_STATUS_OVERDUE}</Chip>}
			{agent.ownerOrphaned && (
				<Chip tone="bad" title={m.AGENT_AUTHZ_ORPHANED_HINT}>
					{m.AGENT_AUTHZ_STATUS_ORPHANED}
				</Chip>
			)}
		</span>
	);
}

/** Calls one of the routes; resolves to its data or throws its message. */
export async function callAuthz<T>(path: string, init?: RequestInit): Promise<T> {
	const res = await fetch(path, { cache: "no-store", ...init, headers: { "Content-Type": "application/json", ...(init?.headers || {}) } });
	const body = await res.json().catch(() => ({}));
	if (!res.ok) throw new Error(typeof body?.err === "string" ? body.err : getMessage().AGENT_AUTHZ_SAVE_FAILED);
	return body.data as T;
}

export const list = (text: string) =>
	text
		.split(",")
		.map((t) => t.trim())
		.filter(Boolean);
