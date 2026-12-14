/** @jest-environment jsdom */
/**
 * SHIELD: content capture — the settings section: says it is off by default,
 * keeps the credential switch for the owner, warns that Shield360 will hold
 * live secrets, and asks to confirm before capturing more.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import ContentCaptureSettingsSection, { type ContentCaptureView } from "@/components/(playground)/data-retention/content-capture-settings";
import { DEFAULT_CONTENT_CAPTURE } from "@/lib/platform/capture/model";

jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));

const view = (over: Partial<ContentCaptureView> = {}) => ({
	contentCapture: {
		organisation: { ...DEFAULT_CONTENT_CAPTURE },
		environments: [],
		canKeepCredentials: false,
		defaults: { ...DEFAULT_CONTENT_CAPTURE },
		maxBodyBytes: 65536,
		maxCredentialDays: 30,
		...over,
	},
});

beforeEach(() => {
	(global as any).fetch = jest.fn(async () => ({ ok: true, json: async () => ({ data: view() }) }));
});

it("is off by default, and says so", () => {
	render(<ContentCaptureSettingsSection view={view()} canEdit onSaved={() => undefined} />);
	expect(screen.getByText("Off by default. Nothing is captured until you turn it on here.")).toBeTruthy();
	expect((screen.getByLabelText("What to capture") as HTMLSelectElement).value).toBe("off");
	expect((screen.getByRole("switch", { name: "Store credentials" }) as HTMLButtonElement).disabled).toBe(true);
});

it("keeps the credential switch for the owner, and warns when it is on", () => {
	const { rerender } = render(<ContentCaptureSettingsSection view={view({ organisation: { ...DEFAULT_CONTENT_CAPTURE, mode: "all" } })} canEdit onSaved={() => undefined} />);
	expect((screen.getByRole("switch", { name: "Store credentials" }) as HTMLButtonElement).disabled).toBe(true);
	expect(screen.getByText(/Only the owner, or a role given/)).toBeTruthy();
	rerender(<ContentCaptureSettingsSection view={view({ organisation: { ...DEFAULT_CONTENT_CAPTURE, mode: "all" }, canKeepCredentials: true })} canEdit onSaved={() => undefined} />);
	fireEvent.click(screen.getByRole("switch", { name: "Store credentials" }));
	expect(screen.getByTestId("credentials-warning").textContent).toContain("Shield360 holds live secrets");
});

it("asks to confirm before capturing more", async () => {
	render(<ContentCaptureSettingsSection view={view()} canEdit onSaved={() => undefined} />);
	fireEvent.change(screen.getByLabelText("What to capture"), { target: { value: "security_events" } });
	fireEvent.click(screen.getByRole("button", { name: "Save" }));
	expect(screen.getByText("Capture more request contents?")).toBeTruthy();
	expect(global.fetch).not.toHaveBeenCalled();
	await act(async () => {
		fireEvent.click(screen.getByRole("button", { name: "Capture it" }));
	});
	const [url, init] = (global.fetch as jest.Mock).mock.calls[0];
	expect(url).toBe("/api/data-retention/content-capture");
	expect(JSON.parse(init.body)).toMatchObject({ settings: { mode: "security_events" }, confirm: true });
});

it("is read-only for those who may not change what is stored", () => {
	render(<ContentCaptureSettingsSection view={view()} canEdit={false} onSaved={() => undefined} />);
	expect((screen.getByLabelText("What to capture") as HTMLSelectElement).disabled).toBe(true);
	expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
});
