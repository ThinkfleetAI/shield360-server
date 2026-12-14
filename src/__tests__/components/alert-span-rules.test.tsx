/**
 * @jest-environment jsdom
 *
 * SHIELD: span rules in the alert rule form — conditions are edited as rows
 * (values typed comma-separated, "is set" takes none), the group-by list is
 * typed, and what reaches the rule's params is clean arrays. A template fills
 * the form for a windowed span-health rule, which is saved as typed.
 */
jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));
jest.mock("next/navigation", () => ({
	useRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
	useSearchParams: () => new URLSearchParams(),
	usePathname: () => "/alerts",
}));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import SpanRuleFields from "@/components/(playground)/alerts/span-rule-fields";
import AlertRules from "@/components/(playground)/alerts/rules";
import getMessage from "@/constants/messages";
import { getPingStatus } from "@/selectors/database-config";
import { getCurrentProject } from "@/selectors/project";
import { useRootStore } from "@/store";

const m = getMessage();

function Harness({ initial, onParams }: { initial: Record<string, unknown>; onParams: (p: Record<string, unknown>) => void }) {
	const [params, setParams] = useState(initial);
	return (
		<SpanRuleFields
			params={params}
			onChange={(p) => {
				setParams(p);
				onParams(p);
			}}
		/>
	);
}

describe("SpanRuleFields", () => {
	it("edits conditions and group-by into clean params", () => {
		const onParams = jest.fn();
		render(<Harness initial={{ conditions: [{ field: "cost", op: "gt", values: ["1"] }], groupBy: ["model"] }} onParams={onParams} />);

		fireEvent.click(screen.getByRole("button", { name: m.ALERTS_CONDITION_ADD }));
		const values = screen.getAllByLabelText(m.ALERTS_FIELD_CONDITION_VALUES);
		fireEvent.change(values[1], { target: { value: "gpt-4o, o1," } });
		// The typed text, trailing comma included, stays as typed.
		expect((values[1] as HTMLInputElement).value).toBe("gpt-4o, o1,");
		let last = onParams.mock.calls.at(-1)![0];
		expect(last.conditions[1]).toEqual({ field: "model", op: "eq", values: ["gpt-4o", "o1"] });

		fireEvent.change(screen.getAllByLabelText(m.ALERTS_FIELD_CONDITION_OP)[1], { target: { value: "exists" } });
		last = onParams.mock.calls.at(-1)![0];
		expect(last.conditions[1]).toEqual({ field: "model", op: "exists", values: [] });
		expect(screen.getAllByLabelText(m.ALERTS_FIELD_CONDITION_VALUES)[1]).toBeDisabled();

		fireEvent.change(screen.getByLabelText(m.ALERTS_FIELD_GROUP_BY, { exact: false }), { target: { value: "model, service, gen_ai.tool.name, extra" } });
		last = onParams.mock.calls.at(-1)![0];
		expect(last.groupBy).toEqual(["model", "service", "gen_ai.tool.name"]);

		fireEvent.click(screen.getAllByRole("button", { name: m.ALERTS_CONDITION_REMOVE })[0]);
		last = onParams.mock.calls.at(-1)![0];
		expect(last.conditions).toEqual([{ field: "model", op: "exists", values: [] }]);
	});

	it("says when there are no conditions", () => {
		render(<Harness initial={{}} onParams={jest.fn()} />);
		expect(screen.getByText(m.ALERTS_CONDITIONS_NONE)).toBeInTheDocument();
	});
});

describe("rule form templates", () => {
	it("fills a span-health rule from a template and saves it", async () => {
		(useRootStore as unknown as jest.Mock).mockImplementation((selector: unknown) => {
			if (selector === getPingStatus) return "success";
			if (selector === getCurrentProject) return { id: "proj_a" };
			return "production";
		});
		const posted: unknown[] = [];
		const template = {
			id: "error_rate",
			name: m.ALERT_TEMPLATE_ERROR_RATE_NAME,
			description: m.ALERT_TEMPLATE_ERROR_RATE,
			type: "span_health",
			severity: "warning",
			cooldownMinutes: 15,
			params: { metric: "error_rate", operator: "gt", threshold: 0.25, windowSec: 300, groupBy: ["service"], conditions: [], minSamples: 20 },
		};
		const meta = {
			canManage: true,
			email: { available: true, transport: "ses", reason: null },
			slackApp: false,
			teamsBot: false,
			ruleTypes: [
				{ type: "spend_over", kind: "spend.threshold", defaultSeverity: "warning", defaults: { amount: 1000, windowHours: 24 } },
				{ type: "span_health", kind: "span.health", defaultSeverity: "warning", defaults: template.params },
			],
			kinds: [],
			templates: [template],
		};
		global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
			const path = String(url).split("?")[0];
			if (path === "/api/alerting/rules" && init?.method === "POST") {
				posted.push(JSON.parse(String(init.body)));
				return { ok: true, status: 201, json: async () => ({ data: { id: "r1", ...JSON.parse(String(init.body)), channelIds: [], params: {}, enabled: true, firing: false } }) } as Response;
			}
			const data = path === "/api/alerting/meta" ? meta : [];
			return { ok: true, status: 200, json: async () => ({ data }) } as Response;
		}) as unknown as typeof fetch;

		render(<AlertRules />);
		fireEvent.click(await screen.findByRole("button", { name: m.ALERTS_RULES_ADD }));
		fireEvent.change(screen.getByLabelText(new RegExp(`^${m.ALERTS_TEMPLATES}`)), { target: { value: "error_rate" } });
		expect(screen.getByLabelText(m.ALERTS_FIELD_NAME)).toHaveValue(m.ALERT_TEMPLATE_ERROR_RATE_NAME);
		expect(screen.getByLabelText(m.ALERTS_FIELD_WINDOW_SECONDS)).toHaveValue(300);
		fireEvent.change(screen.getByLabelText(new RegExp(`^${m.ALERTS_FIELD_THRESHOLD}`)), { target: { value: "0.1" } });
		fireEvent.click(screen.getByRole("button", { name: m.ALERTS_SAVE }));
		await waitFor(() => expect(posted).toHaveLength(1));
		expect(posted[0]).toMatchObject({
			name: m.ALERT_TEMPLATE_ERROR_RATE_NAME,
			type: "span_health",
			cooldownMinutes: 15,
			params: { metric: "error_rate", operator: "gt", threshold: 0.1, windowSec: 300, groupBy: ["service"], minSamples: 20 },
		});
	});
});
