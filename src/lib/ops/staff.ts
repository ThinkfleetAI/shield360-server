import getMessage from "@/constants/messages";
import { emailBelongsToProvider, managedProvider } from "@/lib/managed/providers";
import { opsAdminList, opsConsoleEnabled, opsProviderKey, opsStaffList } from "@/lib/ops/config";

// SHIELD: operator console — who may use it: somebody signed in to this
// console deployment, through its single sign-on with a second factor (the
// session's `mfa`, lib/ops/mfa.ts), at one of the provider's email domains
// (and on SHIELD360_OPS_STAFF when that is set). Admins (SHIELD360_OPS_ADMINS)
// may also add and disable customers and issue connection strings. Checked by
// every /api/ops route except the relay's ingest, which is signed instead.
// With the console off every route answers 404.

export type OpsStaff = { userId: string; email: string; name: string; admin: boolean };

type Env = Record<string, string | undefined>;

export const opsNotFound = () => Response.json({ err: getMessage().OPS_NOT_FOUND }, { status: 404 });

/** Pure: whether an address may use the console, and as an admin. */
export function staffStanding(email: string | null | undefined, env: Env = process.env): { staff: boolean; admin: boolean } {
	const address = (email || "").trim().toLowerCase();
	const provider = managedProvider(opsProviderKey(env), env);
	if (!address || !provider || !emailBelongsToProvider(provider, address)) return { staff: false, admin: false };
	const allowed = opsStaffList(env);
	if (allowed.length && !allowed.includes(address)) return { staff: false, admin: false };
	return { staff: true, admin: opsAdminList(env).includes(address) };
}

async function sessionMfa(request: Request): Promise<boolean> {
	try {
		const { getToken } = await import("next-auth/jwt");
		const token = await getToken({ req: request as never });
		return token?.mfa === true;
	} catch {
		return false;
	}
}

/** The staff member making this request, or the response to send. */
export async function opsStaff(request: Request, options: { admin?: boolean } = {}): Promise<[Response, null] | [null, OpsStaff]> {
	const m = getMessage();
	if (!opsConsoleEnabled()) return [opsNotFound(), null];
	const { getCurrentUser } = await import("@/lib/session");
	const user = await getCurrentUser().catch(() => null);
	if (!user?.id) return [Response.json({ err: m.OPS_SIGN_IN_REQUIRED }, { status: 401 }), null];
	const standing = staffStanding(user.email);
	if (!standing.staff) return [Response.json({ err: m.OPS_STAFF_ONLY }, { status: 403 }), null];
	if (!(await sessionMfa(request))) return [Response.json({ err: m.OPS_MFA_REQUIRED, code: "mfa_required" }, { status: 403 }), null];
	if (options.admin && !standing.admin) return [Response.json({ err: m.OPS_ADMIN_ONLY }, { status: 403 }), null];
	return [null, { userId: user.id, email: user.email.toLowerCase(), name: user.name?.trim() || user.email, admin: standing.admin }];
}
