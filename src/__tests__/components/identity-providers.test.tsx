/** @jest-environment jsdom */
import { act, fireEvent, render, screen } from "@testing-library/react";
import IdentityProviders from "@/components/(playground)/security/identity-providers/identity-providers";
import RuleEditor from "@/components/(playground)/security/rules/rule-editor";
import * as en from "@/constants/messages/en";

// SHIELD: identity-aware access — Security → Identity providers lists the
// providers (never a secret), shows the redirect URI and the public keys, and
// covers loading, empty and error states; the rule editor builds a
// require-sign-in rule from the environment's providers.

jest.mock("next/link", () => ({ __esModule: true, default: ({ href, children, ...p }: { href: string; children: React.ReactNode }) => <a href={href} {...p}>{children}</a> }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

const PROVIDER = {
	id: "cidp000001",
	slug: "okta",
	name: "Okta",
	preset: "okta",
	issuer: "https://acme.okta.com/oauth2/default",
	clientId: "0oa-client",
	hasClientSecret: true,
	scopes: ["openid", "email", "groups"],
	groupsClaim: "groups",
	enabled: true,
	discovery: { authorizationEndpoint: "https://a", tokenEndpoint: "https://t", jwksUri: "https://k", endSessionEndpoint: null, pkceS256: true },
	discoveredAt: null,
	updatedAt: "2027-02-05T00:00:00.000Z",
	usedBy: 1,
};
const VIEW = { providers: [PROVIDER], assertionKeys: [{ kty: "EC", crv: "P-256", kid: "k1", x: "x", y: "y" }], keysRotatedAt: null, paths: { callback: "/.shield360/auth/callback", jwks: "/.shield360/auth/jwks.json", logout: "/.shield360/auth/logout" }, canManage: true };

const respond = (data: unknown, ok = true) => jest.fn(async () => ({ ok, status: ok ? 200 : 500, json: async () => data })) as unknown as typeof fetch;

it("lists providers with the redirect URI and public keys, and never a secret", async () => {
	global.fetch = respond(VIEW);
	await act(async () => {
		render(<IdentityProviders />);
	});
	expect(await screen.findByText("Okta")).toBeTruthy();
	expect(screen.getByText(en.IDP_USED_BY(1))).toBeTruthy();
	expect(screen.getAllByText("https://<app host>/.shield360/auth/callback").length).toBeGreaterThan(0);
	expect(document.body.textContent).toContain('"kid": "k1"');
	// The provider in use cannot be removed from here.
	expect((screen.getByRole("button", { name: en.IDP_DELETE }) as HTMLButtonElement).disabled).toBe(true);
	fireEvent.click(screen.getByRole("button", { name: en.IDP_EDIT }));
	expect(await screen.findByText(en.IDP_FIELD_CLIENT_SECRET_STORED)).toBeTruthy();
	const secret = document.querySelector('input[type="password"]') as HTMLInputElement;
	expect(secret).toBeTruthy();
	expect(secret.value).toBe("");
});

it("shows the empty state", async () => {
	global.fetch = respond({ ...VIEW, providers: [], assertionKeys: [] });
	await act(async () => {
		render(<IdentityProviders />);
	});
	expect(await screen.findByText(en.IDP_EMPTY_TITLE)).toBeTruthy();
	expect(screen.getByText(en.IDP_KEYS_NONE)).toBeTruthy();
});

it("shows an error with a retry", async () => {
	global.fetch = respond({ err: "x" }, false);
	await act(async () => {
		render(<IdentityProviders />);
	});
	expect(await screen.findByText(en.IDP_LOAD_FAILED)).toBeTruthy();
	expect(screen.getByRole("button", { name: en.IDP_RETRY })).toBeTruthy();
});

it("builds a require-sign-in rule from the environment's providers", async () => {
	global.fetch = respond(VIEW);
	const onApply = jest.fn();
	await act(async () => {
		render(<RuleEditor rule={null} app={null} apps={["shop"]} draft={{ rules: [], groups: { packs: {}, crawlerVerify: null } }} insertAt={0} onClose={() => undefined} onApply={onApply} />);
	});
	fireEvent.change(screen.getByLabelText(en.SR_FIELD_THREAT), { target: { value: "any_request" } });
	const action = screen.getByDisplayValue(en.SR_ACTION_LABELS.block) as HTMLSelectElement;
	fireEvent.change(action, { target: { value: "require_sign_in" } });
	expect(await screen.findByText(en.SR_SIGN_IN_HINT)).toBeTruthy();
	fireEvent.click(await screen.findByRole("button", { name: "Okta" }));
	fireEvent.change(screen.getByLabelText(en.SR_SIGN_IN_GROUPS), { target: { value: "eng\nops" } });
	fireEvent.click(screen.getByRole("button", { name: en.SR_APPLY_ADD }));
	expect(onApply).toHaveBeenCalledTimes(1);
	const rule = onApply.mock.calls[0][0];
	expect(rule.source).toEqual({ kind: "any" });
	expect(rule.action).toMatchObject({ type: "require_sign_in", signIn: { providers: ["okta"], groups: ["eng", "ops"], sessionMinutes: 60, failOpen: false } });
});
