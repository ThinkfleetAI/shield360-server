"use client";
import ConfirmationModal from "@/components/common/confirmation-modal";
import { Badge } from "@/components/ui/badge";
import { getPingStatus } from "@/selectors/database-config";
import { useRootStore } from "@/store";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import { format } from "date-fns";
import { TrashIcon } from "lucide-react";
import { useCallback, useEffect } from "react";
import { toast } from "sonner";
import Generate from "./generate";
import { ApiKey } from "@/types/api-key";
import { Columns } from "@/components/data-table/columns";
import DataTable from "@/components/data-table/table";
import { escapeEmailForDisplay } from "@/utils/string";
import { Key, Shield, RotateCcw, Trash2, BookOpen } from "lucide-react";
import Link from "next/link";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import KeyDestination from "@/components/(playground)/common/key-destination";
import getMessage from "@/constants/messages";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { formatDateTime } from "@/utils/date";

const messages = getMessage();

const columns: Columns<string, ApiKey> = {
	name: {
		header: () => messages.API_KEY_NAME,
		cell: ({ row }) => row.name,
	},
	apiKey: {
		header: () => messages.API_KEY_SECRET,
		cell: ({ row }) => {
			return (
				<Badge variant="outline" className="rounded-md">
					{row.apiKeyPreview}
				</Badge>
			);
		},
	},
	createdBy: {
		header: () => messages.API_KEY_CREATED_BY,
		cell: ({ row }) => {
			return escapeEmailForDisplay(row.createdByUser.email);
		},
	},
	createdAt: {
		header: () => messages.API_KEY_CREATED_AT,
		cell: ({ row }) => {
			return format(row.createdAt, "MMM do, y");
		},
	},
	lastUsedAt: {
		header: () => messages.API_KEY_LAST_USED,
		cell: ({ row }) => {
			return row.lastUsedAt ? (
				<span className="whitespace-nowrap text-stone-600 dark:text-stone-300">
					{formatDateTime(row.lastUsedAt)}
				</span>
			) : (
				<Badge variant="outline" className="rounded-md text-stone-500">
					{messages.API_KEY_NEVER_USED}
				</Badge>
			);
		},
	},
	actions: {
		header: () => messages.API_KEY_ACTIONS,
		cell: ({ row, extraFunctions }) => {
			return (
				<div className="flex gap-4 justify-center">
					<ConfirmationModal
						handleYes={extraFunctions?.handleYes}
						title={messages.API_KEY_DELETE_CONFIRM_TITLE}
						subtitle={messages.API_KEY_DELETE_CONFIRM_SUBTITLE}
						params={{
							id: row.id,
						}}
					>
						<TrashIcon className="w-4 cursor-pointer" />
					</ConfirmationModal>
				</div>
			);
		},
	},
};

export default function ManageKeys() {
	const messages = getMessage();
	const { data, fireRequest, isFetched, isLoading } = useFetchWrapper<ApiKey[]>();
	const { fireRequest: fireDeleteRequest } = useFetchWrapper();
	const pingStatus = useRootStore(getPingStatus);
	const fetchData = useCallback(async () => {
		fireRequest({
			requestType: "GET",
			url: `/api/api-key`,
			failureCb: (err?: string) => {
				toast.error(err || `Cannot connect to server!`, {
					id: "api-key",
				});
			},
		});
	}, []);

	useEffect(() => {
		if (pingStatus !== "pending") {
			fetchData();
		}
	}, [pingStatus]);

	const handleYes = useCallback(
		async ({ id }: { id: string }) => {
			fireDeleteRequest({
				requestType: "DELETE",
				url: `/api/api-key/${id}`,
				successCb: () => {
					fetchData();
				},
				failureCb: (err?: string) => {
					toast.error(err || `Cannot connect to server!`, {
						id: "api-key",
					});
				},
			});
		},
		[fetchData]
	);

	return (
		<div className="flex flex-col grow w-full overflow-hidden">
			<FeaturePageHeader
				eyebrow={messages.SETTINGS}
				title={messages.API_KEYS}
				icon={<Key className="h-4 w-4" />}
				tone="border-primary/20 bg-primary/10 text-primary dark:border-primary/30 dark:bg-primary/15"
				actions={
					<div className="flex items-center gap-2">
						<Link
							href="/openapi-spec"
							className="inline-flex items-center justify-center gap-1.5 rounded-md border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300 dark:hover:bg-stone-800 transition-colors"
						>
							<BookOpen className="h-4 w-4" />
							<span>{messages.OPENAPI_SPECIFICATION}</span>
						</Link>
						<Generate refresh={fetchData} />
					</div>
				}
			/>
			<div className="flex flex-col w-full h-full p-4 gap-4">
				<KeyDestination />
				<Alert className="border-amber-200 bg-amber-50/70 py-3 text-stone-700 dark:border-amber-900/60 dark:bg-amber-950/20 dark:text-stone-300">
					<Shield className="h-4 w-4 stroke-amber-700 dark:stroke-amber-300" />
					<AlertTitle className="text-sm font-semibold text-stone-900 dark:text-stone-100">
						{messages.API_KEY_NOTICE_TITLE}
					</AlertTitle>
					<AlertDescription className="mt-1">
						<div className="grid gap-2 text-xs leading-relaxed text-stone-600 dark:text-stone-400 md:grid-cols-3">
							<div className="flex items-start gap-2">
								<Key className="mt-0.5 h-3.5 w-3.5 shrink-0" />
								<span>{messages.API_KEY_NOTICE_SECRET_ONCE}</span>
							</div>
							<div className="flex items-start gap-2">
								<RotateCcw className="mt-0.5 h-3.5 w-3.5 shrink-0" />
								<span>{messages.API_KEY_NOTICE_ROTATE}</span>
							</div>
							<div className="flex items-start gap-2">
								<Trash2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
								<span>{messages.API_KEY_NOTICE_REVOKE}</span>
							</div>
						</div>
					</AlertDescription>
				</Alert>
				<DataTable
					columns={columns}
					data={data || []}
					isFetched={isFetched || pingStatus !== "pending"}
					isLoading={isLoading || pingStatus === "pending"}
					visibilityColumns={{
						name: true,
						apiKey: true,
						createdBy: true,
						createdAt: true,
						lastUsedAt: true,
						actions: true,
					}}
					extraFunctions={{
						handleYes,
					}}
				/>
			</div>
		</div>
	);
}
