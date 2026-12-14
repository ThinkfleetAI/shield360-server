import getMessage from "@/constants/messages";
import type { FieldDef } from "../datasource/types";
import { connectorIconPath } from "../icons";

// SHIELD: cost per end customer — billing connectors: the builder's own
// billing system, for builders whose product bills its customers through
// Base316. Syncs their customers (names, plans, MRR) so the tenant ids their
// apps tag calls with can be named and given revenue, and, when switched on
// after a preview, pushes each customer's AI usage to a Base316 meter.

export const BILLING_CONNECTOR_PREFIX = "billing:";

export const BILLING_CONNECTOR_TYPES = ["base316_billing"] as const;
export type BillingConnectorType = (typeof BILLING_CONNECTOR_TYPES)[number];

export const isBillingConnectorType = (type: unknown): type is BillingConnectorType => (BILLING_CONNECTOR_TYPES as readonly string[]).includes(String(type || ""));

export const BILLING_SECRET_FIELDS: Record<BillingConnectorType, string[]> = { base316_billing: ["secretKey"] };
export const BILLING_SETTING_KEYS: Record<BillingConnectorType, string[]> = { base316_billing: ["pushUsage", "meterEvent", "valueProperty", "unit"] };

/** A meter's event name, as Base316 accepts one (1–200 characters, no control characters). */
// eslint-disable-next-line no-control-regex
export const METER_EVENT = /^[^\u0000-\u001f\u007f]{1,200}$/;
/** A payload property, optionally a dot path, as Base316 reads one. */
export const VALUE_PROPERTY = /^(\$\.)?[A-Za-z_][A-Za-z0-9_]{0,63}(\.[A-Za-z_][A-Za-z0-9_]{0,63}){0,4}$/;

export function availableBillingTypeDescriptors() {
	const m = getMessage();
	const configFields: FieldDef[] = [
		{
			key: "syncHours",
			label: m.BASE316_CONNECTOR_SYNC_LABEL,
			kind: "select",
			group: "settings",
			defaultValue: "1",
			options: [
				{ value: "1", label: m.BASE316_CONNECTOR_SYNC_HOUR },
				{ value: "6", label: m.BASE316_CONNECTOR_SYNC_6_HOURS },
				{ value: "24", label: m.BASE316_CONNECTOR_SYNC_DAY },
			],
			description: m.BASE316_CONNECTOR_SYNC_HELP,
		},
		{
			key: "pushUsage",
			label: m.BASE316_CONNECTOR_PUSH_LABEL,
			kind: "switch",
			group: "settings",
			defaultValue: false,
			description: m.BASE316_CONNECTOR_PUSH_HELP,
		},
		{ key: "meterEvent", label: m.BASE316_CONNECTOR_METER_LABEL, kind: "text", group: "settings", placeholder: "ai_usage", description: m.BASE316_CONNECTOR_METER_HELP },
		{ key: "valueProperty", label: m.BASE316_CONNECTOR_VALUE_LABEL, kind: "text", group: "settings", placeholder: "value", description: m.BASE316_CONNECTOR_VALUE_HELP },
		{
			key: "unit",
			label: m.BASE316_CONNECTOR_UNIT_LABEL,
			kind: "select",
			group: "settings",
			defaultValue: "tokens",
			options: [
				{ value: "tokens", label: m.BASE316_CONNECTOR_UNIT_TOKENS },
				{ value: "calls", label: m.BASE316_CONNECTOR_UNIT_CALLS },
				{ value: "cost", label: m.BASE316_CONNECTOR_UNIT_COST },
			],
			description: m.BASE316_CONNECTOR_UNIT_HELP,
		},
		{ key: "secretKeyVaultKey", label: m.BASE316_CONNECTOR_VAULT_LABEL, description: m.BASE316_CONNECTOR_VAULT_HELP, kind: "vault-key", group: "settings" },
		{ key: "secretKey", label: m.BASE316_CONNECTOR_KEY_LABEL, kind: "password", group: "credentials", description: m.BASE316_CONNECTOR_KEY_HELP },
	];
	return [
		{
			type: "base316_billing" as const,
			displayName: m.BASE316_CONNECTOR_NAME,
			description: m.BASE316_CONNECTOR_DESCRIPTION,
			configFields,
			category: "billing" as const,
			scope: "project" as const,
			declaredSignals: [] as string[],
			capabilities: { billing: true },
			icon: connectorIconPath("base316_billing"),
		},
	];
}
