import { DEFAULT_GRACE_DAYS, verifyLicense } from "@/lib/licensing/verify";
import type {
	LicenseAddOnStatus,
	LicenseInvalidReason,
	LicensePayload,
	LicenseSource,
	LicensedModules,
	LicenseSummary,
} from "@/lib/licensing/types";
import { MODULE_IDS, impliedBy, type ModuleId } from "@/lib/modules/catalog";

// SHIELD: product modules — what a deployment's licences grant, together.
//
// A deployment has one base licence (seats, expiry, read-only; status.ts picks
// it as before) and any number of add-on licences (v2, kind "addon"), each of
// which only adds modules. Precedence and merging:
//
//   - The base licence decides everything it decided before. A base licence
//     without `modules` grants every module, so every licence issued before
//     modules existed keeps working unchanged. No base licence in force (none
//     yet, first-install grace, or one that does not verify) also grants every
//     module: what an unlicensed deployment may do is read-only's business,
//     not a module's.
//   - An add-on counts while it verifies, belongs to the base licence's
//     customer (when both name a customer id), and is not past its expiry plus
//     its grace. An expired add-on drops its modules; it never makes the
//     deployment read-only.
//   - A module entry with its own `expiresAt` lapses at that date plus its
//     licence's grace, even while the licence itself runs on.
//   - The same module from several licences is granted once: its seats are the
//     largest any licence gives (a renewal overlapping the licence it replaces
//     must not double them), and its end is the latest.
//   - A module brings the modules it implies (catalog.ts MODULE_IMPLIES): a
//     licence naming Developer, issued before Developer was split, also grants
//     Observability, from the same licences and until the same end, with no
//     seats of its own.
//
// Pure: no file, table or clock but the arguments.

const DAY_MS = 24 * 60 * 60 * 1000;

export type LicenseToken = { source: LicenseSource; token: string; uploadedAt?: Date };

/** Several licences in one value (an environment variable, a file): separated by whitespace or commas. */
export const splitLicenses = (text: string | null | undefined): string[] =>
	(text || "").split(/[\s,]+/).map((part) => part.trim()).filter(Boolean);

/**
 * Whether a licence string claims to be an add-on, read without trusting it:
 * only to sort strings before they are verified.
 */
export function claimsAddOn(token: string): boolean {
	try {
		const segment = token.trim().split(".")[1] || "";
		const payload = JSON.parse(Buffer.from(segment, "base64url").toString("utf8")) as { v?: unknown; kind?: unknown };
		return payload?.v === 2 || payload?.kind === "addon";
	} catch {
		return false;
	}
}

const summary = (payload: LicensePayload): LicenseSummary => {
	const { v: _v, ...rest } = payload;
	return { ...rest, graceDays: payload.graceDays ?? DEFAULT_GRACE_DAYS };
};

const graceMs = (payload: LicensePayload) => (payload.graceDays ?? DEFAULT_GRACE_DAYS) * DAY_MS;

type AddOnOptions = { now: number; deploymentId?: string; base: LicensePayload | null; keys?: Readonly<Record<string, string>>; revoked?: ReadonlySet<string> };

/** Verifies add-on licences and says which count. Duplicates (by licence id) are shown once. */
export function evaluateAddOns(tokens: LicenseToken[], options: AddOnOptions): { statuses: LicenseAddOnStatus[]; counting: LicensePayload[] } {
	const statuses: LicenseAddOnStatus[] = [];
	const counting: LicensePayload[] = [];
	const seen = new Set<string>();
	for (const item of tokens) {
		const verification = verifyLicense(item.token, {
			now: options.now,
			deploymentId: options.deploymentId,
			...(options.keys ? { keys: options.keys } : {}),
			...(options.revoked ? { revoked: options.revoked } : {}),
		});
		const uploadedAt = item.uploadedAt ? { uploadedAt: item.uploadedAt.toISOString() } : {};
		if (!verification.ok) {
			const known = verification.payload;
			if (known && seen.has(known.licenseId)) continue;
			if (known) seen.add(known.licenseId);
			statuses.push({
				licenseId: known?.licenseId ?? null,
				source: item.source,
				state: "invalid",
				reason: verification.reason,
				daysLeft: null,
				license: known ? summary(known) : null,
				...uploadedAt,
			});
			continue;
		}
		const payload = verification.payload;
		if (seen.has(payload.licenseId)) continue;
		seen.add(payload.licenseId);
		let reason: LicenseInvalidReason | undefined;
		if (payload.kind !== "addon") reason = "wrong_kind";
		else if (options.base?.customer.id && payload.customer.id && options.base.customer.id !== payload.customer.id) reason = "customer_mismatch";
		if (reason) {
			statuses.push({ licenseId: payload.licenseId, source: item.source, state: "invalid", reason, daysLeft: null, license: summary(payload), ...uploadedAt });
			continue;
		}
		const expiresAt = Date.parse(payload.expiresAt);
		const graceEnds = expiresAt + graceMs(payload);
		const daysLeft = (to: number) => Math.max(0, Math.ceil((to - options.now) / DAY_MS));
		let state: LicenseAddOnStatus["state"];
		let left: number | null;
		if (options.now < expiresAt) {
			state = expiresAt - options.now < 30 * DAY_MS ? "expiring" : "valid";
			left = daysLeft(expiresAt);
		} else if (options.now < graceEnds) {
			state = "grace";
			left = daysLeft(graceEnds);
		} else {
			state = "expired";
			left = 0;
		}
		statuses.push({ licenseId: payload.licenseId, source: item.source, state, daysLeft: left, license: summary(payload), ...uploadedAt });
		if (state !== "expired") counting.push(payload);
	}
	return { statuses, counting };
}

/** Every module, from no licence or from one that names none. */
export function allModulesByDefault(licenseIds: string[] = [], seats: number | null = null, expiresAt: string | null = null): LicensedModules {
	return {
		granted: [...MODULE_IDS],
		entries: MODULE_IDS.map((id) => ({ id, licenseIds: [...licenseIds], seats, expiresAt })),
		allByDefault: true,
	};
}

/**
 * The modules a verified base licence (or none) and the counting add-ons
 * grant at `now`.
 */
export function licensedModules(base: LicensePayload | null, addOns: LicensePayload[], now: number): LicensedModules {
	type Entry = { licenseIds: string[]; seats: number | null; expiresAt: string | null };
	const merged = new Map<ModuleId, Entry>();
	let allByDefault = false;

	const add = (id: ModuleId, licenseId: string, seats: number | null, expiresAt: string | null) => {
		const current = merged.get(id) || { licenseIds: [], seats: null, expiresAt: null };
		if (!current.licenseIds.includes(licenseId)) current.licenseIds.push(licenseId);
		if (seats !== null) current.seats = current.seats === null ? seats : Math.max(current.seats, seats);
		if (expiresAt !== null && (current.expiresAt === null || Date.parse(expiresAt) > Date.parse(current.expiresAt))) current.expiresAt = expiresAt;
		merged.set(id, current);
	};

	const fromLicense = (payload: LicensePayload) => {
		for (const entry of payload.modules || []) {
			const end = entry.expiresAt ? Date.parse(entry.expiresAt) : null;
			if (end !== null && now >= end + graceMs(payload)) continue;
			add(entry.id, payload.licenseId, entry.seats ?? null, entry.expiresAt ?? payload.expiresAt);
		}
	};

	if (!base || !base.modules) {
		allByDefault = true;
		for (const id of MODULE_IDS) {
			if (base) add(id, base.licenseId, base.seats, base.expiresAt);
			else merged.set(id, merged.get(id) || { licenseIds: [], seats: null, expiresAt: null });
		}
	} else {
		fromLicense(base);
	}
	for (const addOn of addOns) fromLicense(addOn);

	// SHIELD: product modules — Developer brings Observability (catalog.ts MODULE_IMPLIES).
	for (const [id, entry] of Array.from(merged.entries())) {
		for (const implied of impliedBy(id)) {
			if (entry.licenseIds.length) entry.licenseIds.forEach((licenseId) => add(implied, licenseId, null, entry.expiresAt));
			else if (!merged.has(implied)) merged.set(implied, { licenseIds: [], seats: null, expiresAt: entry.expiresAt });
		}
	}

	const granted = MODULE_IDS.filter((id) => merged.has(id));
	return {
		granted,
		entries: granted.map((id) => ({ id, ...(merged.get(id) as Entry) })),
		allByDefault,
	};
}
