// An in-memory stand-in for the Prisma models third-party vendor oversight
// uses (aiVendor, vendorProcurementStandard, complianceFinding,
// databaseConfig), with enough of Prisma's query language — equality, in,
// notIn, lt, null — and the unique constraints (databaseConfigId + vendorKey,
// organisationId + version) that the tests run the real WHERE clauses.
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
	if (cond && typeof cond === "object") {
		if ("in" in cond && !cond.in.includes(value)) return false;
		if ("notIn" in cond && cond.notIn.includes(value)) return false;
		if ("lt" in cond && !(value !== null && value !== undefined && time(value) < time(cond.lt))) return false;
		return true;
	}
	return value === cond;
}

const matches = (row, where = {}) => Object.entries(where || {}).every(([key, cond]) => matchField(row[key], cond));

function pick(row, select) {
	if (!row) return null;
	const copy = { ...row };
	for (const [k, v] of Object.entries(copy)) if (Array.isArray(v)) copy[k] = [...v];
	if (!select) return copy;
	const out = {};
	for (const [key, want] of Object.entries(select)) if (want === true) out[key] = copy[key];
	return out;
}

function table({ rows, defaults, unique, prefix }) {
	let seq = 0;
	const clash = (data, except) => unique.length && rows.some((r) => r !== except && unique.every((k) => r[k] === data[k]));
	const sorted = (list, orderBy) => {
		const orders = Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : [];
		return [...list].sort((a, b) => {
			for (const o of orders) {
				const [k, dir] = Object.entries(o)[0];
				const x = time(a[k]);
				const y = time(b[k]);
				if (x === y) continue;
				return (x < y ? -1 : 1) * (dir === "desc" ? -1 : 1);
			}
			return 0;
		});
	};
	return {
		rows,
		findMany: jest.fn(async ({ where, select, orderBy, take } = {}) => {
			const found = sorted(rows.filter((r) => matches(r, where)), orderBy).map((r) => pick(r, select));
			return typeof take === "number" ? found.slice(0, take) : found;
		}),
		findFirst: jest.fn(async ({ where, select } = {}) => pick(rows.find((r) => matches(r, where)) ?? null, select)),
		findUnique: jest.fn(async ({ where, select } = {}) => pick(rows.find((r) => matches(r, where)) ?? null, select)),
		create: jest.fn(async ({ data }) => {
			if (clash(data)) throw uniqueViolation();
			const now = new Date();
			const row = { id: `${prefix}${String(++seq).padStart(10, "0")}`, createdAt: now, updatedAt: now, ...defaults(), ...data };
			rows.push(row);
			return pick(row);
		}),
		updateMany: jest.fn(async ({ where, data }) => {
			const hit = rows.filter((r) => matches(r, where));
			for (const r of hit) Object.assign(r, data, { updatedAt: new Date() });
			return { count: hit.length };
		}),
		deleteMany: jest.fn(async ({ where }) => {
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

const vendorDefaults = () => ({
	origin: "manual",
	professionalService: "",
	material: false,
	status: "active",
	statusReason: "",
	services: "",
	relationshipOwner: "",
	assetKeys: [],
	systems: [],
	contractStart: null,
	contractEnd: null,
	renewalDate: null,
	autoRenews: false,
	auditRights: null,
	regulatoryCooperation: null,
	dataUseRestrictions: null,
	modelChangeNotice: null,
	subcontractorsDisclosed: null,
	subcontractors: "",
	questionnaireDate: null,
	questionnaireResult: null,
	assuranceReports: [],
	modelDocsReceivedAt: null,
	validationEvidenceAt: null,
	insuranceCoverage: "",
	insuranceExpiresAt: null,
	riskRating: null,
	riskReason: "",
	reviewCadenceMonths: 12,
	lastReviewedAt: null,
	nextReviewAt: null,
	findingIds: [],
	documents: [],
	reviewAlertedFor: null,
	expiryAlertedFor: null,
	createdByUserId: null,
	updatedByUserId: null,
});

const standardDefaults = () => ({
	status: "draft",
	requirements: [],
	materialOnly: false,
	questionnaireMaxAgeMonths: 12,
	expiringWithinDays: 60,
	summary: "",
	documentName: "",
	documentLocation: "",
	effectiveDate: null,
	draftedByUserId: null,
	approvedByUserId: null,
	approvedAt: null,
});

/**
 * `configs`: [{ id, organisationId, projectId }]; `findings`: [{ id, databaseConfigId, … }].
 */
function createVendorsDb({ configs = [], findings = [] } = {}) {
	const aiVendor = table({ rows: [], defaults: vendorDefaults, unique: ["databaseConfigId", "vendorKey"], prefix: "vnd" });
	const vendorProcurementStandard = table({ rows: [], defaults: standardDefaults, unique: ["organisationId", "version"], prefix: "std" });
	const complianceFinding = table({ rows: findings.map((f) => ({ title: "", severity: "medium", status: "open", dueDate: new Date("2026-12-01"), createdAt: new Date(), ...f })), defaults: () => ({}), unique: [], prefix: "fnd" });
	const place = (c) => ({ id: c.id, projectId: c.projectId ?? `prj_${c.id}`, project: c.organisationId ? { organisationId: c.organisationId } : null });
	// The vendor rows answer the reminders' nested select of their config's place.
	const withPlace = (rows) => rows.map((r) => ({ ...r, databaseConfig: place(configs.find((c) => c.id === r.databaseConfigId) ?? { id: r.databaseConfigId }) }));
	const vendorFindMany = aiVendor.findMany;
	aiVendor.findMany = jest.fn(async (args = {}) => {
		const rows = await vendorFindMany(args);
		if (!args.select?.databaseConfig) return rows;
		const ids = rows.map((r) => r.id);
		return withPlace(aiVendor.rows.filter((r) => ids.includes(r.id))).map((r) => {
			const out = {};
			for (const k of Object.keys(args.select)) out[k] = r[k];
			return out;
		});
	});
	const databaseConfig = {
		findUnique: jest.fn(async ({ where }) => {
			const c = configs.find((x) => x.id === where.id);
			return c ? place(c) : null;
		}),
	};
	return { aiVendor, vendorProcurementStandard, complianceFinding, databaseConfig };
}

module.exports = { createVendorsDb };
