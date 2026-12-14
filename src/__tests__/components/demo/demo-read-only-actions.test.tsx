/**
 * @jest-environment jsdom
 *
 * SHIELD: demo — the actions a visitor could still press in the read-only
 * demo (the server refused them after the click) are shown disabled with the
 * "Read-only demo" tooltip, like the rest.
 */
import { readFileSync } from "fs";
import { join } from "path";
import { render, screen } from "@testing-library/react";
import { DemoProvider } from "@/components/(playground)/demo/demo-banner";
import { AlertBulkBar, AlertSilenceActions } from "@/components/(playground)/alerts/alert-actions";
import SubscriptionCharges from "@/components/(playground)/costs/subscription-charges";
import getMessage from "@/constants/messages";
import type { AlertView } from "@/lib/alerts/shared";

jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn() }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/" }));

const m = getMessage();
const inDemo = (node: React.ReactNode) => <DemoProvider snapshot={{ signUpUrl: "https://example.test/sign-up" }}>{node}</DemoProvider>;

const alert: AlertView = {
	id: "a1",
	kind: "inventory.changed",
	severity: "warning",
	status: "firing",
	title: "AI tool changed: curl",
	body: null,
	link: null,
	ruleId: null,
	projectId: null,
	occurrences: 1,
	value: null,
	attributes: {},
	firedAt: "2026-10-12T23:08:00Z",
	lastSeenAt: "2026-10-12T23:08:00Z",
	resolvedAt: null,
	acknowledgedAt: null,
	acknowledgedByEmail: null,
	deliveries: { sent: 0, pending: 0, failed: 0 },
};

describe("in the read-only demo", () => {
	it("silencing an alert is disabled", () => {
		render(inDemo(<AlertSilenceActions alert={alert} canManage onChange={jest.fn()} />));
		const silence = screen.getByRole("button", { name: m.ALERTS_MORE_ACTIONS(alert.title) });
		expect(silence).toHaveProperty("disabled", true);
		expect(silence.getAttribute("title")).toBe(m.DEMO_READ_ONLY_HINT);
	});

	it("acknowledging and snoozing several alerts are disabled", () => {
		render(inDemo(<AlertBulkBar ids={["a1"]} onDone={jest.fn()} onClear={jest.fn()} />));
		expect(screen.getByRole("button", { name: m.ALERTS_ACKNOWLEDGE })).toHaveProperty("disabled", true);
		expect(screen.getByRole("button", { name: m.ALERTS_UNACKNOWLEDGE })).toHaveProperty("disabled", true);
		expect(screen.getByRole("button", { name: m.ALERTS_SNOOZE_FOR })).toHaveProperty("disabled", true);
	});

	it("recording a charge is disabled", () => {
		render(inDemo(<SubscriptionCharges subscriptionId="s1" currency="USD" charges={[]} onChange={jest.fn()} />));
		expect(screen.getByRole("button", { name: m.SUBSCRIPTION_CHARGES_ADD })).toHaveProperty("disabled", true);
	});

	it("outside the demo, the same actions work", () => {
		render(<AlertSilenceActions alert={alert} canManage onChange={jest.fn()} />);
		expect(screen.getByRole("button", { name: m.ALERTS_MORE_ACTIONS(alert.title) })).toHaveProperty("disabled", false);
	});
});

/** Each action, by the text that names it, sits inside a <DemoReadOnly> in its component. */
const WRAPPED: [string, string][] = [
	["alerts/inbox.tsx", "m.ALERTS_ACKNOWLEDGING : m.ALERTS_ACKNOWLEDGE"],
	["alerts/rules.tsx", "{m.ALERTS_RULES_ADD}"],
	["alerts/rules.tsx", "m.ALERTS_TOGGLE_LABEL(rule.name)"],
	["costs/subscriptions-section.tsx", "Add subscription\n"],
	["costs/subscriptions-section.tsx", "Assign a seat"],
	["costs/budgets.tsx", "{m.BUDGETS_NEW}"],
	["compliance/sequence-policies.tsx", "{m.SEQUENCE_NEW_POLICY}"],
	["compliance/sequence-policies.tsx", "m.SEQUENCE_SETTINGS_SAVE}"],
	["connectors/connectors-page.tsx", "{messages.ADD_CONNECTOR}"],
	["telemetry-source/data-sources-page.tsx", "onClick={() => { setNewType(undefined); setEditing(\"new\"); }}"],
	["compliance/finding-suggestions.tsx", "{m.FINDING_RAISE}"],
	["compliance/finding-form.tsx", "m.FINDING_RAISE}"],
	["compliance/internal-audits.tsx", "{m.AUDIT_RAISE_FINDING}"],
	["compliance/management-reviews.tsx", "{m.REVIEW_RAISE_FINDING}"],
];

describe("the demo's actions, wrapped", () => {
	it.each(WRAPPED)("%s: %s", (file, anchor) => {
		const source = readFileSync(join(__dirname, "../../../components/(playground)", file), "utf8");
		let from = 0;
		let found = 0;
		for (let at = source.indexOf(anchor, from); at !== -1; at = source.indexOf(anchor, from)) {
			const before = source.slice(0, at);
			// Inside a wrapper: its last opening comes after its last closing.
			// SHIELD: connector permissions — ConnectorManageAction wraps its child in DemoReadOnly.
			const inside = (tag: string) => before.lastIndexOf(`<${tag}>`) > before.lastIndexOf(`</${tag}>`);
			expect(inside("DemoReadOnly") || inside("ConnectorManageAction")).toBe(true);
			found += 1;
			from = at + anchor.length;
		}
		expect(found).toBeGreaterThan(0);
	});
});
