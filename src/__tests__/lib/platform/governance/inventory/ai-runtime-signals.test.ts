/**
 * @jest-environment node
 */
// SHIELD: AI runtime signals in the inventory — AI hostnames as network
// evidence, and on-device AI (an application with inference loaded) as "in
// use" evidence for the same asset its network use and install would be.
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn() }));

import { EMPTY_INPUT, assembleInventory, type InventoryInput, type NetworkInput, type OnDeviceInput } from "@/lib/platform/governance/inventory/assemble";
import { presenceOf } from "@/lib/platform/governance/inventory/installed";
import type { ApprovedModelsPolicy } from "@/lib/platform/governance/approved-models";

const OFF: ApprovedModelsPolicy = { enabled: false, providers: [], models: [] };
const assemble = (patch: Partial<InventoryInput>) => assembleInventory({ ...EMPTY_INPUT(), ...patch }, OFF, new Map());

const net = (patch: Partial<NetworkInput>): NetworkInput => ({
	provider: "azure-openai",
	process: "ai-sync",
	user: "ana",
	host: "ana-mac",
	samples: 3,
	first: "2026-10-01 00:00:00",
	last: "2026-10-02 00:00:00",
	path: "/opt/tools/ai-sync",
	...patch,
});

const device = (patch: Partial<OnDeviceInput>): OnDeviceInput => ({
	process: "LM Studio",
	path: "/Applications/LM Studio.app/Contents/MacOS/LM Studio",
	bundleId: "ai.elementlabs.lmstudio",
	appName: "LM Studio",
	user: "ana",
	host: "ana-mac",
	runtimes: ["llama.cpp"],
	modelFormats: ["gguf"],
	system: false,
	instances: 1,
	first: "2026-10-03 00:00:00",
	last: "2026-10-04 00:00:00",
	...patch,
});

describe("AI hostnames", () => {
	it("are the network evidence's detail and the asset's hosts", () => {
		const assets = assemble({ network: [net({ aiHosts: ["contoso.openai.azure.com"], kind: "api" })] });
		const asset = assets.find((a) => a.key === "app:path:/opt/tools/ai-sync")!;
		expect(asset.evidence[0]).toMatchObject({ source: "network", detail: "azureopenai · contoso.openai.azure.com" });
		expect(asset.attributes?.hosts).toEqual(["contoso.openai.azure.com"]);
	});

	it("leave an address-only observation as it was", () => {
		const assets = assemble({ network: [net({ provider: "openai" })] });
		const asset = assets.find((a) => a.key === "app:path:/opt/tools/ai-sync")!;
		expect(asset.evidence[0].detail).toBe("openai");
	});
});

describe("on-device AI", () => {
	it("is in-use evidence on the app's own asset, with its runtimes and model", () => {
		const assets = assemble({ onDevice: [device({})] });
		const lm = assets.find((a) => a.key === "tool:lm studio" || a.name === "LM Studio")!;
		expect(lm).toBeDefined();
		const evidence = lm.evidence.find((e) => e.source === "on_device")!;
		expect(evidence).toMatchObject({ count: 1, unit: "processes", detail: "llama.cpp · gguf model" });
		expect(lm.attributes?.onDevice).toEqual(["local_model"]);
		expect(presenceOf(lm.evidence.map((e) => e.source))).toEqual({ inUse: true, installed: false });
		expect(lm.people).toEqual(["ana"]);
		expect(lm.machines).toEqual(["ana-mac"]);
	});

	it("joins the same program's network use into one asset", () => {
		const assets = assemble({
			network: [net({ process: "Notes AI", bundleId: "com.example.notesai", appName: "Notes AI", provider: "openai", path: "/Applications/Notes AI.app/Contents/MacOS/Notes AI" })],
			onDevice: [device({ process: "Notes AI", bundleId: "com.example.notesai", appName: "Notes AI", runtimes: ["coreml"], modelFormats: ["coreml"], path: "/Applications/Notes AI.app/Contents/MacOS/Notes AI" })],
		});
		const notes = assets.filter((a) => a.key === "app:bundle:com.example.notesai");
		expect(notes).toHaveLength(1);
		expect(notes[0].evidence.map((e) => e.source).sort()).toEqual(["network", "on_device"]);
	});

	it("marks the operating system's own AI features, and skips a row with no runtime", () => {
		const assets = assemble({
			onDevice: [
				device({ process: "WorkloadsSessionHost.exe", bundleId: "", appName: "", path: "C:\\Windows\\System32\\WorkloadsSessionHost.exe", runtimes: ["onnxruntime", "directml"], modelFormats: [], system: true }),
				device({ process: "empty", bundleId: "", appName: "", path: "/opt/empty", runtimes: [] }),
			],
		});
		const os = assets.find((a) => a.name === "WorkloadsSessionHost.exe")!;
		expect(os.attributes?.onDevice?.sort()).toEqual(["os_feature", "runtime"]);
		expect(os.attributes?.onDeviceRuntimes?.sort()).toEqual(["directml", "onnxruntime"]);
		expect(assets.find((a) => a.name === "empty")).toBeUndefined();
	});
});
