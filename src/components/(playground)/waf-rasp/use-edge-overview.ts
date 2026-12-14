"use client";

import { useCallback, useEffect } from "react";
import type { EdgeInstanceRow, EdgeSettingsView } from "@/lib/platform/edge/store";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

// SHIELD: WAF & RASP — the settings and instances behind the status lines of
// the WAF and Edge instances tabs, read once for both.

export type EdgeOverview = {
	settings: EdgeSettingsView | null;
	instances: EdgeInstanceRow[] | null;
	loading: boolean;
	failed: boolean;
	reload: () => void;
};

export function useEdgeOverview(reloadKey: string): EdgeOverview {
	const settings = useFetchWrapper<EdgeSettingsView>();
	const instances = useFetchWrapper<{ instances: EdgeInstanceRow[] }>();
	const loadSettings = settings.fireRequest;
	const loadInstances = instances.fireRequest;
	const reload = useCallback(() => {
		loadSettings({ requestType: "GET", url: "/api/edge/settings" });
		loadInstances({ requestType: "GET", url: "/api/edge/instances" });
	}, [loadSettings, loadInstances]);

	useEffect(() => {
		reload();
	}, [reload, reloadKey]);

	return {
		settings: settings.data ?? null,
		instances: instances.data?.instances ?? null,
		loading: settings.isLoading || instances.isLoading,
		failed: Boolean(settings.error || instances.error),
		reload,
	};
}
