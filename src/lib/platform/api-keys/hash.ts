import crypto from "crypto";

/** An API key's stored hash. Its own module so the ingest refusal path can use it without the session code. */
export function hashAPIKey(apiKey: string): string {
	return crypto.createHash("sha256").update(apiKey, "utf8").digest("hex");
}
