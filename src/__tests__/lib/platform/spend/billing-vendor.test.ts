// SHIELD: which bill covers which usage — a connected bill replaces only its own vendor's estimate.
import { BILL_COVERS_VENDOR, billingVendorOf } from "@/lib/platform/spend/types";
import { usageAgainstBills, vendorsBilled } from "@/lib/platform/spend/ai-cost";

jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), OTEL_TRACES_TABLE_NAME: "otel_traces" }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

describe("billingVendorOf", () => {
	it.each([
		["claude-sonnet-4-5", "anthropic"],
		["anthropic", "anthropic"],
		["gpt-4o-mini", "openai"],
		["o3-mini", "openai"],
		["text-embedding-3-small", "openai"],
		["gemini-2.5-pro", "google"],
		["mistral-large", "mistral"],
	])("bills %s to %s", (name, vendor) => {
		expect(billingVendorOf(name)).toBe(vendor);
	});
});

describe("usage against bills", () => {
	it("knows which vendor each per-token bill covers, and that cloud-routed bills cover none", () => {
		expect(Array.from(vendorsBilled(["openai_costs", "aws_bedrock", "azure_openai"]))).toEqual(["openai"]);
		expect(BILL_COVERS_VENDOR.anthropic_costs).toBe("anthropic");
	});

	it("estimates only the vendors with no connected bill, endpoints and apps alike", () => {
		const { usageByVendor, unbilled } = usageAgainstBills(
			{ anthropic: 10, openai: 4 },
			[{ vendor: "openai", amount: 6 }, { vendor: "mistral", amount: 1.5 }],
			new Set(["openai"])
		);
		expect(unbilled).toBe(11.5);
		expect(usageByVendor.find((row) => row.vendor === "openai")).toEqual({ vendor: "openai", endpoints: 4, apps: 6, billed: true });
	});
});
