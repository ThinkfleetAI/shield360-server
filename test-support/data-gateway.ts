import type { Authorization, DictionaryColumn, DictionaryTable } from "@/lib/platform/data-gateway/types";

// SHIELD: agent data gateway — a small dictionary and two authorizations,
// shaped like the demo's (scripts/demo/lib/data-gateway.js).

const col = (name: string, type: string, dataClass: DictionaryColumn["dataClass"]): DictionaryColumn => ({
	name,
	type,
	dataClass,
	suggestedClass: dataClass,
	confirmed: true,
	description: "",
});

export const DICTIONARY: DictionaryTable[] = [
	{
		id: "t_customers",
		tableName: "customers",
		description: "",
		owner: "CS",
		updatedAt: null,
		columns: [
			col("customer_id", "UInt32", "internal"),
			col("full_name", "String", "pii"),
			col("email", "String", "pii"),
			col("phone", "String", "pii"),
			col("company", "String", "customer"),
			col("region", "LowCardinality(String)", "customer"),
			col("card_number", "String", "financial"),
			col("lifetime_value", "Float64", "financial"),
			col("api_token", "String", "secret"),
			col("tags", "Array(String)", "internal"),
			col("created_at", "DateTime", "internal"),
		],
	},
	{
		id: "t_employees",
		tableName: "employees",
		description: "",
		owner: "People",
		updatedAt: null,
		columns: [col("employee_id", "UInt32", "internal"), col("department", "String", "internal"), col("salary", "Float64", "financial"), col("full_name", "String", "pii")],
	},
	{
		id: "t_orders",
		tableName: "orders",
		description: "",
		owner: "Finance",
		updatedAt: null,
		columns: [col("order_id", "UInt32", "internal"), col("region", "String", "customer"), col("amount", "Float64", "financial")],
	},
];

const base = {
	principalType: "agent" as const,
	rowFilter: null,
	enabled: true,
	updatedAt: null,
};

export const SUPPORT: Authorization = {
	...base,
	id: "a_support",
	name: "Support",
	agentId: "agent_support",
	purposes: ["customer support"],
	tables: ["customers"],
	clearClasses: ["public", "internal", "customer"],
	maskedClasses: ["pii"],
	deniedFields: ["customers.phone"],
	maxRows: 25,
	aggregateOnly: false,
};

export const COPILOT: Authorization = {
	...base,
	id: "a_copilot",
	name: "Analytics",
	agentId: "agent_copilot",
	purposes: ["sales analytics"],
	tables: ["orders", "employees"],
	clearClasses: ["public", "internal", "customer"],
	maskedClasses: ["financial"],
	deniedFields: [],
	maxRows: 50,
	aggregateOnly: true,
};
