import { createHash } from "crypto";
import type { UploadSettings } from "./shared";

// SHIELD: uploads — what an audit record keeps of an upload protection change,
// in the shape the audit sanitiser stores (no lists, at most 20 keys, short
// strings): the scope, a digest of the settings before and after, counts, the
// deep scan's state, and whether the reputation key changed. Never the key.

const digest = (v: unknown) => createHash("sha256").update(JSON.stringify(v ?? null)).digest("hex");

function summary(s: UploadSettings): string {
	const d = s.deepScan ?? {};
	return [
		`deep ${d.mode ?? "inherit"}`,
		d.scan ? `scan ${d.scan}` : "",
		d.failMode ? `fail ${d.failMode}` : "",
		d.clamav === null ? "clamav off" : d.clamav ? "clamav set" : "",
		d.reputation !== undefined ? `reputation ${d.reputation ? "on" : "off"}` : "",
		`${s.routes?.length ?? 0} routes`,
		`${s.rules?.length ?? 0} signatures`,
		`${s.trusted?.length ?? 0} safe files`,
	]
		.filter(Boolean)
		.join(", ")
		.slice(0, 256);
}

export function uploadSettingsAudit(app: string, before: UploadSettings, after: UploadSettings, key: "replaced" | "removed" | "unchanged", provider: string | null): Record<string, unknown> {
	return {
		scope: app || "environment",
		before: summary(before),
		after: summary(after),
		digestBefore: digest(before),
		digestAfter: digest(after),
		reputationProvider: provider ?? "none",
		reputationKey: key,
		clamavAddressChanged: (before.deepScan?.clamav ?? null) !== (after.deepScan?.clamav ?? null),
		signaturesChanged: digest(before.rules) !== digest(after.rules),
	};
}
