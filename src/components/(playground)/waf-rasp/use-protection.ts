"use client";

// SHIELD: WAF & RASP — what the protection pages read: the Edge overview and
// every app's protection, reloaded when the environment changes. Shared by the
// protection overview and the WAF and RASP pages, so each loads the same way.

import { useCallback, useEffect, useState } from "react";
import type { ProtectionOverview } from "@/lib/security/protection/shared";
import { getPingStatus } from "@/selectors/database-config";
import { useRootStore } from "@/store";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import { useEdgeOverview } from "./use-edge-overview";

export function useProtection() {
	// Reload when the environment changes (the switcher pings the new one).
	const pingStatus = useRootStore(getPingStatus);
	const overview = useEdgeOverview(String(pingStatus));
	const { data, error, isLoading, fireRequest } = useFetchWrapper<ProtectionOverview>();
	const loadProtection = useCallback(
		() => fireRequest({ requestType: "GET", url: "/api/application-security/protection", responseDataKey: "data" }),
		[fireRequest]
	);
	useEffect(() => {
		if (pingStatus === "success") loadProtection();
	}, [loadProtection, pingStatus]);

	// A route changed outside the settings card: read them again, so a save cannot put the old mode back.
	const [routeChanges, setRouteChanges] = useState(0);
	const { reload } = overview;
	const refresh = useCallback(() => {
		reload();
		loadProtection();
	}, [reload, loadProtection]);
	const onRouteChanged = useCallback(() => {
		setRouteChanges((n) => n + 1);
		refresh();
	}, [refresh]);

	return {
		overview,
		protection: (data ?? null) as ProtectionOverview | null,
		loading: isLoading,
		failed: Boolean(error),
		loadProtection,
		refresh,
		onRouteChanged,
		/** Changes when settings must be read again (environment switch or a route saved elsewhere). */
		reloadKey: `${pingStatus}:${routeChanges}`,
	};
}
