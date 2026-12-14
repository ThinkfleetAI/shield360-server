// An in-memory stand-in for the Prisma models the data gateway's access log
// and retention job use (dataAccessRecord, legalHold, user, dataAuthorization),
// with enough of Prisma's query language (equality, null, in with
// mode "insensitive", not, lt/lte/gt/gte, AND/OR/NOT, orderBy, skip, take,
// distinct, select) that the tests exercise the real WHERE clauses rather
// than a mock's say-so.
//
// A .js file so jest's testMatch (**/__tests__/**/*.{ts,tsx}) does not treat
// it as a suite.

function cmp(a, b) {
	const x = a instanceof Date ? a.getTime() : a;
	const y = b instanceof Date ? b.getTime() : b;
	return x < y ? -1 : x > y ? 1 : 0;
}

function matchValue(value, cond) {
	if (cond === null) return value === null || value === undefined;
	if (cond instanceof Date) return value instanceof Date && value.getTime() === cond.getTime();
	if (cond && typeof cond === "object" && !Array.isArray(cond)) {
		const insensitive = cond.mode === "insensitive";
		const norm = (v) => (insensitive && typeof v === "string" ? v.toLowerCase() : v);
		if ("in" in cond && !cond.in.map(norm).includes(norm(value))) return false;
		if ("not" in cond) {
			if (cond.not === null ? value === null || value === undefined : matchValue(value, cond.not)) return false;
		}
		if ("lt" in cond && !(value !== null && value !== undefined && cmp(value, cond.lt) < 0)) return false;
		if ("lte" in cond && !(value !== null && value !== undefined && cmp(value, cond.lte) <= 0)) return false;
		if ("gt" in cond && !(value !== null && value !== undefined && cmp(value, cond.gt) > 0)) return false;
		if ("gte" in cond && !(value !== null && value !== undefined && cmp(value, cond.gte) >= 0)) return false;
		if ("equals" in cond && norm(value) !== norm(cond.equals)) return false;
		return true;
	}
	return value === cond;
}

function matches(row, where = {}) {
	for (const [key, cond] of Object.entries(where || {})) {
		if (cond === undefined) continue;
		if (key === "OR") {
			if (!cond.some((w) => matches(row, w))) return false;
			continue;
		}
		if (key === "AND") {
			if (!(Array.isArray(cond) ? cond : [cond]).every((w) => matches(row, w))) return false;
			continue;
		}
		if (key === "NOT") {
			if ((Array.isArray(cond) ? cond : [cond]).some((w) => matches(row, w))) return false;
			continue;
		}
		if (!matchValue(row[key], cond)) return false;
	}
	return true;
}

function sortRows(rows, orderBy) {
	const orders = (Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : []).flatMap((o) => Object.entries(o));
	return rows.slice().sort((a, b) => {
		for (const [key, dir] of orders) {
			const c = cmp(a[key], b[key]);
			if (c) return dir === "desc" ? -c : c;
		}
		return 0;
	});
}

function pick(row, select) {
	if (!select) return { ...row };
	const out = {};
	for (const [k, v] of Object.entries(select)) if (v) out[k] = row[k];
	return out;
}

function model(rows) {
	const findMany = async ({ where, orderBy, skip = 0, take, distinct, select } = {}) => {
		let found = sortRows(rows.filter((r) => matches(r, where)), orderBy);
		if (distinct) {
			const seen = new Set();
			found = found.filter((r) => {
				const key = distinct.map((k) => String(r[k])).join("\u0000");
				if (seen.has(key)) return false;
				seen.add(key);
				return true;
			});
		}
		found = found.slice(skip, take === undefined ? undefined : skip + take);
		return found.map((r) => pick(r, select));
	};
	return {
		rows,
		findMany: jest.fn(findMany),
		findFirst: jest.fn(async (args = {}) => (await findMany({ ...args, take: 1 }))[0] ?? null),
		findUnique: jest.fn(async ({ where, select }) => {
			const row = rows.find((r) => matches(r, where));
			return row ? pick(row, select) : null;
		}),
		count: jest.fn(async ({ where } = {}) => rows.filter((r) => matches(r, where)).length),
		deleteMany: jest.fn(async ({ where } = {}) => {
			let count = 0;
			for (let i = rows.length - 1; i >= 0; i--) {
				if (matches(rows[i], where)) {
					rows.splice(i, 1);
					count += 1;
				}
			}
			return { count };
		}),
	};
}

let seq = 0;

/** An access record with every column filled, overridable. */
function accessRecord(overrides = {}) {
	seq += 1;
	return {
		id: `rec${String(seq).padStart(8, "0")}`,
		databaseConfigId: "cfg_a",
		principalType: "agent",
		principalId: "agent_1",
		principalName: "Support bot",
		channel: "mcp",
		userId: null,
		authorizationId: "auth_1",
		purpose: "customer support",
		tableName: "customers",
		fieldsClear: ["company"],
		fieldsMasked: ["email"],
		fieldsDenied: ["phone"],
		filterFields: ["region:eq"],
		aggregate: false,
		rowCount: 3,
		outcome: "ok",
		reason: "",
		durationMs: 12,
		createdAt: new Date("2026-10-01T00:00:00Z"),
		...overrides,
	};
}

function createDataGatewayDb() {
	return {
		dataAccessRecord: model([]),
		legalHold: model([]),
		user: model([]),
		dataAuthorization: model([]),
	};
}

module.exports = { createDataGatewayDb, accessRecord, matches };
