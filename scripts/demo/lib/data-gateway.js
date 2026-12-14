// SHIELD: agent data gateway — the demo's governed dataset.
//
// A small Northwind business dataset in the demo project's own ClickHouse
// database (one database per project: nothing here touches another tenant),
// the data dictionary that classifies it, two agents with an authorization
// object each, and a few days of access records:
//
//   support-assistant  customer support: customers (names and emails masked,
//                      phone and card denied) and support tickets
//   analytics-copilot  sales analytics and workforce planning: aggregates only,
//                      no personal data; financial figures only as totals
//
// Deterministic: the same seed gives the same rows, so the nightly reset
// (loadTelemetry truncates and refills; DEMO_TABLES clears the Postgres side)
// puts the demo back exactly as it was.

const { createRng } = require("./random");
const { agentKey } = require("./telemetry");

const DAY = 86_400_000;

/** The demo tables, created in the demo database when missing. */
const NORTHWIND_DDL = {
	customers: `CREATE TABLE IF NOT EXISTS customers (
		customer_id UInt32, full_name String, email String, phone String, company String, city String,
		region LowCardinality(String), tier LowCardinality(String), card_number String, lifetime_value Float64, created_at DateTime
	) ENGINE = MergeTree ORDER BY customer_id`,
	orders: `CREATE TABLE IF NOT EXISTS orders (
		order_id UInt32, customer_id UInt32, order_date Date, region LowCardinality(String),
		product_category LowCardinality(String), amount Float64, status LowCardinality(String)
	) ENGINE = MergeTree ORDER BY order_id`,
	support_tickets: `CREATE TABLE IF NOT EXISTS support_tickets (
		ticket_id UInt32, customer_id UInt32, region LowCardinality(String), subject String,
		priority LowCardinality(String), status LowCardinality(String), opened_at DateTime, csat UInt8
	) ENGINE = MergeTree ORDER BY ticket_id`,
	employees: `CREATE TABLE IF NOT EXISTS employees (
		employee_id UInt32, full_name String, email String, department LowCardinality(String), title String,
		salary Float64, ssn String, hired_on Date
	) ENGINE = MergeTree ORDER BY employee_id`,
};

const FIRST = ["Ana", "Ben", "Chloe", "Dev", "Elif", "Farah", "Gus", "Hana", "Ivan", "Jade", "Kofi", "Lena", "Mateo", "Nora", "Omar", "Priya", "Quinn", "Rosa", "Sven", "Tara"];
const LAST = ["Alvarez", "Brooks", "Chen", "Dubois", "Eriksen", "Fischer", "Garcia", "Hughes", "Ito", "Jansen", "Khan", "Lopez", "Moreau", "Novak", "Okafor", "Patel"];
const COMPANIES = ["Acme Foods", "Blue Harbor", "Cedar Retail", "Delta Grocers", "Evergreen Markets", "Fjord Trading", "Golden Pantry", "Harbor Deli"];
const CITIES = { EMEA: ["London", "Berlin", "Madrid"], NA: ["Toronto", "Chicago", "Austin"], APAC: ["Sydney", "Singapore", "Osaka"], LATAM: ["Lima", "Bogota", "Santiago"] };
const REGIONS = Object.keys(CITIES);
const CATEGORIES = ["Beverages", "Condiments", "Confections", "Dairy", "Produce", "Seafood"];
const SUBJECTS = ["Late delivery", "Damaged package", "Invoice question", "Change shipping address", "Refund status", "Product recall question"];
// Legal has two people: the analytics copilot's salary average leaves it out (groups smaller than 3).
const DEPARTMENTS = [["Sales", 7], ["Support", 6], ["Engineering", 6], ["Finance", 3], ["Legal", 2]];

const isoDate = (ms) => new Date(ms).toISOString().slice(0, 10);
const chDateTime = (ms) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");

/** The rows of the four demo tables. */
function buildNorthwindRows(seed, now) {
	const rng = createRng(`${seed}:northwind`);
	const name = (i) => `${FIRST[i % FIRST.length]} ${LAST[(i * 7) % LAST.length]}`;
	const customers = [];
	for (let i = 1; i <= 40; i++) {
		const region = REGIONS[i % REGIONS.length];
		const full = name(i);
		const company = COMPANIES[i % COMPANIES.length];
		customers.push({
			customer_id: i,
			full_name: full,
			email: `${full.split(" ")[0].toLowerCase()}.${full.split(" ")[1].toLowerCase()}@${company.toLowerCase().replace(/[^a-z]/g, "")}.example`,
			phone: `+1-555-${String(rng.int(100, 999))}-${String(rng.int(1000, 9999))}`,
			company,
			city: rng.pick(CITIES[region]),
			region,
			tier: rng.pick(["Standard", "Standard", "Gold", "Platinum"]),
			// Test card numbers only (the 4242 Visa test range): never a real card.
			card_number: `4242 4242 4242 ${String(1000 + i * 37).slice(-4)}`,
			lifetime_value: Math.round(rng.float(2_000, 180_000)),
			created_at: chDateTime(now - rng.int(60, 900) * DAY),
		});
	}
	const orders = [];
	for (let i = 1; i <= 200; i++) {
		const customer = customers[rng.int(0, customers.length - 1)];
		orders.push({
			order_id: 10_000 + i,
			customer_id: customer.customer_id,
			order_date: isoDate(now - rng.int(0, 120) * DAY),
			region: customer.region,
			product_category: rng.pick(CATEGORIES),
			amount: Math.round(rng.float(40, 4_000) * 100) / 100,
			status: rng.pick(["shipped", "shipped", "shipped", "delivered", "processing", "returned"]),
		});
	}
	const support_tickets = [];
	for (let i = 1; i <= 60; i++) {
		const customer = customers[rng.int(0, customers.length - 1)];
		support_tickets.push({
			ticket_id: 5_000 + i,
			customer_id: customer.customer_id,
			region: customer.region,
			subject: rng.pick(SUBJECTS),
			priority: rng.pick(["low", "normal", "normal", "high"]),
			status: rng.pick(["open", "open", "pending", "closed"]),
			opened_at: chDateTime(now - rng.int(0, 30) * DAY - rng.int(0, 23) * 3_600_000),
			csat: rng.int(1, 5),
		});
	}
	const employees = [];
	let id = 1;
	for (const [department, count] of DEPARTMENTS) {
		for (let n = 0; n < count; n++, id++) {
			const full = name(id + 50);
			employees.push({
				employee_id: id,
				full_name: full,
				email: `${full.split(" ")[0].toLowerCase()}@northwind.example`,
				department,
				title: n === 0 ? `Head of ${department}` : `${department} specialist`,
				salary: Math.round(rng.float(55_000, n === 0 ? 210_000 : 140_000) / 500) * 500,
				// Synthetic: the 900 area number is never issued.
				ssn: `900-${String(rng.int(10, 99))}-${String(rng.int(1000, 9999))}`,
				hired_on: isoDate(now - rng.int(90, 2_500) * DAY),
			});
		}
	}
	return { customers, orders, support_tickets, employees };
}

const col = (name, type, dataClass, description = "") => ({ name, type, dataClass, suggestedClass: dataClass, confirmed: true, description });

/** The dictionary rows: every column classified and confirmed. */
const DICTIONARY = [
	{
		tableName: "customers",
		owner: "Customer Success",
		description: "Customer master data.",
		columns: [
			col("customer_id", "UInt32", "internal"),
			col("full_name", "String", "pii"),
			col("email", "String", "pii"),
			col("phone", "String", "pii"),
			col("company", "String", "customer"),
			col("city", "String", "customer"),
			col("region", "LowCardinality(String)", "customer"),
			col("tier", "LowCardinality(String)", "customer"),
			col("card_number", "String", "financial", "Card on file (test numbers in the demo)."),
			col("lifetime_value", "Float64", "financial"),
			col("created_at", "DateTime", "internal"),
		],
	},
	{
		tableName: "employees",
		owner: "People Operations",
		description: "HR records. Salaries and national ids are restricted.",
		columns: [
			col("employee_id", "UInt32", "internal"),
			col("full_name", "String", "pii"),
			col("email", "String", "pii"),
			col("department", "LowCardinality(String)", "internal"),
			col("title", "String", "internal"),
			col("salary", "Float64", "financial"),
			col("ssn", "String", "pii"),
			col("hired_on", "Date", "internal"),
		],
	},
	{
		tableName: "orders",
		owner: "Finance",
		description: "Sales orders.",
		columns: [
			col("order_id", "UInt32", "internal"),
			col("customer_id", "UInt32", "internal"),
			col("order_date", "Date", "internal"),
			col("region", "LowCardinality(String)", "customer"),
			col("product_category", "LowCardinality(String)", "internal"),
			col("amount", "Float64", "financial"),
			col("status", "LowCardinality(String)", "internal"),
		],
	},
	{
		tableName: "support_tickets",
		owner: "Customer Support",
		description: "Support tickets raised by customers.",
		columns: [
			col("ticket_id", "UInt32", "internal"),
			col("customer_id", "UInt32", "internal"),
			col("region", "LowCardinality(String)", "customer"),
			col("subject", "String", "customer"),
			col("priority", "LowCardinality(String)", "internal"),
			col("status", "LowCardinality(String)", "internal"),
			col("opened_at", "DateTime", "internal"),
			col("csat", "UInt8", "internal"),
		],
	},
];

/** The Postgres records: agents, dictionary, authorizations and access history. */
function buildDataGatewayRecords(ids, now, { tokenHash, userId }) {
	const cfg = ids.databaseConfigId;
	const at = (msAgo) => new Date(now - msAgo);
	const agents = [
		{ id: "demo_agent_support", name: "support-assistant", description: "Answers customer questions from the CRM and ticket history" },
		{ id: "demo_agent_copilot", name: "analytics-copilot", description: "Answers sales and workforce questions with aggregates" },
	].map((a, i) => ({
		...a,
		// Linked to the LLM application of the same name (its traces' agent key):
		// one AI system, assessed and risk-rated as that application, so the
		// impact list and the ISO 42001 checks count it once.
		agentKey: agentKey("northwind-prod", "production", a.name),
		databaseConfigId: cfg,
		tokenHash: tokenHash(),
		tokenPrefix: "s360a_",
		createdByUserId: userId,
		createdAt: at((40 - i * 5) * DAY),
		lastUsedAt: at((i + 1) * 3_600_000),
	}));

	const dictionary = DICTIONARY.map((t, i) => ({ id: `demo_dict_${i + 1}`, databaseConfigId: cfg, ...t, updatedByUserId: userId, createdAt: at(35 * DAY), updatedAt: at(10 * DAY) }));

	const authorizations = [
		{
			id: "demo_dataauth_support",
			name: "Support: customer service",
			agentId: "demo_agent_support",
			purposes: ["customer support"],
			tables: ["customers", "support_tickets"],
			clearClasses: ["public", "internal", "customer"],
			maskedClasses: ["pii"],
			deniedFields: ["customers.phone"],
			maxRows: 25,
			aggregateOnly: false,
		},
		{
			id: "demo_dataauth_copilot",
			name: "Analytics: aggregate reporting",
			agentId: "demo_agent_copilot",
			purposes: ["sales analytics", "workforce planning"],
			tables: ["orders", "employees", "customers"],
			clearClasses: ["public", "internal", "customer"],
			maskedClasses: ["financial"],
			deniedFields: [],
			maxRows: 50,
			aggregateOnly: true,
		},
	].map((a) => ({ ...a, databaseConfigId: cfg, principalType: "agent", enabled: true, createdByUserId: userId, createdAt: at(30 * DAY), updatedAt: at(9 * DAY) }));

	const support = { principalId: "demo_agent_support", principalName: "support-assistant", authorizationId: "demo_dataauth_support" };
	const copilot = { principalId: "demo_agent_copilot", principalName: "analytics-copilot", authorizationId: "demo_dataauth_copilot" };
	const customerFields = { fieldsClear: ["customer_id", "company", "city", "region", "tier", "created_at"], fieldsMasked: ["full_name", "email"], fieldsDenied: ["phone", "card_number", "lifetime_value"] };
	const history = [
		[support, "customer support", "customers", customerFields, ["customer_id:eq"], false, 1, "ok", "", 2 * 3_600_000],
		[support, "customer support", "support_tickets", { fieldsClear: ["ticket_id", "subject", "status", "opened_at"], fieldsMasked: [], fieldsDenied: [] }, ["customer_id:eq"], false, 3, "ok", "", 2 * 3_600_000 - 60_000],
		[support, "customer support", "employees", { fieldsClear: [], fieldsMasked: [], fieldsDenied: [] }, [], false, 0, "denied", 'The table "employees" is not authorized for the purpose "customer support".', 5 * 3_600_000],
		[copilot, "sales analytics", "orders", { fieldsClear: ["region", "count"], fieldsMasked: ["amount"], fieldsDenied: [] }, [], true, 4, "ok", "", 7 * 3_600_000],
		[copilot, "sales analytics", "customers", { fieldsClear: [], fieldsMasked: [], fieldsDenied: [] }, [], false, 0, "denied", 'The authorization "Analytics: aggregate reporting" allows aggregates only. Send an aggregate (groupBy and metrics) instead of fields.', 26 * 3_600_000],
		[copilot, "workforce planning", "employees", { fieldsClear: ["department", "count"], fieldsMasked: ["salary"], fieldsDenied: [] }, [], true, 4, "ok", "", 2 * DAY],
		[copilot, "workforce planning", "employees", { fieldsClear: [], fieldsMasked: [], fieldsDenied: [] }, [], true, 0, "denied", 'max of "salary" is not allowed: it would reveal one record\'s masked value. Use sum or avg.', 2 * DAY - 120_000],
		[support, "marketing", "customers", { fieldsClear: [], fieldsMasked: [], fieldsDenied: [] }, [], false, 0, "denied", 'The purpose "marketing" is not authorized. Authorized purposes: customer support.', 3 * DAY],
		[support, "customer support", "customers", customerFields, ["region:eq"], false, 10, "ok", "", 4 * DAY],
		[copilot, "sales analytics", "orders", { fieldsClear: ["product_category", "count"], fieldsMasked: ["amount"], fieldsDenied: [] }, ["order_date:gte"], true, 6, "ok", "", 5 * DAY],
	];
	const accessRecords = history.map(([who, purpose, tableName, fields, filterFields, aggregate, rowCount, outcome, reason, ago], i) => ({
		id: `demo_dataaccess_${i + 1}`,
		databaseConfigId: cfg,
		principalType: "agent",
		...who,
		channel: "mcp",
		purpose,
		tableName,
		...fields,
		filterFields,
		aggregate,
		rowCount,
		outcome,
		reason,
		durationMs: 40 + i * 7,
		createdAt: at(ago),
	}));
	// SHIELD: data classification catalog — owners and sensitivity for the
	// organisation's classifications, so the lineage check reads as the demo's
	// history says (met): every sensitive classification seen has an owner.
	const owners = {
		customer: ["Head of Customer Success", null, "Business facts about customers: company, region, tier."],
		pii: ["Data Protection Officer", null, "Personal data of customers and employees."],
		financial: ["Finance Controller", null, "Amounts, salaries, card and bank details."],
		secret: ["Head of Security", null, "Credentials and keys; never released to an agent."],
		api_key: ["Head of Security", null, ""],
		private_key: ["Head of Security", null, ""],
		password: ["Head of Security", null, ""],
		connection_string: ["Platform Engineering", null, ""],
		token: ["Head of Security", null, ""],
		cloud_credential: ["Platform Engineering", null, ""],
		ssn: ["Data Protection Officer", null, ""],
		email: ["Data Protection Officer", "confidential", "Work and customer email addresses."],
		phone: ["Data Protection Officer", "confidential", ""],
		ip_address: ["Data Protection Officer", "internal", ""],
		payment_card: ["Finance Controller", null, ""],
		iban: ["Finance Controller", null, ""],
	};
	const classifications = Object.entries(owners).map(([key, [owner, sensitivity, description]], i) => ({
		id: `demo_classification_${i + 1}`,
		organisationId: ids.organisationId,
		key,
		owner,
		sensitivity,
		description,
		updatedByUserId: userId,
		createdAt: at(34 * DAY),
		updatedAt: at(34 * DAY),
	}));
	return { agents, dictionary, authorizations, accessRecords, classifications };
}

module.exports = { NORTHWIND_DDL, DICTIONARY, buildNorthwindRows, buildDataGatewayRecords };
