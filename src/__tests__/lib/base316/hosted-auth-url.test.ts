import { hostedAuthUrl } from "@/lib/base316/config";

jest.mock("@/lib/edition", () => ({ isCloudEdition: () => true }));

/**
 * Where the hosted sign-in and sign-up pages are sent.
 *
 * Base316 writes the links in its emails from the host the person arrived on,
 * so the page has to be on Shield360's own domain for "Confirm your email" to
 * link to it rather than to base316.com — the mismatch that got the
 * confirmation mail quarantined.
 */
describe("hostedAuthUrl", () => {
	const saved = { ...process.env };

	beforeEach(() => {
		process.env.BASE316_API_URL = "https://api.base316.com/";
		process.env.BASE316_PUBLISHABLE_KEY = "pk_test";
		process.env.BASE316_SECRET_KEY = "sk_test";
		process.env.NEXTAUTH_URL = "https://app.shield360.ai";
		delete process.env.BASE316_AUTH_URL;
	});

	afterAll(() => {
		process.env = saved;
	});

	test("uses Shield360's own sign-in domain when one is set", () => {
		process.env.BASE316_AUTH_URL = "https://auth.shield360.ai/";

		const url = new URL(hostedAuthUrl("sign-up"));

		expect(url.origin).toBe("https://auth.shield360.ai");
		expect(url.pathname).toBe("/hosted/sign-up");
		expect(url.searchParams.get("key")).toBe("pk_test");
		expect(url.searchParams.get("redirect_uri")).toBe("https://app.shield360.ai/auth/callback");
	});

	test("falls back to the API when no sign-in domain is set", () => {
		const url = new URL(hostedAuthUrl("sign-in", "/home"));

		expect(url.origin).toBe("https://api.base316.com");
		expect(url.searchParams.get("state")).toBe("/home");
	});
});
