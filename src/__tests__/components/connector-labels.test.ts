// SHIELD: the Connectors page names categories, signals and environments
// instead of showing their keys (google_drive, datasource, traces, production).
import { connectorCategoryLabel, connectorEnvironmentLabel, connectorSignalLabel } from "@/components/(playground)/connectors/labels";
import getMessage from "@/constants/messages";

const m = getMessage();

describe("connector labels", () => {
	it("labels every connector category, with data sources as the fallback", () => {
		expect(connectorCategoryLabel("datasource")).toBe(m.CONNECTOR_CATEGORY_DATASOURCE);
		expect(connectorCategoryLabel("memory")).toBe(m.CONNECTOR_CATEGORY_MEMORY);
		expect(connectorCategoryLabel("scanner")).toBe(m.CONNECTOR_CATEGORY_SCANNER);
		expect(connectorCategoryLabel("documents")).toBe(m.CONNECTOR_CATEGORY_DOCUMENTS);
		expect(connectorCategoryLabel("identity")).toBe(m.CONNECTOR_CATEGORY_IDENTITY);
		expect(connectorCategoryLabel("spend")).toBe(m.CONNECTOR_CATEGORY_SPEND);
		expect(connectorCategoryLabel("inspection")).toBe(m.CONNECTOR_CATEGORY_INSPECTION);
		expect(connectorCategoryLabel(undefined)).toBe(m.CONNECTOR_CATEGORY_DATASOURCE);
	});

	it("labels signals, and capitalises one it does not know rather than showing the key", () => {
		expect(connectorSignalLabel("traces")).toBe("Traces");
		expect(connectorSignalLabel("logs")).toBe("Logs");
		expect(connectorSignalLabel("metrics")).toBe("Metrics");
		expect(connectorSignalLabel("gen_ai_events")).toBe("Gen ai events");
	});

	it("names the environment, production when none is set", () => {
		expect(connectorEnvironmentLabel(undefined)).toBe("Production");
		expect(connectorEnvironmentLabel("production")).toBe("Production");
		expect(connectorEnvironmentLabel("staging")).toBe("Staging");
		expect(m.CONNECTOR_CONFIGURED_DETAIL("ClickHouse", connectorEnvironmentLabel("production"))).toBe("ClickHouse · Production");
	});
});
