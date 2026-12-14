import "server-only";

import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { Toolkit } from "./leads";

// SHIELD: compliance toolkit — the files.
//
// The toolkits live in a private bucket (SHIELD360_TOOLKIT_BUCKET, objects
// under toolkits/), not on the public website, so they are downloaded only
// through the form on shield360.ai. The form's answer carries a signed link
// per kit that works for an hour, like the demo tours (lib/demo/videos.ts).

type Env = Record<string, string | undefined>;

export const TOOLKIT_FILES: Record<Toolkit, string> = {
	naic: "shield360-naic-ai-toolkit.zip",
	"iso-42001": "shield360-iso-42001-toolkit.zip",
};

export const TOOLKIT_LINK_SECONDS = 60 * 60;

export type ToolkitDownload = { kit: Toolkit; file: string; url: string; expiresAt: string };

/** Whether this deployment offers the toolkits: only where a bucket is configured. */
export function toolkitEnabled(env: Env = process.env): boolean {
	return Boolean(env.SHIELD360_TOOLKIT_BUCKET);
}

const clients = new Map<string, S3Client>();

function clientFor(region: string): S3Client {
	let client = clients.get(region);
	if (!client) {
		client = new S3Client({ region });
		clients.set(region, client);
	}
	return client;
}

/** For tests: drop cached clients so a spied S3Client is used. */
export function resetToolkitClients() {
	clients.clear();
}

/** Signed links to the kits asked for; null when no bucket is configured. */
export async function signedToolkits(kits: readonly Toolkit[], env: Env = process.env, now = new Date()): Promise<ToolkitDownload[] | null> {
	const bucket = env.SHIELD360_TOOLKIT_BUCKET;
	if (!bucket) return null;
	const client = clientFor(env.SHIELD360_TOOLKIT_REGION || env.AWS_REGION || "us-east-2");
	const expiresAt = new Date(now.getTime() + TOOLKIT_LINK_SECONDS * 1000).toISOString();
	return Promise.all(
		kits.map(async (kit) => {
			const file = TOOLKIT_FILES[kit];
			const url = await getSignedUrl(client, new GetObjectCommand({ Bucket: bucket, Key: `toolkits/${file}` }), { expiresIn: TOOLKIT_LINK_SECONDS });
			return { kit, file, url, expiresAt };
		})
	);
}
