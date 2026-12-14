/**
 * @jest-environment jsdom
 *
 * SHIELD: Shield360 Bot Check — the widget served at /bot-check/widget.js.
 * Runs the real file in a page: it renders, solves with Web Crypto, fills the
 * hidden field the contract names, shows the footer, keeps a keyboard route on
 * failure, and calls nothing but its own deployment.
 */
import { readFileSync } from "fs";
import { join } from "path";
import { webcrypto } from "crypto";
import { TextDecoder, TextEncoder } from "util";

const FILE = join(__dirname, "../../../public/bot-check/widget.js");
const SOURCE = readFileSync(FILE, "utf8");

/** A real challenge in the upstream shape: key prefix "0", so a few tries. */
const CHALLENGE = {
	parameters: { algorithm: "PBKDF2/SHA-256", nonce: "00112233445566778899aabbccddeeff", salt: "ffeeddccbbaa99887766554433221100", cost: 1, keyLength: 32, keyPrefix: "0", expiresAt: Math.floor(Date.now() / 1000) + 300, data: {} },
	signature: "ab",
};

function runWidget() {
	const script = document.createElement("script");
	script.src = "https://app.shield360.test/bot-check/widget.js";
	Object.defineProperty(document, "currentScript", { configurable: true, value: script });
	// eslint-disable-next-line no-new-func
	new Function(SOURCE)();
}

async function until(check: () => boolean) {
	for (let i = 0; i < 400 && !check(); i++) await new Promise((done) => setTimeout(done, 5));
	expect(check()).toBe(true);
}

beforeAll(() => {
	Object.defineProperty(window, "crypto", { configurable: true, value: webcrypto });
	Object.assign(globalThis, { TextEncoder, TextDecoder });
});

beforeEach(() => {
	document.body.innerHTML = '<form><div class="s360-bot-check" data-sitekey="s360ck_pub_test"></div></form>';
});

describe("Bot Check widget", () => {
	it("is small, keeps the license and makes no third-party calls", () => {
		expect(SOURCE.length).toBeLessThan(20 * 1024);
		expect(SOURCE).toContain("Copyright (c) 2023-2026 Daniel Regeci");
		expect(SOURCE).toContain("Permission is hereby granted");
		const code = SOURCE.replace(/\/\*[\s\S]*?\*\//g, "");
		expect(code).not.toMatch(/altcha/i);
		expect(code.match(/https?:\/\//g)).toBeNull();
		expect(code).not.toMatch(/localStorage|sessionStorage|document\.cookie|<iframe|window\.open|@font-face|<a\b/i);
	});

	it("solves, fills the hidden field and asks only its own origin", async () => {
		const fetchMock = jest.fn(async () => ({ ok: true, json: async () => CHALLENGE }));
		(globalThis as any).fetch = fetchMock;
		runWidget();
		const host = document.querySelector<HTMLElement>(".s360-bot-check")!;
		const input = host.querySelector<HTMLInputElement>('input[name="s360-bot-check-response"]')!;
		expect(input.type).toBe("hidden");
		await until(() => !!input.value);
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect((fetchMock.mock.calls as unknown as [string][])[0][0]).toBe("https://app.shield360.test/api/bot-check/challenge?sitekey=s360ck_pub_test&hostname=localhost");

		const token = JSON.parse(Buffer.from(input.value, "base64url").toString());
		expect(token.challenge).toEqual(CHALLENGE);
		expect(token.solution.derivedKey.startsWith("0")).toBe(true);
		expect(token.client).toEqual({ automation: false });

		const root = host.shadowRoot!;
		expect(root.querySelector(".name")!.textContent).toBe("Shield360");
		expect(root.querySelector(".foot")!.textContent).toBe("Privacy-first");
		expect(root.querySelector("a")).toBeNull();
		const status = root.querySelector("[role=status]")!;
		expect(status.getAttribute("aria-live")).toBe("polite");
		expect(status.textContent).toBe("Success!");
	});

	it("sends a platform's tenant scope with the challenge, and nothing when there is none", async () => {
		document.body.innerHTML = '<form><div class="s360-bot-check" data-sitekey="s360ck_pub_test" data-scope="env_1a2b"></div></form>';
		const fetchMock = jest.fn(async () => ({ ok: true, json: async () => CHALLENGE }));
		(globalThis as any).fetch = fetchMock;
		runWidget();
		const input = document.querySelector<HTMLInputElement>('input[name="s360-bot-check-response"]')!;
		await until(() => !!input.value);
		expect((fetchMock.mock.calls as unknown as [string][])[0][0]).toBe("https://app.shield360.test/api/bot-check/challenge?sitekey=s360ck_pub_test&hostname=localhost&scope=env_1a2b");
	});

	it("offers a keyboard-reachable retry when the challenge is refused", async () => {
		(globalThis as any).fetch = jest.fn(async () => ({ ok: false, status: 403 }));
		runWidget();
		const root = document.querySelector<HTMLElement>(".s360-bot-check")!.shadowRoot!;
		const retry = root.querySelector("button")!;
		await until(() => !retry.hidden);
		expect(retry.getAttribute("type")).toBe("button");
		expect(retry.textContent).toBe("Try again");
		(globalThis as any).fetch = jest.fn(async () => ({ ok: true, json: async () => CHALLENGE }));
		retry.click();
		await until(() => root.querySelector("[role=status]")!.textContent === "Success!");
	});

	it("matches the page it sits on unless data-theme says otherwise", async () => {
		(globalThis as any).fetch = jest.fn(async () => ({ ok: true, json: async () => CHALLENGE }));
		document.body.innerHTML =
			'<div style="background-color: rgb(17, 24, 39)"><form><div class="s360-bot-check" data-sitekey="s360ck_pub_test"></div></form></div>' +
			'<div style="background-color: rgb(17, 24, 39)"><form><div class="s360-bot-check" data-sitekey="s360ck_pub_test" data-theme="light"></div></form></div>' +
			'<div style="background-color: rgb(255, 255, 255)"><form><div class="s360-bot-check" data-sitekey="s360ck_pub_test"></div></form></div>';
		runWidget();
		const themes = Array.from(document.querySelectorAll<HTMLElement>(".s360-bot-check")).map((el) => el.shadowRoot!.querySelector(".box")!.getAttribute("data-theme"));
		expect(themes).toEqual(["dark", "light", "light"]);
	});

	it("updates the field in place, visibly to a mutation observer, and clears it at expiry", async () => {
		const soon = { ...CHALLENGE, parameters: { ...CHALLENGE.parameters, expiresAt: Math.floor(Date.now() / 1000) } };
		(globalThis as any).fetch = jest.fn(async () => ({ ok: true, json: async () => soon }));
		runWidget();
		const input = document.querySelector<HTMLInputElement>('input[name="s360-bot-check-response"]')!;
		const seen: (string | null)[] = [];
		new MutationObserver((records) => records.forEach(() => seen.push(input.getAttribute("value")))).observe(input, { attributes: true, attributeFilter: ["value"] });
		await until(() => !!input.value);
		const token = input.value;
		(globalThis as any).fetch = jest.fn(async () => ({ ok: false, status: 500 }));
		await until(() => input.value === "");
		await until(() => seen.includes(token) && seen[seen.length - 1] === "");
		expect(document.querySelectorAll('input[name="s360-bot-check-response"]')).toHaveLength(1);
	}, 5000);

	it("renders new elements on each run and leaves rendered ones alone", async () => {
		(globalThis as any).fetch = jest.fn(async () => ({ ok: true, json: async () => CHALLENGE }));
		runWidget();
		const first = document.querySelector<HTMLElement>(".s360-bot-check")!;
		await until(() => !!first.querySelector("input")!.value);
		const value = first.querySelector("input")!.value;
		const second = document.createElement("div");
		second.className = "s360-bot-check";
		second.setAttribute("data-sitekey", "other");
		document.querySelector("form")!.appendChild(second);
		runWidget();
		await until(() => !!second.querySelector("input")?.value);
		expect(first.querySelectorAll("input")).toHaveLength(1);
		expect(first.querySelector("input")!.value).toBe(value);
		expect((fetch as jest.Mock).mock.calls).toHaveLength(2);
	});

	it("takes the site's own wording", async () => {
		document.body.innerHTML = '<div class="s360-bot-check" data-sitekey="k" data-text-verified="Geprüft"></div>';
		(globalThis as any).fetch = jest.fn(async () => ({ ok: true, json: async () => CHALLENGE }));
		runWidget();
		const root = document.querySelector<HTMLElement>(".s360-bot-check")!.shadowRoot!;
		await until(() => root.querySelector("[role=status]")!.textContent === "Geprüft");
	});
});
