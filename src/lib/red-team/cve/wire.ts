import type { PatchFeedSample } from "@/lib/security/patch-feed/types";

// SHIELD: virtual patching — a sample request exactly as the red team runner
// (cli/internal/redteam) will put it on the wire: a method, a path, the
// query as a map (the runner sorts the keys and encodes them as Go's
// url.Values does), its own headers and a raw body. The neutralizer and the
// rule matchers work on this shape, so what they judge is what is sent.
//
// Pure and browser-safe.

export type WireRequest = {
	method: string;
	/** The path without the query. */
	path: string;
	query: Record<string, string>;
	headers: Record<string, string>;
	body: string;
};

/** Go's url.QueryEscape: everything but A-Z a-z 0-9 - _ . ~ is escaped, a space is "+". */
export function goQueryEscape(v: string): string {
	return encodeURIComponent(v)
		.replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
		.replace(/%20/g, "+");
}

/** The query as the runner encodes it (url.Values.Encode: keys sorted). */
export function encodeQuery(query: Record<string, string>): string {
	return Object.keys(query)
		.sort()
		.map((k) => `${goQueryEscape(k)}=${goQueryEscape(query[k])}`)
		.join("&");
}

/** The request URI as sent: path, then the encoded query. */
export function requestUri(r: WireRequest): string {
	const q = encodeQuery(r.query);
	return q ? `${r.path}?${q}` : r.path;
}

const safeDecode = (v: string) => {
	try {
		return decodeURIComponent(v.replace(/\+/g, " "));
	} catch {
		return v;
	}
};

/** Name/value pairs of an urlencoded string, decoded. */
export function decodePairs(raw: string): [string, string][] {
	if (!raw) return [];
	return raw
		.split("&")
		.filter(Boolean)
		.map((part) => {
			const i = part.indexOf("=");
			return i < 0 ? [safeDecode(part), ""] : [safeDecode(part.slice(0, i)), safeDecode(part.slice(i + 1))];
		});
}

/** A catalog sample as a wire request, or null when it cannot be one (duplicate query keys: the runner sends a map). */
export function wireOf(sample: PatchFeedSample): WireRequest | null {
	if (!sample || typeof sample.path !== "string" || !sample.path.startsWith("/")) return null;
	const at = sample.path.indexOf("?");
	const path = at < 0 ? sample.path : sample.path.slice(0, at);
	const query: Record<string, string> = {};
	for (const [k, v] of decodePairs(at < 0 ? "" : sample.path.slice(at + 1))) {
		if (k in query) return null;
		query[k] = v;
	}
	const headers: Record<string, string> = {};
	for (const [k, v] of Object.entries(sample.headers ?? {})) if (typeof v === "string") headers[k] = v;
	return { method: (sample.method || "GET").toUpperCase(), path, query, headers, body: typeof sample.body === "string" ? sample.body : "" };
}

/** Back to a sample (the shape Edge's pack tests read), as it goes on the wire. */
export function sampleOf(r: WireRequest): PatchFeedSample {
	return { path: requestUri(r), method: r.method, ...(Object.keys(r.headers).length ? { headers: { ...r.headers } } : {}), ...(r.body ? { body: r.body } : {}) };
}

/** A header's value by name, any case. */
export function headerOf(r: Pick<WireRequest, "headers">, name: string): string | undefined {
	const want = name.toLowerCase();
	const key = Object.keys(r.headers).find((k) => k.toLowerCase() === want);
	return key === undefined ? undefined : r.headers[key];
}

export const contentTypeOf = (r: Pick<WireRequest, "headers">) => (headerOf(r, "content-type") ?? "").toLowerCase();

export type MultipartPart = { headers: string; name: string; filename: string | null; content: string };

/** The parts of a multipart body, or null when it is not one this reads. */
export function parseMultipart(body: string, contentType: string): { boundary: string; parts: MultipartPart[] } | null {
	const b = /boundary="?([^";]+)"?/i.exec(contentType)?.[1];
	if (!b) return null;
	const delimiter = `--${b}`;
	if (!body.startsWith(delimiter)) return null;
	const parts: MultipartPart[] = [];
	for (const chunk of body.split(delimiter).slice(1)) {
		if (chunk.startsWith("--")) break;
		const piece = chunk.replace(/^\r\n/, "").replace(/\r\n$/, "");
		const split = piece.indexOf("\r\n\r\n");
		if (split < 0) return null;
		const headers = piece.slice(0, split);
		const disposition = /content-disposition:([^\r\n]*)/i.exec(headers)?.[1] ?? "";
		const name = /\bname="((?:[^"\\]|\\.)*)"/i.exec(disposition)?.[1] ?? "";
		const file = /\bfilename="((?:[^"\\]|\\.)*)"/i.exec(disposition);
		parts.push({ headers, name: name.replace(/\\(.)/g, "$1"), filename: file ? file[1].replace(/\\(.)/g, "$1") : null, content: piece.slice(split + 4) });
	}
	return { boundary: b, parts };
}

const quoteParam = (v: string) => v.replace(/\\/g, "\\\\").replace(/"/g, '\\"');

/** A multipart body from its parts (each part's other headers kept as they were). */
export function buildMultipart(boundary: string, parts: MultipartPart[]): string {
	const body = parts
		.map((p) => {
			const others = p.headers
				.split("\r\n")
				.filter((line) => line && !/^content-disposition:/i.test(line))
				.join("\r\n");
			const disposition = `Content-Disposition: form-data; name="${quoteParam(p.name)}"${p.filename === null ? "" : `; filename="${quoteParam(p.filename)}"`}`;
			return `--${boundary}\r\n${disposition}${others ? `\r\n${others}` : ""}\r\n\r\n${p.content}\r\n`;
		})
		.join("");
	return `${body}--${boundary}--\r\n`;
}
