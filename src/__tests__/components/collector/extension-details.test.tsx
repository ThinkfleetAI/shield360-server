/**
 * @jest-environment jsdom
 *
 * SHIELD: the Computer page for a browser extension shows what the extension
 * sends — check-ins, policy, decisions — not a page of computer zeros.
 */
jest.mock("@/store", () => ({ useRootStore: (select: () => unknown) => select() }));
// One object, as the store returns: a new one each render would refetch forever.
const mockFilter = { timeLimit: { start: new Date("2026-09-23"), end: new Date("2026-09-30"), type: "custom" } };
jest.mock("@/selectors/filter", () => ({ getFilterDetails: () => mockFilter }));
jest.mock("@/selectors/database-config", () => ({ getPingStatus: () => "success" }));
jest.mock("@/helpers/client/filter", () => ({ getFilterParamsForDashboard: () => ({ timeLimit: { start: "a", end: "b" } }) }));
jest.mock("@/components/(playground)/filter", () => ({ __esModule: true, default: () => null }));
let mockHost = "";
jest.mock("next/navigation", () => ({
	useSearchParams: () => new URLSearchParams(mockHost ? { host: mockHost } : {}),
	useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
}));
jest.mock("@/components/(playground)/collector/subject-details", () => ({
	__esModule: true,
	default: ({ name }: { name: string }) => <div data-testid="computer-view">{name}</div>,
}));

import { render, screen, waitFor } from "@testing-library/react";
import ExtensionDetails, { EXTENSION_VIOLATIONS_HREF } from "@/components/(playground)/collector/extension-details";
import ComputerPage from "@/app/(playground)/visibility/computer/page";
import getMessage from "@/constants/messages";

const m = getMessage();
const HOST = "browser:3f2b6c1e-8a1d-4f7e-9b2a-0c1d2e3f4a5b";
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

const report = (over: Record<string, unknown> = {}) => ({
	device: {
		id: "dev_1",
		hostname: HOST,
		username: "ana@acme.com",
		osType: "edge",
		collectorVersion: "extension/1.4.2",
		kind: "browser",
		enrolledAt: "2026-09-01T00:00:00Z",
		lastSeenAt: hoursAgo(1),
		revokedAt: null,
	},
	policy: { sensitiveDefault: "warn", sensitiveKinds: { ssn: "block" }, aiToolsDefault: "allow", aiTools: { deepseek: "block" }, warnOverride: true },
	decisions: {
		total: 3,
		byOutcome: { blocked: 1, masked: 0, warned: 2, sent_anyway: 0, allowed: 0 },
		byClient: [{ client: "chatgpt-web", total: 3, byOutcome: { blocked: 1, masked: 0, warned: 2, sent_anyway: 0, allowed: 0 } }],
		lastAt: "2026-09-29T10:00:00Z",
	},
	...over,
});

let reply: { status: number; body: unknown };
const fetchMock = jest.fn(async () => ({ ok: reply.status < 400, status: reply.status, json: async () => reply.body }) as Response);

beforeEach(() => {
	mockHost = "";
	fetchMock.mockClear();
	global.fetch = fetchMock as unknown as typeof fetch;
	reply = { status: 200, body: { data: report() } };
});

it("shows status, policy and decisions for a healthy extension", async () => {
	render(<ExtensionDetails host={HOST} />);
	await waitFor(() => expect(screen.getByTestId("extension-check-in")).toHaveTextContent(m.EXTENSION_DEVICE_CHECKING_IN));
	expect(screen.getByText(m.EXTENSION_DEVICE_EXPLAINER)).toBeInTheDocument();
	expect(screen.getByText(m.EXTENSION_DEVICE_BROWSER_LABELS.edge)).toBeInTheDocument();
	expect(screen.getByText("1.4.2")).toBeInTheDocument();
	expect(screen.getByRole("link", { name: "ana@acme.com" })).toHaveAttribute("href", "/visibility/person?user=ana%40acme.com");
	expect(screen.getByRole("link", { name: m.EXTENSION_DEVICE_VIOLATIONS_LINK })).toHaveAttribute("href", EXTENSION_VIOLATIONS_HREF);
	expect(EXTENSION_VIOLATIONS_HREF).toBe("/detections/violations?channel=browser_extension");
	expect(screen.getByRole("link", { name: m.EXTENSION_DEVICE_DATA_PROTECTION_LINK })).toHaveAttribute("href", "/compliance/data-protection");
	expect(screen.getByRole("link", { name: m.EXTENSION_DEVICE_POLICY_LINK })).toHaveAttribute("href", "/compliance/policies#sensitive-data");
	expect(screen.getByText(/Social Security number \(Block\)/)).toBeInTheDocument();
	expect(screen.getByText(/DeepSeek \(Block\)/)).toBeInTheDocument();
	const body = JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body));
	expect(body.host).toBe(HOST);
});

it("says when the extension has stopped checking in, and that no decisions is normal", async () => {
	reply = {
		status: 200,
		body: {
			data: report({
				device: { ...report().device, lastSeenAt: hoursAgo(30) },
				decisions: { total: 0, byOutcome: { blocked: 0, masked: 0, warned: 0, sent_anyway: 0, allowed: 0 }, byClient: [], lastAt: null },
			}),
		},
	};
	render(<ExtensionDetails host={HOST} />);
	await waitFor(() => expect(screen.getByTestId("extension-check-in")).toHaveTextContent(m.EXTENSION_DEVICE_STALE(30)));
	expect(screen.getByText(m.EXTENSION_DEVICE_STALE_HELP)).toBeInTheDocument();
	expect(screen.getByText(m.EXTENSION_DEVICE_DECISIONS_EMPTY)).toBeInTheDocument();
});

it("shows a revoked enrolment", async () => {
	reply = { status: 200, body: { data: report({ device: { ...report().device, revokedAt: "2026-09-20T00:00:00Z" } }) } };
	render(<ExtensionDetails host={HOST} />);
	await waitFor(() => expect(screen.getByTestId("extension-check-in")).toHaveTextContent(m.EXTENSION_DEVICE_REVOKED));
});

it("shows parts that could not be read without failing the page", async () => {
	reply = { status: 200, body: { data: report({ policy: null, decisions: null }) } };
	render(<ExtensionDetails host={HOST} />);
	await waitFor(() => expect(screen.getByText(m.EXTENSION_DEVICE_POLICY_UNAVAILABLE)).toBeInTheDocument());
	expect(screen.getByText(m.EXTENSION_DEVICE_DECISIONS_UNAVAILABLE)).toBeInTheDocument();
});

it("says an unknown device is not enrolled here, without a retry", async () => {
	reply = { status: 404, body: { err: m.EXTENSION_DEVICE_NOT_FOUND } };
	render(<ExtensionDetails host={HOST} />);
	await waitFor(() => expect(screen.getByText(m.EXTENSION_DEVICE_NOT_FOUND)).toBeInTheDocument());
	expect(screen.queryByRole("button")).toBeNull();
});

it("offers a retry when loading fails", async () => {
	reply = { status: 500, body: {} };
	render(<ExtensionDetails host={HOST} />);
	await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(m.EXTENSION_DEVICE_LOAD_FAILED));
	expect(screen.getByRole("button")).toBeInTheDocument();
});

describe("the Computer page", () => {
	it("shows the extension view for a browser host", async () => {
		mockHost = HOST;
		render(<ComputerPage />);
		expect(screen.queryByTestId("computer-view")).toBeNull();
		expect(screen.getAllByText(m.EXTENSION_DEVICE_EYEBROW).length).toBeGreaterThan(0);
		await waitFor(() => expect(screen.getByTestId("extension-check-in")).toBeInTheDocument());
	});

	it("keeps the computer view for a computer", () => {
		mockHost = "ana-macbook";
		render(<ComputerPage />);
		expect(screen.getByTestId("computer-view")).toHaveTextContent("ana-macbook");
		expect(fetchMock).not.toHaveBeenCalled();
	});
});
