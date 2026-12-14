import type { CodePath, EntryKind, TraceRef, VersionRow } from "./types";

// Regrouping code paths on the page, without another query: the server
// returns the finest grain (service, request, operation, code location,
// model) and the reader chooses which of those to add up by. Builds come from
// their own rows (cost by service and version), since a code path spans them.

export type GroupBy = "path" | "service" | "entry" | "operation" | "file" | "function" | "model" | "version";

export const GROUP_BYS: GroupBy[] = ["path", "service", "entry", "operation", "file", "function", "model", "version"];

export type GroupedPath = {
	key: string;
	service: string;
	entry: string;
	entryKind: EntryKind;
	operation: string;
	code: string;
	model: string;
	/** Build (service.version or revision), for the version grouping. */
	version: string;
	/** Commit of the build, for the version grouping. */
	commit: string;
	calls: number;
	/** Requests (traces) the calls served; summed across rows, so an upper bound when a request spans rows. */
	traces: number;
	cost: number;
	share: number;
	example: TraceRef | null;
};

/** `file:function`, whichever halves the instrumentation reported. */
export function codeLocation(path: Pick<CodePath, "codeFile" | "codeFunction">): string {
	if (path.codeFile && path.codeFunction) return `${path.codeFile}:${path.codeFunction}`;
	return path.codeFile || path.codeFunction || "";
}

function keyOf(path: CodePath, by: GroupBy): string {
	switch (by) {
		case "service":
			return path.service;
		case "entry":
			return `${path.service}|${path.entryKind}|${path.entry}`;
		case "operation":
			return `${path.service}|${path.operation}`;
		case "model":
			return path.model;
		case "file":
			return `${path.service}|${path.codeFile}`;
		case "function":
			return `${path.service}|${path.codeFile}|${path.codeFunction}`;
		default:
			return [path.service, path.entryKind, path.entry, path.operation, codeLocation(path), path.model].join("|");
	}
}

export function groupPaths(paths: CodePath[], by: GroupBy): GroupedPath[] {
	const total = paths.reduce((sum, p) => sum + p.cost, 0);
	const groups = new Map<string, GroupedPath & { _top: number }>();
	for (const path of paths) {
		const key = keyOf(path, by);
		const prev = groups.get(key);
		if (!prev) {
			groups.set(key, {
				key,
				service: by === "model" ? "" : path.service,
				entry: by === "path" || by === "entry" ? path.entry : "",
				entryKind: path.entryKind,
				operation: by === "path" || by === "operation" ? path.operation : "",
				code: by === "path" || by === "function" ? codeLocation(path) : by === "file" ? path.codeFile : "",
				model: by === "path" || by === "model" ? path.model : "",
				version: "",
				commit: "",
				calls: path.calls,
				traces: path.traces,
				cost: path.cost,
				share: 0,
				example: path.example,
				_top: path.cost,
			});
			continue;
		}
		prev.calls += path.calls;
		prev.traces += path.traces;
		prev.cost += path.cost;
		if (path.cost > prev._top) {
			prev._top = path.cost;
			prev.example = path.example ?? prev.example;
		}
	}
	return Array.from(groups.values())
		.map(({ _top: _ignored, ...row }) => ({ ...row, share: total > 0 ? row.cost / total : 0 }))
		.sort((a, b) => b.cost - a.cost || b.calls - a.calls || a.key.localeCompare(b.key));
}

/** Cost by build, costliest first, in the same shape as the path groupings. */
export function groupVersions(rows: VersionRow[]): GroupedPath[] {
	const total = rows.reduce((sum, r) => sum + r.cost, 0);
	return rows
		.map((r) => ({
			key: `${r.service}|${r.version}`,
			service: r.service,
			entry: "",
			entryKind: "unknown" as EntryKind,
			operation: "",
			code: "",
			model: "",
			version: r.version,
			commit: r.revision,
			calls: r.calls,
			traces: r.requests,
			cost: r.cost,
			share: total > 0 ? r.cost / total : 0,
			example: r.example,
		}))
		.sort((a, b) => b.cost - a.cost || b.calls - a.calls || a.key.localeCompare(b.key));
}

/** A commit SHA short enough to read. */
export function shortSha(sha: string): string {
	return sha.slice(0, 12);
}

/** Where a trace opens, back to this tab. */
export function traceHref(ref: TraceRef): string {
	const params = new URLSearchParams({ traceId: ref.traceId, from: "/costs?tab=code" });
	return `/telemetry/traces/${encodeURIComponent(ref.spanId)}?${params.toString()}`;
}
