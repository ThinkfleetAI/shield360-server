import getMessage from "@/constants/messages";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import type { KeyInputError } from "./store";

// SHIELD: browser monitoring (RUM) — what the console's key routes share.

const CUID = /^[a-z0-9]{20,40}$/;
export const isKeyId = (value: unknown): value is string => typeof value === "string" && CUID.test(value);

export function keyInputError(error: KeyInputError): Response {
	const m = getMessage();
	const message =
		error === "name" ? m.BROWSER_KEY_NAME_INVALID : error === "origins" ? m.BROWSER_KEY_ORIGINS_INVALID : error === "queryParams" ? m.BROWSER_KEY_PARAMS_INVALID : m.MALFORMED_INPUTS;
	return Response.json({ err: message }, { status: 400 });
}

export const keyNotFound = () => Response.json({ err: getMessage().BROWSER_KEY_NOT_FOUND }, { status: 404 });

/** Presentation only: whether the caller may change keys (the change routes check it themselves). */
export async function canManageKeys(request: Request): Promise<boolean> {
	const principal = await currentPrincipal(request);
	return Boolean(principal && allows(principal.permissions, "api_key.create"));
}
