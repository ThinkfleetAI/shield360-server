// SHIELD: trusted device keys — an in-memory stand-in for the two Prisma
// models the device routes use (edgeDevice, edgeDevicePairing), with the
// filter operators they use. Unique constraints throw Prisma's P2002.
import { Prisma } from "@prisma/client";

type Row = Record<string, any>;

function matchValue(value: any, cond: any): boolean {
	if (cond === null) return value === null || value === undefined;
	if (cond instanceof Date) return value instanceof Date && value.getTime() === cond.getTime();
	if (typeof cond !== "object" || Array.isArray(cond)) return value === cond;
	for (const [op, arg] of Object.entries(cond)) {
		const v = value instanceof Date ? value.getTime() : value;
		const a = arg instanceof Date ? arg.getTime() : arg;
		if (op === "gt" && !(v !== null && v !== undefined && v > (a as number))) return false;
		if (op === "gte" && !(v !== null && v !== undefined && v >= (a as number))) return false;
		if (op === "lt" && !(v !== null && v !== undefined && v < (a as number))) return false;
		if (op === "lte" && !(v !== null && v !== undefined && v <= (a as number))) return false;
		if (op === "in" && !(arg as unknown[]).includes(value)) return false;
		if (op === "startsWith" && !(typeof value === "string" && value.startsWith(arg as string))) return false;
		if (op === "contains") {
			const insensitive = (cond as { mode?: string }).mode === "insensitive";
			const hay = String(value ?? "");
			if (!(insensitive ? hay.toLowerCase().includes(String(arg).toLowerCase()) : hay.includes(String(arg)))) return false;
		}
		if (op === "not" && matchValue(value, arg)) return false;
	}
	return true;
}

export function matches(row: Row, where: any = {}): boolean {
	for (const [key, cond] of Object.entries(where ?? {})) {
		if (key === "OR") {
			if (!(cond as any[]).some((w) => matches(row, w))) return false;
		} else if (key === "AND") {
			if (!(cond as any[]).every((w) => matches(row, w))) return false;
		} else if (key === "NOT") {
			if (matches(row, cond)) return false;
		} else if (key.includes("_") && cond && typeof cond === "object" && !Array.isArray(cond) && !(cond instanceof Date) && key.split("_").every((k) => k in (cond as Row))) {
			if (!matches(row, cond)) return false;
		} else if (!matchValue(row[key], cond)) return false;
	}
	return true;
}

function pick(row: Row, select?: Record<string, boolean>): Row {
	if (!select) return { ...row };
	const out: Row = {};
	for (const [k, on] of Object.entries(select)) if (on) out[k] = row[k];
	return out;
}

function apply(row: Row, data: Row): void {
	for (const [k, v] of Object.entries(data)) {
		if (v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date) && "increment" in v) row[k] = (row[k] ?? 0) + (v as { increment: number }).increment;
		else row[k] = v;
	}
}

function conflict(): never {
	throw new Prisma.PrismaClientKnownRequestError("Unique constraint failed", { code: "P2002", clientVersion: "test" });
}

function model(uniques: string[][], defaults: () => Row) {
	const rows: Row[] = [];
	let seq = 0;
	const sorted = (orderBy?: Row) => {
		if (!orderBy) return rows;
		const [[field, dir]] = Object.entries(orderBy);
		return [...rows].sort((a, b) => {
			const x = a[field] instanceof Date ? a[field].getTime() : a[field];
			const y = b[field] instanceof Date ? b[field].getTime() : b[field];
			return (x < y ? -1 : x > y ? 1 : 0) * (dir === "desc" ? -1 : 1);
		});
	};
	const violates = (candidate: Row, except?: Row) => uniques.some((fields) => rows.some((r) => r !== except && fields.every((f) => r[f] === candidate[f])));
	return {
		rows,
		findUnique: jest.fn(async ({ where, select }: any) => {
			const row = rows.find((r) => matches(r, where));
			return row ? pick(row, select) : null;
		}),
		findMany: jest.fn(async ({ where, select, orderBy, take }: any = {}) => sorted(orderBy).filter((r) => matches(r, where)).slice(0, take ?? Infinity).map((r) => pick(r, select))),
		count: jest.fn(async ({ where }: any = {}) => rows.filter((r) => matches(r, where)).length),
		create: jest.fn(async ({ data, select }: any) => {
			const row = { ...defaults(), id: `cl${String(++seq).padStart(10, "0")}device`, ...data };
			if (violates(row)) conflict();
			rows.push(row);
			return pick(row, select);
		}),
		update: jest.fn(async ({ where, data, select }: any) => {
			const row = rows.find((r) => matches(r, where));
			if (!row) throw new Error("not found");
			const next = { ...row };
			apply(next, data);
			if (violates(next, row)) conflict();
			apply(row, data);
			return pick(row, select);
		}),
		updateMany: jest.fn(async ({ where, data }: any) => {
			const hit = rows.filter((r) => matches(r, where));
			for (const r of hit) apply(r, data);
			return { count: hit.length };
		}),
		deleteMany: jest.fn(async ({ where }: any = {}) => {
			let n = 0;
			for (let i = rows.length - 1; i >= 0; i--) if (matches(rows[i], where)) (rows.splice(i, 1), n++);
			return { count: n };
		}),
	};
}

export function createDeviceDb() {
	const now = () => new Date();
	const edgeDevice = model([["databaseConfigId", "publicKey"]], () => ({
		userRef: "",
		label: "",
		app: "",
		routes: [],
		paths: [],
		trust: "software",
		requestsPerMinute: null,
		expiresAt: null,
		revokedAt: null,
		lastSeenAt: null,
		createdAt: now(),
		updatedAt: now(),
	}));
	const edgeDevicePairing = model([["databaseConfigId", "codeHash"]], () => ({ label: "", status: "pending", attempts: 0, deviceId: null, confirmedAt: null, createdAt: now() }));
	return { edgeDevice, edgeDevicePairing };
}
