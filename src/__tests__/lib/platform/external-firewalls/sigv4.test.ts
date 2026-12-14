/**
 * @jest-environment node
 *
 * SHIELD: external firewalls — the SigV4 signer agrees with the AWS SDK's own
 * signer (@smithy/signature-v4, already installed with the SDK) for the two
 * request shapes Shield360 sends: WAFv2 JSON and EC2 Query.
 */
import { SignatureV4 } from "@smithy/signature-v4";
import { createHash, createHmac, type Hash, type Hmac } from "crypto";
import { signAwsRequest } from "@/lib/platform/external-firewalls/sigv4";

type SourceData = string | ArrayBuffer | ArrayBufferView;
const bytes = (d: SourceData): string | Uint8Array => (typeof d === "string" ? d : d instanceof ArrayBuffer ? new Uint8Array(d) : new Uint8Array(d.buffer, d.byteOffset, d.byteLength));

/** The SDK's checksum interface over Node's crypto (what @smithy/hash-node does). */
class Sha256 {
	private readonly hash: Hash | Hmac;
	constructor(secret?: SourceData) {
		this.hash = secret === undefined ? createHash("sha256") : createHmac("sha256", bytes(secret));
	}
	update(data: SourceData) {
		this.hash.update(bytes(data));
	}
	async digest() {
		return new Uint8Array(this.hash.digest());
	}
}

// Obviously fake credentials: the signer is checked against itself, not AWS.
const credentials = { accessKeyId: "AKIDFIXTURE", secretAccessKey: "fixture-secret-not-real", sessionToken: "fixture-session" };
const now = new Date("2026-11-19T12:34:56Z");

async function sdkSignature(url: string, headers: Record<string, string>, body: string, service: string, region: string) {
	const signer = new SignatureV4({ credentials, region, service, sha256: Sha256, applyChecksum: false });
	const u = new URL(url);
	const signed = await signer.sign(
		{ method: "POST", protocol: u.protocol, hostname: u.hostname, path: u.pathname, query: {}, headers: { ...headers, host: u.host }, body },
		{ signingDate: now }
	);
	return String(signed.headers.authorization || signed.headers.Authorization);
}

describe("signAwsRequest", () => {
	it.each([
		["wafv2", "https://wafv2.eu-west-1.amazonaws.com/", { "content-type": "application/x-amz-json-1.1", "x-amz-target": "AWSWAF_20190729.GetWebACL" }, JSON.stringify({ Name: "main", Scope: "REGIONAL", Id: "x" })],
		["ec2", "https://ec2.us-east-1.amazonaws.com/", { "content-type": "application/x-www-form-urlencoded; charset=utf-8" }, "Action=DescribeSecurityGroups&GroupId.1=sg-0123456789abcdef0&Version=2016-11-15"],
	])("matches the SDK for %s", async (service, url, headers, body) => {
		const region = new URL(url).hostname.split(".")[1];
		const ours = signAwsRequest({ method: "POST", url, headers, body, service, region, credentials, now });
		expect(ours.authorization).toBe(await sdkSignature(url, headers, body, service, region));
		expect(ours["x-amz-security-token"]).toBe("fixture-session");
		expect(ours["x-amz-date"]).toBe("20261119T123456Z");
	});
});
