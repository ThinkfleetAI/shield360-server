// SHIELD: Microsoft 365 Copilot at Northwind. The business teams (Product,
// Marketing, Sales, Customer Support, Finance, Legal) and the engineering
// lead hold Copilot licences; Northwind bought three more than it assigned;
// five holders have not used Copilot for over a month (one never has). Each
// active person uses Copilot in the apps their work lives in, and the audit
// log has their interactions: Finance and Legal's often touch
// sensitivity-labelled files, a policy once kept Copilot from a confidential
// workbook, and Microsoft flagged one jailbreak attempt.
//
// Stored as the connector stores them (lib/platform/m365-copilot/write.ts):
// company people in full with their user name, metadata only, no text. Its
// own random stream, so adding it moved none of the other demo rows. The
// connector and subscription records are reset with the rest (DEMO_TABLES:
// connectorInstance in the spend category, subscription and its seats by
// database config).

const { createHash } = require("node:crypto");
const { createRng } = require("./random");

const DAY = 86_400_000;
const HOUR = 3_600_000;
const CONNECTOR_ID = "spend:demo-m365-copilot";
const PRODUCT = "Microsoft 365 Copilot";
const LIST_PRICE = 30;
const PURCHASED = 25;
const SKU = "Microsoft_365_Copilot";
/** A demo sensitivity label id ("Confidential"). */
const CONFIDENTIAL_LABEL = "f41ab342-8706-4188-bd11-ebb85995028c";

/** The apps each team uses Copilot in. */
const APPS_BY_DEPARTMENT = {
	Product: ["powerpoint", "teams", "chat", "loop"],
	Marketing: ["word", "powerpoint", "chat"],
	Sales: ["outlook", "teams", "chat"],
	"Customer Support": ["outlook", "teams", "chat"],
	Finance: ["excel", "chat", "teams"],
	Legal: ["word", "outlook"],
	Engineering: ["teams", "chat"],
};
const HOSTS = { word: "Word", excel: "Excel", powerpoint: "PowerPoint", outlook: "Outlook", teams: "Teams", chat: "BizChat", loop: "Loop" };

const iso = (ms) => new Date(ms).toISOString();
const chTime = (ms) => iso(ms).replace("T", " ").replace("Z", "");
const dayOf = (ms) => iso(ms).slice(0, 10);
const startOfDay = (ms) => {
	const d = new Date(ms);
	return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
};
const hash = (value) => createHash("sha256").update(`m365-demo:${value}`).digest("hex").slice(0, 32);

/** Who holds a licence, and who of them has not used it for a month. */
function holders(world) {
	const engineeringLead = world.people.find((p) => p.department === "Engineering");
	const people = [...world.people.filter((p) => !p.coder), engineeringLead].filter(Boolean);
	const rng = createRng(`${world.seed}:m365:idle`);
	const idle = new Set();
	while (idle.size < 5) idle.add(rng.pick(people).index);
	const never = people.find((p) => idle.has(p.index));
	return people.map((p) => ({ person: p, idle: idle.has(p.index), never: never === p }));
}

/** ClickHouse rows: seats, the month's seat bill, use by app, and audited interactions. */
function m365CopilotRows(world, ctx) {
	const rng = createRng(`${world.seed}:m365`);
	const base = { database_config_id: ctx.tenant, connector_id: CONNECTOR_ID };
	const today = startOfDay(ctx.now);
	const reportDate = dayOf(today - 2 * DAY);
	const seats = [];
	const activity = [];
	const interactions = [];
	const list = holders(world);
	for (const { person, idle, never } of list) {
		const apps = APPS_BY_DEPARTMENT[person.department] || ["chat"];
		const lastActive = never ? null : idle ? today - rng.int(35, 80) * DAY : today - rng.int(2, 5) * DAY;
		seats.push({
			...base,
			source: "m365_copilot",
			product: PRODUCT,
			user: person.email,
			display_name: person.displayName,
			plan: SKU,
			monthly_cost: LIST_PRICE,
			currency: "USD",
			assigned_at: null,
			last_active_at: lastActive === null ? null : iso(lastActive),
		});
		if (lastActive === null) continue;
		for (const app of apps) {
			const last = lastActive - (app === apps[0] ? 0 : rng.int(0, 4) * DAY);
			activity.push({ ...base, user: person.email, user_hash: hash(person.email), user_name: person.userName, display_name: person.displayName, app, last_activity: dayOf(last), report_date: reportDate });
		}
		if (idle) continue;
		// Interactions on working days over the demo's period, up to the report's last day of use.
		for (let d = ctx.days - 1; d >= 0; d--) {
			const dayMs = today - d * DAY;
			const weekday = new Date(dayMs).getUTCDay();
			if (weekday === 0 || weekday === 6 || dayMs > lastActive + DAY) continue;
			for (const app of apps) {
				const count = rng.int(0, Math.max(1, Math.round(2 * person.intensity)));
				for (let k = 0; k < count; k++) {
					const at = dayMs + rng.int(8, 18) * HOUR + rng.int(0, 59) * 60_000;
					const sensitive = (person.department === "Finance" || person.department === "Legal") && (app === "excel" || app === "word") && rng.chance(0.4);
					interactions.push({
						...base,
						source: "audit",
						record_id: `demo-m365-${person.index}-${dayOf(dayMs)}-${app}-${k}`,
						user: person.email,
						user_hash: hash(person.email),
						user_name: person.userName,
						app,
						host: HOSTS[app],
						created_at: chTime(at),
						thread_id: hash(`${person.index}:${dayOf(dayMs)}:${app}`),
						interaction_type: "",
						prompts: 1,
						responses: 1,
						resources: sensitive ? rng.int(1, 3) : rng.int(0, 2),
						sensitivity_labels: sensitive ? [CONFIDENTIAL_LABEL] : [],
						policy_hits: 0,
						jailbreak: 0,
						xpia: 0,
						web_search: app === "chat" && rng.chance(0.3) ? 1 : 0,
						models: [],
						content: "",
					});
				}
			}
		}
	}
	// A policy kept Copilot from a confidential workbook, and Microsoft flagged one jailbreak attempt.
	const finance = interactions.find((i) => i.app === "excel");
	if (finance) Object.assign(finance, { policy_hits: 1, sensitivity_labels: [CONFIDENTIAL_LABEL] });
	const chat = interactions.find((i) => i.app === "chat" && i.policy_hits === 0);
	if (chat) chat.jailbreak = 1;

	// The month's bill: every licence bought, assigned or not, invoiced on the 1st.
	const monthStart = (() => {
		const d = new Date(ctx.now);
		return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-01`;
	})();
	const costs = [
		{ ...base, source: "m365_copilot", day: monthStart, product: PRODUCT, project: "", item: "seats", user: "", key_id: "", amount: list.length * LIST_PRICE, currency: "USD", quantity: list.length, unit: "seats" },
		{ ...base, source: "m365_copilot", day: monthStart, product: PRODUCT, project: "", item: "unassigned licences", user: "", key_id: "", amount: (PURCHASED - list.length) * LIST_PRICE, currency: "USD", quantity: PURCHASED - list.length, unit: "licences" },
	];
	return { seats, costs, activity, interactions };
}

/** Postgres records: the connector and the subscription it keeps, with its seats. */
function m365CopilotRecords(world, ids, now, environment) {
	const list = holders(world);
	const people = new Set(list.filter((h) => !h.never).map((h) => h.person.email)).size;
	const connector = {
		id: CONNECTOR_ID,
		category: "spend",
		type: "m365_copilot",
		name: PRODUCT,
		environment,
		organisationId: ids.organisationId,
		projectId: ids.projectId,
		settings: JSON.stringify({ syncHours: "24", tenantId: "northwind-demo.example", clientId: "00000000-0000-4000-8000-00000000d365", usageReports: true, auditEvents: true }),
		secretRef: null,
		status: "disabled",
		metadata: JSON.stringify({
			category: "spend",
			m365: { auditUntil: iso(now) },
			lastSync: { at: iso(now), ok: true, message: `Synced ${list.length} seats, ${PURCHASED} Copilot licenses (${PURCHASED - list.length} unassigned), activity for ${people} people.` },
		}),
		createdAt: new Date(now - 60 * DAY),
	};
	const subscription = {
		id: "demo_sub_m365",
		databaseConfigId: ids.databaseConfigId,
		name: PRODUCT,
		vendor: "microsoft",
		plan: PRODUCT,
		seatCostMonthly: LIST_PRICE,
		currency: "USD",
		seatsPurchased: list.length,
		matchTools: "m365-copilot,microsoft-365-copilot",
		matchPlans: "",
		managedBy: `${CONNECTOR_ID}:${PRODUCT}`,
		notes: "",
	};
	const seats = list.map(({ person }) => ({
		id: `demo_seat_m365_${person.index}`,
		subscriptionId: subscription.id,
		userName: person.userName,
		displayName: person.displayName,
		assignedAt: new Date(now - 60 * DAY),
	}));
	return { connector, subscription, seats };
}

module.exports = { m365CopilotRows, m365CopilotRecords, M365_CONNECTOR_ID: CONNECTOR_ID, M365_PURCHASED: PURCHASED };
