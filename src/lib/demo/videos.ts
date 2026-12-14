import "server-only";

import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

// SHIELD: gated demo — the recorded tours.
//
// The videos live in a private bucket (SHIELD360_DEMO_VIDEO_BUCKET, objects
// under tours/), not on the public website, so nobody can watch one without
// filling in the form on shield360.ai. A visitor gets a tour only as a
// short-lived signed link: in the form's answer, or later in exchange for the
// demo pass the form gave them (POST /api/demo/video).

type Env = Record<string, string | undefined>;

export const DEMO_TOURS = ["full", "security", "compliance", "developer", "cost"] as const;
export type DemoTour = (typeof DEMO_TOURS)[number];

/**
 * How long a link works. Signed with the pod's web-identity credentials, a link
 * cannot outlive them anyway (about an hour); the page asks for a fresh one when
 * an old one stops working.
 */
export const TOUR_LINK_SECONDS = 60 * 60;

export type SignedTour = { video: string; captions: string; expiresAt: string };

export function isDemoTour(value: unknown): value is DemoTour {
	return typeof value === "string" && (DEMO_TOURS as readonly string[]).includes(value);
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
export function resetDemoVideoClients() {
	clients.clear();
}

/** Signed links to a tour and its captions; null when no bucket is configured. */
export async function signedTour(tour: DemoTour, env: Env = process.env, now = new Date()): Promise<SignedTour | null> {
	const bucket = env.SHIELD360_DEMO_VIDEO_BUCKET;
	if (!bucket) return null;
	const client = clientFor(env.SHIELD360_DEMO_VIDEO_REGION || env.AWS_REGION || "us-east-2");
	const sign = (key: string) =>
		getSignedUrl(client, new GetObjectCommand({ Bucket: bucket, Key: key }), { expiresIn: TOUR_LINK_SECONDS });
	const [video, captions] = await Promise.all([sign(`tours/shield360-${tour}.mp4`), sign(`tours/shield360-${tour}.vtt`)]);
	return { video, captions, expiresAt: new Date(now.getTime() + TOUR_LINK_SECONDS * 1000).toISOString() };
}
