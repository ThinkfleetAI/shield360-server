/**
 * @jest-environment jsdom
 *
 * SHIELD: virtual patching — verification on Known CVEs: each layer whose
 * patch is on shows Verified / Failed / Unverified and why; a failed one is
 * a loud alert with its steps; Verify appears only with the red team
 * permission and creates a run for that protection (or all on the app);
 * promotion explains it waits for verification.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import VerifyCell, { protectionsOnApp, type VerificationData } from "@/components/(playground)/security/known-cves/verify";
import getMessage from "@/constants/messages";

jest.mock("@/utils/api", () => ({ getRequestHeaders: (h: Record<string, string>) => h }));

const m = getMessage();
const on = { available: true, mode: "monitor", viaFlow: true };
const off = { available: true, mode: "off", viaFlow: false };
const EXPOSURE = { advisory: "CVE-2021-44228", resolved: false, assets: [] } as never;
const asset = (edge = on, sdk = off) => ({ kind: "app", name: "shop", edge, sdk }) as never;
const step = { sample: "edge:log4shell.2", stepId: "2", traceId: "0".repeat(32), method: "GET", path: "/search", status: 200, outcome: "missed", skipped: null, classes: ["lookup", "url"], rule: "", recordedAt: null, blocked: false };
const verification = (over: Record<string, unknown> = {}) => ({
	advisory: "CVE-2021-44228",
	asset: "shop",
	layer: "edge",
	state: "verified",
	reason: "",
	status: "verified",
	checkedAt: "2026-11-30T10:00:00.000Z",
	runId: "crun12345678",
	detail: { samples: 2, sent: 2, recorded: 2, missed: 0, skipped: 0, steps: [] },
	...over,
});
const data = (over: Partial<NonNullable<VerificationData>> = {}): VerificationData => ({ verifications: [], pending: [], canVerify: true, targets: [{ id: "ctargetaaaa1", host: "shop.example.com" }], ...over }) as VerificationData;
const cell = (d: VerificationData | undefined, a = asset(), promoteOn = false) => render(<VerifyCell data={d} exposure={EXPOSURE} asset={a} allOnApp={[]} promoteOn={promoteOn} onChanged={jest.fn()} />);

it("shows nothing for a row with no patch on, and says when verification cannot be read", () => {
	const { container } = cell(data(), asset(off, off));
	expect(container).toBeEmptyDOMElement();
	cell(null);
	expect(screen.getByText(m.VPV_UNAVAILABLE)).toBeInTheDocument();
});

it("verified: the badge, when, and how many samples were recorded", () => {
	cell(data({ verifications: [verification()] as never }));
	expect(screen.getByText(m.VPV_STATE_LABEL.verified)).toBeInTheDocument();
	expect(screen.getByText(new RegExp(m.VPV_COUNTS(2, 2, 0).replace(".", "\\.")))).toBeInTheDocument();
});

it("failed: a loud alert with the steps that got through", () => {
	cell(data({ verifications: [verification({ state: "failed", status: "failed", detail: { samples: 2, sent: 2, recorded: 1, missed: 1, skipped: 0, steps: [step] } })] as never }));
	expect(screen.getByRole("alert")).toHaveTextContent(m.VPV_FAILED_LOUD(1, 2));
	fireEvent.click(screen.getByRole("button", { name: m.VPV_STEPS_SHOW }));
	expect(screen.getByTestId("kcve-verify-steps")).toHaveTextContent(m.VPV_OUTCOME.missed);
	expect(screen.getByTestId("kcve-verify-steps")).toHaveTextContent("GET /search");
});

it("unverified: why, and that promotion waits for it", () => {
	cell(data({ verifications: [verification({ state: "unverified", reason: "rules_changed" })] as never }), asset(), true);
	expect(screen.getByText(m.VPV_REASON.rules_changed)).toBeInTheDocument();
	expect(screen.getByText(m.VPV_NOT_PROMOTED)).toBeInTheDocument();
});

it("Verify needs the red team permission", () => {
	cell(data({ canVerify: false }));
	expect(screen.queryByRole("button", { name: /Verify/ })).not.toBeInTheDocument();
	expect(screen.getByText(m.VPV_REASON.never)).toBeInTheDocument();
});

it("Verify creates a run for this protection and shows the runner command", async () => {
	const fetchMock = jest.fn(async () => ({ ok: true, status: 201, json: async () => ({ run: { command: "shield360 redteam run --run crun12345678" }, verdicts: [], missing: [] }) }));
	global.fetch = fetchMock as never;
	cell(data());
	fireEvent.click(screen.getByRole("button", { name: m.VPV_VERIFY_ARIA("Edge", "CVE-2021-44228", "shop") }));
	fireEvent.change(screen.getByPlaceholderText(m.VPV_TEST_SAFE_PLACEHOLDER), { target: { value: "/sandbox" } });
	fireEvent.click(screen.getByRole("button", { name: m.VPV_START }));
	await waitFor(() => expect(screen.getByTestId("kcve-verify-command")).toHaveTextContent("shield360 redteam run --run crun12345678"));
	const [url, init] = fetchMock.mock.calls[0] as unknown as [string, { body: string }];
	expect(url).toBe("/api/red-team/cve-runs");
	expect(JSON.parse(init.body)).toEqual({
		targetId: "ctargetaaaa1",
		protections: [{ advisory: "CVE-2021-44228", asset: "shop", layer: "edge" }],
		scope: { paths: ["/"], testSafePaths: ["/sandbox"], methods: ["GET", "HEAD", "POST"] },
	});
});

it("Verify all lists every protection on the app across CVEs", () => {
	const exposures = [
		{ advisory: "CVE-1", resolved: false, assets: [asset(on, on)] },
		{ advisory: "CVE-2", resolved: false, assets: [asset(on, off)] },
		{ advisory: "CVE-3", resolved: true, assets: [asset(on, on)] },
	] as never;
	expect(protectionsOnApp(exposures, "shop")).toEqual([
		{ advisory: "CVE-1", asset: "shop", layer: "edge" },
		{ advisory: "CVE-1", asset: "shop", layer: "sdk" },
		{ advisory: "CVE-2", asset: "shop", layer: "edge" },
	]);
});
