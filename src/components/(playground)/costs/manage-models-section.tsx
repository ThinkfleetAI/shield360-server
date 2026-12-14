"use client";

import { useState, useEffect, useMemo } from "react";
import { usePostHog } from "posthog-js/react";
import { CLIENT_EVENTS } from "@/constants/events";
import { Button } from "@/components/ui/button";
import { SettingsIcon, Download, Upload, Copy, Link as LinkIcon, Code2, PlusCircle, CloudDownload } from "lucide-react";
import getMessage from "@/constants/messages";
import ModelListSidebar from "@/components/(playground)/openground/model-list-sidebar";
import ModelEditorPanel from "@/components/(playground)/openground/model-editor-panel";
import SdkUsageDialog from "@/components/(playground)/openground/sdk-usage-dialog";
import ProviderEditorDialog, {
	ProviderFormData,
} from "@/components/(playground)/openground/provider-editor-dialog";
import { ProviderMetadata, ModelMetadata } from "@/types/openground";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import { useRootStore } from "@/store";
import { getDatabaseConfigList } from "@/selectors/database-config";
import { getCurrentProject, getCurrentProjectEnvironment } from "@/selectors/project";
import { selectDatabaseConfigForEnvironment, selectedEnvironment } from "@/lib/tenancy/active-environment";
import { Input } from "@/components/ui/input";
import copy from "copy-to-clipboard";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

interface CustomModel extends ModelMetadata {
	id: string;
	customId?: string;
	model_id: string;
	provider?: string;
	modelType?: string;
}

export default function ManageModelsSection() {
	const m = getMessage();
	const posthog = usePostHog();
	const [selectedProvider, setSelectedProvider] = useState<string | null>(null);
	const [selectedModel, setSelectedModel] = useState<ModelMetadata | null>(null);
	const [isCustomModel, setIsCustomModel] = useState(false);
	const [isAddingNew, setIsAddingNew] = useState(false);
	const [showImport, setShowImport] = useState(false);
	const [showSdkUsage, setShowSdkUsage] = useState(false);
	const [showProviderEditor, setShowProviderEditor] = useState(false);
	const [editingProvider, setEditingProvider] = useState<ProviderFormData | null>(null);
	const [importJson, setImportJson] = useState("");

	const databaseConfigListRaw = useRootStore(getDatabaseConfigList);
	const databaseConfigList = Array.isArray(databaseConfigListRaw)
		? databaseConfigListRaw
		: [];
	// SHIELD: the selected environment's config, the one every request uses.
	const project = useRootStore(getCurrentProject);
	const currentEnvironment = useRootStore(getCurrentProjectEnvironment);
	const activeDbConfig = useMemo(
		() =>
			selectDatabaseConfigForEnvironment(
				databaseConfigList,
				selectedEnvironment(project?.id, currentEnvironment)
			),
		[databaseConfigList, project?.id, currentEnvironment]
	);
	const dbConfigId = activeDbConfig?.id || "";

	const {
		data: providers,
		fireRequest: fetchProviders,
		isLoading: loadingProviders,
	} = useFetchWrapper<ProviderMetadata[]>();
	const {
		data: customModels,
		fireRequest: fetchCustomModels,
		isLoading: loadingCustom,
	} = useFetchWrapper<Record<string, CustomModel[]>>();
	const { fireRequest: fireImport, isLoading: importing } = useFetchWrapper();
	// SHIELD: what a refresh did — added, updated, and the negotiated prices it left alone.
	type RefreshResult = { imported?: number; updated?: number; protected?: number; held?: unknown[] };
	const { fireRequest: fetchLiteLLMImport } = useFetchWrapper<RefreshResult>();

	useEffect(() => {
		posthog?.capture(CLIENT_EVENTS.SETTINGS_MANAGE_MODELS_PAGE_VISITED);
	}, [posthog]);

	useEffect(() => {
		loadProviders();
		loadAllCustomModels();
	}, []);

	const loadProviders = () => {
		fetchProviders({ requestType: "GET", url: "/api/openground/providers" });
	};

	const loadAllCustomModels = () => {
		fetchCustomModels({
			requestType: "GET",
			url: "/api/openground/models",
			failureCb: (err?: string) => {
				toast.error(err || m.MANAGE_MODELS_LOAD_FAILED, { id: "models-load" });
			},
		});
	};

	// The daily refresh, done now at the administrator's request. Adds what
	// is missing, updates default prices, and leaves negotiated prices alone,
	// so it is safe to run again.
	const [isImportingLiteLLM, setIsImportingLiteLLM] = useState(false);
	const handleImportLiteLLM = () => {
		setIsImportingLiteLLM(true);
		toast.loading(m.MANAGE_MODELS_REFRESH_RUNNING, { id: "import-litellm" });
		fetchLiteLLMImport({
			requestType: "POST",
			url: "/api/openground/models/import/litellm",
			body: JSON.stringify({ scope: "core" }),
			responseDataKey: "",
			successCb: (data?: RefreshResult) => {
				setIsImportingLiteLLM(false);
				const parts = [
					`${data?.imported ?? 0} ${m.MANAGE_MODELS_COUNT_ADDED}`,
					`${data?.updated ?? 0} ${m.MANAGE_MODELS_COUNT_UPDATED}`,
					`${data?.protected ?? 0} ${m.MANAGE_MODELS_COUNT_PROTECTED}`,
				];
				if (data?.held?.length) parts.push(`${data.held.length} ${m.MANAGE_MODELS_COUNT_HELD}`);
				toast.success(`${m.MANAGE_MODELS_REFRESH_SUMMARY}: ${parts.join(", ")}`, {
					id: "import-litellm",
				});
				loadProviders();
				loadAllCustomModels();
			},
			failureCb: (err?: string) => {
				setIsImportingLiteLLM(false);
				toast.error(err || m.MANAGE_MODELS_IMPORT_FAILED, { id: "import-litellm" });
			},
		});
	};

	const handleSelectModel = (
		model: ModelMetadata,
		provider: string,
		_isCustom: boolean
	) => {
		setSelectedModel(model);
		setSelectedProvider(provider);
		setIsCustomModel(true);
		setIsAddingNew(false);
	};

	const handleAddNew = (provider: string) => {
		setSelectedProvider(provider);
		setSelectedModel(null);
		setIsCustomModel(true);
		setIsAddingNew(true);
	};

	const handleModelSaved = () => {
		loadAllCustomModels();
		setIsAddingNew(false);
	};

	const handleModelDeleted = () => {
		loadAllCustomModels();
		setSelectedModel(null);
		setSelectedProvider(null);
		setIsCustomModel(false);
	};

	const handleAddProvider = () => {
		setEditingProvider(null);
		setShowProviderEditor(true);
	};

	const handleEditProvider = (provider: ProviderMetadata) => {
		setEditingProvider({
			providerId: provider.providerId,
			displayName: provider.displayName,
			description: provider.description || "",
			requiresVault: provider.requiresVault,
		});
		setShowProviderEditor(true);
	};

	const handleProviderSaved = () => {
		loadProviders();
		loadAllCustomModels();
	};

	// SHIELD: the origin is read after mount, so the first render is the same
	// on the server and in the browser (a hydration error otherwise). The
	// tooltip triggers above render their Button as the trigger (asChild):
	// a <button> inside a <button> is invalid HTML the browser re-nests.
	const [origin, setOrigin] = useState("");
	useEffect(() => setOrigin(window.location.origin), []);
	const pricingUrl = dbConfigId ? `${origin}/api/pricing/export/${dbConfigId}` : "";

	const copyUrl = () => {
		if (!pricingUrl) return;
		copy(pricingUrl);
		toast.success(m.MANAGE_MODELS_PRICING_URL_COPIED, { id: "url-copy" });
	};

	const handleImport = () => {
		let parsed: unknown;
		try {
			parsed = JSON.parse(importJson);
		} catch {
			toast.error(m.MANAGE_MODELS_INVALID_JSON, { id: "import" });
			return;
		}

		fireImport({
			requestType: "POST",
			url: "/api/openground/models/import",
			body: JSON.stringify(parsed),
			successCb: (res: { imported?: number; skipped?: number }) => {
				toast.success(
					`${m.MANAGE_MODELS_IMPORT_SUCCESS}: ${res?.imported ?? 0} imported, ${res?.skipped ?? 0} skipped`,
					{ id: "import" }
				);
				setShowImport(false);
				setImportJson("");
				loadAllCustomModels();
				loadProviders();
			},
			failureCb: (err?: string) => {
				toast.error(err || m.MANAGE_MODELS_IMPORT_FAILED, { id: "import" });
			},
		});
	};

	const actionButtons = (
		<div className="flex items-center gap-1.5 shrink-0">
			{pricingUrl && (
				<Tooltip>
					<TooltipTrigger asChild>
						<Button
							variant="outline"
							size="sm"
							className="h-8 w-8 p-0"
							onClick={copyUrl}
						>
							<Copy className="h-3.5 w-3.5" />
						</Button>
					</TooltipTrigger>
					<TooltipContent>{m.COPY}</TooltipContent>
				</Tooltip>
			)}
			<Tooltip>
				<TooltipTrigger asChild>
					<Button
						variant="outline"
						size="sm"
						className="h-8 w-8 p-0"
						onClick={handleAddProvider}
					>
						<PlusCircle className="h-3.5 w-3.5" />
					</Button>
				</TooltipTrigger>
				<TooltipContent>{m.MANAGE_PROVIDERS_ADD}</TooltipContent>
			</Tooltip>
			{pricingUrl && (
				<Tooltip>
					<TooltipTrigger asChild>
						<Button
							variant="outline"
							size="sm"
							className="h-8 w-8 p-0"
							onClick={() => setShowSdkUsage(true)}
						>
							<Code2 className="h-3.5 w-3.5" />
						</Button>
					</TooltipTrigger>
					<TooltipContent>{m.MANAGE_MODELS_SDK_USAGE}</TooltipContent>
				</Tooltip>
			)}
			<Tooltip>
				<TooltipTrigger asChild>
					<Button
						variant="outline"
						size="sm"
						className="h-8 w-8 p-0"
						onClick={() => setShowImport(true)}
					>
						<Upload className="h-3.5 w-3.5" />
					</Button>
				</TooltipTrigger>
				<TooltipContent>{m.MANAGE_MODELS_IMPORT_PRICING}</TooltipContent>
			</Tooltip>
			<Tooltip>
				<TooltipTrigger asChild>
					<Button
						variant="outline"
						size="sm"
						className="h-8 w-8 p-0"
						onClick={() => {
							window.open("/api/openground/models/export", "_blank");
						}}
					>
						<Download className="h-3.5 w-3.5" />
					</Button>
				</TooltipTrigger>
				<TooltipContent>{m.MANAGE_MODELS_EXPORT_PRICING}</TooltipContent>
			</Tooltip>
			<Tooltip>
				<TooltipTrigger asChild>
					<Button
						variant="outline"
						size="sm"
						className="h-8 w-8 p-0"
						disabled={isImportingLiteLLM}
						onClick={handleImportLiteLLM}
					>
						<CloudDownload className="h-3.5 w-3.5" />
					</Button>
				</TooltipTrigger>
				<TooltipContent>
					<p className="font-medium">{m.MANAGE_MODELS_REFRESH_LITELLM}</p>
					<p className="max-w-xs text-xs opacity-80">{m.MANAGE_MODELS_REFRESH_LITELLM_HINT}</p>
				</TooltipContent>
			</Tooltip>
		</div>
	);

	return (
		<div className="flex flex-col w-full h-full min-h-0 overflow-hidden">
			<div className="flex flex-col w-full flex-1 min-h-0 border border-stone-200 dark:border-stone-800 rounded-md overflow-hidden">
				<div className="flex items-center gap-3 px-4 py-2.5 bg-stone-50 dark:bg-stone-950 border-b border-stone-200 dark:border-stone-800 shrink-0">
					{pricingUrl ? (
						<>
							<LinkIcon className="h-3.5 w-3.5 text-stone-400 shrink-0" />
							<span className="text-xs font-medium text-stone-500 dark:text-stone-400 shrink-0">
								{m.MANAGE_MODELS_PRICING_URL_LABEL}
							</span>
							<Input
								readOnly
								value={pricingUrl}
								onFocus={(e) => e.target.select()}
								className="font-mono text-xs h-8 flex-1 min-w-0"
							/>
						</>
					) : (
						<div className="flex-1" />
					)}
					{actionButtons}
				</div>

				<div className="flex flex-1 overflow-hidden min-h-0">
					<ModelListSidebar
						providers={providers || []}
						customModels={customModels || {}}
						loading={loadingProviders || loadingCustom}
						selectedModel={selectedModel}
						selectedProvider={selectedProvider}
						selectedIsCustom={isCustomModel}
						onSelectModel={handleSelectModel}
						onAddNew={handleAddNew}
						onEditProvider={handleEditProvider}
					/>

					<div className="flex-1 overflow-auto bg-stone-50 dark:bg-stone-950">
						{selectedModel || isAddingNew ? (
							<ModelEditorPanel
								model={selectedModel}
								provider={selectedProvider}
								isCustomModel={isCustomModel}
								isAddingNew={isAddingNew}
								onSave={handleModelSaved}
								onDelete={handleModelDeleted}
								onCancel={() => {
									setSelectedModel(null);
									setSelectedProvider(null);
									setIsAddingNew(false);
								}}
							/>
						) : (
							<div className="flex flex-col items-center justify-center h-full p-8 text-center">
								<SettingsIcon className="h-16 w-16 text-stone-300 dark:text-stone-700 mb-4" />
								<h3 className="text-lg font-medium text-stone-900 dark:text-stone-100 mb-2">
									{m.OPENGROUND_SELECT_MODEL_TO_VIEW}
								</h3>
								<p className="text-sm text-stone-500 dark:text-stone-400 max-w-md">
									{m.OPENGROUND_SELECT_MODEL_TO_VIEW_DESCRIPTION}
								</p>
								{pricingUrl && (
									<Button
										variant="outline"
										size="sm"
										className="gap-2 mt-6"
										onClick={() => setShowSdkUsage(true)}
									>
										<Code2 className="h-4 w-4" />
										{m.MANAGE_MODELS_SDK_USAGE}
									</Button>
								)}
							</div>
						)}
					</div>
				</div>
			</div>

			<Dialog open={showImport} onOpenChange={setShowImport}>
				<DialogContent className="sm:max-w-lg">
					<DialogHeader>
						<DialogTitle>{m.MANAGE_MODELS_IMPORT_DIALOG_TITLE}</DialogTitle>
						<DialogDescription>
							{m.MANAGE_MODELS_IMPORT_DIALOG_DESCRIPTION}
						</DialogDescription>
					</DialogHeader>
					<Textarea
						placeholder={`{
		"providers": [
			{
				"providerId": "my-provider",
				"displayName": "My Provider",
				"description": "Custom LLM provider"
			}
		],
		"models": [
			{
				"provider": "my-provider",
				"model_id": "my-model-v1",
				"displayName": "My Model v1",
				"inputPricePerMToken": 2.5,
				"outputPricePerMToken": 10
			}
		]
	}`}
						value={importJson}
						onChange={(e) => setImportJson(e.target.value)}
						className="min-h-[200px] text-xs dark:text-stone-100 text-stone-800"
					/>
					<DialogFooter>
						<Button variant="outline" onClick={() => setShowImport(false)}>
							{m.CANCEL}
						</Button>
						<Button onClick={handleImport} disabled={importing || !importJson.trim()}>
							{importing ? m.SAVING : m.MANAGE_MODELS_IMPORT_PRICING}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>

			<SdkUsageDialog
				open={showSdkUsage}
				onOpenChange={setShowSdkUsage}
				pricingUrl={pricingUrl}
			/>

			<ProviderEditorDialog
				open={showProviderEditor}
				onOpenChange={setShowProviderEditor}
				provider={editingProvider}
				onSaved={handleProviderSaved}
			/>
		</div>
	);
}
