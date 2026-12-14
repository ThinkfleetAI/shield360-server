import { connectorDataCollector } from "@/lib/platform/common";
import { isMissingTable } from "@/lib/platform/clickhouse/errors";
import { TENANT_COLUMN, tenantPredicate } from "@/lib/platform/collector/tenant";
import { escape } from "@/lib/platform/coding-agents/query-builders";
import { CODING_AGENT_SPAN_EDIT_DECISION, CODING_AGENT_SPAN_GIT_COMMIT } from "@/lib/platform/coding-agents/table-details";
import { isKnownFingerprintAlgo } from "./fingerprint";
import { AI_CODE_PROVENANCE_TABLE } from "./tables";

// The provenance ledger: which agent session wrote a line with this
// fingerprint into this file, and when. Filled from the edit-decision spans
// the hooks emit, and read back by the repository walk when a commit changes
// lines in the same file.
//
// The ledger holds hashes, paths, and identifiers. It never holds a line.

const FINGERPRINTS_ATTR = "coding_agent.edit.line.fingerprints";
const FINGERPRINT_ALGO_ATTR = "coding_agent.edit.fingerprint.algo";
const REPO_URL_ATTR = "vcs.repository.url.full";

export type ProvenanceRow = {
	repo_key: string;
	file_path: string;
	fingerprint: string;
	session_id: string;
	vendor: string;
	user_name: string;
	decision: string;
	tool: string;
	language: string;
	model: string;
	permission_mode: string;
	written_at: string;
	trace_id: string;
	span_id: string;
};

export type SessionFacts = { model: string; permission_mode: string };

/**
 * The model and permission mode of each session, as the session's own spans
 * report them (latest non-empty value wins, as on the sessions list). The
 * edit-decision span carries neither, so the ledger asks once per sync.
 */
export async function sessionFacts(options: {
	tenantId: string;
	tracesTable: string;
	sessionIds: string[];
}): Promise<Map<string, SessionFacts>> {
	const ids = Array.from(new Set(options.sessionIds.filter(Boolean)));
	const out = new Map<string, SessionFacts>();
	for (let start = 0; start < ids.length; start += 500) {
		const list = ids
			.slice(start, start + 500)
			.map((id) => `'${escape(id)}'`)
			.join(",");
		const { data, err } = await connectorDataCollector(
			{
				query: `SELECT
						SpanAttributes['coding_agent.session.id'] AS session_id,
						coalesce(nullIf(argMaxIf(SpanAttributes['gen_ai.request.model'], Timestamp, notEmpty(SpanAttributes['gen_ai.request.model'])), ''), '') AS model,
						coalesce(
							nullIf(argMaxIf(SpanAttributes['coding_agent.policy.permission_mode'], Timestamp, notEmpty(SpanAttributes['coding_agent.policy.permission_mode'])), ''),
							nullIf(any(ResourceAttributes['coding_agent.policy.permission_mode']), ''),
							''
						) AS permission_mode
					FROM ${options.tracesTable}
					WHERE SpanAttributes['coding_agent.session.id'] IN (${list})
					GROUP BY session_id`,
			},
			"query",
			options.tenantId
		);
		if (err) {
			if (isMissingTable(err)) return out;
			throw new Error(typeof err === "string" ? err : "Could not read session attributes.");
		}
		for (const row of (Array.isArray(data) ? data : []) as Array<{ session_id: string; model: string; permission_mode: string }>) {
			out.set(row.session_id, { model: row.model || "", permission_mode: row.permission_mode || "" });
		}
	}
	return out;
}

type EditSpanRow = {
	ts: string;
	trace_id: string;
	span_id: string;
	session_id: string;
	vendor: string;
	user_name: string;
	decision: string;
	tool: string;
	language: string;
	file_path: string;
	fingerprints: string;
	algo: string;
};

const HEX16 = /^[0-9a-f]{16}$/;

/** The fingerprint list as the span carries it (a JSON array, or a bare list) → clean hex tokens. */
export function parseFingerprintList(raw: string): string[] {
	if (!raw) return [];
	let items: unknown = null;
	try {
		items = JSON.parse(raw);
	} catch {
		items = raw.split(/[^0-9a-f]+/i);
	}
	if (!Array.isArray(items)) return [];
	const out: string[] = [];
	const seen = new Set<string>();
	for (const item of items) {
		const token = String(item || "").toLowerCase();
		if (!HEX16.test(token) || seen.has(token)) continue;
		seen.add(token);
		out.push(token);
	}
	return out;
}

function chTime(value: Date): string {
	return value.toISOString().slice(0, 23).replace("T", " ");
}

/**
 * Copies edit-decision spans for one repository, newer than `since`, into the
 * ledger. Returns how many rows were written and the newest span time seen,
 * which becomes the next run's `since`.
 */
export async function syncProvenance(options: {
	tenantId: string;
	tracesTable: string;
	repoKey: string;
	/** The `owner/repo` part, matched case-insensitively inside the repo URL attribute. */
	repoSlug: string;
	since: Date;
	limit?: number;
}): Promise<{ rows: number; spans: number; watermark: Date | null }> {
	const limit = Math.max(1, Math.min(options.limit ?? 5000, 20000));
	const query = `
		SELECT
			toString(toDateTime64(Timestamp, 3)) AS ts,
			TraceId AS trace_id,
			SpanId AS span_id,
			SpanAttributes['coding_agent.session.id'] AS session_id,
			coalesce(nullIf(SpanAttributes['coding_agent.client'], ''), nullIf(ResourceAttributes['gen_ai.agent.name'], ''), '') AS vendor,
			coalesce(
				nullIf(SpanAttributes['gen_ai.user.name'], ''),
				nullIf(ResourceAttributes['gen_ai.user.name'], ''),
				nullIf(ResourceAttributes['user.email'], ''),
				nullIf(SpanAttributes['user.email'], ''),
				''
			) AS user_name,
			SpanAttributes['coding_agent.edit.decision'] AS decision,
			SpanAttributes['coding_agent.edit.tool.name'] AS tool,
			SpanAttributes['coding_agent.edit.language'] AS language,
			SpanAttributes['code.file.path'] AS file_path,
			SpanAttributes['${FINGERPRINTS_ATTR}'] AS fingerprints,
			SpanAttributes['${FINGERPRINT_ALGO_ATTR}'] AS algo
		FROM ${options.tracesTable}
		WHERE SpanName = '${CODING_AGENT_SPAN_EDIT_DECISION}'
			AND notEmpty(SpanAttributes['${FINGERPRINTS_ATTR}'])
			AND notEmpty(SpanAttributes['code.file.path'])
			AND Timestamp > parseDateTime64BestEffort('${chTime(options.since)}', 3)
			AND positionCaseInsensitive(
				coalesce(nullIf(ResourceAttributes['${REPO_URL_ATTR}'], ''), SpanAttributes['${REPO_URL_ATTR}']),
				'${escape(options.repoSlug)}'
			) > 0
		ORDER BY Timestamp ASC
		LIMIT ${limit}`;

	const { data, err } = await connectorDataCollector({ query }, "query", options.tenantId);
	if (err) {
		if (isMissingTable(err)) return { rows: 0, spans: 0, watermark: null };
		throw new Error(typeof err === "string" ? err : "Could not read edit spans.");
	}
	const spans = (Array.isArray(data) ? data : []) as EditSpanRow[];
	if (!spans.length) return { rows: 0, spans: 0, watermark: null };

	const facts = await sessionFacts({
		tenantId: options.tenantId,
		tracesTable: options.tracesTable,
		sessionIds: spans.map((span) => span.session_id),
	});
	const values: Array<Record<string, unknown>> = [];
	let watermark: Date | null = null;
	for (const span of spans) {
		const at = new Date(span.ts.replace(" ", "T") + (span.ts.endsWith("Z") ? "" : "Z"));
		if (!Number.isNaN(at.getTime()) && (!watermark || at > watermark)) watermark = at;
		if (!isKnownFingerprintAlgo(span.algo)) continue;
		if (!span.session_id) continue;
		for (const fingerprint of parseFingerprintList(span.fingerprints)) {
			values.push({
				[TENANT_COLUMN]: options.tenantId,
				repo_key: options.repoKey,
				file_path: span.file_path,
				fingerprint,
				session_id: span.session_id,
				vendor: span.vendor || "",
				user_name: span.user_name || "",
				decision: span.decision || "",
				tool: span.tool || "",
				language: span.language || "",
				model: facts.get(span.session_id)?.model || "",
				permission_mode: facts.get(span.session_id)?.permission_mode || "",
				written_at: Number.isNaN(at.getTime()) ? chTime(new Date()) : chTime(at),
				trace_id: span.trace_id || "",
				span_id: span.span_id || "",
			});
		}
	}

	for (let start = 0; start < values.length; start += 5000) {
		const { err: insertErr } = await connectorDataCollector(
			{ table: AI_CODE_PROVENANCE_TABLE, values: values.slice(start, start + 5000), format: "JSONEachRow" },
			"insert",
			options.tenantId
		);
		if (insertErr) throw new Error(typeof insertErr === "string" ? insertErr : "Could not write the provenance ledger.");
	}
	return { rows: values.length, spans: spans.length, watermark };
}

/** Ledger rows for these fingerprints in this repository, written before `before`. */
export async function lookupProvenance(options: {
	tenantId: string;
	repoKey: string;
	fingerprints: string[];
	before: Date;
}): Promise<ProvenanceRow[]> {
	const fingerprints = Array.from(new Set(options.fingerprints.filter((fp) => HEX16.test(fp))));
	if (!fingerprints.length) return [];
	const out: ProvenanceRow[] = [];
	for (let start = 0; start < fingerprints.length; start += 2000) {
		const list = fingerprints
			.slice(start, start + 2000)
			.map((fp) => `'${fp}'`)
			.join(",");
		const { data, err } = await connectorDataCollector(
			{
				query: `SELECT repo_key, file_path, fingerprint, session_id, vendor, user_name, decision, tool, language, model, permission_mode,
						toString(written_at) AS written_at_text, trace_id, span_id
					FROM ${AI_CODE_PROVENANCE_TABLE}
					WHERE ${tenantPredicate(options.tenantId)}
						AND repo_key = '${escape(options.repoKey)}'
						AND fingerprint IN (${list})
						AND decision != 'reject'
						AND written_at <= parseDateTime64BestEffort('${chTime(options.before)}', 3)`,
			},
			"query",
			options.tenantId
		);
		if (err) {
			if (isMissingTable(err)) return [];
			throw new Error(typeof err === "string" ? err : "Could not read the provenance ledger.");
		}
		// SHIELD: the text form is read as written_at_text; aliased as written_at
		// it replaced the column in WHERE, and String <= DateTime64 failed.
		out.push(
			...((Array.isArray(data) ? data : []) as Array<Record<string, unknown>>).map(({ written_at_text, ...row }) => ({ ...row, written_at: String(written_at_text ?? row.written_at ?? "") }) as ProvenanceRow)
		);
	}
	return out;
}

/** Which of these commit SHAs a hook saw happen inside an agent session. */
export async function commitsSeenByHooks(options: {
	tenantId: string;
	tracesTable: string;
	shas: string[];
}): Promise<Set<string>> {
	const shas = options.shas.filter((sha) => /^[0-9a-f]{7,40}$/i.test(sha));
	if (!shas.length) return new Set();
	const list = shas.map((sha) => `'${sha.toLowerCase()}'`).join(",");
	const { data, err } = await connectorDataCollector(
		{
			query: `SELECT DISTINCT lower(SpanAttributes['coding_agent.git.commit.sha']) AS sha
				FROM ${options.tracesTable}
				WHERE SpanName = '${CODING_AGENT_SPAN_GIT_COMMIT}'
					AND lower(SpanAttributes['coding_agent.git.commit.sha']) IN (${list})`,
		},
		"query",
		options.tenantId
	);
	if (err) {
		if (isMissingTable(err)) return new Set();
		throw new Error(typeof err === "string" ? err : "Could not read commit spans.");
	}
	return new Set(((Array.isArray(data) ? data : []) as Array<{ sha: string }>).map((row) => row.sha));
}

/** Whether a ledger path (often absolute on the developer's machine) is the repository file. */
export function ledgerPathMatches(ledgerPath: string, repoPath: string): boolean {
	if (!ledgerPath || !repoPath) return false;
	const candidate = ledgerPath.replace(/\\/g, "/");
	const wanted = repoPath.replace(/^\/+/, "");
	return candidate === wanted || candidate.endsWith(`/${wanted}`);
}
