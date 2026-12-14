/**
 * @jest-environment node
 *
 * SHIELD: security — email-and-password sign-in is limited per caller address
 * and per account; a spoofed leftmost X-Forwarded-For entry does not buy a
 * fresh allowance.
 */
import { credentialSignInLimited } from "@/lib/ratelimit/credential-sign-in";
import { getLimiter } from "@/lib/ratelimit/limiter";

jest.mock("@/lib/ratelimit/limiter", () => {
	const counts = new Map<string, number>();
	const limiter = {
		consume: jest.fn(async (key: string, limit: number) => {
			const next = (counts.get(key) ?? 0) + 1;
			counts.set(key, next);
			return { allowed: next <= limit, remaining: Math.max(0, limit - next), resetMs: 1000 };
		}),
		reset: () => counts.clear(),
	};
	return { getLimiter: () => limiter };
});

const limiter = getLimiter() as unknown as { reset(): void; consume: jest.Mock };
const req = (forwardedFor: string) => ({ headers: { "x-forwarded-for": forwardedFor } });

beforeEach(() => {
	limiter.reset();
	limiter.consume.mockClear();
	process.env.SHIELD360_SIGNIN_ATTEMPTS_PER_ACCOUNT = "3";
	process.env.SHIELD360_SIGNIN_ATTEMPTS_PER_ADDRESS = "5";
});
afterAll(() => {
	delete process.env.SHIELD360_SIGNIN_ATTEMPTS_PER_ACCOUNT;
	delete process.env.SHIELD360_SIGNIN_ATTEMPTS_PER_ADDRESS;
});

it("limits attempts on one account, whatever the case of the email", async () => {
	const outcomes = [];
	for (const email of ["a@example.com", "A@example.com", " a@EXAMPLE.com", "a@example.com"]) {
		outcomes.push(await credentialSignInLimited(email, req(`198.51.100.${outcomes.length}, 203.0.113.9`)));
	}
	expect(outcomes).toEqual([false, false, false, true]);
});

it("limits attempts from one address across accounts, ignoring the client-written leftmost entry", async () => {
	const outcomes = [];
	for (let i = 0; i < 6; i++) {
		outcomes.push(await credentialSignInLimited(`user${i}@example.com`, req(`10.0.0.${i}, 203.0.113.9`)));
	}
	expect(outcomes).toEqual([false, false, false, false, false, true]);
});

it("lets the attempt through when the limiter fails", async () => {
	limiter.consume.mockRejectedValueOnce(new Error("redis down"));
	expect(await credentialSignInLimited("a@example.com", req("203.0.113.9"))).toBe(false);
});
