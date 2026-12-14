import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { normalizeClickHouseEndpoint } from "@/lib/platform/clickhouse/endpoint";
import { byoClickHouseRefused, byoConfigs, managedClickHouseOnly, type ClickHouseTarget } from "@/lib/tenancy/byo-clickhouse";

// SHIELD: four-pillar billing (OWNER 2026-11-18) — the server side of
// lib/tenancy/byo-clickhouse.ts: the refusal the database-config routes send,
// and the grandfathered environments the connectors page tells admins about.

export const BYO_CLICKHOUSE_REFUSED_CODE = "byo_clickhouse_not_in_cloud";

/** The config being edited, by id: only its server, never its credentials. */
async function existingTarget(id: string | null | undefined): Promise<ClickHouseTarget | null> {
	if (!id || typeof id !== "string") return null;
	return prisma.databaseConfig.findUnique({ where: { id }, select: { host: true, port: true } }).catch(() => null);
}

/** Whether a save of `input` (as the routes receive it) is refused. A malformed endpoint is left to the save's own 400. */
export async function byoClickHouseRefusedFor(input: { host: unknown; port: unknown; secure?: unknown; id?: unknown }): Promise<boolean> {
	if (!managedClickHouseOnly()) return false;
	let target: ClickHouseTarget;
	try {
		target = normalizeClickHouseEndpoint(input);
	} catch {
		return false;
	}
	return byoClickHouseRefused(target, await existingTarget(typeof input.id === "string" ? input.id : null));
}

/** The 403 a refused save gets, or null when it may go ahead. */
export async function refuseByoClickHouse(input: { host: unknown; port: unknown; secure?: unknown; id?: unknown }): Promise<Response | null> {
	if (!(await byoClickHouseRefusedFor(input))) return null;
	return Response.json({ err: getMessage().BYO_CLICKHOUSE_SAAS_REFUSED, code: BYO_CLICKHOUSE_REFUSED_CODE }, { status: 403 });
}

/** The project's environments still on a customer's own ClickHouse (names only); empty outside the cloud. */
export async function byoEnvironmentsOf(projectId: string): Promise<{ id: string; name: string; environment: string }[]> {
	if (!managedClickHouseOnly()) return [];
	const configs = await prisma.databaseConfig.findMany({
		where: { projectId },
		select: { id: true, name: true, environment: true, host: true, port: true },
		take: 1_000,
	});
	return byoConfigs(configs).map((c) => ({ id: c.id, name: c.name, environment: c.environment || "production" }));
}
