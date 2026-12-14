"use client";

// SHIELD: log stream — the lines of one log list, loaded a page at a time at
// either edge as the reader scrolls. The caller says how to read a page (the
// first one, or one from the oldest or newest line held toward older or newer
// lines); this keeps the lines oldest first, drops repeats, caps how many are
// held (letting go of the far edge, which can be read again), and tracks each
// edge: loading, failed (with retry), or at the end of the window.

import { useCallback, useEffect, useRef, useState } from "react";
import type { LogStreamDirection } from "@/lib/platform/logs/stream";

export type LogStreamRow = {
	rowId?: string;
	Timestamp?: string;
	streamCursor?: string;
	[key: string]: unknown;
};

/** What a page read returns: lines oldest first, and whether that side has no more. */
export type LogPage<T> = { rows: T[]; olderDone: boolean; newerDone: boolean; unsupported?: boolean };

export type LogPageRequest<T> =
	| { direction: "initial" }
	| { direction: LogStreamDirection; from: T; held: number };

export type EdgeState = { loading: boolean; error: string | null; done: boolean };

export type LogStreamState<T> = {
	rows: T[];
	status: "loading" | "ready" | "error" | "unsupported";
	error: string | null;
	older: EdgeState;
	newer: EdgeState;
	load: (direction: LogStreamDirection) => void;
	retry: () => void;
};

/** Lines held at once; past this the far edge is let go and can be read again. */
export const LOG_STREAM_MAX_ROWS = 3000;

const IDLE_DONE: EdgeState = { loading: false, error: null, done: true };

export function logRowKey(row: LogStreamRow): string {
	return row.streamCursor || `${row.rowId ?? ""}@${row.Timestamp ?? ""}`;
}

function merge<T extends LogStreamRow>(held: T[], page: T[], side: LogStreamDirection): T[] {
	const seen = new Set(held.map(logRowKey));
	const fresh = page.filter((row) => {
		const key = logRowKey(row);
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
	return side === "older" ? [...fresh, ...held] : [...held, ...fresh];
}

export function useLogStream<T extends LogStreamRow>({
	resetKey,
	enabled = true,
	loadPage,
	maxRows = LOG_STREAM_MAX_ROWS,
}: {
	/** A change starts the stream again (the filters, the window, the anchor). */
	resetKey: string;
	enabled?: boolean;
	loadPage: (request: LogPageRequest<T>, signal: AbortSignal) => Promise<LogPage<T>>;
	maxRows?: number;
}): LogStreamState<T> {
	const [rows, setRows] = useState<T[]>([]);
	const [status, setStatus] = useState<LogStreamState<T>["status"]>("loading");
	const [error, setError] = useState<string | null>(null);
	const [older, setOlder] = useState<EdgeState>(IDLE_DONE);
	const [newer, setNewer] = useState<EdgeState>(IDLE_DONE);
	const [attempt, setAttempt] = useState(0);
	const rowsRef = useRef<T[]>([]);
	rowsRef.current = rows;
	const edgesRef = useRef({ older, newer });
	edgesRef.current = { older, newer };
	const loadRef = useRef(loadPage);
	loadRef.current = loadPage;
	// Every read belongs to one generation; a reset makes older answers stale.
	const generation = useRef(0);
	const controllers = useRef(new Set<AbortController>());

	const abortAll = () => {
		controllers.current.forEach((c) => c.abort());
		controllers.current.clear();
	};

	useEffect(() => {
		if (!enabled) return;
		abortAll();
		const gen = ++generation.current;
		const controller = new AbortController();
		controllers.current.add(controller);
		// Lines already shown stay until the new first page replaces them (live tail).
		if (!rowsRef.current.length) setStatus("loading");
		setError(null);
		loadRef
			.current({ direction: "initial" }, controller.signal)
			.then((page) => {
				if (gen !== generation.current) return;
				if (page.unsupported) {
					rowsRef.current = [];
					setRows([]);
					setStatus("unsupported");
					return;
				}
				rowsRef.current = page.rows.slice(-maxRows);
				setRows(rowsRef.current);
				setOlder({ loading: false, error: null, done: page.olderDone });
				setNewer({ loading: false, error: null, done: page.newerDone });
				setStatus("ready");
			})
			.catch((err: unknown) => {
				if (gen !== generation.current || controller.signal.aborted) return;
				rowsRef.current = [];
				setRows([]);
				setOlder(IDLE_DONE);
				setNewer(IDLE_DONE);
				setStatus("error");
				setError(err instanceof Error ? err.message : String(err));
			})
			.finally(() => controllers.current.delete(controller));
		return () => controller.abort();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [resetKey, enabled, attempt]);

	useEffect(() => () => abortAll(), []);

	const load = useCallback(
		(direction: LogStreamDirection) => {
			const edge = edgesRef.current[direction];
			const held = rowsRef.current;
			if (edge.loading || edge.done || !held.length) return;
			const from = direction === "older" ? held[0] : held[held.length - 1];
			const setEdge = direction === "older" ? setOlder : setNewer;
			const gen = generation.current;
			const controller = new AbortController();
			controllers.current.add(controller);
			setEdge({ loading: true, error: null, done: false });
			edgesRef.current = { ...edgesRef.current, [direction]: { loading: true, error: null, done: false } };
			loadRef
				.current({ direction, from, held: held.length }, controller.signal)
				.then((page) => {
					if (gen !== generation.current) return;
					const done = direction === "older" ? page.olderDone : page.newerDone;
					setEdge({ loading: false, error: null, done });
					let next = merge(rowsRef.current, page.rows, direction);
					if (next.length > maxRows) {
						// Let go of the far edge; it can be read again from the line now at that edge.
						next = direction === "older" ? next.slice(0, maxRows) : next.slice(next.length - maxRows);
						(direction === "older" ? setNewer : setOlder)({ loading: false, error: null, done: false });
					}
					rowsRef.current = next;
					setRows(next);
				})
				.catch((err: unknown) => {
					if (gen !== generation.current || controller.signal.aborted) return;
					setEdge({ loading: false, error: err instanceof Error ? err.message : String(err), done: false });
				})
				.finally(() => controllers.current.delete(controller));
		},
		[maxRows]
	);

	const retry = useCallback(() => {
		const { older: o, newer: n } = edgesRef.current;
		if (o.error) load("older");
		else if (n.error) load("newer");
		else setAttempt((a) => a + 1);
	}, [load]);

	return { rows, status, error, older, newer, load, retry };
}

/** A stream over lines already in hand (oldest first): nothing more to read at either edge. */
export function staticLogStream<T>(rows: T[]): LogStreamState<T> {
	return { rows, status: "ready", error: null, older: IDLE_DONE, newer: IDLE_DONE, load: () => undefined, retry: () => undefined };
}
