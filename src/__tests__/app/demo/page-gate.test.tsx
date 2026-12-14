/** @jest-environment node */
// SHIELD: gated demo — /demo without a pass goes to the form.
const mockRedirect = jest.fn((url: string) => {
	throw new Error(`redirect:${url}`);
});
const mockNotFound = jest.fn(() => {
	throw new Error("not-found");
});
jest.mock("next/navigation", () => ({ redirect: (url: string) => mockRedirect(url), notFound: () => mockNotFound() }));
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn().mockResolvedValue(null) }));
jest.mock("@/app/auth", () => ({ authOptions: {} }));
jest.mock("@/app/demo/demo-entry", () => ({ __esModule: true, default: () => null }));

import DemoPage from "@/app/demo/page";

const saved = { ...process.env };

beforeEach(() => {
	jest.clearAllMocks();
	process.env.SHIELD360_EDITION = "cloud";
	process.env.SHIELD360_DEMO_ORGANISATION_ID = "demoorg_northwind01";
	process.env.SHIELD360_DEMO_USER_ID = "demouser_northwind01";
	delete process.env.SHIELD360_DEMO_GATED;
	delete process.env.SHIELD360_DEMO_GATE_URL;
});
afterAll(() => {
	process.env = saved;
});

describe("/demo", () => {
	it("stays open while the demo is not gated", async () => {
		const page = (await DemoPage({ searchParams: Promise.resolve({}) })) as { props: { pass: string | null; gateUrl: string | null } };
		expect(page.props).toMatchObject({ pass: null, gateUrl: null });
		expect(mockRedirect).not.toHaveBeenCalled();
	});

	it("sends a visitor without a pass to the form when gated", async () => {
		process.env.SHIELD360_DEMO_GATED = "1";
		process.env.SHIELD360_DEMO_GATE_URL = "https://shield360.ai/see";
		await expect(DemoPage({ searchParams: Promise.resolve({}) })).rejects.toThrow("redirect:https://shield360.ai/see");
	});

	it("hands the pass to the sign-in when gated", async () => {
		process.env.SHIELD360_DEMO_GATED = "1";
		const page = (await DemoPage({ searchParams: Promise.resolve({ pass: "pass-0123456789abcdefgh" }) })) as {
			props: { pass: string | null; gateUrl: string | null };
		};
		expect(page.props).toMatchObject({ pass: "pass-0123456789abcdefgh", gateUrl: "https://shield360.ai/demo.html" });
	});
});
