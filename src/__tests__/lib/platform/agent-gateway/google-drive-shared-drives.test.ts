/**
 * @jest-environment node
 */
jest.mock("@/lib/platform/agent-gateway/http", () => ({
	gatewayJson: jest.fn(),
	gatewayFetch: jest.fn(),
	GatewayHttpError: class GatewayHttpError extends Error {},
}));
jest.mock("@/lib/platform/agent-gateway/google-auth", () => ({
	parseServiceAccount: jest.fn(() => ({ client_email: "sa@x.iam.gserviceaccount.com", private_key: "k" })),
	serviceAccountToken: jest.fn(async () => ({ token: "tok", expiresIn: 3600 })),
}));

import { gatewayJson } from "@/lib/platform/agent-gateway/http";
import { GoogleDriveProvider } from "@/lib/platform/agent-gateway/documents/google";

const json = gatewayJson as jest.Mock;

describe("Google Drive shared drives", () => {
	beforeEach(() => json.mockReset());

	const provider = () => new GoogleDriveProvider(`cache-${Math.random()}`, "{}", {});

	it("lists the shared drives the account is a member of at the top level, following pages", async () => {
		json.mockImplementation(async (url: string) => {
			if (url.includes("/drive/v3/drives?")) {
				return url.includes("pageToken=d2")
					? { drives: [{ id: "0AFinance", name: "Finance" }] }
					: { drives: [{ id: "0AEng", name: "Engineering" }], nextPageToken: "d2" };
			}
			return { files: [{ id: "f1", name: "Shared with me.pdf", mimeType: "application/pdf" }] };
		});
		const items = await provider().list();
		expect(items.map((i) => [i.id, i.name, i.isFolder])).toEqual([
			["0AEng", "Engineering", true],
			["0AFinance", "Finance", true],
			["f1", "Shared with me.pdf", false],
		]);
	});

	it("lists inside a shared drive across all drives", async () => {
		json.mockResolvedValue({ files: [{ id: "d1", name: "Roadmap", mimeType: "application/vnd.google-apps.document" }] });
		const items = await provider().list("0AEng");
		expect(items).toHaveLength(1);
		const url = new URL(json.mock.calls[0][0]);
		expect(url.pathname).toBe("/drive/v3/files");
		expect(url.searchParams.get("q")).toContain("'0AEng' in parents");
		expect(url.searchParams.get("supportsAllDrives")).toBe("true");
		expect(url.searchParams.get("includeItemsFromAllDrives")).toBe("true");
		expect(url.searchParams.get("corpora")).toBe("allDrives");
	});
});
