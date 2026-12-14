// An in-memory stand-in for the Prisma models the inventory lifecycle uses
// (aiInventoryObservation, aiInventorySnapshot, aiInventoryChange,
// aiInventoryLifecycleSettings, collectorDevice) on top of the inventory's
// own fake (inventory-db.js), with enough of Prisma's query language —
// equality, in, lt/lte/gt/gte on dates, compound unique keys, orderBy and take
// — that the tests run the real WHERE clauses.
//
// A .js file so jest's testMatch (**/__tests__/**/*.{ts,tsx}) does not treat
// it as a suite.

const { createInventoryDb } = require("./inventory-db");

const COMPOUND = {
	databaseConfigId_assetKey: ["databaseConfigId", "assetKey"],
	databaseConfigId_day: ["databaseConfigId", "day"],
};

const same = (a, b) => (a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : a === b);
const cmp = (a, b) => (a instanceof Date ? a.getTime() : a) - (b instanceof Date ? b.getTime() : b);

function matchField(value, cond) {
	if (cond === null) return value === null || value === undefined;
	if (cond instanceof Date) return same(value, cond);
	if (cond && typeof cond === "object") {
		if ("in" in cond && !cond.in.some((v) => same(v, value))) return false;
		if ("not" in cond && matchField(value, cond.not)) return false;
		if ("lt" in cond && !(value !== null && value !== undefined && cmp(value, cond.lt) < 0)) return false;
		if ("lte" in cond && !(value !== null && value !== undefined && cmp(value, cond.lte) <= 0)) return false;
		if ("gt" in cond && !(value !== null && value !== undefined && cmp(value, cond.gt) > 0)) return false;
		if ("gte" in cond && !(value !== null && value !== undefined && cmp(value, cond.gte) >= 0)) return false;
		return true;
	}
	return same(value, cond);
}

function matches(row, where = {}) {
	for (const [key, cond] of Object.entries(where)) {
		if (COMPOUND[key]) {
			if (!COMPOUND[key].every((f) => same(row[f], cond[f]))) return false;
			continue;
		}
		if (!matchField(row[key], cond)) return false;
	}
	return true;
}

function pick(row, select) {
	if (!row) return row ?? null;
	if (!select) return clone(row);
	const out = {};
	for (const [key, want] of Object.entries(select)) if (want) out[key] = clone(row[key]);
	return out;
}

const clone = (v) => (v instanceof Date ? new Date(v.getTime()) : Array.isArray(v) ? v.map(clone) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clone(x)])) : v);

function order(rows, orderBy) {
	const list = Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : [];
	return [...rows].sort((a, b) => {
		for (const o of list) {
			const [field, dir] = Object.entries(o)[0];
			const c = typeof a[field] === "string" ? a[field].localeCompare(b[field]) : cmp(a[field], b[field]);
			if (c) return dir === "desc" ? -c : c;
		}
		return 0;
	});
}

function uniqueViolation() {
	const err = new Error("Unique constraint failed");
	err.code = "P2002";
	return err;
}

function table(name, { unique = [], defaults = () => ({}) } = {}) {
	const rows = [];
	let seq = 0;
	const clash = (data) => unique.length && rows.some((r) => unique.every((f) => same(r[f], data[f])));
	const make = (data) => ({ id: `${name}${++seq}`, createdAt: new Date(), updatedAt: new Date(), ...defaults(), ...clone(data) });
	return {
		rows,
		findMany: jest.fn(async ({ where, select, orderBy, take } = {}) => {
			let out = order(rows.filter((r) => matches(r, where)), orderBy);
			if (take !== undefined) out = out.slice(0, take);
			return out.map((r) => pick(r, select));
		}),
		findFirst: jest.fn(async ({ where, select, orderBy } = {}) => pick(order(rows.filter((r) => matches(r, where)), orderBy)[0] ?? null, select)),
		findUnique: jest.fn(async ({ where, select }) => pick(rows.find((r) => matches(r, where)) ?? null, select)),
		create: jest.fn(async ({ data }) => {
			if (clash(data)) throw uniqueViolation();
			const row = make(data);
			rows.push(row);
			return clone(row);
		}),
		createMany: jest.fn(async ({ data, skipDuplicates }) => {
			let count = 0;
			for (const item of data) {
				if (clash(item)) {
					if (skipDuplicates) continue;
					throw uniqueViolation();
				}
				rows.push(make(item));
				count += 1;
			}
			return { count };
		}),
		update: jest.fn(async ({ where, data }) => {
			const row = rows.find((r) => matches(r, where));
			if (!row) throw new Error("Record to update not found.");
			Object.assign(row, clone(data), { updatedAt: new Date() });
			return clone(row);
		}),
		updateMany: jest.fn(async ({ where, data }) => {
			const hit = rows.filter((r) => matches(r, where));
			for (const row of hit) Object.assign(row, clone(data), { updatedAt: new Date() });
			return { count: hit.length };
		}),
		upsert: jest.fn(async ({ where, create, update }) => {
			const existing = rows.find((r) => matches(r, where));
			if (existing) {
				Object.assign(existing, clone(update), { updatedAt: new Date() });
				return clone(existing);
			}
			const row = make(create);
			rows.push(row);
			return clone(row);
		}),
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

/**
 * `configs`: [{ id, projectId, organisationId }]. `devices`: collector device
 * rows ({ id, databaseConfigId, hostname, lastSeenAt, enrolledAt, revokedAt }).
 */
function createLifecycleDb({ configs = [], devices = [] } = {}) {
	const base = createInventoryDb({ configs: configs.map((c) => ({ id: c.id, projectId: c.projectId, project: c.organisationId ? { organisationId: c.organisationId } : null })) });
	const db = {
		...base,
		aiInventoryObservation: table("obs", { unique: ["databaseConfigId", "assetKey"], defaults: () => ({ sources: [], devices: [] }) }),
		aiInventorySnapshot: table("snap", { unique: ["databaseConfigId", "day"] }),
		aiInventoryChange: table("chg"),
		aiInventoryLifecycleSettings: table("set", { unique: ["organisationId"] }),
		collectorDevice: table("dev"),
	};
	for (const d of devices) db.collectorDevice.rows.push({ ...d });
	db.databaseConfig.findUnique = jest.fn(async ({ where, select }) => {
		const c = configs.find((x) => x.id === where.id);
		if (!c) return null;
		const row = { id: c.id, projectId: c.projectId, project: c.organisationId ? { organisationId: c.organisationId } : null };
		return select?.project ? { project: row.project } : row;
	});
	db.$transaction = jest.fn(async (ops) => (typeof ops === "function" ? ops(db) : Promise.all(ops)));
	return db;
}

module.exports = { createLifecycleDb };
