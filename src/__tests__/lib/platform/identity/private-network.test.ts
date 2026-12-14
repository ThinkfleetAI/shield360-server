/**
 * @jest-environment node
 *
 * Self-hosted Jamf Pro, Kandji and SentinelOne on a private network: the
 * identity forms have the same opt-in switch data-source connectors have,
 * off by default, and cloud metadata stays blocked with it on.
 */

jest.mock("@/lib/platform/agent-gateway/http", () => ({ gatewayFetch: jest.fn(), gatewayJson: jest.fn() }));
jest.mock("@/lib/platform/agent-gateway/vault", () => ({ readVaultKey: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/scheduler/lease", () => ({ withLease: jest.fn() }));

import { gatewayJson } from "@/lib/platform/agent-gateway/http";
import { availableIdentityTypeDescriptors, COMMON_SETTING_KEYS } from "@/lib/platform/connectors/identity/descriptors";
import { fetchSource } from "@/lib/platform/identity/sync";
import { syncFalcon } from "@/lib/platform/identity/sources/crowdstrike";
import { assertPublicUrl } from "@/lib/platform/connectors/datasource/http/safe-fetch";
import { readVaultKey } from "@/lib/platform/agent-gateway/vault";

const json = gatewayJson as jest.Mock;

beforeEach(() => jest.resetAllMocks());

describe("identity connectors on a private network", () => {
	const field = (type: string) =>
		availableIdentityTypeDescriptors()
			.find((d) => d.type === type)
			?.configFields.find((f) => f.key === "allowPrivateNetwork");

	it("offers the switch, off by default, on the self-hosted types only", () => {
		for (const type of ["jamf", "kandji", "sentinelone"]) {
			expect(field(type)).toMatchObject({ kind: "switch", group: "settings", defaultValue: false });
		}
		for (const type of ["okta", "entra_id", "crowdstrike", "datadog"]) {
			expect(field(type)).toBeUndefined();
		}
		// Kept when the connector is saved (pull/crud.ts keeps the common keys).
		expect(COMMON_SETTING_KEYS).toContain("allowPrivateNetwork");
	});

	const row = (settings: Record<string, unknown>) => ({
		id: "identity:jamf-1",
		type: "jamf",
		name: "Jamf",
		projectId: "p1",
		environment: "production",
		settings: JSON.stringify({ instanceUrl: "https://jamf.corp.internal:8443", clientId: "id", clientSecretVaultKey: "jamf-secret", ...settings }),
		secretRef: null,
		metadata: "{}",
	});

	it("passes the switch to the request policy, and leaves it off when not set", async () => {
		(readVaultKey as jest.Mock).mockResolvedValue("s");
		json.mockResolvedValueOnce({ access_token: "t" }).mockResolvedValueOnce({ totalCount: 0, results: [] });
		await fetchSource(row({ allowPrivateNetwork: true }), "tenantA");
		expect(json.mock.calls[0][2]).toMatchObject({ allowPrivateNetwork: true });

		json.mockReset();
		json.mockResolvedValueOnce({ access_token: "t" }).mockResolvedValueOnce({ totalCount: 0, results: [] });
		await fetchSource(row({}), "tenantA");
		expect(json.mock.calls[0][2]).toMatchObject({ allowPrivateNetwork: false });
	});

	it("still blocks cloud metadata with the switch on", async () => {
		const lookup = async () => [{ address: "169.254.169.254" }];
		await expect(assertPublicUrl("http://169.254.169.254/latest", { allowHttp: true, allowPrivateNetwork: true })).rejects.toThrow(/not allowed/);
		await expect(assertPublicUrl("https://jamf.attacker.example", { allowPrivateNetwork: true, lookup })).rejects.toThrow(/cloud metadata/);
		await expect(
			assertPublicUrl("https://jamf.corp.internal", { allowPrivateNetwork: true, lookup: async () => [{ address: "10.0.0.5" }] })
		).resolves.toBeInstanceOf(URL);
		await expect(
			assertPublicUrl("https://jamf.corp.internal", { allowPrivateNetwork: false, lookup: async () => [{ address: "10.0.0.5" }] })
		).rejects.toThrow();
	});
});

describe("CrowdStrike host details", () => {
	it("says which call failed and which scope it needs", async () => {
		json
			.mockResolvedValueOnce({ access_token: "t" })
			.mockResolvedValueOnce({ resources: ["d1"], meta: { pagination: { total: 1 } } })
			.mockRejectedValueOnce(new Error("HTTP 403: access denied"));
		await expect(syncFalcon({ clientId: "c", clientSecret: "s" }, {})).rejects.toThrow(
			"Reading Falcon host details failed (needs Hosts: Read): HTTP 403: access denied"
		);
	});
});
