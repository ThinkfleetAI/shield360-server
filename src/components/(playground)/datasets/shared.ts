import type { Dataset, DatasetSummary, DatasetAction, DatasetEvent } from "@/lib/platform/datasets/types";
import type { DatasetSuggestion } from "@/lib/platform/datasets/lineage";

// SHIELD: dataset registry — what the screen's parts share.

export type DatasetOptions = {
	systems: { key: string; name: string; type: string }[];
	tables: string[];
	members: { id: string; name: string }[];
};

export type DatasetList = {
	datasets: Dataset[];
	summary: DatasetSummary;
	people: Record<string, string>;
	canManage: boolean;
	canExport: boolean;
	options: DatasetOptions | null;
};

export type DatasetDetail = {
	dataset: Dataset;
	events: DatasetEvent[];
	people: Record<string, string>;
	actions: DatasetAction[];
	canManage: boolean;
};

export type SuggestionList = { suggestions: DatasetSuggestion[]; unavailable: string[] };

/** A new dataset's fields, prefilled from a suggestion. */
export type Prefill = Partial<Pick<Dataset, "name" | "purpose" | "sourceType" | "origin" | "dictionaryTables" | "lineageSources">>;

export const LABEL_CLASSES = "flex flex-col gap-1 text-xs text-stone-600 dark:text-stone-300";
export const TEXTAREA_CLASSES =
	"min-h-[3.5rem] w-full rounded-md border border-stone-200 bg-white px-2 py-1 text-sm text-stone-900 dark:border-stone-800 dark:bg-stone-950 dark:text-stone-100";
