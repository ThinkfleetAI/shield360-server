/**
 * @jest-environment node
 *
 * SHIELD: Shield360 Bot Check — challenges issued are counted per site and
 * UTC hour in memory and written in batches; a failed write is kept for the
 * next one.
 */
const executeRaw = jest.fn();
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { $executeRaw: (...args: unknown[]) => executeRaw(...args) } }));

import { countChallenge, flushChallengeCounts, pendingChallengeCounts, resetChallengeCounts } from "@/lib/platform/bot-check/challenge-counts";

const SITE = { id: "siteaaaaaaaaaaaaaaaaaaaa1", databaseConfigId: "cfg_a" };
const AT = new Date("2026-11-09T12:34:56Z");
const HOUR = Date.parse("2026-11-09T12:00:00Z");

beforeEach(() => {
	executeRaw.mockReset();
	resetChallengeCounts();
});

it("adds challenges up per site and hour, without writing each one", () => {
	countChallenge(SITE, AT);
	countChallenge(SITE, new Date("2026-11-09T12:59:59Z"));
	countChallenge(SITE, new Date("2026-11-09T13:00:00Z"));
	expect(executeRaw).not.toHaveBeenCalled();
	expect(Object.fromEntries(pendingChallengeCounts())).toEqual({ [`${SITE.id}|cfg_a|${HOUR}`]: 2, [`${SITE.id}|cfg_a|${HOUR + 3_600_000}`]: 1 });
});

it("writes one upsert for the batch, with every value bound", async () => {
	executeRaw.mockResolvedValue(2);
	countChallenge(SITE, AT);
	countChallenge({ id: "sitebbbbbbbbbbbbbbbbbbbb1", databaseConfigId: "cfg_b" }, AT);
	await flushChallengeCounts();
	expect(executeRaw).toHaveBeenCalledTimes(1);
	const [strings, ...values] = executeRaw.mock.calls[0];
	const sql = (strings as string[]).join("?");
	expect(sql).toContain("ON CONFLICT");
	expect(sql).not.toContain(SITE.id);
	expect(JSON.stringify(values)).toContain(SITE.id);
	expect(pendingChallengeCounts().size).toBe(0);
});

it("keeps the counts when the write fails", async () => {
	executeRaw.mockRejectedValue(new Error("down"));
	countChallenge(SITE, AT);
	await flushChallengeCounts();
	expect(pendingChallengeCounts().get(`${SITE.id}|cfg_a|${HOUR}`)).toBe(1);
});
