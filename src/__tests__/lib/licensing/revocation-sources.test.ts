/**
 * @jest-environment node
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// SHIELD: licensing — where a self-hosted install gets signed revocation
// lists: the image file, an upload, and the online refresh that runs only
// when SHIELD360_LICENSE_REVOCATION_URL is set. Newest wins, older never
// replaces newer, bad lists are ignored and reported, and a listed licence
// turns the install's status to invalid / revoked.

jest.mock("@/lib/licensing/keys", () => {
	const { makeTestKeys } = require("../../../../test-support/licensing");
	const keys = makeTestKeys();
	return { LICENSE_PUBLIC_KEYS: { [keys.kid]: keys.publicSpki }, REVOKED_LICENSE_IDS: new Set(["lic_builtin"]), __testKeys: keys };
});

type Row = { token: string | null; sequence: number | null; source: "upload" | "online" | null; updatedAt: Date | null; refreshedAt: Date | null; refreshError: string | null };
const mockDb = {
	revocations: null as Row | null,
	stored: null as null | { token: string; licenseId: string; uploadedByUserId: string | null; uploadedAt: Date },
	firstLicensedAt: null as Date | null,
	failReads: false,
};
const emptyRow = (): Row => ({ token: null, sequence: null, source: null, updatedAt: null, refreshedAt: null, refreshError: null });

jest.mock("@/lib/licensing/store", () => ({
	readStoredRevocations: jest.fn(async () => {
		if (mockDb.failReads) throw new Error("db down");
		return mockDb.revocations ? { ...mockDb.revocations } : null;
	}),
	saveStoredRevocations: jest.fn(async (input: { token: string; sequence: number; source: "upload" | "online"; now?: Date }) => {
		const row = mockDb.revocations ?? emptyRow();
		if (row.sequence !== null && row.sequence >= input.sequence) return false;
		mockDb.revocations = { ...row, token: input.token, sequence: input.sequence, source: input.source, updatedAt: input.now ?? new Date() };
		return true;
	}),
	recordRevocationRefresh: jest.fn(async (now: Date, error: string | null) => {
		mockDb.revocations = { ...(mockDb.revocations ?? emptyRow()), refreshedAt: now, refreshError: error };
	}),
	readStoredLicense: jest.fn(async () => mockDb.stored),
	readStoredAddOns: jest.fn(async () => []),
	readPlatformState: jest.fn(async () => ({ firstStartedWithoutLicenseAt: null, firstLicensedAt: mockDb.firstLicensedAt })),
	recordStartedWithoutLicense: jest.fn(async (now: Date) => now),
	recordLicensed: jest.fn(async (now: Date) => {
		mockDb.firstLicensedAt = mockDb.firstLicensedAt ?? now;
		return mockDb.firstLicensedAt;
	}),
	countSeatsUsed: jest.fn(async () => 1),
	deploymentIdOf: jest.fn(async () => "s360d_test"),
}));

import * as keysModule from "@/lib/licensing/keys";
import { loadRevocations, refreshRevocations, REFRESH_INTERVAL_MS } from "@/lib/licensing/revocation-sources";
import { evaluateLicenseStatus, stateAllowsChange } from "@/lib/licensing/status";
import { DAY, makeLicense, makeRevocations, makeTestKeys, type TestKeys } from "../../../../test-support/licensing";

const keys = (keysModule as unknown as { __testKeys: TestKeys }).__testKeys;
const NOW = Date.parse("2026-10-15T12:00:00.000Z");
const URL_ENV = "https://licences.example.test/api/licenses/revocations";
let dir: string;

// The jest Response polyfill is not a full fetch Response; this is all the refresh reads.
const textResponse = (body: string, status = 200) => ({ ok: status >= 200 && status < 300, status, text: async () => body }) as unknown as Response;

beforeEach(() => {
	Object.assign(mockDb, { revocations: null, stored: null, firstLicensedAt: null, failReads: false });
	dir = mkdtempSync(join(tmpdir(), "s360r-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const imageEnv = (contents: string | null): Record<string, string> => {
	const path = join(dir, "revocations.s360r");
	if (contents !== null) writeFileSync(path, contents);
	return { SHIELD360_LICENSE_REVOCATION_FILE: path };
};

describe("loadRevocations", () => {
	it("has only the built-in ids when there is no list anywhere", async () => {
		const { revoked, status } = await loadRevocations({}, { now: NOW });
		expect(Array.from(revoked)).toEqual(["lic_builtin"]);
		expect(status).toEqual({ builtIn: 1, list: null, problems: [], online: { enabled: false, lastCheckedAt: null } });
	});

	it("treats a missing or empty image file as no list, not a problem", async () => {
		expect((await loadRevocations(imageEnv(null), { now: NOW })).status.problems).toEqual([]);
		expect((await loadRevocations(imageEnv("\n"), { now: NOW })).status.problems).toEqual([]);
	});

	it("merges the image's list with the built-in ids", async () => {
		const { revoked, status } = await loadRevocations(imageEnv(makeRevocations(keys, { revoked: ["lic_listed"] }, NOW)), { now: NOW });
		expect(Array.from(revoked).sort()).toEqual(["lic_builtin", "lic_listed"]);
		expect(status.list).toMatchObject({ source: "image", sequence: NOW, count: 1, kid: keys.kid });
	});

	it("ignores and reports an image list with a bad signature or an unknown kid", async () => {
		const forged = makeRevocations(makeTestKeys(keys.kid), { revoked: [] }, NOW);
		const bad = await loadRevocations(imageEnv(forged), { now: NOW });
		expect(bad.status.list).toBeNull();
		expect(bad.status.problems).toEqual([{ source: "image", reason: "bad_signature" }]);
		const stranger = await loadRevocations(imageEnv(makeRevocations(makeTestKeys("unknown-kid"), {}, NOW)), { now: NOW });
		expect(stranger.status.problems).toEqual([{ source: "image", reason: "unknown_key" }]);
		expect(Array.from(stranger.revoked)).toEqual(["lic_builtin"]);
	});

	it("uses the newest of the image and the uploaded list", async () => {
		const env = imageEnv(makeRevocations(keys, { revoked: ["lic_image"] }, NOW - DAY));
		mockDb.revocations = { ...emptyRow(), token: makeRevocations(keys, { revoked: ["lic_upload"] }, NOW), sequence: NOW, source: "upload" };
		const newer = await loadRevocations(env, { now: NOW });
		expect(newer.status.list).toMatchObject({ source: "upload", sequence: NOW });
		expect(newer.revoked.has("lic_upload")).toBe(true);
		// An older upload loses to a newer image: rolling back is not possible.
		mockDb.revocations = { ...emptyRow(), token: makeRevocations(keys, { revoked: [] }, NOW - 2 * DAY), sequence: NOW - 2 * DAY, source: "upload" };
		const older = await loadRevocations(env, { now: NOW });
		expect(older.status.list).toMatchObject({ source: "image" });
		expect(older.revoked.has("lic_image")).toBe(true);
	});

	it("still applies the image list when Postgres cannot be read, and says so", async () => {
		mockDb.failReads = true;
		const { revoked, status } = await loadRevocations(imageEnv(makeRevocations(keys, { revoked: ["lic_image"] }, NOW)), { now: NOW });
		expect(revoked.has("lic_image")).toBe(true);
		expect(status.problems).toEqual([{ source: "upload", reason: "unreadable" }]);
	});
});

describe("online refresh", () => {
	it("never fetches when SHIELD360_LICENSE_REVOCATION_URL is unset", async () => {
		const fetchImpl = jest.fn();
		await loadRevocations({}, { now: NOW, fetchImpl });
		expect(await refreshRevocations({}, { fetchImpl })).toEqual({ checked: false, saved: false, error: null });
		expect(fetchImpl).not.toHaveBeenCalled();
	});

	it("fetches when set, with a bare GET, verifies and stores a newer list", async () => {
		const list = makeRevocations(keys, { revoked: ["lic_online"] }, NOW);
		const fetchImpl = jest.fn(async () => textResponse(`${list}\n`));
		const { revoked, status } = await loadRevocations({ SHIELD360_LICENSE_REVOCATION_URL: URL_ENV }, { now: NOW, fetchImpl });
		expect(fetchImpl).toHaveBeenCalledTimes(1);
		const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe(URL_ENV);
		expect(init.method).toBe("GET");
		expect(init.credentials).toBe("omit");
		// Nothing that identifies the install: no cookie, no authorization, no deployment id.
		expect(init.headers).toEqual({ accept: "text/plain" });
		expect(init.body).toBeUndefined();
		expect(revoked.has("lic_online")).toBe(true);
		expect(status.list).toMatchObject({ source: "online", sequence: NOW });
		expect(status.online).toEqual({ enabled: true, lastCheckedAt: new Date(NOW).toISOString() });
	});

	it("checks at most once a day", async () => {
		const fetchImpl = jest.fn(async () => textResponse(makeRevocations(keys, {}, NOW)));
		const env = { SHIELD360_LICENSE_REVOCATION_URL: URL_ENV };
		await loadRevocations(env, { now: NOW, fetchImpl });
		await loadRevocations(env, { now: NOW + REFRESH_INTERVAL_MS - 1, fetchImpl });
		expect(fetchImpl).toHaveBeenCalledTimes(1);
		await loadRevocations(env, { now: NOW + REFRESH_INTERVAL_MS, fetchImpl });
		expect(fetchImpl).toHaveBeenCalledTimes(2);
	});

	it("ignores and reports a fetched list that does not verify", async () => {
		const fetchImpl = jest.fn(async () => textResponse(makeRevocations(makeTestKeys(keys.kid), { revoked: [] }, NOW)));
		const { status } = await loadRevocations({ SHIELD360_LICENSE_REVOCATION_URL: URL_ENV }, { now: NOW, fetchImpl });
		expect(status.list).toBeNull();
		expect(status.problems).toEqual([{ source: "online", reason: "bad_signature" }]);
		expect(mockDb.revocations?.token).toBeNull();
	});

	it("does not let a fetched older list replace a newer one", async () => {
		const newer = makeRevocations(keys, { revoked: ["lic_newer"] }, NOW);
		mockDb.revocations = { ...emptyRow(), token: newer, sequence: NOW, source: "upload", refreshedAt: null };
		const fetchImpl = jest.fn(async () => textResponse(makeRevocations(keys, { revoked: [] }, NOW - DAY)));
		const { revoked, status } = await loadRevocations({ SHIELD360_LICENSE_REVOCATION_URL: URL_ENV }, { now: NOW, fetchImpl });
		expect(fetchImpl).toHaveBeenCalledTimes(1);
		expect(mockDb.revocations?.token).toBe(newer);
		expect(revoked.has("lic_newer")).toBe(true);
		expect(status.problems).toEqual([]);
	});

	it("reports an unreachable URL and an invalid one without failing", async () => {
		const down = jest.fn(async () => {
			throw new Error("ECONNREFUSED");
		});
		expect((await loadRevocations({ SHIELD360_LICENSE_REVOCATION_URL: URL_ENV }, { now: NOW, fetchImpl: down })).status.problems).toEqual([
			{ source: "online", reason: "fetch_failed" },
		]);
		mockDb.revocations = null;
		const fetchImpl = jest.fn();
		const invalid = await loadRevocations({ SHIELD360_LICENSE_REVOCATION_URL: "file:///etc/passwd" }, { now: NOW, fetchImpl });
		expect(fetchImpl).not.toHaveBeenCalled();
		expect(invalid.status.problems).toEqual([{ source: "online", reason: "invalid_url" }]);
		const status500 = await refreshRevocations({ SHIELD360_LICENSE_REVOCATION_URL: URL_ENV }, { fetchImpl: async () => textResponse("", 500) });
		expect(status500.error).toBe("fetch_failed");
	});
});

describe("license status", () => {
	const env = (extra: Record<string, string> = {}) => ({ SHIELD360_DEPLOYMENT: "self-hosted", ...extra });

	it("turns a license on the list invalid / revoked, read-only once it has been licensed", async () => {
		const token = makeLicense(keys, { licenseId: "lic_customer" }, NOW);
		mockDb.stored = { token, licenseId: "lic_customer", uploadedByUserId: null, uploadedAt: new Date(NOW) };
		const before = await evaluateLicenseStatus(env(), NOW);
		expect(before.state).toBe("valid");
		expect(before.revocations).toMatchObject({ builtIn: 1, list: null });

		mockDb.revocations = { ...emptyRow(), token: makeRevocations(keys, { revoked: ["lic_customer"] }, NOW), sequence: NOW, source: "upload" };
		const after = await evaluateLicenseStatus(env(), NOW + 1000);
		expect(after).toMatchObject({ state: "invalid", reason: "revoked", daysLeft: 0, license: { licenseId: "lic_customer" } });
		expect(after.revocations?.list).toMatchObject({ source: "upload", count: 1 });
		expect(stateAllowsChange(after)).toBe(false);
		// Licence ids from the list are never echoed back.
		expect(JSON.stringify(after.revocations)).not.toContain("lic_customer");
	});

	it("keeps the first-install grace for a revoked license on an install never licensed", async () => {
		const token = makeLicense(keys, { licenseId: "lic_customer" }, NOW);
		mockDb.stored = { token, licenseId: "lic_customer", uploadedByUserId: null, uploadedAt: new Date(NOW) };
		const status = await evaluateLicenseStatus(env(imageEnv(makeRevocations(keys, { revoked: ["lic_customer"] }, NOW))), NOW);
		expect(status).toMatchObject({ state: "invalid", reason: "revoked" });
		expect(status.daysLeft).toBeGreaterThan(0);
		expect(stateAllowsChange(status)).toBe(true);
	});
});
