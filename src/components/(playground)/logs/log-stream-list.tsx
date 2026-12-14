"use client";

// SHIELD: log stream — the Logs list (the log explorer, /logs, an app's and
// an agent's Logs tab) as one stream, newest first. The first page is the
// newest lines in the chosen range; scrolling down reads older lines from the
// oldest one held, by cursor (Timestamp and its tiebreak), never by OFFSET,
// and every read stays inside the chosen range with a LIMIT. A source whose
// rows carry no cursor (an external log store) continues by offset instead.
// Live tail moves the range, which starts the stream again from the newest.

import { useCallback, useEffect, useMemo, type ReactNode } from "react";
import getMessage from "@/constants/messages";
import LogStream from "./log-stream";
import { useLogStream, type LogPage, type LogPageRequest, type LogStreamRow } from "./use-log-stream";
// SHIELD: log triage — Groups, Patterns and Triage beside Raw and Table.
import { useLogModes } from "./log-modes";

/** Lines per page. */
export const LOG_STREAM_PAGE = 100;

type Row = LogStreamRow & { rowId?: string };

async function readPage(url: string, body: Record<string, unknown>, signal: AbortSignal): Promise<Row[]> {
	const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal });
	const json = await res.json().catch(() => ({}));
	if (!res.ok || json?.err) throw new Error(typeof json?.err === "string" ? json.err : getMessage().OBSERVABILITY_NO_SERVER_CONNECTION);
	return Array.isArray(json.records) ? json.records : [];
}

/** The list's filters without paging and sorting: what decides which lines the stream holds. */
export function logStreamFilter(filter: Record<string, unknown>): Record<string, unknown> {
	const { offset: _offset, limit: _limit, sorting: _sorting, cursor: _cursor, direction: _direction, ...rest } = filter;
	return rest;
}

export default function LogStreamList({
	listUrl,
	filter,
	enabled = true,
	selectedId,
	onOpen,
	onRowsChange,
	emptyText,
	toolbar,
}: {
	listUrl: string;
	/** The list's request body (filters, range, environment). */
	filter: Record<string, unknown>;
	enabled?: boolean;
	selectedId?: string | null;
	onOpen: (row: Row) => void;
	onRowsChange?: (rows: Row[]) => void;
	emptyText?: ReactNode;
	toolbar?: ReactNode;
}) {
	const m = getMessage();
	const base = useMemo(() => logStreamFilter(filter), [filter]);
	const resetKey = useMemo(() => `${listUrl}::${JSON.stringify(base)}`, [base, listUrl]);

	const loadPage = useCallback(
		async (request: LogPageRequest<Row>, signal: AbortSignal): Promise<LogPage<Row>> => {
			const newestFirst = { ...base, limit: LOG_STREAM_PAGE, sorting: { type: "Timestamp", direction: "desc" } };
			if (request.direction === "initial") {
				const rows = await readPage(listUrl, { ...newestFirst, offset: 0 }, signal);
				return { rows: rows.reverse(), olderDone: rows.length < LOG_STREAM_PAGE, newerDone: true };
			}
			const cursor = request.from.streamCursor;
			if (request.direction === "older") {
				const rows = await readPage(listUrl, cursor ? { ...newestFirst, cursor, direction: "older" } : { ...newestFirst, offset: request.held }, signal);
				return { rows: rows.reverse(), olderDone: rows.length < LOG_STREAM_PAGE, newerDone: false };
			}
			if (!cursor) return { rows: [], olderDone: false, newerDone: true };
			const rows = await readPage(listUrl, { ...base, limit: LOG_STREAM_PAGE, cursor, direction: "newer" }, signal);
			return { rows, olderDone: false, newerDone: rows.length < LOG_STREAM_PAGE };
		},
		[base, listUrl]
	);

	const stream = useLogStream<Row>({ resetKey, enabled, loadPage });
	const modes = useLogModes(enabled ? base : null);

	useEffect(() => {
		onRowsChange?.(stream.rows);
	}, [onRowsChange, stream.rows]);

	return (
		<LogStream
			stream={stream}
			order="newest-first"
			onOpen={onOpen}
			selectedId={selectedId}
			label={m.LOG_STREAM_LABEL}
			emptyText={emptyText}
			endOlderText={m.LOG_STREAM_END_OLDER}
			endNewerText={m.LOG_STREAM_END_NEWER}
			toolbar={toolbar}
			extraViews={modes.extraViews}
			view={modes.view}
			onViewChange={modes.setView}
		/>
	);
}
