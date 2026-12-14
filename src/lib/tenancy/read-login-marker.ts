// SHIELD: marks a database config that connects as the tenant's SELECT-only
// login (read-credentials.ts), so the connection caches can hold it apart
// from the read-write login of the same config. Its own module so the pools
// can check it without loading Prisma.

const READ_LOGIN = Symbol.for("shield360.clickhouseReadLogin");

export function markReadLogin<T extends object>(config: T): T {
	Object.defineProperty(config, READ_LOGIN, { value: true, enumerable: false });
	return config;
}

export function isReadLogin(config: unknown): boolean {
	return !!config && typeof config === "object" && (config as Record<symbol, unknown>)[READ_LOGIN] === true;
}

/** The connection-cache key for a config: its id, plus which login it uses. */
export function connectionCacheKey(id: string, config: unknown): string {
	return isReadLogin(config) ? `${id}#read` : id;
}
