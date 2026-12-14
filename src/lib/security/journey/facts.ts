// SHIELD: security journey — the readers' answers as journey facts. Pure, so
// what counts as "behind Edge", "protected" or "verified but not promoted" is
// tested without a database.

import type { ApplicationSecurityApp } from "@/lib/application-security/shared";
import type { Exposure, ExposureAsset } from "@/lib/security/patch-feed/exposure";
import type { JourneyApp, JourneyFacts } from "./engine";

/** The protection overview's rows as journey apps. A part the reader could not answer is null. */
export function appFacts(apps: Pick<ApplicationSecurityApp, "app" | "runtime" | "waf">[], unavailable: { runtime: boolean; waf: boolean }): JourneyApp[] {
	return apps.map((a) => {
		const sdk = unavailable.runtime || !a.runtime ? null : a.runtime.status;
		let edge: JourneyApp["edge"] = null;
		if (!unavailable.waf && a.waf) edge = a.waf.status === "none" ? "none" : a.waf.status === "not_reporting" ? "not_reporting" : "behind";
		const monitorRoutes = edge === "behind" && a.waf ? a.waf.routes.filter((r) => r.reporting && r.mode === "monitor").map((r) => r.route) : [];
		return { name: a.app, sdk, edge, monitorRoutes };
	});
}

/** Whether anything blocks an exploit of this advisory on this asset. */
export function assetBlocked(asset: Pick<ExposureAsset, "edge" | "sdk" | "guard" | "generic">): boolean {
	const modes = [asset.edge?.mode, asset.sdk?.mode, asset.guard?.mode, asset.generic?.sdk?.mode, asset.generic?.edge?.mode, asset.generic?.limits?.mode];
	return modes.includes("block");
}

/** Open CVEs on the KEV list, each with the affected apps or hosts nothing blocks it on. */
export function kevFacts(exposures: Pick<Exposure, "advisory" | "aliases" | "kev" | "resolved" | "assets">[]): NonNullable<JourneyFacts["kev"]> {
	return exposures
		.filter((e) => e.kev && !e.resolved)
		.map((e) => {
			const affected = e.assets.filter((a) => a.status === "affected");
			const unprotected = Array.from(new Set(affected.filter((a) => !assetBlocked(a)).map((a) => a.name)));
			const cve = [e.advisory, ...e.aliases].find((id) => /^CVE-/i.test(id)) ?? e.advisory;
			return { advisory: cve, unprotected };
		})
		.filter((k, i, all) => all.findIndex((o) => o.advisory === k.advisory) === i);
}

type Key = { advisory: string; asset: string; layer: string };
const keyOf = (k: Key) => `${k.advisory}|${k.asset}|${k.layer}`;

/** Protections a verification proved (within its freshness) that still only monitor. */
export function verifiedMonitoring(active: (Key & { mode: string })[], verified: (Key & { status: string })[]): Key[] {
	const proved = new Set(verified.filter((v) => v.status === "verified").map(keyOf));
	return active.filter((p) => p.mode === "monitor" && proved.has(keyOf(p))).map(({ advisory, asset, layer }) => ({ advisory, asset, layer }));
}
