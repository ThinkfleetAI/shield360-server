// An in-memory stand-in for the Prisma models the AI risk register uses
// (aiRisk, aiRiskSettings, databaseConfig), with enough of Prisma's query
// language — equality, in, lte, OR, contains with mode: "insensitive", null —
// and the (databaseConfigId, autoKey) unique constraint that the tests run
// the real WHERE clauses.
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
	if (cond && typeof cond === "object" && !(cond instanceof Date)) {
		const insensitive = cond.mode === "insensitive";
		const norm = (v) => (insensitive && typeof v === "string" ? v.toLowerCase() : v);
		if ("in" in cond && !cond.in.map(norm).includes(norm(value))) return false;
		if ("equals" in cond && norm(value) !== norm(cond.equals)) return false;
		if ("contains" in cond && !(typeof value === "string" && norm(value).includes(norm(cond.contains)))) return false;
		if ("lte" in cond && !(value !== null && value !== undefined && time(value) <= time(cond.lte))) return false;
		if ("gte" in cond && !(value !== null && value !== undefined && time(value) >= time(cond.gte))) return false;
		if ("not" in cond && matchField(value, cond.not)) return false;
		return true;
	}
	if (cond instanceof Date) return value instanceof Date && value.getTime() === cond.getTime();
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
		if (!matchField(row[key], cond)) return false;
	}
	return true;
}

function pick(row, select) {
	if (!row) return row;
	if (!select) return { ...row, assetKeys: [...(row.assetKeys || [])] };
	const out = {};
	for (const [key, want] of Object.entries(select)) if (want) out[key] = Array.isArray(row[key]) ? [...row[key]] : row[key];
	return out;
}

function createRiskDb({ configs = [] } = {}) {
	const risks = [];
	const settings = [];
	let seq = 0;
	const now = () => new Date();

	const defaults = (data) => ({
		id: `risk${String(++seq).padStart(8, "0")}`,
		description: "",
		status: "open",
		treatment: null,
		treatmentPlan: "",
		owner: "",
		reviewDate: null,
		assetKeys: [],
		source: "manual",
		autoKey: null,
		evidence: null,
		evidenceLastAt: null,
		acceptedByUserId: null,
		acceptedAt: null,
		acceptanceExpiresAt: null,
		acceptanceRationale: "",
		createdByUserId: null,
		updatedByUserId: null,
		createdAt: now(),
		updatedAt: now(),
		closedAt: null,
		...data,
	});
	const clash = (data) => data.autoKey && risks.some((r) => r.databaseConfigId === data.databaseConfigId && r.autoKey === data.autoKey);

	const aiRisk = {
		rows: risks,
		findMany: jest.fn(async ({ where, select, take } = {}) => {
			const found = risks.filter((r) => matches(r, where)).map((r) => pick(r, select));
			return typeof take === "number" ? found.slice(0, take) : found;
		}),
		findFirst: jest.fn(async ({ where, select } = {}) => pick(risks.find((r) => matches(r, where)) ?? null, select)),
		create: jest.fn(async ({ data, select }) => {
			if (clash(data)) throw uniqueViolation();
			const row = defaults(data);
			risks.push(row);
			return pick(row, select);
		}),
		createMany: jest.fn(async ({ data, skipDuplicates }) => {
			let count = 0;
			for (const item of data) {
				if (clash(item)) {
					if (skipDuplicates) continue;
					throw uniqueViolation();
				}
				risks.push(defaults(item));
				count += 1;
			}
			return { count };
		}),
		update: jest.fn(async ({ where, data }) => {
			const row = risks.find((r) => matches(r, where));
			if (!row) throw new Error("Record to update not found.");
			Object.assign(row, data, { updatedAt: now() });
			return pick(row);
		}),
		updateMany: jest.fn(async ({ where, data }) => {
			const rows = risks.filter((r) => matches(r, where));
			for (const row of rows) Object.assign(row, data, { updatedAt: now() });
			return { count: rows.length };
		}),
	};

	const aiRiskSettings = {
		rows: settings,
		findUnique: jest.fn(async ({ where, select }) => pick(settings.find((s) => s.databaseConfigId === where.databaseConfigId) ?? null, select)),
		upsert: jest.fn(async ({ where, create, update }) => {
			const existing = settings.find((s) => s.databaseConfigId === where.databaseConfigId);
			if (existing) return Object.assign(existing, update);
			const row = { id: `set${++seq}`, scoreThreshold: 70, lastScanAt: null, assetsAboveThreshold: [], ...create };
			settings.push(row);
			return row;
		}),
	};

	const databaseConfig = {
		findMany: jest.fn(async ({ select } = {}) => configs.filter((c) => !!c.projectId).map((c) => pick(c, select))),
	};

	return { aiRisk, aiRiskSettings, databaseConfig };
}

module.exports = { createRiskDb };
