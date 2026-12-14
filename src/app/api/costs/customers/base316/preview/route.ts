import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { callerConnector } from "@/lib/platform/end-customers/base316/route";
import { previewUsagePush } from "@/lib/platform/end-customers/base316/sync";
import { BuilderBase316Error } from "@/lib/platform/end-customers/base316/client";
import { CustomerRouteError, readJsonObject, withCustomerCaller } from "@/lib/platform/end-customers/route";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/costs/customers/base316/preview { connectorId } — what
// the usage push would send for the last day, per customer, and the Base316
// meter it lands on. Sends nothing. The push starts only after a preview of
// the connector's current meter, unit and value property.

async function POSTHandler(request: Request) {
	const [bad, body] = await readJsonObject(request);
	if (bad) return bad;
	return withCustomerCaller(request, async (caller) => {
		const m = getMessage();
		const row = await callerConnector(caller, body.connectorId);
		try {
			const preview = await previewUsagePush(row, caller.databaseConfigId);
			await recordAuditEvent({
				action: "connectors.billing.usage_push.preview",
				targetType: "connector",
				targetId: row.id,
				metadata: { meterEvent: preview.meterEvent, unit: preview.unit, valueProperty: preview.valueProperty, matched: preview.matched, unmatched: preview.unmatched },
			}).catch(() => undefined);
			return preview;
		} catch (err) {
			const message = err instanceof Error ? err.message : "";
			if (message === "meter_required") throw new CustomerRouteError(m.BASE316_CONNECTOR_METER_REQUIRED, 400);
			if (message === "key_required" || /not a Base316 secret key/.test(message)) throw new CustomerRouteError(m.BASE316_CONNECTOR_INVALID_KEY, 400);
			if (err instanceof BuilderBase316Error) throw new CustomerRouteError(m.END_CUSTOMERS_BASE316_UNREACHABLE(err.status), 502);
			throw err;
		}
	});
}

export const POST = withRouteAccess("costs.manage", withAudit(POSTHandler));
