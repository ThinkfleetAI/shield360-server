import { createHash, createHmac } from "crypto";

// SHIELD: external firewalls — AWS Signature Version 4 for the two JSON/Query
// APIs Shield360 calls in a customer's account (WAFv2 and EC2), with the
// short-lived credentials of the role it assumed there. Written here rather
// than pulling in two more SDK clients; checked against the AWS SDK's own
// signer in the tests.

export type AwsCredentials = { accessKeyId: string; secretAccessKey: string; sessionToken?: string };

const sha256 = (data: string) => createHash("sha256").update(data, "utf8").digest("hex");
const hmac = (key: string | Buffer, data: string) => createHmac("sha256", key).update(data, "utf8").digest();

/** RFC 3986 encoding, as SigV4 wants it. */
const encode = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

export function amzDate(now: Date): string {
	return now.toISOString().replace(/[:-]|\.\d{3}/g, "");
}

/**
 * The headers to send: the given ones plus host, x-amz-date, the session
 * token and the Authorization header. Every given header is signed.
 */
export function signAwsRequest(input: {
	method: string;
	url: string;
	headers: Record<string, string>;
	body: string;
	service: string;
	region: string;
	credentials: AwsCredentials;
	now: Date;
}): Record<string, string> {
	const url = new URL(input.url);
	const date = amzDate(input.now);
	const day = date.slice(0, 8);
	const headers: Record<string, string> = {};
	for (const [k, v] of Object.entries(input.headers)) headers[k.toLowerCase()] = String(v).trim().replace(/\s+/g, " ");
	headers.host = url.host;
	headers["x-amz-date"] = date;
	if (input.credentials.sessionToken) headers["x-amz-security-token"] = input.credentials.sessionToken;
	const names = Object.keys(headers).sort();
	const canonicalHeaders = names.map((n) => `${n}:${headers[n]}\n`).join("");
	const signedHeaders = names.join(";");
	const query = Array.from(url.searchParams.entries())
		.map(([k, v]) => [encode(k), encode(v)] as const)
		.sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : a[0] < b[0] ? -1 : 1))
		.map(([k, v]) => `${k}=${v}`)
		.join("&");
	const path = url.pathname
		.split("/")
		.map((segment) => encode(decodeURIComponent(segment)))
		.join("/");
	const canonical = [input.method.toUpperCase(), path || "/", query, canonicalHeaders, signedHeaders, sha256(input.body)].join("\n");
	const scope = `${day}/${input.region}/${input.service}/aws4_request`;
	const toSign = ["AWS4-HMAC-SHA256", date, scope, sha256(canonical)].join("\n");
	const kDate = hmac(`AWS4${input.credentials.secretAccessKey}`, day);
	const kSigning = hmac(hmac(hmac(kDate, input.region), input.service), "aws4_request");
	const signature = createHmac("sha256", kSigning).update(toSign, "utf8").digest("hex");
	const out: Record<string, string> = { ...headers };
	out.authorization = `AWS4-HMAC-SHA256 Credential=${input.credentials.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
	return out;
}
