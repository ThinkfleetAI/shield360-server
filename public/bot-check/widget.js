/*!
 * Shield360 Bot Check widget. No third-party calls: it talks only to the
 * Shield360 deployment it was loaded from.
 *
 * The solver below is adapted from altcha-lib (https://github.com/altcha-org/altcha-lib),
 * reduced to PBKDF2/SHA-256 with the Web Crypto API.
 *
 * MIT License
 *
 * Copyright (c) 2023-2026 Daniel Regeci
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
(function () {
	"use strict";

	var FIELD = "s360-bot-check-response";
	var SCRIPT = document.currentScript || document.querySelector('script[src*="/bot-check/widget.js"]');
	/* Never location.origin alone: in a sandboxed frame it is the string "null". */
	var ORIGIN = SCRIPT && SCRIPT.src ? new URL(SCRIPT.src).origin : location.origin;
	/** Solve again this long before a challenge expires, so a slow visitor's form still has a live token. */
	var REFRESH_MARGIN_MS = 30000;
	var TIMEOUT_MS = 90000;

	/* Override any of these with data-text-<name> on the element, for your own language. */
	var TEXT = {
		verifying: "Verifying…",
		verified: "Success!",
		error: "Verification failed",
		retry: "Try again",
		powered: "Shield360",
		privacy: "Privacy-first",
	};
	/* The brand is plain text: a sandboxed frame cannot open a link. */

	var LIGHT = "--bg:#fafafa;--fg:#1c1917;--muted:#78716c;--line:#e0e0e0;--track:#e7e5e4;--ok:#16a34a;--bad:#dc2626;--brand:#0f766e;--shadow:0 1px 2px rgba(0,0,0,.05)";
	var DARK = "--bg:#232326;--fg:#f4f4f5;--muted:#a1a1aa;--line:#3f3f46;--track:#3f3f46;--ok:#22c55e;--bad:#f87171;--brand:#2dd4bf;--shadow:none";
	var CSS =
		":host{display:inline-block;max-width:100%;vertical-align:top}" +
		":host([data-size=flexible]){display:block}" +
		".box{" + LIGHT + ";box-sizing:border-box;display:flex;align-items:center;justify-content:space-between;gap:12px;width:300px;max-width:100%;height:65px;padding:0 14px;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--fg);box-shadow:var(--shadow);font:14px/1.3 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;-webkit-font-smoothing:antialiased}" +
		".box[data-theme=dark]{" + DARK + "}" +
		":host([data-size=flexible]) .box{width:100%;min-width:260px}" +
		".status{display:flex;align-items:center;gap:12px;min-width:0}" +
		".icon{position:relative;flex:none;width:28px;height:28px}" +
		".icon svg{position:absolute;inset:0;width:28px;height:28px;opacity:0;transform:scale(.6);transition:opacity .2s,transform .25s cubic-bezier(.3,1.6,.6,1)}" +
		".spin{position:absolute;inset:2px;border-radius:50%;border:3px solid var(--track);border-top-color:var(--brand);animation:s .8s linear infinite;transition:opacity .15s}" +
		"[data-state=verified] .spin,[data-state=error] .spin{opacity:0;animation:none}" +
		"[data-state=verified] .ok,[data-state=error] .bad{opacity:1;transform:scale(1)}" +
		".ok circle{fill:var(--ok)}.bad circle{fill:var(--bad)}" +
		".ok path{stroke-dasharray:20;stroke-dashoffset:20}" +
		"[data-state=verified] .ok path{animation:d .35s .1s ease-out forwards}" +
		"@keyframes s{to{transform:rotate(360deg)}}@keyframes d{to{stroke-dashoffset:0}}" +
		"@media (prefers-reduced-motion:reduce){.spin{animation-duration:2.4s}.icon svg{transition:none}[data-state=verified] .ok path{animation:none;stroke-dashoffset:0}}" +
		".text{display:flex;flex-direction:column;align-items:flex-start;gap:2px;min-width:0}" +
		".label{font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}" +
		"button{padding:0;border:0;background:none;color:var(--muted);font:inherit;font-size:12px;text-decoration:underline;text-underline-offset:2px;cursor:pointer}" +
		"button:hover{color:var(--fg)}button:focus-visible{outline:2px solid var(--brand);outline-offset:2px;border-radius:2px}" +
		"button[hidden]{display:none}" +
		".brand{display:flex;flex:none;flex-direction:column;align-items:flex-end;gap:3px}" +
		".mark{display:flex;align-items:center;gap:5px;font-size:13px;font-weight:700;letter-spacing:-.01em}" +
		".mark svg{width:16px;height:18px;color:var(--brand)}" +
		".foot{font-size:10px;color:var(--muted)}";

	var ICONS =
		'<span class="spin"></span>' +
		'<svg class="ok" viewBox="0 0 28 28"><circle cx="14" cy="14" r="14"/><path d="M8.5 14.5l3.8 3.8 7.2-8" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>' +
		'<svg class="bad" viewBox="0 0 28 28"><circle cx="14" cy="14" r="14"/><path d="M14 8v7.5" stroke="#fff" stroke-width="2.6" stroke-linecap="round"/><circle cx="14" cy="20" r="1.6" fill="#fff" style="fill:#fff"/></svg>';
	var SHIELD = '<svg viewBox="0 0 16 18" aria-hidden="true"><path d="M8 .8 1.2 3.4v5c0 4.2 2.9 7.4 6.8 8.8 3.9-1.4 6.8-4.6 6.8-8.8v-5z" fill="currentColor"/><path d="m5 9 2.1 2.1L11.2 7" fill="none" stroke="#fff" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';

	/* Luminance of a computed color, or -1 when it is transparent. */
	function luminance(color) {
		var m = /rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?/.exec(color || "");
		if (!m || (m[4] !== undefined && parseFloat(m[4]) < 0.5)) return -1;
		return (0.2126 * m[1] + 0.7152 * m[2] + 0.0722 * m[3]) / 255;
	}

	/* data-theme light or dark wins; otherwise match what the widget sits on, then the visitor's setting. */
	function themeOf(element) {
		var asked = element.getAttribute("data-theme");
		if (asked === "light" || asked === "dark") return asked;
		for (var node = element; node && node.nodeType === 1; node = node.parentElement) {
			var lum = luminance(getComputedStyle(node).backgroundColor);
			if (lum >= 0) return lum < 0.5 ? "dark" : "light";
		}
		return window.matchMedia && matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
	}

	function hexBytes(hex) {
		var out = new Uint8Array(hex.length / 2);
		for (var i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
		return out;
	}

	function toHex(buffer) {
		return Array.prototype.map
			.call(new Uint8Array(buffer), function (b) {
				return ("0" + b.toString(16)).slice(-2);
			})
			.join("");
	}

	/* Tries counters until the derived key starts with the challenge's prefix. */
	async function solve(parameters, isCancelled) {
		var nonce = hexBytes(parameters.nonce);
		var salt = hexBytes(parameters.salt);
		var prefix = parameters.keyPrefix.toLowerCase();
		var password = new Uint8Array(nonce.length + 4);
		password.set(nonce, 0);
		var view = new DataView(password.buffer);
		var started = Date.now();
		var lastYield = started;
		for (var counter = 0; ; counter++) {
			if (isCancelled() || Date.now() - started > TIMEOUT_MS) return null;
			view.setUint32(nonce.length, counter, false);
			var key = await crypto.subtle.importKey("raw", password, "PBKDF2", false, ["deriveBits"]);
			var bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: salt, iterations: parameters.cost }, key, parameters.keyLength * 8);
			var hex = toHex(bits);
			if (hex.indexOf(prefix) === 0) return { counter: counter, derivedKey: hex };
			if (Date.now() - lastYield > 200) {
				await new Promise(function (done) {
					setTimeout(done, 0);
				});
				lastYield = Date.now();
			}
		}
	}

	/* Advisory: a client can fake this, so the server treats it as one signal among several. */
	function automationSigns() {
		var nav = navigator;
		return !!(nav.webdriver || /HeadlessChrome/.test(nav.userAgent) || window.callPhantom || window._phantom || window.__nightmare || window.domAutomation);
	}

	function encodeToken(token) {
		var bytes = new TextEncoder().encode(JSON.stringify(token));
		var binary = "";
		for (var i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
		return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
	}

	function render(element) {
		/* Survives another run of this script: a rendered element is left alone. */
		if (element.__s360BotCheck) return element.__s360BotCheck;
		var sitekey = element.getAttribute("data-sitekey") || "";
		var text = {};
		Object.keys(TEXT).forEach(function (name) {
			text[name] = element.getAttribute("data-text-" + name) || TEXT[name];
		});

		var input = document.createElement("input");
		input.type = "hidden";
		input.name = FIELD;
		element.appendChild(input);
		/* The attribute, in place: a MutationObserver watching the field sees every change. */
		function setToken(value) {
			input.setAttribute("value", value);
		}

		var root = element.attachShadow({ mode: "open" });
		if (root.adoptedStyleSheets && window.CSSStyleSheet && CSSStyleSheet.prototype.replaceSync) {
			/* Not subject to a page's style-src. */
			var sheet = new CSSStyleSheet();
			sheet.replaceSync(CSS);
			root.adoptedStyleSheets = [sheet];
		} else {
			var style = document.createElement("style");
			style.textContent = CSS;
			root.appendChild(style);
		}
		var box = document.createElement("div");
		box.className = "box";
		box.innerHTML =
			'<div class="status"><span class="icon" aria-hidden="true">' + ICONS + '</span><span class="text"><span class="label" role="status" aria-live="polite"></span><button type="button" hidden></button></span></div>' +
			'<div class="brand"><span class="mark">' + SHIELD + '<span class="name"></span></span><span class="foot"></span></div>';
		box.setAttribute("data-theme", themeOf(element));
		root.appendChild(box);
		var label = box.querySelector(".label");
		var retry = box.querySelector("button");
		retry.textContent = text.retry;
		box.querySelector(".name").textContent = text.powered;
		box.querySelector(".foot").textContent = text.privacy;
		/* Follow a page that switches theme with the visitor's setting. */
		if (window.matchMedia) {
			var scheme = matchMedia("(prefers-color-scheme: dark)");
			var follow = function () {
				box.setAttribute("data-theme", themeOf(element));
			};
			if (scheme.addEventListener) scheme.addEventListener("change", follow);
		}

		var run = 0;
		var refreshTimer = null;
		var pendingSubmit = null;

		function setState(state) {
			box.setAttribute("data-state", state);
			label.textContent = text[state];
			retry.hidden = state !== "error";
		}

		function fire(name, detail) {
			element.dispatchEvent(new CustomEvent("s360-bot-check:" + name, { bubbles: true, detail: detail }));
		}

		async function start() {
			var mine = ++run;
			var stale = function () {
				return mine !== run;
			};
			clearTimeout(refreshTimer);
			setToken("");
			setState("verifying");
			try {
				/* The host is a claim, read only when the browser cannot vouch for this page (a sandboxed frame). */
				var hostname = element.getAttribute("data-hostname") || location.hostname;
				/* A platform serving many tenants from one key names the tenant; it is signed into the challenge. */
				var scope = element.getAttribute("data-scope");
				var query = "?sitekey=" + encodeURIComponent(sitekey) + (hostname ? "&hostname=" + encodeURIComponent(hostname) : "") + (scope ? "&scope=" + encodeURIComponent(scope) : "");
				var answer = await fetch(ORIGIN + "/api/bot-check/challenge" + query, { credentials: "same-origin" });
				if (!answer.ok) throw new Error("challenge " + answer.status);
				var challenge = await answer.json();
				var solution = await solve(challenge.parameters, stale);
				if (stale()) return;
				if (!solution) throw new Error("timeout");
				setToken(encodeToken({ challenge: challenge, solution: solution, client: { automation: automationSigns() } }));
				setState("verified");
				fire("verified", { response: input.value });
				var callback = element.getAttribute("data-callback");
				if (callback && typeof window[callback] === "function") window[callback](input.value);
				if (pendingSubmit) {
					var form = pendingSubmit;
					pendingSubmit = null;
					form.requestSubmit ? form.requestSubmit() : form.submit();
				}
				/* start() clears the field first, so no expired token is ever left in it. */
				var left = challenge.parameters.expiresAt * 1000 - Date.now() - REFRESH_MARGIN_MS;
				refreshTimer = setTimeout(start, Math.max(left, 1000));
			} catch (err) {
				if (stale()) return;
				pendingSubmit = null;
				setToken("");
				setState("error");
				fire("error", {});
			}
		}

		retry.addEventListener("click", start);
		var form = element.closest("form");
		if (form) {
			form.addEventListener("submit", function (event) {
				if (input.value) return;
				/* Still working: hold the form and send it when the check finishes. */
				event.preventDefault();
				event.stopImmediatePropagation();
				if (box.getAttribute("data-state") === "verifying") pendingSubmit = form;
				else start();
			});
		}

		var instance = { reset: start, element: element };
		element.__s360BotCheck = instance;
		start();
		return instance;
	}

	function renderAll() {
		Array.prototype.forEach.call(document.querySelectorAll(".s360-bot-check[data-sitekey]"), render);
	}

	/* For forms added after load, and to get a fresh token after a form sent by script. */
	window.s360BotCheck = {
		render: render,
		reset: function (element) {
			render(element).reset();
		},
	};

	if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", renderAll);
	else renderAll();
})();
