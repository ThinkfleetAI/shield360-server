/**
 * @jest-environment node
 */
// SHIELD: AI app detection — how a process seen on the network becomes an
// inventory asset. Deduplicated by bundle, then install path, then name; a
// known AI app joins its own activity; generic runtimes stay per machine.
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn() }));

import { EMPTY_INPUT, assembleInventory, type InventoryInput, type NetworkInput } from "@/lib/platform/governance/inventory/assemble";
import { describeKey, isAssetKey, networkAssetKey, normaliseInstallPath } from "@/lib/platform/governance/inventory/keys";
import type { ApprovedModelsPolicy } from "@/lib/platform/governance/approved-models";

const OFF: ApprovedModelsPolicy = { enabled: false, providers: [], models: [] };
const row = (patch: Partial<NetworkInput>): NetworkInput => ({
	provider: "openai",
	process: "worker",
	user: "ana",
	host: "ana-mac",
	samples: 3,
	first: "2026-10-01 00:00:00",
	last: "2026-10-02 00:00:00",
	...patch,
});
const assemble = (patch: Partial<InventoryInput>) => assembleInventory({ ...EMPTY_INPUT(), ...patch }, OFF, new Map());

describe("networkAssetKey", () => {
	it("a known AI app is the same asset as its own activity, by bundle, executable or name", () => {
		expect(networkAssetKey({ process: "Codex (Service)", bundleId: "com.openai.codex" })).toEqual({ key: "tool:chatgpt", name: "ChatGPT" });
		expect(networkAssetKey({ process: "Claude Helper", bundleId: "com.anthropic.claudefordesktop" })).toEqual({ key: "tool:claude", name: "Claude" });
		expect(networkAssetKey({ process: "ChatGPT.exe", path: "C:\\Users\\ana\\AppData\\Local\\ChatGPT\\ChatGPT.exe" }).key).toBe("tool:chatgpt");
		expect(networkAssetKey({ process: "x", appName: "Perplexity" }).key).toBe("tool:perplexity");
		// An environment's approved app counts too.
		expect(networkAssetKey({ process: "acme-assistant" }, { "acme-assistant": "acme" }).key).toBe("tool:acmeassistant");
	});

	it("an unknown app is keyed by its bundle, then its install path, then its name", () => {
		expect(networkAssetKey({ process: "Notes AI", bundleId: "com.Example.NotesAI", appName: "Notes AI", path: "/Applications/Notes AI.app/Contents/MacOS/Notes AI" })).toEqual({
			key: "app:bundle:com.example.notesai",
			name: "Notes AI",
		});
		expect(networkAssetKey({ process: "billing-worker", path: "/srv/billing/bin/billing-worker" }).key).toBe("app:path:/srv/billing/bin/billing-worker");
		expect(networkAssetKey({ process: "billing-worker" }).key).toBe("tool:billingworker");
	});

	it("the same install for two people is one asset, with nobody's account name in the key", () => {
		const a = networkAssetKey({ process: "tool.exe", path: "C:\\Users\\ana\\AppData\\Local\\Tool\\tool.exe" });
		const b = networkAssetKey({ process: "tool.exe", path: "C:\\Users\\Ben\\AppData\\Local\\Tool\\tool.exe" });
		expect(a.key).toBe(b.key);
		expect(a.key).toBe("app:path:~/appdata/local/tool/tool.exe");
		expect(normaliseInstallPath("/home/ana/.local/bin/agent")).toBe("~/.local/bin/agent");
		expect(normaliseInstallPath("/Users/ana/bin/agent")).toBe("~/bin/agent");
	});

	it("generic runtimes are per machine, path and parent — never one asset for every python3", () => {
		const mine = networkAssetKey({ process: "python3", path: "/usr/local/bin/python3", parent: "zsh", host: "ana-mac" });
		const theirs = networkAssetKey({ process: "python3", path: "/usr/local/bin/python3", parent: "zsh", host: "ben-pc" });
		const cron = networkAssetKey({ process: "python3", path: "/usr/local/bin/python3", parent: "cron", host: "ana-mac" });
		expect(mine.key).toBe("app:runtime:ana-mac|/usr/local/bin/python3|zsh");
		expect(new Set([mine.key, theirs.key, cron.key]).size).toBe(3);
		for (const name of ["node", "node.exe", "java", "dotnet", "ruby", "python3.12"]) {
			expect(networkAssetKey({ process: name, host: "h" }).key.startsWith("app:runtime:h|")).toBe(true);
		}
		// A runtime inside an app bundle is that app.
		expect(networkAssetKey({ process: "node", bundleId: "com.openai.codex", path: "/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node" }).key).toBe("tool:chatgpt");
	});

	it("makes well-formed keys that describe themselves", () => {
		for (const key of ["app:bundle:com.example.notesai", "app:path:/srv/billing/bin/billing-worker", "app:runtime:ana-mac|/usr/local/bin/python3|zsh"]) {
			expect(isAssetKey(key)).toBe(true);
			expect(describeKey(key).type).toBe("tool");
		}
		expect(describeKey("app:path:/srv/billing/bin/billing-worker").name).toBe("billing-worker");
		expect(describeKey("app:runtime:ana-mac|/usr/local/bin/python3|zsh").name).toBe("python3");
		const long = networkAssetKey({ process: "x", path: `/${"a".repeat(400)}` });
		expect(long.key.length).toBeLessThanOrEqual(256);
	});
});

describe("network observations in the inventory", () => {
	it("python3 on two machines is two assets, and ChatGPT's network use joins its desktop time", () => {
		const assets = assemble({
			apps: [{ name: "ChatGPT", user: "ana", host: "ana-mac", seconds: 600, first: "2026-10-01 00:00:00", last: "2026-10-02 00:00:00" }],
			network: [
				row({ process: "python3", host: "ana-mac", path: "/usr/bin/python3", parent: "zsh" }),
				row({ process: "python3", host: "ben-pc", user: "ben", path: "/usr/bin/python3", parent: "zsh" }),
				row({ process: "ChatGPT", bundleId: "com.openai.chat", appName: "ChatGPT", kind: "app", path: "/Applications/ChatGPT.app/Contents/MacOS/ChatGPT" }),
			],
		});
		const keys = assets.map((a) => a.key);
		expect(keys).toEqual(expect.arrayContaining(["app:runtime:ana-mac|/usr/bin/python3|zsh", "app:runtime:ben-pc|/usr/bin/python3|zsh"]));
		expect(keys).not.toContain("tool:python3");
		const chatgpt = assets.find((a) => a.key === "tool:chatgpt");
		expect(chatgpt?.evidence.map((e) => e.source).sort()).toEqual(["app_activity", "network"]);
		expect(keys.filter((k) => k.includes("chatgpt"))).toEqual(["tool:chatgpt"]);
	});

	it("the same unknown app on many machines is one asset by its bundle", () => {
		const assets = assemble({
			network: [
				row({ process: "Notes AI", bundleId: "com.example.notesai", appName: "Notes AI", host: "a" }),
				row({ process: "Notes AI", bundleId: "com.example.notesai", appName: "Notes AI", host: "b", user: "ben" }),
			],
		});
		const asset = assets.find((a) => a.key === "app:bundle:com.example.notesai");
		expect(asset?.name).toBe("Notes AI");
		expect(asset?.people.sort()).toEqual(["ana", "ben"]);
	});
});
