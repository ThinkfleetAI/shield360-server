"use client";

// SHIELD: Application security — what the apps list and one app's page share:
// their read, and the marks for a WAF or runtime protection status.

import { Button } from "@/components/ui/button";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { useCodeSecurityLoad, type Load } from "@/components/(playground)/security/code/shared";
import getMessage from "@/constants/messages";
import type { AppWafStatus, ApplicationSecurityList } from "@/lib/application-security/shared";
import type { CommandRuntimeProtection } from "@/lib/command/shared";

export const APP_SECURITY_API = "/api/application-security";
export const HEADER_TONE = "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900 dark:bg-rose-950 dark:text-rose-300";
export const MUTED = "text-xs text-stone-500 dark:text-stone-400";

/** The read, reloaded with the environment. */
export const useApplicationSecurity = (app?: string) => useCodeSecurityLoad<ApplicationSecurityList>(app ? `${APP_SECURITY_API}?app=${encodeURIComponent(app)}` : APP_SECURITY_API);

const GOOD = "bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900";
const WATCH = "bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:ring-amber-900";
const BAD = "bg-red-50 text-red-700 ring-red-200 dark:bg-red-950/40 dark:text-red-300 dark:ring-red-900";
const NONE = "bg-stone-100 text-stone-700 ring-stone-200 dark:bg-stone-800 dark:text-stone-300 dark:ring-stone-700";

const WAF_TONE: Record<AppWafStatus, string> = { block: GOOD, monitor: WATCH, mixed: WATCH, off: BAD, unknown: NONE, not_reporting: NONE, none: NONE };
const RUNTIME_TONE: Record<CommandRuntimeProtection, string> = { blocking: GOOD, monitoring: WATCH, off: BAD, not_reporting: NONE };

function Mark({ tone, label }: { tone: string; label: string }) {
	return <span className={`inline-flex whitespace-nowrap rounded-sm px-1.5 py-0.5 text-xs font-medium ring-1 ring-inset ${tone}`}>{label}</span>;
}

export const WafMark = ({ status }: { status: AppWafStatus }) => <Mark tone={WAF_TONE[status]} label={getMessage().APPSEC_WAF_LABELS[status]} />;
export const RuntimeMark = ({ status }: { status: CommandRuntimeProtection }) => <Mark tone={RUNTIME_TONE[status]} label={getMessage().APPSEC_RUNTIME_LABELS[status]} />;

/** A part that is not there: the role hides it, or it could not be read. Never shown as zero. */
export function Missing({ restricted }: { restricted: boolean }) {
	const m = getMessage();
	return <span className={MUTED}>{restricted ? m.APPSEC_NOT_VISIBLE : m.APPSEC_NOT_AVAILABLE}</span>;
}

/** The loading, forbidden and error states; null when the load is ready. */
export function AppSecurityLoadState({ load, pending, onRetry }: { load: Load<ApplicationSecurityList>; pending: boolean; onRetry: () => void }) {
	const m = getMessage();
	if (pending || load.state === "loading") return <IntermediateState type="loading" />;
	if (load.state === "forbidden") return <p className="rounded-lg border border-dashed border-stone-300 p-6 text-sm text-stone-600 dark:border-stone-700 dark:text-stone-400">{m.APPSEC_FORBIDDEN}</p>;
	if (load.state === "error") {
		return (
			<div role="alert" className="flex items-center gap-3 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
				{load.message || m.APPSEC_LOAD_FAILED}
				<Button size="sm" variant="outline" onClick={onRetry}>
					{m.APPSEC_RETRY}
				</Button>
			</div>
		);
	}
	return null;
}

/** Why some cells are empty. */
export function PartNotes({ data }: { data: ApplicationSecurityList }) {
	const m = getMessage();
	const names = (parts: string[]) => parts.map((p) => m.APPSEC_PART_LABELS[p] || p).join(", ");
	return (
		<>
			{data.unavailable.length ? (
				<p role="status" className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
					{m.APPSEC_UNAVAILABLE_NOTE(names(data.unavailable))}
				</p>
			) : null}
			{data.restricted.length ? <p className={MUTED}>{m.APPSEC_RESTRICTED_NOTE(names(data.restricted))}</p> : null}
			{data.codeTruncated ? <p className="text-xs text-amber-700 dark:text-amber-300">{m.APPSEC_CODE_TRUNCATED}</p> : null}
		</>
	);
}
