import { isCloudEdition } from "@/lib/edition";

// SHIELD: four-pillar billing — the neutral extension point runtime routes
// call when an app is protected: a RASP SDK fetched its config
// (/api/rasp/config), or an Edge instance reported a route for it (heartbeat).
// The hosted SaaS counts each app once per organization and calendar month
// (lib/base316/protected-apps.ts) for the Security add-on's included apps.
// Everywhere else this does nothing and loads no billing code. It never
// throws and never changes what the runtime route answers: protection is
// never switched off over a count.

/**
 * SHIELD: security-first pricing — "defend": an app running the Defend SDK
 * (shield.defend, defend_apps). Every source writes the same per-month ledger
 * (protected_app_months, unique per organization, month and app key: the name
 * trimmed and lower-cased), so an app protected by Edge, RASP and Defend at
 * once, in several environments, is one protected app.
 */
export type ProtectedAppSource = "rasp" | "edge" | "defend";

export function noteProtectedApps(databaseConfigId: string, apps: readonly string[], source: ProtectedAppSource): void {
	if (!isCloudEdition() || !apps.length) return;
	void import("@/lib/base316/protected-apps")
		.then(({ recordProtectedApps }) => recordProtectedApps(databaseConfigId, apps, source))
		.catch(() => undefined);
}

/** Edge routes that stand for an app Edge protects: not a route that only proxies an AI vendor. Pure. */
export function protectedEdgeRoutes(routes: readonly { name: string; ai?: boolean; aiApp?: unknown }[]): string[] {
	return routes.filter((r) => r && typeof r.name === "string" && (r.ai !== true || Boolean(r.aiApp))).map((r) => r.name);
}
