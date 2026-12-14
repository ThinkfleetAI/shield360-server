import { Button } from "@/components/ui/button";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import { noop } from "@/utils/noop";
import copy from "copy-to-clipboard";
import { toast } from "sonner";
import FormBuilder from "@/components/common/form-builder";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "@/components/ui/dialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Input } from "@/components/ui/input";
import { jsonStringify } from "@/utils/json";
import { useState } from "react";
import { usePostHog } from "posthog-js/react";
import { CLIENT_EVENTS } from "@/constants/events";
import { FieldProps, FormBuilderEvent } from "@/types/form";
import getMessage from "@/constants/messages";
import { CheckCircle2, Copy, KeyRound } from "lucide-react";

export default function Generate({ refresh }: { refresh: () => void }) {
	const posthog = usePostHog();
	const messages = getMessage();
	const [isOpen, setIsOpen] = useState(false);
	const [generatedKey, setGeneratedKey] = useState("");
	const { fireRequest: fireCreateRequest, isLoading: isCreating } =
		useFetchWrapper();
	const copyGeneratedKey = () => {
		if (!generatedKey) return;
		copy(generatedKey);
		toast.success(messages.API_KEY_SECRET_COPIED, {
			id: "api-key",
		});
	};
	const handleCreation: FormBuilderEvent = async (event, formdata) => {
		event.preventDefault();
		if (formdata.name?.length < 3) {
			toast.error(messages.API_KEY_NAME_MIN_LENGTH, {
				id: "api-key",
			});
			return;
		}
		toast.loading(messages.API_KEY_GENERATING, {
			id: "api-key",
		});
		fireCreateRequest({
			requestType: "POST",
			url: `/api/api-key`,
			body: jsonStringify({
				name: formdata.name,
			}),
			successCb: (data: any) => {
				copy(data.apiKey);
				setGeneratedKey(data.apiKey);
				toast.success(messages.API_KEY_GENERATED_AND_COPIED, {
					id: "api-key",
				});
				refresh();
				posthog?.capture(CLIENT_EVENTS.API_KEY_ADD_SUCCESS);
			},
			failureCb: (err?: string) => {
				toast.error(err || `Cannot connect to server!`, {
					id: "api-key",
				});
				posthog?.capture(CLIENT_EVENTS.API_KEY_ADD_FAILURE);
			},
		});
	};

	const formFields: FieldProps[] = [
		{
			label: messages.API_KEY_NAME,
			description: messages.API_KEY_NAME_DESCRIPTION,
			inputKey: `api-name`,
			fieldType: "INPUT",
			fieldTypeProps: {
				type: "text",
				name: "name",
				placeholder: "",
				defaultValue: "default",
			},
		},
	];

	const handleOpenChange = (open: boolean) => {
		setIsOpen(open);
		if (!open) {
			setGeneratedKey("");
		}
	};

	return (
		<Dialog onOpenChange={handleOpenChange} open={isOpen}>
			<DialogTrigger asChild>
				<Button
					variant="secondary"
					size={"sm"}
					className="bg-primary hover:bg-primary dark:bg-primary dark:hover:bg-primary text-stone-100 dark:text-stone-100 px-8 h-8 self-end"
				>
					{messages.GENERATE_NEW_API_KEY}
				</Button>
			</DialogTrigger>
			<DialogContent className="max-w-lg">
				<DialogHeader>
					<DialogTitle className="dark:text-stone-200 text-stone-800">
						{messages.CREATE_NEW_KEY}
					</DialogTitle>
					{generatedKey ? (
						<DialogDescription>{messages.API_KEY_GENERATED_DESCRIPTION}</DialogDescription>
					) : null}
				</DialogHeader>
				{generatedKey ? (
					<div className="grid gap-4">
						<Alert className="border-emerald-200 bg-emerald-50/70 text-stone-700 dark:border-emerald-900/60 dark:bg-emerald-950/20 dark:text-stone-300">
							<CheckCircle2 className="h-4 w-4 stroke-emerald-700 dark:stroke-emerald-300" />
							<AlertTitle className="text-sm font-semibold text-stone-900 dark:text-stone-100">
								{messages.API_KEY_GENERATED_TITLE}
							</AlertTitle>
							<AlertDescription className="mt-1 text-xs leading-relaxed text-stone-600 dark:text-stone-400">
								{messages.API_KEY_GENERATED_DESCRIPTION}
							</AlertDescription>
						</Alert>
						<div className="grid gap-2">
							<div className="flex items-center gap-2 text-xs font-medium text-stone-600 dark:text-stone-400">
								<KeyRound className="h-3.5 w-3.5" />
								<span>{messages.API_KEY_SECRET}</span>
							</div>
							<div className="flex gap-2">
								<Input
									readOnly
									value={generatedKey}
									className="h-9 font-mono text-xs"
									onFocus={(event) => event.currentTarget.select()}
								/>
								<Button
									type="button"
									variant="secondary"
									size="sm"
									className="h-9 shrink-0"
									onClick={copyGeneratedKey}
									aria-label={messages.API_KEY_COPY_SECRET}
									title={messages.API_KEY_COPY_SECRET}
								>
									<Copy className="mr-1.5 h-4 w-4" />
									{messages.COPY}
								</Button>
							</div>
						</div>
					</div>
				) : (
					<div className="flex items-center overflow-y-auto">
						<FormBuilder
							alignment="vertical"
							fields={formFields}
							isLoading={isCreating}
							onSubmit={isCreating ? noop : handleCreation}
							submitButtonText={messages.CREATE}
						/>
					</div>
				)}
			</DialogContent>
		</Dialog>
	);
}
