/**
 * @jest-environment node
 */

jest.mock("@/lib/platform/agent-gateway/http", () => ({ gatewayFetch: jest.fn(), gatewayJson: jest.fn() }));

import { gatewayFetch, gatewayJson } from "@/lib/platform/agent-gateway/http";
import { syncJamf, syncKandji, syncSentinelOne } from "@/lib/platform/identity/sources/mdm";
import { syncOkta } from "@/lib/platform/identity/sources/okta";
import { rapid7Risk } from "@/lib/platform/identity/sources/rapid7";

const fetchMock = gatewayFetch as jest.Mock;
const jsonMock = gatewayJson as jest.Mock;
const net = { allowHttp: false, allowPrivateNetwork: false };
const page = (body: unknown, link?: string) => ({
	status: 200,
	body: Buffer.from(JSON.stringify(body)),
	headers: new Headers(link ? { link } : {}),
});

beforeEach(() => jest.resetAllMocks());

describe("Okta", () => {
	it("follows the Link header, names managers, and marks deprovisioned people disabled", async () => {
		fetchMock
			.mockResolvedValueOnce(
				page(
					[
						{ id: "1", status: "ACTIVE", profile: { login: "ryan@contoso.com", firstName: "Ryan", lastName: "Rader", department: "Eng", manager: "casey@contoso.com" } },
						{ id: "2", status: "ACTIVE", profile: { login: "casey@contoso.com", firstName: "Casey", lastName: "Chen" } },
					],
					'<https://contoso.okta.com/api/v1/users?after=2>; rel="next"'
				)
			)
			.mockResolvedValueOnce(page([{ id: "3", status: "DEPROVISIONED", profile: { login: "gone@contoso.com" } }]));
		const { people } = await syncOkta("https://contoso.okta.com", "token", net);
		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(people.find((p) => p.upn === "ryan@contoso.com")).toMatchObject({ displayName: "Ryan Rader", department: "Eng", managerName: "Casey Chen", managerUpn: "casey@contoso.com" });
		expect(people.find((p) => p.upn === "gone@contoso.com")?.enabled).toBe(false);
	});

	it("will not send its token to a next page on another host", async () => {
		fetchMock.mockResolvedValueOnce(page([], '<https://evil.example/api/v1/users?after=1>; rel="next"'));
		await expect(syncOkta("https://contoso.okta.com", "token", net)).rejects.toThrow(/another host/);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});
});

describe("device tools", () => {
	it("Jamf: signs in, then maps each Mac to its assigned user", async () => {
		jsonMock.mockResolvedValueOnce({ access_token: "t" }).mockResolvedValueOnce({
			totalCount: 1,
			results: [{ id: "1", general: { name: "Ryans-MacBook-Pro" }, userAndLocation: { email: "ryan@contoso.com" }, operatingSystem: { version: "15.6" } }],
		});
		const { devices } = await syncJamf("https://contoso.jamfcloud.com/some/path", "id", "secret", net);
		expect(jsonMock.mock.calls[0][0]).toBe("https://contoso.jamfcloud.com/api/oauth/token");
		expect(devices[0]).toMatchObject({ hostName: "Ryans-MacBook-Pro", primaryUser: "ryan@contoso.com", osVersion: "15.6" });
	});

	it("Kandji: stops at a short page", async () => {
		jsonMock.mockResolvedValueOnce([{ device_id: "k", device_name: "iMac", user: { email: "dana@contoso.com" } }]);
		const { devices } = await syncKandji("https://contoso.api.kandji.io", "t", net);
		expect(jsonMock).toHaveBeenCalledTimes(1);
		expect(devices[0].primaryUser).toBe("dana@contoso.com");
	});

	it("SentinelOne: follows the cursor and rates threats", async () => {
		jsonMock
			.mockResolvedValueOnce({ data: [{ id: "a", computerName: "A", activeThreats: 2 }], pagination: { nextCursor: "c2" } })
			.mockResolvedValueOnce({ data: [{ id: "b", computerName: "B", infected: true }, { id: "c", computerName: "C" }], pagination: { nextCursor: null } });
		const { devices } = await syncSentinelOne("https://usea1.sentinelone.net", "t", net);
		expect(devices.map((d) => [d.hostName, d.riskLevel, d.openAlerts])).toEqual([
			["A", "medium", 2],
			["B", "high", 0],
			["C", "none", 0],
		]);
	});

	it("a missing token is said plainly, before any request", async () => {
		await expect(syncSentinelOne("https://x.sentinelone.net", "", net)).rejects.toThrow(/API token/);
		expect(jsonMock).not.toHaveBeenCalled();
	});
});

describe("Rapid7 risk bands", () => {
	it("bands the score", () => {
		expect([0, 500, 2000, 8000, 25000].map(rapid7Risk)).toEqual(["none", "low", "medium", "high", "critical"]);
	});
});
