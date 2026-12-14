"use client";
import { Agent } from "@/types/fleet-hub";
import AgentDetail from "./agent";
import AgentUnavailable from "./unavailable";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import { useCallback, useEffect } from "react";
import { useParams } from "next/navigation";
import Loader from "@/components/common/loader";
import { usePostHog } from "posthog-js/react";
import { CLIENT_EVENTS } from "@/constants/events";

export default function AgentPage() {
	const { fireRequest, data, isLoading, isFetched, error } = useFetchWrapper<Agent>();
	const params = useParams();
	const posthog = usePostHog();


	const fetchAgentInfo = useCallback(async () => {
		fireRequest({
			requestType: "GET",
			url: `/api/fleet-hub/${params.id}`,
			responseDataKey: "data",
			successCb: (response) => {
				if (response?.data) {
					posthog?.capture(CLIENT_EVENTS.FLEET_HUB_AGENT_VIEWED, {
						agentId: params.id,
					});
				}
			},
		});
	}, [params.id]);

	useEffect(() => {
		fetchAgentInfo();
	}, [fetchAgentInfo]);

	// SHIELD: the loader until the first answer, then an unavailable state with
	// the server's reason when there is no collector to show. This returned null,
	// so a failed load left the content area blank with no error.
	if ((isLoading || !isFetched) && !data) return (
		<div className="flex items-center justify-center w-full h-full">
			<Loader />
		</div>
	);

	if (!data) {
		return (
			<AgentUnavailable
				message={typeof error === "string" ? error : null}
				onRetry={fetchAgentInfo}
				isRetrying={isLoading}
			/>
		);
	}

	return <AgentDetail agent={data!} fetchAgentInfo={fetchAgentInfo} />;
}