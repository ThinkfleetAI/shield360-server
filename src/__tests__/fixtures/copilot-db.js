// SHIELD: Copilot integration — a small in-memory stand-in for the Prisma
// models the OAuth and approval code uses: equality, null, { in }, { not },
// { lt }, { gt }, { lte }, { equals }, OR, NOT, orderBy on one date field.
//
// A .js file so jest's testMatch (**/__tests__/**/*.{ts,tsx}) does not treat
// it as a suite.

function matchValue(value, cond) {
	if (cond && typeof cond === "object" && !(cond instanceof Date) && !Array.isArray(cond)) {
		if ("in" in cond) return cond.in.includes(value);
		if ("not" in cond) return cond.not === null ? value !== null && value !== undefined : value !== cond.not;
		if ("lt" in cond) return value instanceof Date && value < cond.lt;
		if ("gt" in cond) return value instanceof Date && value > cond.gt;
		if ("lte" in cond) return value instanceof Date && value <= cond.lte;
		if ("equals" in cond) {
			if (typeof cond.equals === "object" && cond.equals !== null) return JSON.stringify(value) === JSON.stringify(cond.equals);
			return String(value).toLowerCase() === String(cond.equals).toLowerCase();
		}
		return false;
	}
	if (cond instanceof Date) return value instanceof Date && value.getTime() === cond.getTime();
	if (cond === null) return value === null || value === undefined;
	return value === cond;
}

function matches(row, where = {}) {
	return Object.entries(where || {}).every(([key, cond]) => {
		if (key === "OR") return cond.some((w) => matches(row, w));
		if (key === "NOT") return !matches(row, cond);
		return matchValue(row[key], cond);
	});
}

let seq = 0;

function fakeModel(defaults = {}) {
	const rows = [];
	return {
		rows,
		create: jest.fn(async ({ data }) => {
			const row = { id: `id${++seq}`, createdAt: new Date(Date.now() + seq), updatedAt: new Date(), ...defaults, ...data };
			rows.push(row);
			return { ...row };
		}),
		findUnique: jest.fn(async ({ where }) => {
			const row = rows.find((r) => matches(r, where));
			return row ? { ...row } : null;
		}),
		findFirst: jest.fn(async ({ where, orderBy } = {}) => {
			let found = rows.filter((r) => matches(r, where));
			if (orderBy) {
				const [key, dir] = Object.entries(orderBy)[0];
				found = [...found].sort((a, b) => (a[key].getTime() - b[key].getTime()) * (dir === "desc" ? -1 : 1));
			}
			return found[0] ? { ...found[0] } : null;
		}),
		findMany: jest.fn(async ({ where } = {}) => rows.filter((r) => matches(r, where)).map((r) => ({ ...r }))),
		updateMany: jest.fn(async ({ where, data }) => {
			const hit = rows.filter((r) => matches(r, where));
			for (const r of hit) Object.assign(r, data, { updatedAt: new Date() });
			return { count: hit.length };
		}),
		deleteMany: jest.fn(async ({ where } = {}) => {
			const hit = rows.filter((r) => matches(r, where));
			for (const r of hit) rows.splice(rows.indexOf(r), 1);
			return { count: hit.length };
		}),
		count: jest.fn(async ({ where } = {}) => rows.filter((r) => matches(r, where)).length),
	};
}

module.exports = { fakeModel, matches };
