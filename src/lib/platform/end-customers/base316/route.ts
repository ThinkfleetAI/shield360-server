import getMessage from "@/constants/messages";
import { billingConnectors } from "@/lib/platform/connectors/billing/crud";
import { ConnectorInputError, type PullRow } from "@/lib/platform/connectors/pull/crud";
import { tenantsOf } from "@/lib/platform/connectors/pull/schedule";
import { CustomerRouteError, type CustomerCaller } from "@/lib/platform/end-customers/route";

// SHIELD: cost per end customer — the Base316 connector a Customers route
// acts on: the caller's current project's, serving the caller's environment.

const CONNECTOR_ID = /^billing:[A-Za-z0-9-]{1,64}$/;

export async function callerConnector(caller: CustomerCaller, id: unknown): Promise<PullRow> {
	const m = getMessage();
	if (typeof id !== "string" || !CONNECTOR_ID.test(id)) throw new CustomerRouteError(m.END_CUSTOMERS_INVALID_CONNECTOR, 400);
	let row: PullRow;
	try {
		row = (await billingConnectors.find(id)) as PullRow;
	} catch (err) {
		if (err instanceof ConnectorInputError) throw new CustomerRouteError(m.END_CUSTOMERS_CONNECTOR_NOT_FOUND, 404);
		throw err;
	}
	if (row.projectId !== caller.projectId) throw new CustomerRouteError(m.END_CUSTOMERS_CONNECTOR_NOT_FOUND, 404);
	const tenants = await tenantsOf(row);
	if (!tenants.includes(caller.databaseConfigId)) throw new CustomerRouteError(m.END_CUSTOMERS_CONNECTOR_OTHER_ENVIRONMENT, 409);
	return row;
}
