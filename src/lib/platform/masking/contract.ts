// SHIELD: detections from logs — the shared masking contract
// (sdk/rasp/README.md "Masking (normative)"), held to the same cases every SDK
// is (sdk/rasp/testdata/masking.json). A copy of the TypeScript SDK's
// sdk/typescript/src/masking.ts (text and attribute names only): the client
// cannot import the SDK's sources. Keep the two in step; the shared cases
// fail when they are not.
//
// The platform uses it to decide whether a value read back from telemetry
// passes the contract (maskSecrets(v) === v) before it is shown or stored.

export const LOOKAHEAD = 1024;
export const MASK = "***";

const KEY =
	"(?:pass(?:word|wd|phrase)?|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key" +
	"|client[_-]?secret|auth(?:orization)?|bearer|cookie|session(?:[_-]?id)?|credentials?)";
const PAIR = new RegExp(
	"(" +
		KEY +
		`["']?[ \\t]*[=:][ \\t]*)` +
		`("(?:[^"\\\\]|\\\\.)*"?|'(?:[^'\\\\]|\\\\.)*'?` +
		`|(?:(?:bearer|basic|digest|negotiate|token)[ \\t]+)?[^ \\t\\r\\n\\f\\x0B&;,'"]+)`,
	"gi",
);
const BEARER = /(bearer[ \t]+)[A-Za-z0-9._~+/=-]+/gi;
const RUN = /[A-Za-z0-9_\-+/=.]{20,}/g;
const PIECE_SPLIT = /[./\-_=]/;
const READABLE = /^[A-Za-z]+[0-9]{0,4}$/;
const VOWELS = new Set("aeiouyAEIOUY");

export const SENSITIVE_WORDS = new Set([
	"password",
	"passwd",
	"passphrase",
	"pwd",
	"secret",
	"token",
	"apikey",
	"authorization",
	"cookie",
	"credential",
	"credentials",
	"bearer",
	"otp",
	"signature",
	"privatekey",
	"sessionid",
	"jwt",
	"accesskey",
	"secretkey",
]);
export const SENSITIVE_PAIRS = new Set([
	"api key",
	"private key",
	"access key",
	"secret key",
	"session id",
]);

const isUpper = (c: string) => c >= "A" && c <= "Z";
const isLower = (c: string) => c >= "a" && c <= "z";
const isDigit = (c: string) => c >= "0" && c <= "9";

function readable(piece: string): boolean {
	if (!READABLE.test(piece)) return false;
	let letters = 0;
	let vowels = 0;
	let upperRun = 0;
	let longest = 0;
	let transitions = 0;
	let previous = "";
	for (const c of piece) {
		if (isDigit(c)) continue;
		letters += 1;
		if (VOWELS.has(c)) vowels += 1;
		if (isUpper(c)) {
			upperRun += 1;
			longest = Math.max(longest, upperRun);
			if (isLower(previous)) transitions += 1;
		} else {
			upperRun = 0;
		}
		previous = c;
	}
	return vowels * 5 >= letters && longest <= 6 && transitions * 3 <= letters;
}

/** Whether a run of 20+ token characters reads as a secret rather than an identifier. */
export function isOpaque(run: string): boolean {
	if (run.includes("+") || run.endsWith("=")) return true;
	return run.split(PIECE_SPLIT).some((p) => p.length >= 8 && !readable(p));
}

function maskCredentials(value: string): string {
	return value
		.replace(PAIR, (_m, name: string, v: string) => {
			if (v.startsWith('"')) return `${name}"${MASK}"`;
			if (v.startsWith("'")) return `${name}'${MASK}'`;
			return name + MASK;
		})
		.replace(BEARER, (_m, word: string) => word + MASK);
}

/** `value` with credentials and opaque tokens masked; nothing is cut. */
export function maskSecrets(value: string): string {
	return maskCredentials(value).replace(RUN, (run) =>
		isOpaque(run) ? MASK : run,
	);
}

/** At most `limit` characters of `value`, masked before it is cut. */
export function maskText(value: string, limit: number): string {
	return maskSecrets(value.slice(0, limit + LOOKAHEAD)).slice(0, limit);
}

function words(key: string): string[] {
	const out: string[] = [];
	for (const chunk of key.split(/[^A-Za-z0-9]+/)) {
		let start = 0;
		for (let i = 1; i < chunk.length; i++) {
			const a = chunk[i - 1];
			const b = chunk[i];
			const next = i + 1 < chunk.length ? chunk[i + 1] : "";
			const lowerToUpper = (isLower(a) || isDigit(a)) && isUpper(b);
			const acronymEnd = isUpper(a) && isUpper(b) && isLower(next);
			if (lowerToUpper || acronymEnd) {
				out.push(chunk.slice(start, i));
				start = i;
			}
		}
		if (chunk) out.push(chunk.slice(start));
	}
	return out.filter(Boolean).map((w) => w.toLowerCase());
}

/** Whether an attribute name names a credential (`password`, `x-api-key`, `sessionId`). */
export function isSensitiveKey(key: string): boolean {
	const w = words(key);
	if (w.some((word) => SENSITIVE_WORDS.has(word))) return true;
	for (let i = 0; i + 1 < w.length; i++)
		if (SENSITIVE_PAIRS.has(`${w[i]} ${w[i + 1]}`)) return true;
	return false;
}

/** Whether a value read back from telemetry passes the contract unchanged: no credential, no opaque token, not itself a mask. */
export const passesMasking = (value: string): boolean =>
	!!value && !value.includes(MASK) && maskSecrets(value) === value;
