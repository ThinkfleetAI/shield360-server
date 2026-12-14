"use client";

/**
 * SHIELD: security per app — the app picker on Data protection, Prompt
 * injection, Sensitive data and Evaluations. Lists the apps the given route
 * names for the dashboard's window (names only) and narrows the page to one.
 *
 * A picker the caller cannot load (its route is refused, or there is nothing
 * to pick) stays out of the way: with no app chosen it renders nothing, and
 * with one chosen (a link from an app's Security tab) it still shows that app
 * so the filter can be cleared.
 */

import { useEffect, useMemo, useState } from "react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import getMessage from "@/constants/messages";
import { getFilterParamsForDashboard } from "@/helpers/client/filter";
import { isValidAppName } from "@/lib/security/app-identity";
import { getPingStatus } from "@/selectors/database-config";
import { getFilterDetails } from "@/selectors/filter";
import { useRootStore } from "@/store";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

const ALL = "__all__";

/** The app a page was linked with (`?app=`), when it is a well-formed name. */
export function linkedApp(): string {
	if (typeof window === "undefined") return "";
	const value = new URLSearchParams(window.location.search).get("app") || "";
	return isValidAppName(value) ? value : "";
}

export default function AppPicker({
	value,
	onChange,
	url = "/api/app-security/apps",
	timeLimit,
}: {
	value: string;
	onChange: (app: string) => void;
	/** The route that lists the apps (POST, the dashboard's window in the body). */
	url?: string;
	/** A page with its own window (not the dashboard filter's) passes it here. */
	timeLimit?: { start: string; end: string };
}) {
	const m = getMessage();
	const filter = useRootStore(getFilterDetails);
	const pingStatus = useRootStore(getPingStatus);
	const { data, error, fireRequest, isLoading } = useFetchWrapper<string[]>();
	// Rendered on the client only: a page may read its linked app on the client, never on the server.
	const [mounted, setMounted] = useState(false);
	useEffect(() => setMounted(true), []);

	const ownStart = timeLimit?.start;
	const ownEnd = timeLimit?.end;
	useEffect(() => {
		if (pingStatus !== "success") return;
		if (!ownStart && (!filter?.timeLimit?.start || !filter?.timeLimit?.end)) return;
		const range = ownStart && ownEnd ? { start: ownStart, end: ownEnd } : getFilterParamsForDashboard(filter).timeLimit;
		fireRequest({
			body: JSON.stringify({ timeLimit: range }),
			requestType: "POST",
			url,
			responseDataKey: "data",
		});
		// fireRequest is stable per hook instance; the window is read through its parts.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [filter?.timeLimit?.start, filter?.timeLimit?.end, ownStart, ownEnd, pingStatus, url]);

	const apps = useMemo(() => {
		const list = Array.isArray(data) ? data.filter(isValidAppName) : [];
		return value && !list.includes(value) ? [value, ...list] : list;
	}, [data, value]);

	if (!mounted || (!value && (error || !apps.length))) return null;

	return (
		<Select value={value || ALL} onValueChange={(v) => onChange(v === ALL ? "" : v)} disabled={isLoading && !apps.length}>
			<SelectTrigger className="h-8 w-[190px] text-xs" aria-label={m.APP_PICKER_LABEL}>
				<SelectValue placeholder={m.APP_PICKER_LABEL} />
			</SelectTrigger>
			<SelectContent>
				<SelectItem value={ALL}>{m.APP_PICKER_ALL}</SelectItem>
				{apps.map((app) => (
					<SelectItem key={app} value={app}>
						{app}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}
