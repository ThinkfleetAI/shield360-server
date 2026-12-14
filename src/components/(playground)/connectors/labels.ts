import getMessage from "@/constants/messages";

// SHIELD: how the Connectors page names a connector's category, signals and
// environment. Raw keys (google_drive, entra_id, datasource, traces) are for
// code; people read labels.

export function connectorCategoryLabel(category: string | null | undefined): string {
	const m = getMessage();
	switch (category) {
		case "memory":
			return m.CONNECTOR_CATEGORY_MEMORY;
		case "scanner":
			return m.CONNECTOR_CATEGORY_SCANNER;
		case "documents":
			return m.CONNECTOR_CATEGORY_DOCUMENTS;
		case "identity":
			return m.CONNECTOR_CATEGORY_IDENTITY;
		case "spend":
			return m.CONNECTOR_CATEGORY_SPEND;
		case "inspection":
			return m.CONNECTOR_CATEGORY_INSPECTION;
		// SHIELD: cost per end customer.
		case "billing":
			return m.CONNECTOR_CATEGORY_BILLING;
		default:
			return m.CONNECTOR_CATEGORY_DATASOURCE;
	}
}

/** "Traces" for `traces`; an unknown signal is capitalised rather than shown as a key. */
export function connectorSignalLabel(signal: string): string {
	const m = getMessage();
	return m.CONNECTOR_SIGNAL_LABELS[signal] || humanise(signal);
}

/** An environment as typed ("staging", "eu-prod"), capitalised; production when unset. */
export function connectorEnvironmentLabel(environment: string | null | undefined): string {
	const value = String(environment || "").trim();
	return value ? humanise(value) : getMessage().CONNECTOR_ENVIRONMENT_DEFAULT;
}

function humanise(key: string): string {
	const text = key.replace(/[_]+/g, " ").trim();
	return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}
