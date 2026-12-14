/**
 * @jest-environment jsdom
 */
// SHIELD: data retention — the AI security findings section: the default
// shown, a change sent for the organisation, environments offered only
// shorter periods, and read-only when the caller cannot edit.

jest.mock("@/utils/api", () => ({ getRequestHeaders: (h: Record<string, string>) => h }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import AiSecurityRetentionSettings, { type AiSecurityRetentionView } from "@/components/(playground)/data-retention/ai-security-retention-settings";
import * as m from "@/constants/messages/en";

const view = (r: Partial<AiSecurityRetentionView> = {}) => ({
	aiSecurityRetention: {
		organisationDays: 90,
		effectiveDays: 90,
		environments: [{ databaseConfigId: "cfg_a", name: "Production", projectName: "App", overrideDays: null, effectiveDays: 90 }],
		...r,
	},
});

it("sends the organisation's period and hands back the saved view", async () => {
	const saved = view({ organisationDays: 30, effectiveDays: 30 });
	global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ data: { ...saved, purgesQueued: 1 } }) })) as unknown as typeof fetch;
	const onSaved = jest.fn();
	render(<AiSecurityRetentionSettings view={view()} canEdit onSaved={onSaved} />);
	const org = screen.getByLabelText(`${m.AI_SECURITY_RETENTION_TITLE}: ${m.AI_SECURITY_RETENTION_ORGANISATION}`) as HTMLSelectElement;
	expect(org.value).toBe("90");
	fireEvent.change(org, { target: { value: "30" } });
	await waitFor(() => expect(onSaved).toHaveBeenCalled());
	const [url, init] = (global.fetch as jest.Mock).mock.calls[0];
	expect(url).toBe("/api/data-retention/ai-security");
	expect(JSON.parse(init.body)).toEqual({ days: 30 });
});

it("offers an environment only periods shorter than the organisation's", () => {
	render(<AiSecurityRetentionSettings view={view()} canEdit onSaved={jest.fn()} />);
	const env = screen.getByLabelText(`${m.AI_SECURITY_RETENTION_TITLE}: Production`) as HTMLSelectElement;
	expect(Array.from(env.options).map((o) => o.value)).toEqual(["", "30"]);
	expect(env.options[0].textContent).toBe(m.AI_SECURITY_RETENTION_FOLLOW(90));
});

it("is read-only without the permission", () => {
	render(<AiSecurityRetentionSettings view={view()} canEdit={false} onSaved={jest.fn()} />);
	expect((screen.getByLabelText(`${m.AI_SECURITY_RETENTION_TITLE}: ${m.AI_SECURITY_RETENTION_ORGANISATION}`) as HTMLSelectElement).disabled).toBe(true);
});
