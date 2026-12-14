// SHIELD: external firewalls — a scripted stand-in for the provider APIs. No
// request ever leaves the test: every call must match a scripted route.
// A .js file so jest's testMatch does not treat it as a suite.
//
// route: { method, match: RegExp | (call) => boolean, reply: (call) => { status?, body?, text?, headers? } }
// call:  { method, url, headers, body (parsed JSON or raw text), raw }

function fakeHttp(routes) {
	const calls = [];
	const deps = {
		now: () => Date.now(),
		sleep: async () => undefined,
		fetch: async (input, init = {}) => {
			const raw = typeof init.body === "string" ? init.body : "";
			let body = raw;
			try {
				body = raw ? JSON.parse(raw) : null;
			} catch {
				body = raw;
			}
			const call = { method: init.method || "GET", url: String(input), headers: init.headers || {}, body, raw };
			calls.push(call);
			const route = routes.find((r) => r.method === call.method && (typeof r.match === "function" ? r.match(call) : r.match.test(call.url)));
			if (!route) throw new Error(`unscripted ${call.method} ${call.url}`);
			const out = route.reply(call);
			const text = out.text !== undefined ? out.text : out.body === undefined ? "" : JSON.stringify(out.body);
			return new Response(text, { status: out.status || 200, headers: out.headers });
		},
	};
	return { deps, calls };
}

module.exports = { fakeHttp };
