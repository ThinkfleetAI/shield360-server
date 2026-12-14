/**
 * @jest-environment jsdom
 */
// SHIELD: Security → Code, Repositories — the per-repository dependency
// scanning switch: off by default, the PATCH it sends, disabled without
// permission, the empty and error states.

jest.mock("@/utils/api", () => ({ getRequestHeaders: (h: Record<string, string>) => h }));
jest.mock("@/store", () => ({ useRootStore: (selector: (s: unknown) => unknown) => selector({}) }));
jest.mock("@/selectors/database-config", () => ({ getPingStatus: () => "success", getDatabaseConfigList: () => [{ id: "cfg_a", isCurrent: true }] }));
jest.mock("@/components/(playground)/intermediate-state", () => ({ __esModule: true, default: () => <div>loading</div> }));
jest.mock("@/selectors/project", () => ({ getCurrentProject: () => ({ id: "proj_1" }), getCurrentProjectEnvironment: () => "staging" }));
const mockDialog = jest.fn();
jest.mock("@/components/(playground)/telemetry-source/data-sources-page", () => ({
	SourceFormDialog: (props: { descriptors: { type: string }[]; initialType?: string; initialEnvironment?: string; onSaved: () => void; onClose: () => void }) => {
		mockDialog(props);
		return (
			<div role="dialog">
				<button onClick={props.onSaved}>save connector</button>
			</div>
		);
	},
}));

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import CodeRepositories from "@/components/(playground)/security/code/code-repositories";
import * as m from "@/constants/messages/en";

const repo = { connectorId: "conn_1", name: "shop", repoKey: "github.com/acme/shop", dependencyScan: false, lastScan: {} };
const json = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body });

function mockFetch(get: unknown, patch?: unknown, patchStatus = 200) {
	global.fetch = jest.fn(async (_url: string, init?: RequestInit) => (init?.method === "PATCH" ? json(patchStatus, patch) : json(200, get))) as unknown as typeof fetch;
}

it("shows each repository off by default and turns one on with a PATCH", async () => {
	mockFetch({ data: { canManage: true, repositories: [repo] } }, { data: { connectorId: "conn_1", dependencyScan: true, lastScan: { at: "2026-11-03T10:00:00Z", ok: true, packages: 12, vulnerabilities: 2, branch: "main" } } });
	render(<CodeRepositories />);
	const toggle = await screen.findByRole("switch", { name: m.CODE_REPO_SCAN_TOGGLE_LABEL("github.com/acme/shop") });
	expect(toggle).toHaveAttribute("aria-checked", "false");
	fireEvent.click(toggle);
	await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "true"));
	const [url, init] = (global.fetch as jest.Mock).mock.calls[1];
	expect(url).toBe("/api/code-security/repositories");
	expect(init.method).toBe("PATCH");
	expect(JSON.parse(init.body)).toEqual({ connectorId: "conn_1", dependencyScan: true });
	expect(await screen.findByText(m.CODE_REPO_SCAN_LAST_OK(12, 2))).toBeInTheDocument();
});

it("disables the switch without permission to manage", async () => {
	mockFetch({ data: { canManage: false, repositories: [repo] } });
	render(<CodeRepositories />);
	expect(await screen.findByRole("switch")).toBeDisabled();
	expect(screen.getByText(m.CODE_REPO_SCAN_READ_ONLY)).toBeInTheDocument();
});

it("keeps the setting and says so when the change fails", async () => {
	mockFetch({ data: { canManage: true, repositories: [repo] } }, { err: m.CODE_REPO_SCAN_SAVE_FAILED }, 500);
	render(<CodeRepositories />);
	const toggle = await screen.findByRole("switch");
	fireEvent.click(toggle);
	expect(await screen.findByRole("alert")).toHaveTextContent(m.CODE_REPO_SCAN_SAVE_FAILED);
	expect(toggle).toHaveAttribute("aria-checked", "false");
});

it("shows the empty state", async () => {
	mockFetch({ data: { canManage: true, repositories: [] } });
	render(<CodeRepositories />);
	expect(await screen.findByText(m.CODE_REPO_SCAN_EMPTY)).toBeInTheDocument();
});

it("shows a load error with retry", async () => {
	global.fetch = jest.fn(async () => json(500, { err: "boom" })) as unknown as typeof fetch;
	render(<CodeRepositories />);
	expect(await screen.findByRole("alert")).toHaveTextContent("boom");
	expect(screen.getByRole("button", { name: m.CODE_SECURITY_RETRY })).toBeInTheDocument();
});

describe("Add repository", () => {
	const types = { types: [{ type: "trustabl", category: "scanner" }, { type: "postgres", category: "datasource" }] };
	function mockAll(get: unknown, typesBody: unknown = types, typesStatus = 200) {
		global.fetch = jest.fn(async (url: string) => (url === "/api/connectors/types" ? json(typesStatus, typesBody) : json(200, get))) as unknown as typeof fetch;
	}

	it("opens the connector dialog with scanner types only, then reloads the list", async () => {
		mockAll({ data: { canManage: true, repositories: [] } });
		render(<CodeRepositories />);
		fireEvent.click(await screen.findByRole("button", { name: m.CODE_REPO_ADD }));
		await screen.findByRole("dialog");
		const props = mockDialog.mock.calls.at(-1)[0];
		expect(props.descriptors.map((d: { type: string }) => d.type)).toEqual(["trustabl"]);
		expect(props).toMatchObject({ initialType: "trustabl", initialEnvironment: "staging" });
		const before = (global.fetch as jest.Mock).mock.calls.filter(([u]) => u === "/api/code-security/repositories").length;
		fireEvent.click(screen.getByText("save connector"));
		await waitFor(() => expect((global.fetch as jest.Mock).mock.calls.filter(([u]) => u === "/api/code-security/repositories").length).toBe(before + 1));
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("says so when no scanner connector type is available", async () => {
		mockAll({ data: { canManage: true, repositories: [] } }, { types: [] });
		render(<CodeRepositories />);
		fireEvent.click(await screen.findByRole("button", { name: m.CODE_REPO_ADD }));
		expect(await screen.findByText(m.CODE_REPO_ADD_UNAVAILABLE)).toBeInTheDocument();
		expect(screen.queryByRole("dialog")).toBeNull();
	});
});

describe("opening a repository's findings", () => {
	const scanned = { ...repo, app: "acme/shop", dependencyScan: true, lastScan: { at: "2026-11-03T10:00:00Z", ok: true, packages: 12, vulnerabilities: 2, branch: "main" } };

	it("opens Findings on the repository's app when its name is clicked", async () => {
		mockFetch({ data: { canManage: true, repositories: [scanned] } });
		const onShowFindings = jest.fn();
		render(<CodeRepositories onShowFindings={onShowFindings} />);
		fireEvent.click(await screen.findByRole("button", { name: m.CODE_REPO_SCAN_SHOW_FINDINGS("github.com/acme/shop") }));
		expect(onShowFindings).toHaveBeenCalledWith("acme/shop");
	});

	it.each([
		["never scanned", { ...repo, app: "acme/shop" }],
		["whose last scan failed", { ...scanned, lastScan: { at: "2026-11-03T10:00:00Z", ok: false, message: "rate limited" } }],
		["naming no repository", { ...scanned, app: null }],
	])("shows a repository %s as plain text", async (_label, row) => {
		mockFetch({ data: { canManage: true, repositories: [row] } });
		render(<CodeRepositories onShowFindings={jest.fn()} />);
		expect(await screen.findByText("shop")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: m.CODE_REPO_SCAN_SHOW_FINDINGS("github.com/acme/shop") })).toBeNull();
	});
});
