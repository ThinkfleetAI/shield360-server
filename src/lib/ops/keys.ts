import { generateRelayKeyPair } from "@/lib/managed/relay/protocol";

// SHIELD: operator console — its signing key, made on first use and kept in
// its own Postgres with the private half encrypted. Two pods racing agree:
// only the first create lands and both read back what was stored.

const db = async () => (await import("@/lib/prisma")).default;
const SINGLETON = "singleton";

export async function ensureConsoleKey(): Promise<{ publicKey: string; privateKey: string }> {
	const prisma = await db();
	let row = await prisma.opsConsoleKey.findUnique({ where: { id: SINGLETON } });
	if (!row) {
		const { encryptValue } = await import("@/utils/crypto");
		const pair = generateRelayKeyPair();
		await prisma.opsConsoleKey.create({ data: { id: SINGLETON, publicKey: pair.publicKey, privateKey: encryptValue(pair.privateKey) } }).catch(() => undefined);
		row = await prisma.opsConsoleKey.findUnique({ where: { id: SINGLETON } });
		if (!row) throw new Error("key_unavailable");
	}
	const { decryptValue, isEncrypted } = await import("@/utils/crypto");
	const privateKey = decryptValue(row.privateKey, { logErrors: false });
	if (!privateKey || isEncrypted(privateKey)) throw new Error("key_unavailable");
	return { publicKey: row.publicKey, privateKey };
}
