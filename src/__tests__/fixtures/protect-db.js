// SHIELD: Shield Protect — the models the gateway boundary reads and writes on
// every tool call, for suites that mock prisma model by model. Observe mode
// (the default for an environment that never set one) and empty policies, so
// a suite about something else sees the gateway behave as it did before
// Protect; the action ledger and reservations are kept in memory so a test
// can look at them.
function protectModels() {
	const actions = [];
	const reservations = [];
	let n = 0;
	const models = {
		gatewayProtectSettings: { findUnique: jest.fn(async () => null), upsert: jest.fn() },
		agentActionPolicy: { findMany: jest.fn(async () => []), count: jest.fn(async () => 0), create: jest.fn(), update: jest.fn(), findFirst: jest.fn(), deleteMany: jest.fn() },
		gatewayAction: {
			rows: actions,
			create: jest.fn(async ({ data }) => {
				const row = { id: `act_${++n}`, ...data };
				actions.push(row);
				return { id: row.id };
			}),
			updateMany: jest.fn(async ({ where, data }) => {
				const hit = actions.filter((r) => r.id === where.id && (!where.status || r.status === where.status));
				hit.forEach((r) => Object.assign(r, data));
				return { count: hit.length };
			}),
			findFirst: jest.fn(async ({ where }) => actions.find((r) => r.id === where.id) ?? null),
			findMany: jest.fn(async () => actions),
			groupBy: jest.fn(async () => []),
		},
		gatewayActionReservation: {
			rows: reservations,
			create: jest.fn(async ({ data }) => {
				reservations.push({ id: `res_${++n}`, released: false, ...data });
				return {};
			}),
			aggregate: jest.fn(async ({ where }) => ({
				_sum: {
					amount: reservations
						.filter((r) => r.policyId === where.policyId && r.limitKey === where.limitKey && !r.released && (!where.agentId || r.agentId === where.agentId) && (!where.createdAt?.gte || r.createdAt >= where.createdAt.gte))
						.reduce((s, r) => s + r.amount, 0),
				},
			})),
			updateMany: jest.fn(async () => ({ count: 0 })),
		},
		$executeRaw: jest.fn(async () => 0),
	};
	// The transaction client is the whole mocked prisma (every model the suite
	// declared), as a real transaction would be — resolved at call time, after
	// jest has registered the mock this object is spread into.
	models.$transaction = jest.fn(async (fn) => fn(require("@/lib/prisma").default));
	return models;
}
module.exports = { protectModels };
