import { randomUUID } from "crypto";
import { errorMessage, isMissingTable } from "@/lib/platform/clickhouse/errors";
import { connectorDataCollector } from "@/lib/platform/common";
import { isValidTenantId } from "@/lib/platform/collector/tenant";
import type { Window } from "@/lib/platform/collector/queries";
import { ensureInspectionAdaptersRegistered } from "./bootstrap";
import {
	ensureFindingsTable,
	existingFindingKeys,
	findingKey,
	scrubCredentialExcerpts,
	summariseFindings,
	writeFindings,
} from "./findings";
import { consoleLog } from "@/utils/log";
import { getInspectionAdapterFactory } from "./registry";
import { readGuardCatches } from "./guard-catches";
import type { InspectionSubject } from "./types";

// Running an inspection over content the platform already holds.
//
// The content is what agents and SDKs recorded in `otel_traces` when content
// capture was on. Nothing new is collected to make this work: if a deployment
// captures no content, an inspection finds nothing, which is the correct
// answer rather than a reason to start capturing.

/**
 * Span attributes that carry what someone wrote.
 *
 * Allow-listed rather than "anything that looks like text", so turning on
 * inspection cannot quietly start reading a field that was never meant to be
 * read.
 */
export const INSPECTABLE_FIELDS = [
	"gen_ai.input.messages",
	"gen_ai.output.messages",
	"gen_ai.prompt",
	"gen_ai.completion",
	"coding_agent.llm.thought.text",
	"coding_agent.user.prompt",
] as const;

export const DEFAULT_INSPECTION_TYPE = "builtin-inspection";

/** Spans read per scan. A scan is a job, not a page render. */
const DEFAULT_SPAN_LIMIT = 2000;

function chDate(date: Date): string {
	return date.toISOString().slice(0, 19).replace("T", " ");
}

type SpanRow = Record<string, unknown>;

/**
 * SHIELD: scan speed — the slices a scan reads, newest first. `otel_traces` is
 * sorted by service and span name, not time, so `ORDER BY Timestamp DESC
 * LIMIT n` over 30 days reads every matching span of the month (its content
 * included) to keep the newest n. Reading the last day first, then the week,
 * then the rest, stops as soon as n spans are found — on a busy deployment
 * after the first slice — and reads the same spans as before when it does
 * not. The slices do not overlap, so the order and the result are unchanged.
 */
export function scanSlices(window: Window): Window[] {
	const end = window.end;
	const cuts = [86_400_000, 7 * 86_400_000].map((ms) => new Date(end.getTime() - ms));
	const slices: Window[] = [];
	let upper = end;
	for (const cut of cuts) {
		if (cut.getTime() <= window.start.getTime()) break;
		slices.push({ ...window, start: cut, end: upper });
		upper = cut;
	}
	slices.push({ ...window, start: window.start, end: upper });
	return slices;
}

/**
 * Pulls inspectable content for one slice of the window.
 *
 * Read through the tenant's own database connection, which is what separates
 * customers in `otel_traces` today — that table has no tenant column yet (see
 * ARCHITECTURE.md §5).
 */
async function loadSlice(
	tenantId: string,
	window: Window,
	limit: number,
	first: boolean
): Promise<SpanRow[]> {
	const fieldSelects = INSPECTABLE_FIELDS.map(
		(field, index) => `SpanAttributes['${field}'] AS field_${index}`
	).join(",\n\t\t\t");
	// SHIELD: scan speed — mapContains lets the mapKeys(SpanAttributes) bloom
	// filter skip granules holding none of the fields; the value test stays.
	const anyKey = INSPECTABLE_FIELDS.map(
		(field) => `mapContains(SpanAttributes, '${field}')`
	).join(" OR ");
	const anyPresent = INSPECTABLE_FIELDS.map(
		(field) => `SpanAttributes['${field}'] != ''`
	).join(" OR ");
	// Later slices end just before the previous one began, so none overlap.
	const upper = first ? "<=" : "<";

	const { data, err } = await connectorDataCollector(
		{
			query: `
			SELECT
				SpanId AS span_id,
				Timestamp AS timestamp,
				ServiceName AS service,
				ResourceAttributes['gen_ai.user.name'] AS user_name,
				ResourceAttributes['host.name'] AS host_name,
				${fieldSelects}
			FROM otel_traces
			WHERE Timestamp >= parseDateTimeBestEffort('${chDate(window.start)}')
				AND Timestamp ${upper} parseDateTimeBestEffort('${chDate(window.end)}')
				AND (${anyKey})
				AND (${anyPresent})
			ORDER BY Timestamp DESC
			LIMIT ${limit}`,
		},
		"query",
		tenantId
	);

	if (err) {
		const message = errorMessage(err);
		if (isMissingTable(err)) {
			return [];
		}
		throw new Error(message || "Could not read content to inspect.");
	}
	return (data || []) as SpanRow[];
}

async function loadSubjects(
	tenantId: string,
	window: Window,
	limit: number
): Promise<{ subjects: InspectionSubject[]; spans: number }> {
	const rows: SpanRow[] = [];
	const slices = scanSlices(window);
	for (let i = 0; i < slices.length && rows.length < limit; i += 1) {
		rows.push(...(await loadSlice(tenantId, slices[i], limit - rows.length, i === 0)));
	}

	const subjects: InspectionSubject[] = [];
	for (const row of rows) {
		INSPECTABLE_FIELDS.forEach((field, index) => {
			const text = row[`field_${index}`];
			if (typeof text !== "string" || !text) return;
			subjects.push({
				id: String(row.span_id ?? ""),
				source: "otel_traces",
				field,
				text,
				context: {
					userName: String(row.user_name ?? ""),
					hostName: String(row.host_name ?? ""),
					service: String(row.service ?? ""),
					timestamp: String(row.timestamp ?? ""),
				},
			});
		});
	}
	return { subjects, spans: rows.length };
}

/**
 * SHIELD: sensitive data from guards — copies the window's guard catches into
 * the findings table (guard-catches.ts). Never fails the scan: a deployment
 * without guard decisions, or one whose read fails, records none.
 */
async function recordGuardCatches(tenantId: string, window: Window, scanId: string): Promise<number> {
	try {
		const findings = await readGuardCatches(tenantId, window, scanId);
		if (!findings.length) return 0;
		await ensureFindingsTable(tenantId);
		return await writeFindings(tenantId, findings);
	} catch (err) {
		if (!isMissingTable(err)) consoleLog(`Inspection: guard catches not recorded (${err instanceof Error ? err.name : "error"})`);
		return 0;
	}
}

export type InspectionRunResult = {
	scanId: string;
	connectorType: string;
	/** Whether this connector sent content outside the deployment. */
	sentContentOffPremise: boolean;
	spansRead: number;
	subjectsInspected: number;
	findingsWritten: number;
	/** SHIELD: scan feedback — findings the table did not hold before this scan. */
	newFindings: number;
	/** SHIELD: scan feedback — findings this scan found again (already listed). */
	knownFindings: number;
	/** SHIELD: scan speed — milliseconds per phase, so a slow scan says where its time went. */
	timings: { readMs: number; inspectMs: number; writeMs: number; totalMs: number };
	byEntity: Awaited<ReturnType<typeof summariseFindings>>;
};

/**
 * Inspects the window's content with one connector and records what it found.
 *
 * `connectorType` selects a registered adapter; it defaults to the built-in
 * detector, which runs in this process and sends nothing anywhere.
 */
export async function runInspection({
	tenantId,
	window,
	connectorType = DEFAULT_INSPECTION_TYPE,
	settings = {},
	secret,
	limit = DEFAULT_SPAN_LIMIT,
}: {
	tenantId: string;
	window: Window;
	connectorType?: string;
	settings?: Record<string, unknown>;
	secret?: string;
	limit?: number;
}): Promise<InspectionRunResult> {
	if (!isValidTenantId(tenantId)) {
		throw new Error("Refusing to inspect without a tenant.");
	}

	ensureInspectionAdaptersRegistered();
	const factory = getInspectionAdapterFactory(connectorType);
	if (!factory) {
		throw new Error(`No inspection connector of type ${connectorType} is registered.`);
	}

	const adapter = factory.create(settings, secret);
	const capabilities = adapter.capabilities();
	const scanId = randomUUID();

	const started = Date.now();
	// SHIELD: sensitive data from guards — what the guards caught in this window, beside what the scan finds.
	const guardWritten = await recordGuardCatches(tenantId, window, scanId);
	const { subjects, spans } = await loadSubjects(tenantId, window, limit);
	const readMs = Date.now() - started;
	if (!subjects.length) {
		return {
			scanId,
			connectorType,
			sentContentOffPremise: false,
			spansRead: spans,
			subjectsInspected: 0,
			findingsWritten: guardWritten,
			newFindings: 0,
			knownFindings: 0,
			timings: { readMs, inspectMs: 0, writeMs: 0, totalMs: readMs },
			byEntity: guardWritten ? await summariseFindings(tenantId, scanId) : [],
		};
	}

	const inspectStarted = Date.now();
	const findings = await adapter.inspect(subjects);
	const inspectMs = Date.now() - inspectStarted;
	const byId = new Map(subjects.map((subject) => [`${subject.id}:${subject.field}`, subject]));

	const writeStarted = Date.now();
	await ensureFindingsTable(tenantId);
	// SHIELD: credential findings — older rows that kept a credential's edge characters lose them.
	await scrubCredentialExcerpts(tenantId).catch(() => 0);
	// SHIELD: scan feedback — what was already listed, read before this scan writes.
	const known = findings.length
		? await existingFindingKeys(tenantId, Array.from(new Set(findings.map((finding) => finding.subjectId))))
		: new Set<string>();
	const distinct = new Set(findings.map(findingKey));
	const knownFindings = Array.from(distinct).filter((key) => known.has(key)).length;
	const written = await writeFindings(
		tenantId,
		findings.map((finding) => {
			const subject = byId.get(`${finding.subjectId}:${finding.field}`);
			const timestamp = subject?.context?.timestamp;
			const parsed = timestamp ? new Date(timestamp) : new Date();
			return {
				...finding,
				scanId,
				connectorType,
				userName: subject?.context?.userName,
				hostName: subject?.context?.hostName,
				serviceName: subject?.context?.service,
				foundAt: Number.isNaN(parsed.getTime()) ? new Date() : parsed,
			};
		})
	);
	const byEntity = await summariseFindings(tenantId, scanId);
	const writeMs = Date.now() - writeStarted;
	const timings = { readMs, inspectMs, writeMs, totalMs: Date.now() - started };
	consoleLog(
		`Inspection ${scanId}: ${spans} spans, ${subjects.length} texts, ${written} findings; read ${readMs} ms, inspect ${inspectMs} ms, write ${writeMs} ms`
	);

	return {
		scanId,
		connectorType,
		// Recorded per run, because the answer depends on which connector ran.
		sentContentOffPremise: capabilities.sendsContentOffPremise,
		spansRead: spans,
		subjectsInspected: subjects.length,
		findingsWritten: written + guardWritten,
		newFindings: distinct.size - knownFindings,
		knownFindings,
		timings,
		byEntity,
	};
}
