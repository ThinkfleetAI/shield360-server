/** @jest-environment jsdom */
import { act, fireEvent, render, screen } from "@testing-library/react";
import AppPicker, { APPS_URL, appOptions } from "@/components/(playground)/apm/app-picker";
import * as en from "@/constants/messages/en";
import type { ServiceRow } from "@/lib/apm/shared";

// SHIELD: app scope — finding an app by name.

// cmdk measures its list; jsdom has no ResizeObserver or scrollIntoView.
beforeAll(() => {
	(global as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
		observe() {}
		unobserve() {}
		disconnect() {}
	};
	Element.prototype.scrollIntoView = jest.fn();
});

const row = (service: string, environment: string, requests: number): ServiceRow =>
	({ service, environment, agentKey: `${service}-${environment}`, requests, perSecond: 0, errorRate: 0, apdex: null, lastSeen: null, p50: null, p95: null, p99: null }) as ServiceRow;

it("lists each app once, by its busiest environment, in name order", () => {
	const apps = appOptions([row("demo-api", "qa", 5), row("ispector-api", "prod", 9), row("demo-api", "prod", 50)]);
	expect(apps.map((a) => [a.service, a.environment])).toEqual([["ispector-api", "prod"], ["demo-api", "prod"]]);
});

it("searches apps and hands back the one picked, or all apps", async () => {
	global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ data: { range: "24h", services: [row("demo-api", "prod", 50), row("ispector-api", "prod", 9)] } }) })) as unknown as typeof fetch;
	const onChange = jest.fn();
	await act(async () => {
		render(<AppPicker value={null} onChange={onChange} />);
	});
	await act(async () => {
		fireEvent.click(screen.getByRole("combobox"));
	});
	expect((global.fetch as jest.Mock).mock.calls[0][0]).toBe(APPS_URL);
	await act(async () => {
		fireEvent.click(await screen.findByText("demo-api"));
	});
	expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ service: "demo-api", agentKey: "demo-api-prod" }));
	await act(async () => {
		fireEvent.click(screen.getByRole("combobox"));
	});
	await act(async () => {
		fireEvent.click(screen.getByText(en.APP_SCOPE_ALL, { selector: "[cmdk-item]" }));
	});
	expect(onChange).toHaveBeenLastCalledWith(null);
});
