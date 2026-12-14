import { dataCollector } from "@/lib/platform/common";
import { ch, type Window } from "@/lib/platform/collector/queries";
import { AGENT_TOOL_CALLS_TABLE } from "@/lib/platform/agent-gateway/table-details";

// How many calls agents made through the gateway in a window, and how many of
// them were denied. Read by the Home overview and by the "gateway calls
// denied" alert rule, so both count the same way.

export type GatewayCallCounts = { total: number; denied: number };

const n = (value: unknown) => {
	const parsed = Number(value);
	return Number.isFinite(parsed) ? parsed : 0;
};

export async function countGatewayCalls(tenantId: string, window: Window): Promise<GatewayCallCounts> {
	const safeTenant = tenantId.replace(/[^A-Za-z0-9_-]/g, "");
	const { data, err } = await dataCollector(
		{
			query: `SELECT count() AS total, countIf(outcome = 'denied') AS denied
				FROM ${AGENT_TOOL_CALLS_TABLE}
				WHERE database_config_id = '${safeTenant}'
					AND created_at >= ${ch(window.start)} AND created_at <= ${ch(window.end)}`,
		},
		"query",
		tenantId
	);
	if (err) throw err instanceof Error ? err : new Error(String(err));
	const row = (data as { total?: unknown; denied?: unknown }[] | undefined)?.[0];
	return { total: n(row?.total), denied: n(row?.denied) };
}
