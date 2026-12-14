"use client";

// SHIELD: All detections — reads every source from the route its own tab
// uses, in parallel, so each keeps its own permission, module gate,
// environment scope and access log. A source the role or plan does not
// include is reported as such, never as empty.

import { useCallback, useEffect, useRef, useState } from "react";
import type { BehaviorFindingView } from "@/lib/behavior/shared";
import type { FeedReport } from "@/lib/platform/compliance/violations-feed";
import type { OpenShellDecisionRow } from "@/lib/platform/openshell/queries";
import type { RaspQueueResponse } from "@/lib/security/rasp/queue";
import type { RaspVulnerabilityList } from "@/lib/security/rasp/vulnerability-types";
import type { TetragonEventRow, WafEventRow } from "@/lib/security/runtime-events/shared";
import type { MissedThreatsView } from "@/lib/security/missed-threats/types";
import type { EmailThreatList } from "@/lib/security/email-safety/threats";
import {
	DETECTION_SOURCES,
	fromAnalyst,
	fromBehavior,
	fromEmailThreat,
	fromMissedThreat,
	fromRaspDecision,
	fromSandbox,
	fromTetragonEvent,
	fromViolation,
	fromWafEvent,
	fromVulnerability,
	type AnalystFindingLike,
	type Detection,
	type DetectionSource,
} from "@/lib/detections/unified";
import { getRequestHeaders } from "@/utils/api";
import { isDetectionRange, type DetectionRange } from "@/lib/detections/period";
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";
import type { WorkspaceHref } from "@/lib/workspaces/routes";

export const DETECTION_WINDOWS = { "24h": 86_400_000, "7d": 7 * 86_400_000, "30d": 30 * 86_400_000 } as const;
export type DetectionWindow = keyof typeof DETECTION_WINDOWS;

export type SourceState = { status: "loading" | "ok" | "denied" | "locked" | "error"; count: number; error?: string };
export type SourceStates = Record<DetectionSource, SourceState>;

const LIMIT = 100;

type Answer<T> = { ok: true; data: T } | { ok: false; status: "denied" | "locked" | "error"; error?: string };

async function call<T>(url: string, init?: { method: "GET" | "POST" | "PATCH" | "PUT"; body?: unknown }, whole = false): Promise<Answer<T>> {
	try {
		const response = await fetch(url, {
			method: init?.method ?? "GET",
			headers: { ...getRequestHeaders(), ...(init?.body !== undefined ? { "Content-Type": "application/json" } : {}) },
			body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
			cache: "no-store",
		});
		let json: { data?: T; err?: string } = {};
		try {
			json = (await response.json()) as { data?: T; err?: string };
			// SHIELD: security consolidation — a route that answers its list at the top level (email threats).
			if (whole && response.ok && json && typeof json === "object") json = { data: json as T };
		} catch {
			json = {};
		}
		if (response.status === 401 || response.status === 403) return { ok: false, status: "denied", error: json.err };
		if (response.status === 402) return { ok: false, status: "locked", error: json.err };
		if (!response.ok || json.data === undefined) return { ok: false, status: "error", error: json.err };
		return { ok: true, data: json.data };
	} catch {
		return { ok: false, status: "error" };
	}
}

/**
 * SHIELD: workspace isolation — a detection's links open inside the workspace it
 * is read in: Security's own trace and log explorers, or none (Behavior is
 * Engineering's page; the detection's facts stay in the panel).
 */
const within = (inWorkspace: WorkspaceHref) => (d: Detection): Detection => ({
	...d,
	link: inWorkspace(d.link) ?? "",
	...(d.related ? { related: d.related.flatMap((r) => (inWorkspace(r.href) ? [{ ...r, href: inWorkspace(r.href)! }] : [])) } : {}),
});

/**
 * SHIELD: security consolidation — the reads behind the sources: data
 * protection and prompt injection are the violations feed's own rows, so one
 * read serves three sources.
 */
type Reader = Exclude<DetectionSource, "data_protection" | "prompt_injection">;
const READER_OF: Record<DetectionSource, Reader> = Object.fromEntries(DETECTION_SOURCES.map((s) => [s, s === "data_protection" || s === "prompt_injection" ? "violation" : s])) as Record<DetectionSource, Reader>;
const READERS = Array.from(new Set(Object.values(READER_OF)));

/** Email threats are read by whole days. */
const emailDays = (window: { start: string; end: string }) => {
	const days = (Date.parse(window.end) - Date.parse(window.start)) / 86_400_000;
	return days <= 1 ? 1 : days <= 7 ? 7 : 30;
};

/** Each source's read, turned into detections. */
function readers(window: { start: string; end: string }, app: string | undefined, inWorkspace: WorkspaceHref): Record<Reader, () => Promise<Answer<Detection[]>>> {
	const timeLimit = { start: window.start, end: window.end };
	const range = new URLSearchParams(window).toString();
	// SHIELD: one app's page — the sources that can narrow to an app do it on the
	// server, so their caps apply to that app and a busy one cannot crowd it out.
	const appParam = app ? `&app=${encodeURIComponent(app)}` : "";
	const map = async <T>(answer: Promise<Answer<T>>, to: (data: T) => Detection[]): Promise<Answer<Detection[]>> => {
		const a = await answer;
		return a.ok ? { ok: true, data: to(a.data) } : a;
	};
	return {
		analyst: () =>
			map(call<{ items: AnalystFindingLike[]; canManage: boolean }>(`/api/analyst/findings?status=all&limit=${LIMIT}`), (d) =>
				d.items.filter((f) => f.createdAt >= window.start).map((f) => fromAnalyst(f, d.canManage))
			),
		behavior: () =>
			map(call<{ findings: BehaviorFindingView[]; canManage: boolean }>("/api/telemetry/behavior/findings?status=active"), (d) =>
				d.findings.slice(0, LIMIT).map((f) => within(inWorkspace)(fromBehavior(f, d.canManage)))
			),
		missed_threat: () => map(call<MissedThreatsView>("/api/security/missed-threats"), (d) => d.findings.slice(0, LIMIT).map((f) => within(inWorkspace)(fromMissedThreat(f)))),
		email_threat: () => map(call<EmailThreatList>(`/api/security/email-threats?days=${emailDays(window)}`, undefined, true), (d) => d.threats.slice(0, LIMIT).map(fromEmailThreat)),
		violation: () =>
			map(call<FeedReport>("/api/compliance/violations", { method: "POST", body: { timeLimit } }), (d) =>
				// Allowed is no detection: nothing was wrong.
				d.rows.filter((row) => row.outcome !== "allowed").map(fromViolation)
			),
		rasp_decision: () => map(call<RaspQueueResponse>("/api/app-security/rasp/queue", { method: "POST", body: app ? { timeLimit, app } : { timeLimit } }), (d) => d.items.slice(0, LIMIT).map((item) => fromRaspDecision(item, d.canManage))),
		vulnerability: () =>
			map(call<RaspVulnerabilityList>(`/api/app-security/rasp/vulnerabilities?${range}${appParam}`), (d) => d.vulnerabilities.slice(0, LIMIT).map((v) => fromVulnerability(v, d.canManage))),
		sandbox: () => map(call<{ rows: OpenShellDecisionRow[] }>(`/api/openshell/decisions?${range}&limit=${LIMIT}`), (d) => d.rows.map(fromSandbox)),
		waf: () => map(call<{ rows: WafEventRow[] }>(`/api/app-security/runtime-events?source=waf&${range}&limit=${LIMIT}&parts=list${appParam}`), (d) => d.rows.map(fromWafEvent).map(within(inWorkspace))),
		tetragon: () => map(call<{ rows: TetragonEventRow[] }>(`/api/app-security/runtime-events?source=tetragon&${range}&limit=${LIMIT}&parts=list`), (d) => d.rows.map(fromTetragonEvent).map(within(inWorkspace))),
	};
}

const LOADING: SourceStates = Object.fromEntries(DETECTION_SOURCES.map((s) => [s, { status: "loading", count: 0 }])) as SourceStates;

/**
 * Every source's detections; with `app`, narrowed on the server where the
 * source can be. `window` is a preset or (SHIELD: a custom range from the
 * page address) an exact range.
 */
export function useDetections(window: DetectionWindow | DetectionRange, resetKey: string | null, app?: string) {
	const inWorkspace = useWorkspaceHref();
	const [items, setItems] = useState<Detection[]>([]);
	const [sources, setSources] = useState<SourceStates>(LOADING);
	const seq = useRef(0);
	const preset = isDetectionRange(window) ? null : window;
	const rangeStart = isDetectionRange(window) ? window.start : "";
	const rangeEnd = isDetectionRange(window) ? window.end : "";

	const load = useCallback(async () => {
		if (!resetKey) return;
		const mine = ++seq.current;
		const end = new Date();
		const range = preset ? { start: new Date(end.getTime() - DETECTION_WINDOWS[preset]).toISOString(), end: end.toISOString() } : { start: rangeStart, end: rangeEnd };
		setSources(LOADING);
		const read = readers(range, app, inWorkspace);
		const results = new Map(await Promise.all(READERS.map(async (reader) => [reader, await read[reader]()] as const)));
		// A later load (another window, project or a refresh) wins.
		if (mine !== seq.current) return;
		const next: Detection[] = [];
		for (const answer of results.values()) if (answer.ok) next.push(...answer.data);
		const states = {} as SourceStates;
		for (const source of DETECTION_SOURCES) {
			const answer = results.get(READER_OF[source])!;
			states[source] = answer.ok ? { status: "ok", count: next.filter((d) => d.source === source).length } : { status: answer.status, count: 0, error: answer.error };
		}
		setItems(next);
		setSources(states);
	}, [preset, rangeStart, rangeEnd, resetKey, app, inWorkspace]);

	useEffect(() => {
		setItems([]);
		void load();
	}, [load]);

	return { items, sources, reload: load };
}

/** The side panel's quick actions, through each source's own route. Resolves to an error message, or null. */
export async function runDetectionAction(action: NonNullable<Detection["action"]>): Promise<string | null> {
	const answer =
		action.kind === "resolve_analyst"
			? await call(`/api/analyst/findings/${encodeURIComponent(action.id)}`, { method: "PATCH", body: { status: "resolved" } })
			: action.kind === "resolve_behavior"
				? await call(`/api/telemetry/behavior/findings/${encodeURIComponent(action.id)}`, { method: "PATCH", body: { status: "resolved" } })
				: await call("/api/app-security/rasp/vulnerabilities", { method: "PUT", body: { fingerprint: action.fingerprint, status: "fixed" } });
	return answer.ok ? null : answer.error || "";
}

/** Opens a case for a detection: with its evidence where the source has a case evidence kind. Resolves to the case id, or an error. */
export async function openCaseFor(d: Detection, title: string): Promise<{ id: string } | { error: string }> {
	const severity = d.severity === "critical" ? "critical" : d.severity === "warning" ? "medium" : "low";
	const description = [d.summary, ...d.facts.map(([k, v]) => `${k}: ${v}`)].filter(Boolean).join("\n").slice(0, 2000);
	const answer = await call<{ cases: { id: string }[] }>("/api/cases", {
		method: "POST",
		body: { title: title.slice(0, 160), severity, description, ...(d.caseEvidence ? { evidence: [{ kind: d.caseEvidence.kind, ref: d.caseEvidence.ref, occurredAt: d.at }] } : {}) },
	});
	if (answer.ok && answer.data.cases[0]) return { id: answer.data.cases[0].id };
	return { error: answer.ok ? "" : answer.error || "" };
}
