"use client";

// Narrowing Visibility to one person, one computer, or both.
//
// Kept in the URL rather than component state, so a filtered view can be
// linked to and survives switching tabs.

import { useCallback, useEffect, useMemo } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { Laptop, UserRound, X } from "lucide-react";
import { computerHref, personHref } from "@/lib/visibility/subject-links";
import { Button } from "@/components/ui/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import getMessage from "@/constants/messages";
import { getFilterParamsForDashboard } from "@/helpers/client/filter";
import { getPingStatus } from "@/selectors/database-config";
import { getFilterDetails } from "@/selectors/filter";
import { useRootStore } from "@/store";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

export type Subject = { userName?: string; hostName?: string };

type Options = {
	people: string[];
	machines: string[];
	pairs: { userName: string; hostName: string }[];
};

/** Radix Select refuses an empty value, so "no filter" needs a name. */
const ALL = "__all__";

/** The person and computer the page is filtered to, and a way to change them. */
export function useSubject(): [Subject, (next: Subject) => void] {
	const router = useRouter();
	const searchParams = useSearchParams();
	const userName = searchParams.get("user") || undefined;
	const hostName = searchParams.get("host") || undefined;

	const subject = useMemo(() => ({ userName, hostName }), [userName, hostName]);

	const setSubject = useCallback(
		(next: Subject) => {
			const params = new URLSearchParams(window.location.search);
			if (next.userName) params.set("user", next.userName);
			else params.delete("user");
			if (next.hostName) params.set("host", next.hostName);
			else params.delete("host");
			const qs = params.toString();
			router.replace(`${window.location.pathname}${qs ? `?${qs}` : ""}`, { scroll: false });
		},
		[router]
	);

	return [subject, setSubject];
}

export default function SubjectFilter({
	subject,
	onChange,
}: {
	subject: Subject;
	onChange: (next: Subject) => void;
}) {
	const m = getMessage();
	const filter = useRootStore(getFilterDetails);
	const pingStatus = useRootStore(getPingStatus);
	const options = useFetchWrapper<Options[]>();

	useEffect(() => {
		if (!filter.timeLimit.start || !filter.timeLimit.end || pingStatus !== "success") return;
		options.fireRequest({
			body: JSON.stringify(getFilterParamsForDashboard(filter)),
			requestType: "POST",
			url: "/api/visibility/options",
			responseDataKey: "data",
		});
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [filter, pingStatus]);

	const data = Array.isArray(options.data) ? options.data[0] : undefined;

	// Choosing one narrows the other: a person's computers, a computer's people.
	const people = useMemo(() => {
		const all = data?.people ?? [];
		if (!subject.hostName || !data) return all;
		const on = new Set(data.pairs.filter((p) => p.hostName === subject.hostName).map((p) => p.userName));
		return all.filter((name) => on.has(name));
	}, [data, subject.hostName]);
	const machines = useMemo(() => {
		const all = data?.machines ?? [];
		if (!subject.userName || !data) return all;
		const used = new Set(data.pairs.filter((p) => p.userName === subject.userName).map((p) => p.hostName));
		return all.filter((name) => used.has(name));
	}, [data, subject.userName]);

	// A chosen name missing from this window's list is still shown, so the
	// filter never silently reads as "everyone" while still applying.
	const withSelected = (list: string[], selected?: string) =>
		selected && !list.includes(selected) ? [selected, ...list] : list;

	return (
		<div className="flex flex-wrap items-center gap-2">
			<Select
				value={subject.userName || ALL}
				onValueChange={(v) => onChange({ ...subject, userName: v === ALL ? undefined : v })}
			>
				<SelectTrigger className="h-8 w-[180px] text-xs">
					<SelectValue placeholder={m.VISIBILITY_EVERYONE} />
				</SelectTrigger>
				<SelectContent>
					<SelectItem value={ALL}>{m.VISIBILITY_EVERYONE}</SelectItem>
					{withSelected(people, subject.userName).map((name) => (
						<SelectItem key={name} value={name}>
							{name}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
			<Select
				value={subject.hostName || ALL}
				onValueChange={(v) => onChange({ ...subject, hostName: v === ALL ? undefined : v })}
			>
				<SelectTrigger className="h-8 w-[200px] text-xs">
					<SelectValue placeholder={m.VISIBILITY_ALL_MACHINES} />
				</SelectTrigger>
				<SelectContent>
					<SelectItem value={ALL}>{m.VISIBILITY_ALL_MACHINES}</SelectItem>
					{withSelected(machines, subject.hostName).map((name) => (
						<SelectItem key={name} value={name}>
							{name}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
			{subject.userName && (
				<Link
					href={personHref(subject.userName)}
					className="inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs text-sky-700 hover:underline dark:text-sky-300"
				>
					<UserRound className="h-3 w-3" />
					{m.VISIBILITY_OPEN_PERSON}
				</Link>
			)}
			{subject.hostName && (
				<Link
					href={computerHref(subject.hostName)}
					className="inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs text-sky-700 hover:underline dark:text-sky-300"
				>
					<Laptop className="h-3 w-3" />
					{m.VISIBILITY_OPEN_COMPUTER}
				</Link>
			)}
			{(subject.userName || subject.hostName) && (
				<Button variant="ghost" size="sm" className="h-8 gap-1 px-2 text-xs" onClick={() => onChange({})}>
					<X className="h-3 w-3" />
					{m.VISIBILITY_CLEAR_SUBJECT}
				</Button>
			)}
		</div>
	);
}
