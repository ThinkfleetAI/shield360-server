import type { JSX } from "react";
import FormBuilder from "@/components/common/form-builder";
import { FieldProps, FormBuilderEvent } from "@/types/form";
import {
	Dialog,
	DialogContent,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "@/components/ui/dialog";
import { CLIENT_EVENTS } from "@/constants/events";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import { jsonParse } from "@/utils/json";
import { isEmpty } from "lodash";
import { usePostHog } from "posthog-js/react";
import { KeyboardEvent, useCallback, useEffect, useState } from "react";
import { Label } from "@/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import getMessage from "@/constants/messages";
import { PROVIDER_LABELS, useExternalStores } from "./external-stores";

/** The source value meaning "Shield360 holds the value". */
const IN_VAULT = "vault";
import { toast } from "sonner";

export default function SecretForm({
	secretData,
	children,
	successCallback,
}: {
	secretData?: any;
	children: JSX.Element;
	successCallback?: () => void;
}) {
	const posthog = usePostHog();
	const [isOpen, setIsOpen] = useState(false);
	const { fireRequest, isLoading } = useFetchWrapper();
	const m = getMessage();
	const { stores, load: loadStores } = useExternalStores();
	const savedReference = secretData?.reference as
		| { store: string; name: string; field?: string; version?: string }
		| undefined;
	const [source, setSource] = useState<string>(savedReference?.store || IN_VAULT);

	useEffect(() => {
		if (!isOpen) return;
		loadStores();
		setSource(savedReference?.store || IN_VAULT);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [isOpen]);

	const upsertSecret: FormBuilderEvent = useCallback((event, formdata) => {
		event.preventDefault();
		const external = source !== IN_VAULT;
		if (!external && savedReference && isEmpty((formdata as any).value)) {
			// Moving an entry back into the vault needs the value to hold.
			toast.error(m.VAULT_REFERENCE_VALUE_REQUIRED, { id: "vault" });
			return;
		}
		toast.loading("Creating secret...", {
			id: "vault",
		});

		const payload: any = formdata;
		if (external) {
			payload.reference = {
				store: source,
				name: payload.refName,
				...(payload.refField ? { field: payload.refField } : {}),
				...(payload.refVersion ? { version: payload.refVersion } : {}),
			};
			delete payload.value;
		}
		delete payload.refName;
		delete payload.refField;
		delete payload.refVersion;
		if (isEmpty(payload.value)) {
			delete payload.value;
		}
		payload.id = secretData?.id;

		fireRequest({
			body: JSON.stringify(payload),
			requestType: payload.id ? "PUT" : "POST",
			url: "/api/vault",
			successCb: () => {
				toast.success(
					`${payload.id ? "Updated" : "Created"} secret successfully!`,
					{
						id: "vault",
					}
				);
				setIsOpen(false);
				posthog?.capture(
					payload.id
						? CLIENT_EVENTS.VAULT_SECRET_UPDATE_SUCCESS
						: CLIENT_EVENTS.VAULT_SECRET_ADD_SUCCESS
				);
				if (typeof successCallback === "function") {
					successCallback();
				}
			},
			failureCb: (err?: string) => {
				toast.error(
					err || `${payload.id ? "Updation" : "Creation"} of secret failed!`,
					{
						id: "vault",
					}
				);
				posthog?.capture(
					payload.id
						? CLIENT_EVENTS.VAULT_SECRET_UPDATE_FAILURE
						: CLIENT_EVENTS.VAULT_SECRET_ADD_FAILURE
				);
			},
		});
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [source, savedReference]);

	const defaultTags = secretData?.tags ? jsonParse(secretData?.tags) : [];
	const formFields: FieldProps[] = [
		{
			label: "Key",
			description: `Only capital alphabets, digits and _ are allowed. ${
				secretData?.id ? "Cannot update the key" : ""
			}`,
			inputKey: `${secretData?.id || "new"}-key`,
			fieldType: "INPUT",
			fieldTypeProps: {
				type: "text",
				name: "key",
				placeholder: "YOUR_SECRET_KEY",
				defaultValue: secretData?.key || "",
				readOnly: !!secretData?.key,
				disabled: !!secretData?.key,
				onKeyUp: (event: KeyboardEvent) => {
					const target = event.target as HTMLInputElement;
					let input = target.value;

					// Replace spaces with underscores
					input = input.toUpperCase().replace(/ /g, "_");

					// Allow only uppercase alphabet letters and underscores
					input = input.replace(/[^A-Z0-9_]/g, "");

					// Update the input field value
					target.value = input;
				},
			},
		},
		...(source === IN_VAULT
			? [
			{
				label: "Value",
				description: savedReference ? m.VAULT_REFERENCE_VALUE_REQUIRED : "Add your secret values",
				inputKey: `${secretData?.id || "new"}-value`,
				fieldType: "INPUT",
				fieldTypeProps: {
					type: "password",
					name: "value",
					placeholder: "*****",
					defaultValue: secretData?.value,
				},
			} as FieldProps,
				]
			: ([
					{
						label: m.VAULT_REFERENCE_NAME,
						description: m.VAULT_REFERENCE_NAME_HELP,
						inputKey: `${secretData?.id || "new"}-${source}-refName`,
						fieldType: "INPUT",
						fieldTypeProps: {
							type: "text",
							name: "refName",
							placeholder: "prod/openai/api-key",
							defaultValue: savedReference?.store === source ? savedReference.name : "",
							required: true,
						},
					},
					{
						label: m.VAULT_REFERENCE_FIELD,
						description: m.VAULT_REFERENCE_FIELD_HELP,
						inputKey: `${secretData?.id || "new"}-${source}-refField`,
						fieldType: "INPUT",
						fieldTypeProps: {
							type: "text",
							name: "refField",
							placeholder: "api_key",
							defaultValue: savedReference?.store === source ? savedReference.field || "" : "",
						},
					},
					{
						label: m.VAULT_REFERENCE_VERSION,
						description: m.VAULT_REFERENCE_VERSION_HELP,
						inputKey: `${secretData?.id || "new"}-${source}-refVersion`,
						fieldType: "INPUT",
						fieldTypeProps: {
							type: "text",
							name: "refVersion",
							placeholder: "latest",
							defaultValue: savedReference?.store === source ? savedReference.version || "" : "",
						},
					},
				] as FieldProps[])),
		{
			label: "Tags",
			inputKey: `${secretData?.versionId || "new"}-tags`,
			fieldType: "TAGSINPUT",
			fieldTypeProps: {
				name: "tags",
				placeholder: "Add tags",
				defaultValue: defaultTags,
			},
		},
	];

	return (
		<Dialog onOpenChange={setIsOpen} open={isOpen}>
			<DialogTrigger asChild>{children}</DialogTrigger>
			<DialogContent className="max-w-xl">
				<DialogHeader>
					<DialogTitle className="dark:text-stone-200 text-stone-800">
						{secretData?.id ? "Update a secret" : "Create a new secret"}
					</DialogTitle>
				</DialogHeader>
				<div className="flex flex-col gap-1 px-1">
					<Label className="text-xs">{m.VAULT_SOURCE_LABEL}</Label>
					<Select value={source} onValueChange={setSource}>
						<SelectTrigger className="h-8 text-xs">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value={IN_VAULT}>{m.VAULT_SOURCE_VAULT}</SelectItem>
							{stores.map((store) => (
								<SelectItem key={store.id} value={store.id}>
									{store.name} · {PROVIDER_LABELS[store.provider]}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					{stores.length === 0 && (
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.VAULT_SOURCE_NO_STORES}</p>
					)}
				</div>
				<div className="flex items-center overflow-y-auto">
					<FormBuilder
						alignment="vertical"
						fields={formFields}
						isLoading={isLoading}
						onSubmit={upsertSecret}
						submitButtonText={`${
							secretData?.id ? "Update secret" : "Create secret"
						}`}
					/>
				</div>
			</DialogContent>
		</Dialog>
	);
}
