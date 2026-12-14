// SHIELD: the `enc:v1:` sealing of src/utils/crypto.ts, for the CommonJS
// scripts that write a database config without the app's TypeScript: the
// Prisma seed (seed-lib.js, also reached from lib/registration.ts) and the
// demo seeder (scripts/demo). The format must stay byte-compatible with
// encryptValue/decryptValue there; src/__tests__/prisma/encrypted-value.test.ts
// checks the app decrypts what this writes.

const { createCipheriv, createHash, randomBytes } = require("node:crypto");

const ENCRYPTED_PREFIX = "enc:v1:";

function encryptionSecret(env = process.env) {
	return env.SHIELD360_VAULT_ENCRYPTION_KEY || env.NEXTAUTH_SECRET || "";
}

/**
 * A database config password as it is stored. Without a key it is left as it
 * is: the app treats a value without the prefix as legacy plaintext and the
 * deploy's migrate step encrypts it once a key is set
 * (src/lib/tenancy/db-config-password-backfill.ts).
 */
function sealSecret(value, env = process.env) {
	if (typeof value !== "string" || value === "" || value.startsWith(ENCRYPTED_PREFIX)) return value;
	const secret = encryptionSecret(env);
	if (!secret) return value;
	const key = createHash("sha256").update(secret).digest();
	const iv = randomBytes(16);
	const cipher = createCipheriv("aes-256-gcm", key, iv);
	let encrypted = cipher.update(value, "utf8", "base64");
	encrypted += cipher.final("base64");
	return `${ENCRYPTED_PREFIX}${iv.toString("base64")}:${cipher.getAuthTag().toString("base64")}:${encrypted}`;
}

module.exports = { ENCRYPTED_PREFIX, sealSecret };
