import type { ReactNode } from "react";
import { Loader2, SearchX } from "lucide-react";
import { FeaturedIcon } from "@/components/foundations/featured-icon/featured-icon";

export type IntermediateState = {
	type: "loading" | "nodata";
	children?: ReactNode;
	classNames?: string;
};
export default function IntermediateState(props: IntermediateState) {
	if (props.type === "loading")
		return props.children ? (
			props.children
		) : (
			<div
				className={`flex w-full items-center justify-center gap-2 p-3 text-sm text-text-tertiary ${
					props.classNames || ""
				}`}
			>
				<Loader2 className="h-4 w-4 animate-spin shrink-0" />
				Loading...
			</div>
		);
	if (props.type === "nodata")
		return (
			// SHIELD: Untitled UI empty state: a small "modern" featured icon above the text.
			<div
				className={`flex w-full flex-col items-center justify-center gap-2 p-3 text-sm font-medium text-text-tertiary ${
					props.classNames || ""
				}`}
			>
				<span aria-hidden="true"><FeaturedIcon icon={<SearchX className="size-4" />} color="gray" theme="modern" size="sm" /></span>
				<span>No data to display</span>
			</div>
		);

	return null;
}
