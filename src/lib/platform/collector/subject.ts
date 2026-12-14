// Narrowing a Visibility read to one person, one computer, or both.
//
// Every collector row carries the user and host that reported it, so the same
// two filters apply to every table. They narrow a tenant's data; they never
// replace the tenant predicate, which `readCollector` still insists on.
//
// These are names people chose, so they are escaped rather than validated
// against a shape: a user called o'brien is ordinary.

export type Subject = { userName?: string; hostName?: string };

/** A ClickHouse string literal for a value a person chose. */
export function quote(value: string): string {
	// Control characters cannot appear in a name and have no business in a
	// query, so they are dropped rather than escaped.
	const cleaned = String(value ?? "")
		// eslint-disable-next-line no-control-regex
		.replace(/[\x00-\x1f\x7f]/g, "")
		.slice(0, 512);
	return `'${cleaned.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}

/** The person and computer a request asks for, if any. */
export function subjectOf(body: unknown): Subject {
	const raw = (body || {}) as { userName?: unknown; hostName?: unknown };
	const pick = (value: unknown) =>
		typeof value === "string" && value.trim() ? value.trim() : undefined;
	return { userName: pick(raw.userName), hostName: pick(raw.hostName) };
}

/** `AND …` clauses for a subject; empty when it names nobody. */
export function subjectWhere(subject: Subject = {}): string {
	const parts: string[] = [];
	if (subject.userName) parts.push(`AND user_name = ${quote(subject.userName)}`);
	if (subject.hostName) parts.push(`AND host_name = ${quote(subject.hostName)}`);
	return parts.join(" ");
}
