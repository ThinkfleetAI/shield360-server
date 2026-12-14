// An in-memory stand-in for the Prisma models the AI analyst uses, with
// enough of Prisma's query language — equality, in, not, lt/lte/gt/gte, OR,
// nested relation objects (a row may embed `project` or `channel`), increment,
// orderBy on one field, take/cursor/skip, aggregate/_sum, groupBy/_count and
// the unique constraints the analyst relies on — that the tests run the real
// WHERE clauses.
//
// A .js file so jest's testMatch (**/__tests__/**/*.{ts,tsx}) does not treat
// it as a suite.

function uniqueViolation() {
	const err = new Error("Unique constraint failed");
	err.code = "P2002";
	return err;
}

const time = (v) => (v instanceof Date ? v.getTime() : v);

function matchField(value, cond) {
	if (cond === null) return value === null || value === undefined;
	if (cond instanceof Date) return value instanceof Date && value.getTime() === cond.getTime();
	if (cond && typeof cond === "object" && !Array.isArray(cond)) {
		const ops = ["in", "not", "lt", "lte", "gt", "gte", "equals", "contains", "mode"];
		if (Object.keys(cond).some((k) => ops.includes(k))) {
			if ("in" in cond && !cond.in.includes(value)) return false;
			if ("equals" in cond && value !== cond.equals) return false;
			if ("not" in cond && matchField(value, cond.not)) return false;
			if ("lt" in cond && !(value != null && time(value) < time(cond.lt))) return false;
			if ("lte" in cond && !(value != null && time(value) <= time(cond.lte))) return false;
			if ("gt" in cond && !(value != null && time(value) > time(cond.gt))) return false;
			if ("gte" in cond && !(value != null && time(value) >= time(cond.gte))) return false;
			if ("contains" in cond && !(typeof value === "string" && value.includes(cond.contains))) return false;
			return true;
		}
		// A relation filter: the row embeds the related object.
		return !!value && typeof value === "object" && matches(value, cond);
	}
	return value === cond;
}

function matches(row, where = {}) {
	for (const [key, cond] of Object.entries(where || {})) {
		if (key === "OR") {
			if (!cond.some((part) => matches(row, part))) return false;
			continue;
		}
		if (key === "AND") {
			if (!cond.every((part) => matches(row, part))) return false;
			continue;
		}
		if (cond === undefined) continue;
		if (!matchField(row[key], cond)) return false;
	}
	return true;
}

function apply(row, data) {
	for (const [key, value] of Object.entries(data)) {
		if (value && typeof value === "object" && "increment" in value) row[key] = (row[key] ?? 0) + value.increment;
		else row[key] = value;
	}
	if ("updatedAt" in row) row.updatedAt = new Date();
	return row;
}

function pick(row, select) {
	if (!select) return { ...row };
	const out = {};
	for (const [key, on] of Object.entries(select)) if (on) out[key] = row[key];
	return out;
}

function order(rows, orderBy) {
	const list = Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : [];
	return [...rows].sort((a, b) => {
		for (const o of list) {
			const [field, dir] = Object.entries(o)[0];
			const x = time(a[field]);
			const y = time(b[field]);
			if (x < y) return dir === "asc" ? -1 : 1;
			if (x > y) return dir === "asc" ? 1 : -1;
		}
		return 0;
	});
}

let seq = 0;

function model(name, { unique = [], defaults = () => ({}) } = {}) {
	const rows = [];
	const findUniqueBy = (where) => {
		for (const fields of unique) {
			const compound = fields.join("_");
			const key = fields.length > 1 ? where[compound] : where;
			if (key && fields.every((f) => key[f] !== undefined)) return rows.find((r) => fields.every((f) => r[f] === key[f]));
		}
		return where.id !== undefined ? rows.find((r) => r.id === where.id) : undefined;
	};
	const checkUnique = (candidate, self) => {
		for (const fields of unique) {
			if (fields.some((f) => candidate[f] === null || candidate[f] === undefined)) continue;
			if (rows.some((r) => r !== self && fields.every((f) => r[f] === candidate[f]))) throw uniqueViolation();
		}
	};
	const list = (args = {}) => {
		let found = order(rows.filter((r) => matches(r, args.where)), args.orderBy);
		if (args.cursor) {
			const at = found.findIndex((r) => r.id === args.cursor.id);
			found = at >= 0 ? found.slice(at + (args.skip || 0)) : [];
		}
		if (args.take !== undefined) found = found.slice(0, args.take);
		return found;
	};
	const api = {
		rows,
		findMany: jest.fn(async (args = {}) => list(args).map((r) => pick(r, args.select))),
		findFirst: jest.fn(async (args = {}) => {
			const [row] = list({ ...args, take: 1 });
			return row ? pick(row, args.select) : null;
		}),
		findUnique: jest.fn(async ({ where, select } = {}) => {
			const row = findUniqueBy(where);
			return row ? pick(row, select) : null;
		}),
		count: jest.fn(async ({ where } = {}) => rows.filter((r) => matches(r, where)).length),
		create: jest.fn(async ({ data, select }) => {
			const row = { id: `${name}_${++seq}`, ...defaults(), ...data };
			checkUnique(row, null);
			rows.push(row);
			return pick(row, select);
		}),
		createMany: jest.fn(async ({ data, skipDuplicates }) => {
			let count = 0;
			for (const item of data) {
				const row = { id: `${name}_${++seq}`, ...defaults(), ...item };
				try {
					checkUnique(row, null);
				} catch (err) {
					if (skipDuplicates) continue;
					throw err;
				}
				rows.push(row);
				count += 1;
			}
			return { count };
		}),
		update: jest.fn(async ({ where, data, select }) => {
			const row = findUniqueBy(where);
			if (!row) throw Object.assign(new Error("Record not found"), { code: "P2025" });
			const next = { ...row };
			apply(next, data);
			checkUnique(next, row);
			Object.assign(row, next);
			return pick(row, select);
		}),
		delete: jest.fn(async ({ where }) => {
			const row = findUniqueBy(where);
			if (!row) throw Object.assign(new Error("Record not found"), { code: "P2025" });
			rows.splice(rows.indexOf(row), 1);
			return { ...row };
		}),
		updateMany: jest.fn(async ({ where, data }) => {
			const hit = rows.filter((r) => matches(r, where));
			for (const row of hit) apply(row, data);
			return { count: hit.length };
		}),
		upsert: jest.fn(async ({ where, create, update }) => {
			const row = findUniqueBy(where);
			if (row) return apply(row, update);
			const fresh = { id: `${name}_${++seq}`, ...defaults(), ...create };
			checkUnique(fresh, null);
			rows.push(fresh);
			return { ...fresh };
		}),
		aggregate: jest.fn(async ({ where, _sum = {}, _count }) => {
			const hit = rows.filter((r) => matches(r, where));
			const sum = {};
			for (const key of Object.keys(_sum)) sum[key] = hit.length ? hit.reduce((s, r) => s + (r[key] ?? 0), 0) : null;
			return { _sum: sum, ...(_count ? { _count: { _all: hit.length } } : {}) };
		}),
		groupBy: jest.fn(async ({ by, where }) => {
			const groups = new Map();
			for (const row of rows.filter((r) => matches(r, where))) {
				const key = by.map((f) => row[f]).join("\u0000");
				if (!groups.has(key)) groups.set(key, { ...Object.fromEntries(by.map((f) => [f, row[f]])), _count: { _all: 0 } });
				groups.get(key)._count._all += 1;
			}
			return Array.from(groups.values());
		}),
	};
	return api;
}

function createAnalystDb() {
	const now = () => new Date();
	return {
		analystSettings: model("settings", { unique: [["organisationId"]], defaults: () => ({ updatedAt: now() }) }),
		analystRun: model("run", { defaults: () => ({ promptTokens: 0, completionTokens: 0, costUsd: 0, steps: 0, startedAt: now() }) }),
		analystInvestigation: model("inv", {
			unique: [["alertEventId"]],
			defaults: () => ({ status: "pending", reason: null, trigger: "auto", attempts: 0, lockedUntil: null, findingId: null, queuedAt: now(), startedAt: null, finishedAt: null, requestedByUserId: null }),
		}),
		analystFinding: model("finding", {
			unique: [["organisationId", "dedupeKey"]],
			defaults: () => ({
				status: "new",
				feedback: null,
				feedbackByUserId: null,
				feedbackByEmail: null,
				feedbackAt: null,
				feedbackNote: "",
				statusChangedAt: null,
				statusByUserId: null,
				createdAt: now(),
				updatedAt: now(),
			}),
		}),
		alertEvent: model("alert", { unique: [["organisationId", "openKey"]] }),
		alertRule: model("rule"),
		alertDelivery: model("delivery", { unique: [["alertEventId", "channelId", "action", "sequence"]] }),
		alertChannel: model("channel"),
		databaseConfig: model("config"),
		project: model("project"),
		collectorDevice: model("device"),
		subscriptionSeat: model("seat"),
		// A subscription row embeds its seats (Prisma's include is not modelled).
		subscription: model("subscription"),
		analystCheckScan: model("scan", {
			unique: [["databaseConfigId"]],
			defaults: () => ({ lastTrigger: null, lastRequestedByUserId: null, lastStartedAt: null, lastFinishedAt: null, lastOutcome: null, summary: {}, lockedUntil: null, createdAt: now(), updatedAt: now() }),
		}),
		aiInventoryRecord: model("inventory"),
		analystPatternWeight: model("weight", { unique: [["databaseConfigId", "pattern"]], defaults: () => ({ useful: 0, noise: 0, weight: 1, createdAt: now(), updatedAt: now() }) }),
		agentGrant: model("grant"),
		agentIdentity: model("agent"),
		toolResource: model("resource"),
		user: model("user"),
		// What the policy tuning, classification and weekly briefing read.
		organisation: model("org"),
		enforcementPolicy: model("enforcement", { unique: [["organisationId"]], defaults: () => ({ updatedAt: now(), updatedByUserId: null }) }),
		enforcementPolicyOverride: model("override", { unique: [["databaseConfigId"]], defaults: () => ({ updatedAt: now() }) }),
		collectorPolicy: model("collectorPolicy", { unique: [["databaseConfigId"]] }),
		approvedModelsPolicy: model("approved", { unique: [["databaseConfigId"]] }),
		detectionRule: model("detectionRule"),
		aiRisk: model("risk"),
		analystCatalogEntry: model("catalog", {
			unique: [["databaseConfigId", "kind", "name"]],
			defaults: () => ({ vendor: "", category: "other", findingId: null, decidedByUserId: null, decidedAt: null, createdAt: now(), updatedAt: now() }),
		}),
		$transaction: async (ops) => Promise.all(ops),
	};
}

module.exports = { createAnalystDb, model };
