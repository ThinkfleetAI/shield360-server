"use client";

import {
	useRequest,
	useRequestNavigation,
} from "@/components/(playground)/request/request-context";
// SHIELD: the sheet itself is shared with the traffic map's node details.
import SpanDetailSheet from "./span-detail-sheet";

export default function TraceDetailRequestSheet() {
	const [request, updateRequest] = useRequest();
	const { items, total, offset } = useRequestNavigation();
	const spanId = request?.spanId ? String(request.spanId) : "";

	const closeSheet = () => {
		updateRequest(null);
	};

	const updateSpanSelection = (nextSpanId: string) => {
		updateRequest({
			...(request || {}),
			spanId: nextSpanId,
		});
	};

	const updateActiveSpanSelection = (nextSpanId: string) => {
		if (typeof window === "undefined") return;
		const url = new URL(window.location.href);
		url.searchParams.set("spanId", nextSpanId);
		window.history.replaceState({}, "", url.toString());
	};

	return (
		<SpanDetailSheet
			spanId={spanId || null}
			onClose={closeSheet}
			onSpanChange={updateSpanSelection}
			onActiveSpanChange={updateActiveSpanSelection}
			navigationRows={items}
			navigationOffset={offset}
			navigationTotal={total}
		/>
	);
}
