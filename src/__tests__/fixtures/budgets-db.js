// The alerts fixture's in-memory Prisma, with the models the budgets code
// reads and writes: budgets, organisations (their zone), memberships and the
// alert tables budget alerts land in.
//
// A .js file so jest's testMatch does not treat it as a suite.

const { createAlertsDb, model } = require("./alerts-db");

function createBudgetsDb() {
	const db = createAlertsDb();
	db.budget = model("budget", {
		prefix: "bud",
		defaults: () => ({
			scopeValue: null,
			scopeLabel: null,
			basis: "charged",
			thresholds: [50, 80, 100],
			ownerUserId: null,
			enabled: true,
			status: "no_data",
			snapshot: null,
			alertState: {},
			lastEvaluatedAt: null,
			lastError: null,
			lockedUntil: null,
			createdByUserId: null,
			enforcement: {},
			createdAt: new Date(),
			updatedAt: new Date(),
		}),
	});
	// SHIELD: budget enforcement — override requests, with their budget.
	db.budgetOverride = model("budgetOverride", {
		prefix: "ovr",
		defaults: () => ({
			subjectPerson: null,
			status: "pending",
			decidedByUserId: null,
			decidedAt: null,
			decisionNote: null,
			startsAt: null,
			expiresAt: null,
			createdAt: new Date(),
			updatedAt: new Date(),
		}),
		relations: { budget: (row) => db.budget.rows.find((b) => b.id === row.budgetId) || null },
	});
	// SHIELD: chargeback.
	db.costCentreMapping = model("costCentreMapping", { prefix: "map", unique: [["organisationId", "kind", "value"]], defaults: () => ({ createdAt: new Date() }) });
	db.costCentre = model("costCentre", {
		prefix: "cc",
		unique: [["organisationId", "code"]],
		defaults: () => ({ ownerUserId: null, createdAt: new Date(), updatedAt: new Date() }),
		relations: { mappings: (row) => db.costCentreMapping.rows.filter((x) => x.costCentreId === row.id) },
	});
	// Deleting a cost centre cascades to its mappings, as the foreign key does.
	const deleteCentres = db.costCentre.deleteMany;
	db.costCentre.deleteMany = async (args = {}) => {
		const ids = (await db.costCentre.findMany({ where: args.where })).map((c) => c.id);
		await db.costCentreMapping.deleteMany({ where: { costCentreId: { in: ids } } });
		return deleteCentres(args);
	};
	db.costAllocationRule = model("costAllocationRule", { prefix: "rule", defaults: () => ({ projectId: null, enabled: true, createdAt: new Date(), updatedAt: new Date() }) });
	db.chargebackSettings = model("chargebackSettings", { defaults: () => ({ mode: "showback", updatedByUserId: null, updatedAt: new Date() }) });
	// SHIELD: vendor spend limits, and the changes syncs noticed.
	db.vendorSpendLimit = model("vendorSpendLimit", {
		prefix: "vsl",
		unique: [["databaseConfigId", "connectorId", "scopeType", "scopeId", "period"]],
		defaults: () => ({
			subjectName: null,
			currency: "USD",
			origin: "",
			originDetail: null,
			spent: null,
			spentAt: null,
			resetsAt: null,
			firstSeenAt: new Date(),
			changedAt: new Date(),
			removedAt: null,
			alertState: {},
		}),
	});
	db.vendorSpendLimitChange = model("vendorSpendLimitChange", {
		prefix: "vslc",
		defaults: () => ({ amountBefore: null, amountAfter: null, originBefore: null, originAfter: null, previousSyncAt: null, detectedAt: new Date() }),
		relations: { limit: (row) => db.vendorSpendLimit.rows.find((l) => l.id === row.limitId) || null },
	});
	// Deleting a limit cascades to its changes, as the foreign key does.
	const deleteLimits = db.vendorSpendLimit.deleteMany;
	db.vendorSpendLimit.deleteMany = async (args = {}) => {
		const ids = (await db.vendorSpendLimit.findMany({ where: args.where })).map((l) => l.id);
		await db.vendorSpendLimitChange.deleteMany({ where: { limitId: { in: ids } } });
		return deleteLimits(args);
	};
	// A batch (an array of queries, already run here) or an interactive transaction.
	db.$transaction = async (work) => (Array.isArray(work) ? Promise.all(work) : work(db));
	db.organisation = model("organisation", { defaults: () => ({ timezone: null }) });
	db.organisationUser = model("organisationUser");
	// organisationUser selects `user: { select: { id, email, name } }`: resolve it from users.
	const findMembers = db.organisationUser.findMany;
	db.organisationUser.findMany = async (args = {}) => {
		const rows = await findMembers({ where: args.where });
		return rows.map((row) => ({ user: db.user.rows.find((u) => u.id === row.userId) || null }));
	};
	return db;
}

module.exports = { createBudgetsDb };
