import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { parseFirewallInput } from "@/lib/platform/external-firewalls/model";
import { callerOrganisation, fail, FIREWALL_MANAGE, FIREWALL_READ, idParam, inputError, json, readJson } from "@/lib/platform/external-firewalls/routes";
import { syncFirewall } from "@/lib/platform/external-firewalls/service";
import { deleteFirewall, firewallViews, foreignEnvironments, getFirewall, providerOf, updateFirewall } from "@/lib/platform/external-firewalls/store";

export const dynamic = "force-dynamic";

// SHIELD: GET/PATCH/DELETE /api/external-firewalls/<id>. Removing a firewall
// first takes Shield360's own entries off it; when that fails the firewall is
// kept and the reason returned, unless ?keepRules=1 says to leave them.

async function load(request: Request, context: unknown) {
	const m = getMessage();
	const caller = await callerOrganisation(request);
	if (caller instanceof Response) return caller;
	const id = await idParam(context as { params?: unknown });
	if (!id) return fail(m.EXTFW_INVALID_ID, 400);
	const row = await getFirewall(caller.organisationId, id);
	if (!row) return fail(m.EXTFW_NOT_FOUND, 404);
	return { caller, row };
}

async function GETHandler(request: Request, context: unknown) {
	const loaded = await load(request, context);
	if (loaded instanceof Response) return loaded;
	const [view] = await firewallViews(loaded.caller.organisationId, [loaded.row]);
	const entries = await prisma.externalFirewallEntry.findMany({
		where: { firewallId: loaded.row.id, status: { not: "removed" } },
		select: { id: true, key: true, actorKind: true, actorValue: true, action: true, paths: true, expiresAt: true, status: true, lastError: true, lastErrorDetail: true, nextAttemptAt: true, updatedAt: true },
		orderBy: { updatedAt: "desc" },
		take: 500,
	});
	return json({ firewall: view, entries });
}

async function PATCHHandler(request: Request, context: unknown) {
	const m = getMessage();
	const loaded = await load(request, context);
	if (loaded instanceof Response) return loaded;
	const parsed = await readJson(request);
	if (!parsed.ok) return parsed.response;
	const input = parseFirewallInput(parsed.body, { provider: providerOf(loaded.row), hasSecret: !!loaded.row.secretEncrypted });
	if (!input.ok) return inputError(input.error);
	if ((await foreignEnvironments(loaded.caller.organisationId, input.value.environmentIds)).length) return fail(m.EXTFW_FOREIGN_ENVIRONMENT, 400, { field: "environmentIds" });
	const row = await updateFirewall(loaded.caller.organisationId, loaded.row.id, input.value, loaded.caller.userId);
	if (!row) return fail(m.EXTFW_NOT_FOUND, 404);
	await recordAuditEvent({
		action: "external_firewall.update",
		targetType: "external_firewall",
		targetId: row.id,
		metadata: { provider: row.provider, name: row.name, enabled: row.enabled, secretReplaced: typeof input.value.secret === "string", environments: input.value.environmentIds.length },
	}).catch(() => undefined);
	const [view] = await firewallViews(loaded.caller.organisationId, [row]);
	return json({ firewall: view });
}

async function DELETEHandler(request: Request, context: unknown) {
	const m = getMessage();
	const loaded = await load(request, context);
	if (loaded instanceof Response) return loaded;
	const keepRules = new URL(request.url).searchParams.get("keepRules") === "1";
	let cleanup: { removed: number; failed: number } = { removed: 0, failed: 0 };
	if (!keepRules) {
		const live = await prisma.externalFirewallEntry.count({ where: { firewallId: loaded.row.id, status: { in: ["pending", "applied", "failed", "removing"] } } });
		if (live) {
			await prisma.externalFirewallEntry.updateMany({ where: { firewallId: loaded.row.id, status: { in: ["pending", "applied", "failed", "removing"] } }, data: { sources: [], status: "removing", nextAttemptAt: null } });
			const report = await syncFirewall({ ...loaded.row, enabled: true }, { apply: true });
			cleanup = { removed: report.remove.length - report.failed.length, failed: report.ok ? 0 : Math.max(report.failed.length, 1) };
			if (!report.ok) return fail(m.EXTFW_CLEANUP_FAILED, 409, { code: report.code ?? report.failed[0]?.code ?? "unavailable", locked: !!report.locked });
		}
	}
	await deleteFirewall(loaded.caller.organisationId, loaded.row.id);
	await recordAuditEvent({
		action: "external_firewall.delete",
		targetType: "external_firewall",
		targetId: loaded.row.id,
		metadata: { provider: loaded.row.provider, name: loaded.row.name, keepRules, removed: cleanup.removed },
	}).catch(() => undefined);
	return json({ deleted: true, keepRules, cleanup });
}

export const GET = withRouteAccess(FIREWALL_READ, GETHandler, { organisationWide: true });
export const PATCH = withAudit(withRouteAccess(FIREWALL_MANAGE, PATCHHandler, { organisationWide: true }));
export const DELETE = withAudit(withRouteAccess(FIREWALL_MANAGE, DELETEHandler, { organisationWide: true }));
