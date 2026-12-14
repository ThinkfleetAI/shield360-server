import { get } from "lodash";
import { useCallback, useRef, useState } from "react";
import { deleteData, getData } from "@/utils/api";
import { FetchWrapperProps } from "@/types/fetch-wrapper";
import { peekTelemetryRequestCache } from "@/utils/telemetry-request-cache";
import { friendlyTelemetryError } from "@/utils/telemetry-error";

/**
 * Fetch hook with Grafana-style stale-while-revalidate semantics:
 *
 * - A monotonic `requestId` guard means only the newest in-flight request may
 *   write state, so a slow older response can never overwrite a newer one. We
 *   intentionally do NOT abort the underlying fetch: the telemetry request
 *   cache coalesces identical requests and shares a single promise, so
 *   aborting one consumer would reject that shared promise for everyone
 *   (this was the source of the "signal is aborted without reason" toast).
 * - On refetch (polling, filter re-stamps) we keep the previously loaded data
 *   visible and revalidate in the background instead of blanking the widget.
 * - The skeleton (`isLoading`) is only shown on the very first load or when a
 *   fresh cache seed is unavailable, so interval polling never empties the UI.
 * - SHIELD: `isPending` / `startedAt` say a request is in flight even while the
 *   previous data stays on screen, and `cancel()` aborts it on purpose. Errors
 *   are always the friendly sentence (utils/telemetry-error.ts), never the
 *   browser's abort text or the database's own.
 */
export default function useFetchWrapper<T>() {
	const [data, setData] = useState<T | null>(null);
	const [isLoading, setIsLoading] = useState<boolean>(false);
	const [error, setError] = useState<unknown>(null);
	const [isFetched, setIsFetched] = useState<boolean>(false);
	const [startedAt, setStartedAt] = useState<number | null>(null);
	const requestIdRef = useRef(0);
	const controllerRef = useRef<AbortController | null>(null);
	const dataRef = useRef<T | null>(null);

	const applyData = useCallback((value: T | null) => {
		dataRef.current = value;
		setData(value);
	}, []);

	const fireRequest = useCallback(
		async ({
			body,
			failureCb,
			url,
			requestType,
			responseDataKey = "",
			successCb,
		}: FetchWrapperProps) => {
			const requestId = ++requestIdRef.current;
			const isCurrent = () => requestId === requestIdRef.current;
			const controller = new AbortController();
			controllerRef.current = controller;
			setStartedAt(Date.now());

			let response;
			let error;

			// Stale-while-revalidate: seed synchronously from the short-lived
			// telemetry cache when possible; otherwise keep whatever we already
			// have and only show the skeleton on the very first load.
			const cached =
				requestType !== "DELETE"
					? peekTelemetryRequestCache<T>(url, body)
					: null;
			if (cached != null) {
				const seeded = get(cached, responseDataKey, cached) as T;
				applyData(seeded);
				setIsFetched(true);
				setIsLoading(false);
			} else if (dataRef.current == null) {
				setIsLoading(true);
			}
			setError(null);

			try {
				if (
					requestType === "GET" ||
					requestType === "POST" ||
					requestType === "PUT" ||
					requestType === "PATCH"
				) {
					response = await getData({
						body,
						url,
						method: requestType,
						signal: controller.signal,
					});
				} else if (requestType === "DELETE") {
					response = await deleteData({
						url,
					});
				}

				// A newer request superseded us — let it own the state.
				if (!isCurrent()) return { response, error };

				if (response.err) {
					const message = friendlyTelemetryError(response.err);
					setError(message);
					// Preserve last-good data on transient errors so the page
					// doesn't blank; only clear when we have nothing to show.
					if (dataRef.current == null) applyData(null);
					if (typeof failureCb === "function") failureCb(message);
				} else {
					const finalResponse = get(response, responseDataKey, response);
					applyData(finalResponse);
					if (typeof successCb === "function") successCb(finalResponse);
				}
			} catch (errorResp) {
				if (!isCurrent()) return { response, error };
				if (typeof errorResp === "string") {
					error = errorResp;
				} else if (typeof errorResp === "object" && errorResp !== null) {
					error = (errorResp as any).message || (errorResp as any).error;
				}

				const updatedError = friendlyTelemetryError(errorResp ?? error);
				setError(updatedError);
				if (dataRef.current == null) applyData(null);
				if (typeof failureCb === "function") failureCb(updatedError);
			} finally {
				// Only the newest request settles the shared loading flags, so a
				// superseded/late response can never leave the UI stuck loading.
				if (isCurrent()) {
					setIsLoading(false);
					setIsFetched(true);
					setStartedAt(null);
					controllerRef.current = null;
				}
			}

			return { response, error };
		},
		[applyData]
	);

	/** Stop the request in flight; the cancellation shows as the error. */
	const cancel = useCallback(() => {
		controllerRef.current?.abort();
	}, []);

	const reset = useCallback(() => {
		// A context change (project/environment) must not reuse the previous
		// context's rows or hide the next request behind stale-while-revalidate.
		requestIdRef.current += 1;
		controllerRef.current = null;
		setStartedAt(null);
		dataRef.current = null;
		setData(null);
		setError(null);
		setIsFetched(false);
		setIsLoading(true);
	}, []);

	return {
		data,
		fireRequest,
		reset,
		cancel,
		error,
		isFetched,
		isLoading,
		isPending: startedAt !== null,
		startedAt,
	};
}
