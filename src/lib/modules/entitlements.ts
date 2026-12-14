import { usesBase316 } from "@/lib/base316/config";
import { licenseRequired } from "@/lib/licensing/required";
import { MODULE_IDS, impliedBy, isModuleId, type ModuleId } from "@/lib/modules/catalog";
import { grandfatheredEnd } from "@/lib/modules/grandfather";

// SHIELD: product modules — which modules an organisation holds. Server only.
//
// `entitlementsFor(organisationId)` is the one answer everything asks: the
// route gate (enforcement.ts), background jobs, Home, the sidebar snapshot
// and the billing and licence pages.
//
//   Community build, or any deployment that is neither the hosted SaaS nor
//   self-hosted under licence: every module, nothing read.
//
//   Hosted SaaS (Base316): the subscription's modules (the plan key and each
//   live add-on, lib/base316/plans.ts), plus the organisation's grants
//   (organisation_module_grants: grandfathered at launch, or set by a
//   platform administrator), each within its dates. Grandfathered grants end
//   for an organisation on the free plan at its next renewal (grandfather.ts).
//   Every organisation can also read the discovery tier of the modules in
//   DISCOVERY_MODULES it does not hold (routes.ts). The demo organisation
//   holds every module.
//
//   Self-hosted: what the deployment's licences grant together
//   (lib/licensing/modules.ts), the same for every organisation on it.
//
//   Either way, a module brings the modules it implies (catalog.ts
//   MODULE_IMPLIES: Developer brings Observability), read here rather than
//   stored, so grants made before the split keep every page they opened.
//
// When none of that can be read the answer is `known: false`, and each check
// applies its route's whenUnknown (catalog.ts). Cached for thirty seconds per
// organisation per pod: the plan record has its own cache, cleared by the
// Base316 webhooks; grants are cleared here when an administrator changes them.

export type ModuleSource = "edition" | "demo" | "subscription" | "grandfathered" | "manual" | "licence";

export type ModuleGrantView = {
	module: ModuleId;
	source: ModuleSource;
	seats: number | null;
	startsAt: string | null;
	endsAt: string | null;
};

export type Entitlements = {
	organisationId: string;
	/** False where modules are not sold at all: every module, always. */
	enforced: boolean;
	/** False when the records could not be read; `modules` is then empty. */
	known: boolean;
	modules: ModuleId[];
	/** Every grant that counts now, one per module and source. */
	grants: ModuleGrantView[];
	/**
	 * Modules not held that the organisation may read at the discovery tier
	 * (plans.ts DISCOVERY_MODULES; routes.ts says which routes). Hosted only.
	 */
	discover: ModuleId[];
	/** hosted (Base316) or self-hosted (licence); null when not enforced. */
	channel: "hosted" | "self-hosted" | null;
};

/** Whether this deployment sells modules: the hosted SaaS, or self-hosted under licence. */
export function moduleChannel(): Entitlements["channel"] {
	if (licenseRequired()) return "self-hosted";
	return usesBase316() ? "hosted" : null;
}

export const modulesEnforced = () => moduleChannel() !== null;

const everything = (organisationId: string, source: ModuleSource, channel: Entitlements["channel"], enforced: boolean): Entitlements => ({
	organisationId,
	enforced,
	known: true,
	modules: [...MODULE_IDS],
	grants: MODULE_IDS.map((module) => ({ module, source, seats: null, startsAt: null, endsAt: null })),
	discover: [],
	channel,
});

const unknown = (organisationId: string, channel: Entitlements["channel"]): Entitlements => ({
	organisationId,
	enforced: true,
	known: false,
	modules: [],
	grants: [],
	discover: [],
	channel,
});

// ------------------------------------------------------------------ cache

const CACHE_MS = 30_000;
const cache = new Map<string, { at: number; value: Promise<Entitlements> }>();

/** Forgets cached entitlements: one organisation's, or everyone's. */
export function invalidateEntitlements(organisationId?: string) {
	if (organisationId) cache.delete(organisationId);
	else cache.clear();
}

// ---------------------------------------------------------------- reading

type GrantRow = { module: string; source: string; seats: number | null; startsAt: Date | null; endsAt: Date | null };

/** Grants that count at `now`: started (or no start), not ended. */
export function activeGrants(rows: GrantRow[], now: Date): ModuleGrantView[] {
	return rows
		.filter((row) => isModuleId(row.module) && (row.source === "grandfathered" || row.source === "manual"))
		.filter((row) => (!row.startsAt || row.startsAt <= now) && (!row.endsAt || row.endsAt > now))
		.map((row) => ({
			module: row.module as ModuleId,
			source: row.source as ModuleSource,
			seats: row.seats,
			startsAt: row.startsAt?.toISOString() ?? null,
			endsAt: row.endsAt?.toISOString() ?? null,
		}));
}

/**
 * The grants with the modules they imply (catalog.ts MODULE_IMPLIES). An
 * implied grant has its grant's source and dates and no seats of its own
 * (seats count what was bought, once). One already held from the same
 * source is not repeated.
 */
export function withImpliedGrants(grants: ModuleGrantView[]): ModuleGrantView[] {
	const result = [...grants];
	const has = (module: ModuleId, source: ModuleSource) => result.some((g) => g.module === module && g.source === source);
	for (const grant of grants) {
		for (const implied of impliedBy(grant.module)) {
			if (!has(implied, grant.source)) result.push({ ...grant, module: implied, seats: null });
		}
	}
	return result;
}

async function hostedEntitlements(organisationId: string, now: Date): Promise<Entitlements> {
	const { isDemoOrganisationId } = await import("@/lib/demo/config");
	if (isDemoOrganisationId(organisationId)) return everything(organisationId, "demo", "hosted", true);

	const { default: prisma } = await import("@/lib/prisma");
	const rows = (await prisma.organisationModuleGrant.findMany({
		where: { organisationId },
		select: { module: true, source: true, seats: true, startsAt: true, endsAt: true },
	})) as GrantRow[];
	let grants = activeGrants(rows, now);

	const { resolvePlanRecord, snapshotOf } = await import("@/lib/base316/plan-record");
	const record = await resolvePlanRecord(organisationId);
	if (record) {
		const snapshot = snapshotOf(record);
		// Grandfathered grants end at the next renewal for an organisation on
		// the free plan, and never for one that pays (grandfather.ts).
		const end = grandfatheredEnd({
			effectivePlan: snapshot.effectivePlan,
			currentPeriodEnd: record.currentPeriodEnd ?? null,
			createdAt: record.createdAt ?? null,
		});
		if (end) {
			grants = grants
				.filter((grant) => grant.source !== "grandfathered" || now < end)
				.map((grant) =>
					grant.source === "grandfathered" && (!grant.endsAt || Date.parse(grant.endsAt) > end.getTime())
						? { ...grant, endsAt: end.toISOString() }
						: grant
				);
		}
		for (const id of snapshot.modules) {
			grants.push({
				module: id,
				source: "subscription",
				seats: snapshot.moduleSeats[id] ?? null,
				startsAt: null,
				endsAt: snapshot.currentPeriodEnd?.toISOString() ?? null,
			});
		}
	} else if (!grants.length) {
		// Neither the plan nor any grant could be read: unknown.
		return unknown(organisationId, "hosted");
	}
	// SHIELD: product modules — Developer brings Observability (catalog.ts MODULE_IMPLIES).
	grants = withImpliedGrants(grants);
	const held = new Set(grants.map((g) => g.module));
	const { DISCOVERY_MODULES } = await import("@/lib/base316/plans");
	return {
		organisationId,
		enforced: true,
		known: true,
		modules: MODULE_IDS.filter((m) => held.has(m)),
		grants,
		discover: DISCOVERY_MODULES.filter((m) => !held.has(m)),
		channel: "hosted",
	};
}

async function licensedEntitlements(organisationId: string): Promise<Entitlements> {
	const { getLicenseStatus } = await import("@/lib/licensing/status");
	const status = await getLicenseStatus();
	const licensed = status.modules;
	if (!licensed) return everything(organisationId, "licence", "self-hosted", true);
	return {
		organisationId,
		enforced: true,
		known: true,
		modules: [...licensed.granted],
		grants: licensed.entries.map((entry) => ({
			module: entry.id,
			source: "licence",
			seats: entry.seats,
			startsAt: null,
			endsAt: entry.expiresAt,
		})),
		// A licence decides a self-hosted deployment's modules on its own.
		discover: [],
		channel: "self-hosted",
	};
}

async function evaluate(organisationId: string): Promise<Entitlements> {
	const channel = moduleChannel();
	if (!channel) return everything(organisationId, "edition", null, false);
	try {
		return channel === "self-hosted" ? await licensedEntitlements(organisationId) : await hostedEntitlements(organisationId, new Date());
	} catch (error) {
		console.error(
			`Modules for organization ${organisationId} could not be read: ${error instanceof Error ? error.message : String(error)}`
		);
		return unknown(organisationId, channel);
	}
}

/** The modules an organisation holds now. Never throws. */
export async function entitlementsFor(organisationId: string): Promise<Entitlements> {
	if (!moduleChannel()) return everything(organisationId, "edition", null, false);
	const hit = cache.get(organisationId);
	if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
	const value = evaluate(organisationId);
	cache.set(organisationId, { at: Date.now(), value });
	// An unknown answer is not kept: the next request asks again.
	value.then((result) => {
		if (!result.known && cache.get(organisationId)?.value === value) cache.delete(organisationId);
	});
	return value;
}

/**
 * Whether an organisation holds a module. When its modules cannot be read,
 * `whenUnknown` decides: allow for access to a module's screens, deny for a
 * route that reveals raw sensitive values (routes.ts).
 */
export async function holdsModule(
	organisationId: string,
	module: ModuleId,
	whenUnknown: "allow" | "deny" = "allow",
	options: { discover?: boolean } = {}
): Promise<boolean> {
	const entitlements = await entitlementsFor(organisationId);
	if (!entitlements.enforced) return true;
	if (!entitlements.known) return whenUnknown === "allow";
	if (entitlements.modules.includes(module)) return true;
	// SHIELD: product modules — the read-only discovery tier, where the caller asks for it.
	return Boolean(options.discover) && entitlements.discover.includes(module);
}

/** Test hook. */
export function resetEntitlementsCache() {
	cache.clear();
}
