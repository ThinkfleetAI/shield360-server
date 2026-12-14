"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import { queryWithSelection, selectionFromQuery, type DashboardVariable, type VariableSelection } from "@/lib/platform/manage-dashboard/variables";
import type { VariableOptions } from "./variable-bar";

/**
 * SHIELD: dashboard variables — a board's definitions, the values each can
 * take, and what the viewer chose. The choice lives in the URL
 * (?var-service=checkout), so a filtered dashboard can be shared.
 */
export function useDashboardVariables(boardId: string, initial: DashboardVariable[] | undefined, filter: unknown) {
	const q = useSearchParams();
	const router = useRouter();
	const pathname = usePathname();
	const { fireRequest: fireOptions } = useFetchWrapper();
	const { fireRequest: fireSave } = useFetchWrapper();
	const [variables, setVariables] = useState<DashboardVariable[]>(initial || []);
	const [options, setOptions] = useState<VariableOptions | null>(null);
	const [reload, setReload] = useState(0);
	useEffect(() => setVariables(initial || []), [initial]);

	const params = useMemo(() => new URLSearchParams(q?.toString() || ""), [q]);
	const selection = useMemo(() => selectionFromQuery(params, variables), [params, variables]);
	/** Changes whenever the selection does: widgets refetch on it. */
	const selectionKey = useMemo(() => JSON.stringify(selection), [selection]);

	const setSelection = useCallback(
		(next: VariableSelection) => router.replace(`${pathname}?${queryWithSelection(params, variables, next)}`, { scroll: false }),
		[router, pathname, params, variables]
	);

	const filterKey = JSON.stringify(filter ?? null);
	useEffect(() => {
		if (!variables.length || !boardId) {
			setOptions({});
			return;
		}
		let live = true;
		setOptions(null);
		fireOptions({
			requestType: "POST",
			url: `/api/manage-dashboard/board/${boardId}/variables/options`,
			body: JSON.stringify({ filter }),
		}).then(({ response, error }: { response?: { data?: VariableOptions }; error?: unknown }) => {
			if (!live) return;
			if (error || !response?.data) {
				setOptions(Object.fromEntries(variables.map((v) => [v.name, { values: [], error: String(error || "") }])));
			} else setOptions(response.data);
		});
		return () => {
			live = false;
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [boardId, variables, filterKey, reload]);

	/** Saves definitions; resolves to an error message, or null. */
	const save = useCallback(
		async (next: DashboardVariable[]): Promise<string | null> => {
			const { response, error } = await fireSave({
				requestType: "PUT",
				url: `/api/manage-dashboard/board/${boardId}/variables`,
				body: JSON.stringify({ variables: next }),
			});
			const err = error || response?.err;
			if (err) return typeof err === "string" ? err : String((err as Error)?.message || err);
			setVariables((response?.data as DashboardVariable[]) || next);
			setReload((n) => n + 1);
			return null;
		},
		[boardId, fireSave]
	);

	return { variables, options, selection, selectionKey, setSelection, save };
}
