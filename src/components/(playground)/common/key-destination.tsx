"use client";

/**
 * SHIELD: where keys created on this page will send data.
 *
 * API keys and install keys are bound to the database config selected when
 * they are created, and that selection was nowhere on screen: a project with
 * two "production" configs issued keys into whichever one was current. This
 * names it before a key is made, and warns when the environment is ambiguous.
 */

import { useEffect } from "react";
import { AlertTriangle, Database } from "lucide-react";
import { fetchDatabaseConfigList } from "@/helpers/client/database-config";
import getMessage from "@/constants/messages";
import type { DatabaseConfigWithActive } from "@/constants/dbConfig";
import { getDatabaseConfigList } from "@/selectors/database-config";
import { useRootStore } from "@/store";
import type { RootStore } from "@/types/store/root";
import {
	databaseConfigEnvironment as envOf,
	selectDatabaseConfigForEnvironment,
	selectedEnvironment,
} from "@/lib/tenancy/active-environment";

// Keys are issued against the config for the environment the header selected.
export function keyDestination(list: DatabaseConfigWithActive[] | undefined, environment?: string) {
	const configs = list ?? [];
	const current = selectDatabaseConfigForEnvironment(configs, environment) ?? null;
	// The list is the current project's configs, so the same environment twice is the ambiguity.
	const sameEnvironment = current ? configs.filter((config) => envOf(config) === envOf(current)).length : 0;
	return { current, ambiguous: sameEnvironment > 1 ? sameEnvironment : 0 };
}

const getSelectedEnvironment = (state: RootStore) =>
	selectedEnvironment(state.project?.current?.id, state.project?.currentEnvironment);

export default function KeyDestination() {
	const m = getMessage();
	const list = useRootStore(getDatabaseConfigList);
	const environment = useRootStore(getSelectedEnvironment);
	const { current, ambiguous } = keyDestination(list, environment);

	// SHIELD: a page opened directly (not through Home or a project switch)
	// has not loaded the project's configs yet. Load them, and say nothing
	// until they are here: "no database" while they load was a false alarm.
	const loaded = list !== undefined;
	useEffect(() => {
		if (!loaded) void fetchDatabaseConfigList(() => {});
	}, [loaded]);

	if (!loaded) return null;

	if (!current) {
		return (
			<p className="flex items-center gap-2 text-sm text-amber-700 dark:text-amber-400">
				<AlertTriangle className="h-4 w-4 shrink-0" />
				{m.KEY_DESTINATION_NONE}
			</p>
		);
	}

	return (
		<div className="flex flex-col gap-1 text-sm">
			<div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-stone-600 dark:text-stone-300">
				<Database className="h-4 w-4 shrink-0 text-stone-500" />
				<span>{m.KEY_DESTINATION_LABEL}:</span>
				<span className="font-medium text-stone-900 dark:text-stone-100">{current.name}</span>
				<code className="rounded-sm bg-stone-100 px-1.5 py-0.5 text-xs dark:bg-stone-800">{current.database}</code>
				<span className="text-xs text-stone-500 dark:text-stone-400">{envOf(current)}</span>
			</div>
			{ambiguous ? (
				<p className="flex items-center gap-2 text-amber-700 dark:text-amber-400">
					<AlertTriangle className="h-4 w-4 shrink-0" />
					{m.KEY_DESTINATION_AMBIGUOUS(envOf(current), ambiguous)}
				</p>
			) : null}
		</div>
	);
}
