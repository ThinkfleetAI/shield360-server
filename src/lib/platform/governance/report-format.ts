// SHIELD: how governance screens and reports word ids, people, environments,
// times and audit actions. Pure and client-safe, so a screen, a PDF and a
// test say the same thing. Raw ids stay in the JSON files (manifest, CSV);
// prose names the thing.

import getMessage from "@/constants/messages";

const two = (n: number) => String(n).padStart(2, "0");

/** A timestamp as a report shows it, in UTC: "Oct 12, 2026, 21:40 UTC". Anything unparseable comes back as it was. */
export function reportTimestamp(value: string | Date | null | undefined): string {
	if (!value) return "";
	const date = value instanceof Date ? value : new Date(value);
	if (Number.isNaN(date.getTime())) return String(value);
	const day = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" }).format(date);
	return getMessage().REPORT_TIMESTAMP_UTC(day, `${two(date.getUTCHours())}:${two(date.getUTCMinutes())}`);
}

/** A UTC day (yyyy-mm-dd, or the day of a timestamp) as "Oct 9, 2026". Anything else comes back as it was. */
export function reportDay(value: string | Date | null | undefined): string {
	if (!value) return "";
	const iso = value instanceof Date ? (Number.isNaN(value.getTime()) ? "" : value.toISOString()) : String(value);
	const day = iso.slice(0, 10);
	if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return String(value);
	return new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${day}T00:00:00.000Z`));
}

/** A person by name; "a member of the organisation" when the name is not known or not shown (an Auditor). */
export function personName(userId: string | null | undefined, names: Record<string, string> | undefined): string {
	if (!userId) return "";
	return names?.[userId] || getMessage().FINDING_PERSON_UNRESOLVED;
}

/** An environment in prose: "Project / environment", never its id. */
export function environmentName(projectName: string | null | undefined, environment: string | null | undefined): string {
	return [projectName, environment].filter((part) => !!part && String(part).trim()).join(" / ");
}

const sentence = (text: string) => (text ? text.charAt(0).toUpperCase() + text.slice(1) : text);

/** An audit action in a reviewer's words: a label when there is one, else the recorded name made readable. */
export function auditActionLabel(action: string): string {
	const m = getMessage();
	if (m.AUDIT_ACTION_LABELS[action]) return m.AUDIT_ACTION_LABELS[action];
	const parts = String(action || "").split(".").filter(Boolean);
	if (!parts.length) return "";
	const words = (part: string) => part.replace(/[_-]+/g, " ").trim();
	const last = parts[parts.length - 1];
	const verb = m.AUDIT_ACTION_VERBS[last];
	if (verb && parts.length > 1) return m.AUDIT_ACTION_FALLBACK(sentence(parts.slice(0, -1).map(words).join(" › ")), verb);
	return sentence(parts.map(words).join(" › "));
}

/** The tail of an id, for a list that shows a short form with the full id on hover. */
export const shortId = (id: string, length = 6) => (id.length > length ? id.slice(-length) : id);
