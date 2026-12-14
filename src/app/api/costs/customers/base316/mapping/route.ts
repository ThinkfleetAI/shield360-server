import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { contentPolicyFor } from "@/lib/platform/retention/store";
import { callerConnector } from "@/lib/platform/end-customers/base316/route";
import { aliasesFor } from "@/lib/platform/end-customers/base316/sync";
import { badRequest, CustomerRouteError, readJsonObject, withCustomerCaller } from "@/lib/platform/end-customers/route";
import { customerKeyOf } from "@/lib/platform/end-customers/shared";

export const dynamic = "force-dynamic";

// SHIELD: cost per end customer — the Base316 customers synced to the
// caller's environment, and the tenant id a customer's calls are tagged with
// when it is neither its Base316 id nor its externalId.
//   GET ?connectorId=                                   the customers
//   PUT { connectorId, externalRef, tenantId | null }   set or clear the mapping

const REF = /^[A-Za-z0-9_-]{1,128}$/;

async function GETHandler(request: Request) {
	const connectorId = new URL(request.url).searchParams.get("connectorId");
	return withCustomerCaller(request, async (caller) => {
		const row = await callerConnector(caller, connectorId);
		return prisma.endCustomer.findMany({
			where: { connectorId: row.id, databaseConfigId: caller.databaseConfigId },
			orderBy: [{ name: "asc" }, { externalRef: "asc" }],
			take: 5000,
			select: { externalRef: true, name: true, plan: true, mrr: true, currency: true, mappedTenantId: true, aliases: true, syncedAt: true },
		});
	});
}

async function PUTHandler(request: Request) {
	const [bad, body] = await readJsonObject(request);
	if (bad) return bad;
	return withCustomerCaller(request, async (caller) => {
		const m = getMessage();
		const row = await callerConnector(caller, body.connectorId);
		if (typeof body.externalRef !== "string" || !REF.test(body.externalRef)) throw badRequest(m.END_CUSTOMERS_INVALID_CUSTOMER);
		const mapped = body.tenantId === null || body.tenantId === "" ? null : customerKeyOf(body.tenantId);
		if (mapped === null && body.tenantId !== null && body.tenantId !== "") throw badRequest(m.END_CUSTOMERS_INVALID_CUSTOMER);
		const customer = await prisma.endCustomer.findUnique({
			where: { connectorId_databaseConfigId_externalRef: { connectorId: row.id, databaseConfigId: caller.databaseConfigId, externalRef: body.externalRef } },
		});
		if (!customer) throw new CustomerRouteError(m.END_CUSTOMERS_CUSTOMER_NOT_FOUND, 404);
		const policy = (await contentPolicyFor(caller.databaseConfigId)).customerIdentity ?? { hashTenants: true, unknown: true };
		// The synced ids stay; the mapping goes first.
		const synced = customer.aliases.filter((alias) => alias !== customer.mappedTenantId);
		const fresh = aliasesFor({ id: customer.externalRef }, undefined, mapped, policy);
		const aliases = Array.from(new Set([...fresh.slice(0, mapped ? 1 : 0), ...synced]));
		await prisma.endCustomer.update({ where: { id: customer.id }, data: { mappedTenantId: mapped ? fresh[0] ?? null : null, aliases } });
		return { externalRef: customer.externalRef, mapped: mapped !== null };
	});
}

export const GET = withRouteAccess("costs.read", GETHandler);
export const PUT = withRouteAccess("costs.manage", withAudit(PUTHandler));
