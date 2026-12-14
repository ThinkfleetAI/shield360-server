/**
 * Pure SQL-builder helpers for the coding-agents query layer.
 *
 * This file is split out from `queries.ts` so the helpers can be
 * unit-tested without importing the database / session / auth
 * surface that the runtime callers depend on. Anything in here
 * must remain dependency-free of:
 *
 *   - `next-auth` (pulls in openid-client during jest module init)
 *   - the ClickHouse client / db-config plumbing
 *   - any browser-only utilities
 *
 * If you're adding a function with side effects (e.g. it runs a
 * query) it belongs in `queries.ts`, not here.
 */

/**
 * escape encodes a string for safe interpolation into a single-
 * quoted ClickHouse literal. We escape backslashes first (so the
 * later apostrophe substitution doesn't double-escape its own
 * output) and then escape single quotes with a backslash, matching
 * the historical helper that lived inline in `queries.ts`.
 *
 * Callers should still prefer parameterized query helpers wherever
 * they exist — this escape is the floor, not the ceiling.
 */
import { GEN_AI_ATTR, VCS_ATTR } from "./table-details";

export function escape(value: string): string {
	return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

/**
 * SessionsHavingOptions is the narrow shape of the options object
 * that `buildSessionsHaving` cares about. We don't import the full
 * `ListSessionsOptions` to keep this file dependency-free; the
 * runtime caller passes the full struct and we only read the
 * filter-relevant subset.
 *
 * The string fields accept `null` as well as `undefined` because
 * the real `ListSessionsOptions` in `queries.ts` is sourced from
 * URL search params that explicitly pass `null` to mean "no
 * filter" (the API request layer treats `undefined` as
 * "untouched"). Narrowing to `string | undefined` here would
 * force every caller into a `?? undefined` dance and was the
 * source of the docker-build typecheck regression that prompted
 * this comment.
 */
export interface SessionsHavingOptions {
	vendor?: string | null;
	user?: string | null;
	classification?: string | null;
	includeSubagents?: boolean;
	// SHIELD: the Costs page opens the sessions behind one of its rows.
	// A repository is matched by its full remote URL; a project by the
	// name of the working folder or repository (the collector names a
	// project after its folder); a model by any turn that used it.
	repo?: string | null;
	project?: string | null;
	model?: string | null;
}

/** A path or remote's last segment, with any `.git` suffix removed. */
const lastSegmentOf = (expression: string) =>
	`arrayElement(splitByChar('/', replaceRegexpOne(replaceRegexpOne(${expression}, '\\\\.git$', ''), '/+$', '')), -1)`;

/**
 * A remote as every spelling of it reads: lower-cased, `.git` and trailing
 * slashes gone, the SSH colon made a slash so `git@github.com:org/repo`
 * ends the same way `https://github.com/org/repo.git` does.
 */
const normalizedRemote = (expression: string) =>
	`lower(replaceRegexpOne(replaceRegexpOne(replaceAll(${expression}, ':', '/'), '\\\\.git$', ''), '/+$', ''))`;

/** The `org/repo` tail of a remote, or nothing when it has no path. */
export function repoTail(repo: string): string {
	const cleaned = repo
		.trim()
		.toLowerCase()
		.replace(/:/g, "/")
		.replace(/\.git$/, "")
		.replace(/\/+$/, "");
	const segments = cleaned.split("/").filter(Boolean);
	return segments.length >= 2 ? segments.slice(-2).join("/") : "";
}

/**
 * A repository is stamped on the span or on the resource, and the
 * collector, the hooks and a person's link may each spell one remote
 * differently. They meet on the `org/repo` tail; a remote with no path
 * falls back to an exact match.
 */
function repoMatches(repo: string): string {
	const tail = repoTail(repo);
	const span = `SpanAttributes['${VCS_ATTR.repoUrl}']`;
	const resource = `ResourceAttributes['${VCS_ATTR.repoUrl}']`;
	if (!tail) {
		const value = escape(repo);
		return `(${span} = '${value}' OR ${resource} = '${value}')`;
	}
	const suffix = escape(`/${tail}`);
	return `(endsWith(${normalizedRemote(span)}, '${suffix}') OR endsWith(${normalizedRemote(resource)}, '${suffix}'))`;
}

/**
 * The collector names a project after its working folder, so a session
 * belongs to it when its folder or its repository ends in that name.
 */
function projectMatches(project: string): string {
	const value = escape(project);
	const cwd = `coalesce(nullIf(SpanAttributes['code.cwd'], ''), ResourceAttributes['code.cwd'])`;
	const repo = `coalesce(nullIf(SpanAttributes['${VCS_ATTR.repoUrl}'], ''), ResourceAttributes['${VCS_ATTR.repoUrl}'])`;
	return `(${lastSegmentOf(cwd)} = '${value}' OR ${lastSegmentOf(repo)} = '${value}')`;
}

/**
 * buildSessionsHaving composes the HAVING clause for `listSessions`'s
 * post-aggregation filter set.
 *
 * Filters are applied AFTER aggregation so the coalesced
 * vendor/user values are filtered correctly (the same coalesce
 * chain that produces the row is what we filter on). This avoids
 * a regression where filtering on user='alice' rejected rows
 * where alice's identity only lived on `user.email` or fell
 * through to the `service.name` fallback.
 */
export function buildSessionsHaving(opts: SessionsHavingOptions): string {
	const havingClauses: string[] = [];
	if (opts.vendor) {
		havingClauses.push(`vendor = '${escape(opts.vendor)}'`);
	}
	if (opts.user) {
		havingClauses.push(`user = '${escape(opts.user)}'`);
	}
	if (opts.classification) {
		havingClauses.push(`classification = '${escape(opts.classification)}'`);
	}
	// SHIELD: filters on what any span in the session carried, so a session
	// that switched folder or model mid-way still counts for both.
	if (opts.repo) {
		havingClauses.push(`countIf(${repoMatches(opts.repo)}) > 0`);
	}
	if (opts.project) {
		havingClauses.push(`countIf(${projectMatches(opts.project)}) > 0`);
	}
	if (opts.model) {
		havingClauses.push(`countIf(SpanAttributes['${GEN_AI_ATTR.requestModel}'] = '${escape(opts.model)}') > 0`);
	}
	// Hide subagent-only rows by default. Linked subagents fold under
	// the parent chat via CHAT_ID_EXPR; the parent row stays visible
	// (is_subagent ignores Cursor's self-parent_id echo). Orphan
	// subagent-only groups are what we hide. Callers debugging
	// linkage gaps can opt back in with includeSubagents.
	if (!opts.includeSubagents) {
		havingClauses.push(`is_subagent = 0`);
	}
	return havingClauses.length
		? `HAVING ${havingClauses.join(" AND ")}`
		: "";
}
