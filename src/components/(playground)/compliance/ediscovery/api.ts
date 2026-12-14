import { getRequestHeaders } from "@/utils/api";

// SHIELD: eDiscovery — client calls and the shapes they answer with.

export type Custodian = { type: "person" | "computer"; name: string };
export type Progress = { total: number; reviewed: number; byTag: Record<string, number> };
export type CaseSummary = {
	id: string;
	name: string;
	matter: string | null;
	status: "open" | "closed";
	createdAt: string;
	holdCount: number;
	reviewSetCount: number;
	memberCount: number;
};
export type FreeHold = { id: string; name: string; reference: string | null; status: string };
export type SourceOption = { id: string; label: string; provider: string };
export type Overview = { cases: CaseSummary[]; sources: SourceOption[]; sensitiveTypes: string[]; freeHolds: FreeHold[]; canManage: boolean };

export type CaseDetail = {
	case: CaseSummary & { description: string | null; customTags: string[]; closeReason: string | null; closedAt: string | null };
	holds: { id: string; name: string; reference: string | null; status: string; preservedCounts: Record<string, number> }[];
	members: { id: string; userId: string; role: string; email: string | null; name: string | null }[];
	reviewSets: { id: string; name: string; createdAt: string; progress: Progress }[];
	searches: { id: string; criteria: { query?: string }; hitCount: number; runByEmail: string | null; createdAt: string }[];
	tags: string[];
	canManage: boolean;
	canReview: boolean;
	canExport: boolean;
};

export type Hit = { holdId: string; source: string; recordKey: string; occurredAt: string; userName: string; hostName: string; excerpt: string };
export type SearchResult = {
	searchId: string;
	total: number;
	bySource: Record<string, number>;
	byCustodian: { name: string; hits: number }[];
	preview: Hit[];
	holdsSearched: number;
};

export type ReviewItem = {
	id: string;
	source: string;
	recordKey: string;
	holdId: string;
	occurredAt: string;
	tags: string[];
	note: string | null;
	reviewedAt: string | null;
	userName: string | null;
	hostName: string | null;
	record: unknown;
	missing: boolean;
};
export type ReviewPage = {
	reviewSet: { id: string; name: string };
	progress: Progress;
	matching: number;
	page: number;
	pageSize: number;
	items: ReviewItem[];
};

export const BASE = "/api/compliance/ediscovery";

export async function api<T>(url: string, init?: RequestInit): Promise<T> {
	const res = await fetch(url, { ...init, headers: getRequestHeaders({ "Content-Type": "application/json" }) });
	const body = await res.json().catch(() => ({}));
	if (!res.ok) throw new Error((body as { err?: string }).err || `HTTP ${res.status}`);
	return (body as { data: T }).data;
}

export const errorText = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);
