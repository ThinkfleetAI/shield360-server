import { createHash } from "crypto";
import getMessage from "@/constants/messages";
import type { EdgeHeartbeat } from "@/lib/platform/edge/store";
import { consoleLog } from "@/utils/log";
import { reasonOf, signInGaps } from "./sign-in-coverage";

// SHIELD: identity-aware access — an alert when an Edge instance that cannot
// enforce sign-in (Edge before 1.1, the community build, no licence) serves a
// route a sign-in rule covers: its heartbeat says so. Once a day per instance
// and set of routes (the alert kind's window). Never throws: a heartbeat is
// never refused for it.

export async function alertOnSignInGap(device: { id: string; databaseConfigId: string }, beat: EdgeHeartbeat, now = new Date()): Promise<boolean> {
	try {
		const instance = { id: device.id, name: "", version: beat.version, status: "active", edition: beat.edition ?? "", capabilities: beat.capabilities ?? [], routes: beat.routes };
		const reason = reasonOf(instance);
		if (!reason) return false;
		const [{ getRuleSet }, { environmentOf }, { emitAlertEvent }, prisma] = await Promise.all([
			import("./store"),
			import("@/lib/platform/response-rules/store"),
			import("@/lib/alerts/emit"),
			import("@/lib/prisma").then((x) => x.default),
		]);
		const stored = await getRuleSet(device.databaseConfigId);
		const row = await prisma.edgeInstance.findFirst({ where: { deviceId: device.id, databaseConfigId: device.databaseConfigId }, select: { name: true } });
		instance.name = row?.name ?? device.id;
		const gaps = signInGaps(stored.set, stored.appRoutes, [instance]);
		if (!gaps.length) return false;
		const env = await environmentOf(device.databaseConfigId);
		if (!env) return false;
		const m = getMessage();
		const routes = Array.from(new Set(gaps.flatMap((g) => g.instances[0].routes))).sort();
		const key = createHash("sha256").update(`${device.id}\u0000${routes.join(",")}`).digest("hex").slice(0, 24);
		await emitAlertEvent({
			organisationId: env.organisationId,
			projectId: env.projectId,
			databaseConfigId: device.databaseConfigId,
			kind: "edge.sign_in_not_enforced",
			severity: "critical",
			title: m.EDGE_SIGN_IN_GAP_ALERT_TITLE(instance.name),
			body: m.EDGE_SIGN_IN_GAP_ALERT_BODY(gaps.map((g) => g.ruleName).join(", "), routes.join(", ") || "every route", m.SR_SIGN_IN_GAPS_REASONS[reason]),
			link: "/security/rules",
			dedupeKey: `edge-sign-in-gap:${key}`,
			occurredAt: now,
			attributes: { instance: instance.name, version: beat.version, reason, rules: gaps.length },
		});
		return true;
	} catch (err) {
		consoleLog(`Edge sign-in gap check failed (${err instanceof Error ? err.name : "error"})`);
		return false;
	}
}
