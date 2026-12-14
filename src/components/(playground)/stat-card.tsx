import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import { memo, useCallback, useEffect } from "react";
import { round } from "lodash";
import { getFilterDetails } from "@/selectors/filter";
import { useRootStore } from "@/store";
import { getPingStatus } from "@/selectors/database-config";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { LucideIcon, Loader2, Minus, TrendingDown, TrendingUp } from "lucide-react";
import getMessage from "@/constants/messages";
import { signedPercent, statChange, statChangeTone } from "@/helpers/client/stat-change";
import IntermediateState from "./intermediate-state";
import { FeaturedIcon } from "@/components/foundations/featured-icon/featured-icon";
import { getFilterParamsForDashboard } from "@/helpers/client/filter";
import { formatCompactNumber } from "@/components/(playground)/manage-dashboard/board-creator/utils/formatters";

type StatCardProps = {
	heading?: string;
	isLoading?: boolean;
	loadingClass?: string;
	textClass?: string;
	dataKey: string;
	extraParams?: Record<any, any>;
	roundTo?: number;
	textPrefix?: string;
	textSuffix?: string;
	url: string;
	icon?: LucideIcon;
	parser?: (value: any) => any;
	/** SHIELD: a rise is bad news (failures, errors), so it is shown in the warning colour. */
	lowerIsBetter?: boolean;
};

const StatCard = memo(
	({
		dataKey,
		extraParams = {},
		heading,
		roundTo = 4,
		textClass = "",
		textPrefix = "",
		textSuffix = "",
		loadingClass = "h-9 w-12",
		url,
		icon: IconComponent,
		parser,
		lowerIsBetter = false,
	}: StatCardProps) => {
		const m = getMessage();
		const filter = useRootStore(getFilterDetails);
		const pingStatus = useRootStore(getPingStatus);
		const { data, isFetched, isLoading, fireRequest } = useFetchWrapper();

		const fetchData = useCallback(async () => {
			fireRequest({
				body: JSON.stringify(
					getFilterParamsForDashboard({
						...filter,
						...extraParams,
					})
				),
				requestType: "POST",
				url,
				responseDataKey: "data[0]",
			});
		}, [filter, url]);

		useEffect(() => {
			if (
				filter.timeLimit.start &&
				filter.timeLimit.end &&
				pingStatus === "success"
			)
				fetchData();
		}, [filter, fetchData, pingStatus]);

		const isLoadingData = isLoading || !isFetched || pingStatus === "pending";

		// SHIELD: the change says what it compares against and carries a sign;
		// a previous period of zero reads "new", not a percentage of nothing.
		const change = statChange(
			(data as Record<any, any>)?.[dataKey],
			(data as Record<any, any>)?.[`previous_${dataKey}`]
		);
		const tone = statChangeTone(change, lowerIsBetter);
		const changeText =
			change.kind === "change"
				? m.STAT_CHANGE_VS_PREVIOUS(signedPercent(change.percent))
				: change.kind === "new"
					? m.STAT_CHANGE_NEW
					: change.kind === "same"
						? m.STAT_CHANGE_SAME
						: "";

		const value = (data as Record<any, any>)?.[dataKey] || 0;
		const parsedValue = typeof parser === "function" ? parser(value) : value;
		const roundedValue = round(parsedValue, roundTo);

		return (
			// SHIELD: Untitled UI metric card: label in tertiary text, a "modern" featured icon, a display-size figure.
			<Card className="relative overflow-hidden">
				<CardHeader className="flex flex-row items-center justify-between gap-3 space-y-0 pb-2">
					<CardTitle className="text-sm font-medium text-text-tertiary">
						{heading}
					</CardTitle>
					{IconComponent && (
						<span aria-hidden="true">
							<FeaturedIcon icon={<IconComponent className="size-5" />} color="gray" theme="modern" size="md" />
						</span>
					)}
				</CardHeader>
				<CardContent>
					{isLoadingData ? (
						<IntermediateState type="loading">
							<div className="flex items-center gap-2">
								<Loader2 className="h-4 w-4 animate-spin text-fg-quaternary" />
								<span className="text-sm text-text-tertiary">
									{m.STAT_CARD_LOADING}
								</span>
							</div>
						</IntermediateState>
					) : (
						<div
							className={`max-w-full truncate font-semibold text-text-primary ${
								textClass.match(/text-(xs|sm|base|lg|xl|[2-9]xl)/)
									? ""
									: "text-display-sm"
							} ${textClass}`}
							title={`${textPrefix}${roundedValue}${textSuffix}`}
						>
							{`${textPrefix}${formatCompactNumber(roundedValue)}${textSuffix}`}
						</div>
					)}
					<span
						data-change={change.kind}
						className={`mt-1 flex items-center text-sm font-medium text-text-tertiary ${
							tone === "good" ? "text-text-success-primary" : tone === "bad" ? "text-text-error-primary" : ""
						} ${change.kind === "none" ? "opacity-0" : ""}`}
					>
						{change.kind === "change" && change.direction === "up" ? (
							<TrendingUp className="w-4 mr-2" />
						) : change.kind === "change" ? (
							<TrendingDown className="w-4 mr-2" />
						) : change.kind === "new" ? (
							<TrendingUp className="w-4 mr-2" />
						) : (
							<Minus className="w-4 mr-2" />
						)}
						{changeText}
					</span>
				</CardContent>
			</Card>
		);
	}
);

StatCard.displayName = "StatCard";

export default StatCard;
