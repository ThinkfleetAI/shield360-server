// An in-memory stand-in for the Prisma models the AI inventory uses
// (aiInventoryRecord, aiInventoryScan, databaseConfig), with enough of
// Prisma's query language — equality, in, OR, contains/equals with
// mode: "insensitive", the (databaseConfigId, assetKey) compound key and its
// unique constraint — that the tests run the real WHERE clauses.
//
// A .js file so jest's testMatch (**/__tests__/**/*.{ts,tsx}) does not treat
// it as a suite.

function uniqueViolation() {
	const err = new Error("Unique constraint failed");
	err.code = "P2002";
	return err;
}

function matchField(value, cond) {
	if (cond === null) return value === null || value === undefined;
	if (cond && typeof cond === "object" && !(cond instanceof Date)) {
		const insensitive = cond.mode === "insensitive";
		const norm = (v) => (insensitive && typeof v === "string" ? v.toLowerCase() : v);
		if ("in" in cond && !cond.in.map(norm).includes(norm(value))) return false;
		if ("equals" in cond && norm(value) !== norm(cond.equals)) return false;
		if ("contains" in cond && !(typeof value === "string" && norm(value).includes(norm(cond.contains)))) return false;
		if ("not" in cond && matchField(value, cond.not)) return false;
		return true;
	}
	if (cond instanceof Date) return value instanceof Date && value.getTime() === cond.getTime();
	return value === cond;
}

function matches(row, where = {}) {
	for (const [key, cond] of Object.entries(where)) {
		if (key === "OR") {
			if (!cond.some((part) => matches(row, part))) return false;
			continue;
		}
		if (key === "AND") {
			if (!cond.every((part) => matches(row, part))) return false;
			continue;
		}
		if (key === "databaseConfigId_assetKey") {
			if (row.databaseConfigId !== cond.databaseConfigId || row.assetKey !== cond.assetKey) return false;
			continue;
		}
		if (key === "project" && cond && typeof cond === "object") {
			if (!row.project || !matches(row.project, cond)) return false;
			continue;
		}
		if (!matchField(row[key], cond)) return false;
	}
	return true;
}

function pick(row, select) {
	if (!row) return row;
	if (!select) return { ...row };
	const out = {};
	for (const [key, want] of Object.entries(select)) {
		if (!want) continue;
		if (typeof want === "object" && want.select) out[key] = pick(row[key], want.select);
		else out[key] = row[key];
	}
	return out;
}

function createInventoryDb({ configs = [] } = {}) {
	const records = [];
	const scans = [];
	let seq = 0;
	const now = () => new Date();

	const recordDefaults = (data) => ({
		id: `rec${++seq}`,
		owner: "",
		riskRating: null,
		riskRationale: "",
		notes: "",
		reviewedAt: null,
		businessOwner: "",
		purpose: "",
		useCase: "",
		statusOverride: null,
		decidedByUserId: null,
		decidedAt: null,
		conditions: "",
		decisionExpiresAt: null,
		detectedAt: null,
		updatedByUserId: null,
		createdAt: now(),
		updatedAt: now(),
		...data,
	});

	const aiInventoryRecord = {
		rows: records,
		findMany: jest.fn(async ({ where, select } = {}) => records.filter((r) => matches(r, where)).map((r) => pick(r, select))),
		findUnique: jest.fn(async ({ where, select }) => pick(records.find((r) => matches(r, where)) ?? null, select)),
		create: jest.fn(async ({ data, select }) => {
			if (records.some((r) => r.databaseConfigId === data.databaseConfigId && r.assetKey === data.assetKey)) throw uniqueViolation();
			const row = recordDefaults(data);
			records.push(row);
			return pick(row, select);
		}),
		createMany: jest.fn(async ({ data, skipDuplicates }) => {
			let count = 0;
			for (const item of data) {
				if (records.some((r) => r.databaseConfigId === item.databaseConfigId && r.assetKey === item.assetKey)) {
					if (skipDuplicates) continue;
					throw uniqueViolation();
				}
				records.push(recordDefaults(item));
				count += 1;
			}
			return { count };
		}),
		upsert: jest.fn(async ({ where, create, update, select }) => {
			const existing = records.find((r) => matches(r, where));
			if (existing) {
				Object.assign(existing, update, { updatedAt: now() });
				return pick(existing, select);
			}
			const row = recordDefaults(create);
			records.push(row);
			return pick(row, select);
		}),
		update: jest.fn(async ({ where, data }) => {
			const row = records.find((r) => matches(r, where));
			if (!row) throw new Error("Record to update not found.");
			Object.assign(row, data, { updatedAt: now() });
			return { ...row };
		}),
	};

	const aiInventoryScan = {
		rows: scans,
		findUnique: jest.fn(async ({ where }) => scans.find((s) => s.databaseConfigId === where.databaseConfigId) ?? null),
		upsert: jest.fn(async ({ where, create, update }) => {
			const existing = scans.find((s) => s.databaseConfigId === where.databaseConfigId);
			if (existing) return Object.assign(existing, update);
			const row = { id: `scan${++seq}`, ...create };
			scans.push(row);
			return row;
		}),
		update: jest.fn(async ({ where, data }) => {
			const row = scans.find((s) => s.databaseConfigId === where.databaseConfigId);
			if (!row) throw new Error("Record to update not found.");
			return Object.assign(row, data);
		}),
	};

	const databaseConfig = {
		findMany: jest.fn(async ({ where, select } = {}) =>
			configs
				.filter((c) => {
					if (where?.projectId?.not === null && !c.projectId) return false;
					if (where?.project?.organisationId && c.project?.organisationId !== where.project.organisationId) return false;
					return true;
				})
				.map((c) => pick(c, select))
		),
	};

	return { aiInventoryRecord, aiInventoryScan, databaseConfig };
}

module.exports = { createInventoryDb };
