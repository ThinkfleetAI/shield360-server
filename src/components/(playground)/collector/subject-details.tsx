"use client";

/**
 * One person or one computer, everything at once: what their AI use cost,
 * when their week happens, what they use, which websites, and where it all
 * flows.
 *
 * The same page serves both, because the questions are the same — only the
 * filter differs. Built from the Visibility pieces narrowed to the subject, so
 * a number here always matches the same number there.
 */

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Coins, Laptop, PiggyBank, Receipt, UserRound } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import Filter from "@/components/(playground)/filter";
import CollectorFlow from "@/components/(playground)/collector/flow";
import CollectorOverview from "@/components/(playground)/collector/overview";
import CollectorWebsites from "@/components/(playground)/collector/websites";
import CollectorAiSignals from "@/components/(playground)/collector/ai-signals";
import DirectoryCard from "@/components/(playground)/collector/directory-card";
import PersonVendorSpendCard from "@/components/(playground)/collector/person-vendor-spend";
import PersonM365CopilotCard from "@/components/(playground)/collector/person-m365-copilot";
import AiAccountBadges from "@/components/(playground)/ai-accounts/ai-account-badges";
import PersonCollection from "@/components/(playground)/collector/person-collection";
import WeekGrid from "@/components/(playground)/collector/week-grid";
import PersonDataCard from "@/components/(playground)/offboarding/person-data-card";
import { StatTile } from "@/components/(playground)/collector/parts";
import {
	type DetailsKind,
	computerHref,
	detailsHref,
	personHref,
} from "@/lib/visibility/subject-links";
import { Badge } from "@/components/ui/badge";
import { CrossModulePanel, ModuleTeaser, useCrossModuleLock } from "@/components/module-teaser";
import getMessage from "@/constants/messages";
import { getFilterParamsForDashboard } from "@/helpers/client/filter";
import { getPingStatus } from "@/selectors/database-config";
import { getFilterDetails } from "@/selectors/filter";
import { useRootStore } from "@/store";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

const SPEND_REPORT_API = "/api/visibility/spend-report";
const VENDOR_SPEND_API = "/api/visibility/vendor-spend";
const OPTIONS_API = "/api/visibility/options";

type SpendTotals ={ billed: number; apiEquivalent: number; savings: number; responses: number };
type SpendReport = { totals: SpendTotals; currency?: string };
type Options = { pairs: { userName: string; hostName: string }[] };

const HEADER_TONE =
	"border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900/70 dark:bg-sky-950/40 dark:text-sky-300";

function money(value: number, currency = "USD") {
	return value.toLocaleString(undefined, {
		style: "currency",
		currency,
		maximumFractionDigits: value >= 100 ? 0 : 2,
	});
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
	return (
		<section className="flex flex-col gap-3">
			<h2 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{title}</h2>
			{children}
		</section>
	);
}

export default function SubjectDetails({ kind, name }: { kind: DetailsKind; name: string }) {
	const m = getMessage();
	const person = kind === "person";
	const subject = useMemo(
		() => (person ? { userName: name || undefined } : { hostName: name || undefined }),
		[person, name]
	);
	const filter = useRootStore(getFilterDetails);
	const pingStatus = useRootStore(getPingStatus);
	const router = useRouter();
	// Choosing someone or something in a chart here opens their own page.
	const open = (next: { userName?: string; hostName?: string }) => {
		if (next.userName && next.userName !== subject.userName) router.push(personHref(next.userName));
		else if (next.hostName && next.hostName !== subject.hostName) router.push(computerHref(next.hostName));
	};
	const spend = useFetchWrapper<SpendReport[]>();
	const options = useFetchWrapper<Options[]>();
	// SHIELD: product modules — what this person or computer cost is Finance's;
	// without it the cost section is a teaser and nothing is asked for.
	const spendLocked = useCrossModuleLock(SPEND_REPORT_API);
	const optionsLocked = useCrossModuleLock(OPTIONS_API);
	// SHIELD: a person is headed by their directory name, with the user name beneath it.
	const [displayName, setDisplayName] = useState("");
	useEffect(() => setDisplayName(""), [name]);

	useEffect(() => {
		if (!name || !filter.timeLimit.start || !filter.timeLimit.end || pingStatus !== "success") return;
		const base = getFilterParamsForDashboard(filter);
		if (!spendLocked) {
			spend.fireRequest({
				body: JSON.stringify({ ...base, ...subject }),
				requestType: "POST",
				url: SPEND_REPORT_API,
				responseDataKey: "data",
			});
		}
		if (!optionsLocked) {
			options.fireRequest({
				body: JSON.stringify(base),
				requestType: "POST",
				url: OPTIONS_API,
				responseDataKey: "data",
			});
		}
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [filter, pingStatus, name, kind, spendLocked, optionsLocked]);

	const report = Array.isArray(spend.data) ? spend.data[0] : undefined;
	const currency = report?.currency || "USD";
	// A person's computers, or a computer's people — each linking to its page.
	const pairs = Array.isArray(options.data) ? options.data[0]?.pairs ?? [] : [];
	const related = Array.from(
		new Set(
			pairs
				.filter((pair) => (person ? pair.userName === name : pair.hostName === name))
				.map((pair) => (person ? pair.hostName : pair.userName))
				.filter(Boolean)
		)
	);
	const relatedKind: DetailsKind = person ? "computer" : "person";

	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={person ? m.VISIBILITY_PERSON_EYEBROW : m.VISIBILITY_COMPUTER_EYEBROW}
				title={(person && displayName) || name || (person ? m.VISIBILITY_PERSON_EYEBROW : m.VISIBILITY_COMPUTER_EYEBROW)}
				description={person && displayName && displayName !== name ? name : undefined}
				icon={person ? <UserRound className="h-4 w-4" /> : <Laptop className="h-4 w-4" />}
				tone={HEADER_TONE}
				actions={
					<Link
						href="/visibility"
						className="inline-flex items-center gap-1 text-xs text-stone-600 hover:underline dark:text-stone-300"
					>
						<ArrowLeft className="h-3.5 w-3.5" />
						{m.VISIBILITY_PERSON_BACK}
					</Link>
				}
			/>
			<div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 px-4 py-2 dark:border-stone-800">
				<div className="flex flex-wrap items-center gap-2 text-xs text-stone-500 dark:text-stone-400">
					{person ? <Laptop className="h-3.5 w-3.5" /> : <UserRound className="h-3.5 w-3.5" />}
					{person ? m.VISIBILITY_PERSON_COMPUTERS : m.VISIBILITY_COMPUTER_PEOPLE}:
					{related.length ? (
						related.map((other) => (
							<Link key={other} href={detailsHref(relatedKind, other)}>
								<Badge variant="outline" className="font-normal hover:bg-stone-100 dark:hover:bg-stone-800">
									{other}
								</Badge>
							</Link>
						))
					) : (
						<span>—</span>
					)}
				</div>
				{/* SHIELD: AI account identity — personal and other-organisation AI accounts here. */}
				{name && <AiAccountBadges kind={kind} name={name} />}
				<Filter />
			</div>

			{!name ? (
				<p className="p-4 text-sm text-stone-500">
					{person ? m.VISIBILITY_PERSON_MISSING : m.VISIBILITY_COMPUTER_MISSING}
				</p>
			) : (
				<div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4">
					<Section title={person ? m.VISIBILITY_DIRECTORY_PERSON_TITLE : m.VISIBILITY_DIRECTORY_COMPUTER_TITLE}>
						<DirectoryCard kind={kind} name={name} onDisplayName={person ? setDisplayName : undefined} />
						{person && <PersonCollection userName={name} />}
						{/* SHIELD: Microsoft 365 Copilot use by app, from its connector. */}
						{person && <PersonM365CopilotCard userName={name} />}
						{person && (
							// SHIELD: product modules — Finance's; the cost section's teaser below covers it.
							<CrossModulePanel api={VENDOR_SPEND_API} what="vendor_spend" fallback={null}>
								<PersonVendorSpendCard
									userName={name}
									window={{
										start: filter.timeLimit.start ? new Date(filter.timeLimit.start).toISOString() : undefined,
										end: filter.timeLimit.end ? new Date(filter.timeLimit.end).toISOString() : undefined,
									}}
								/>
							</CrossModulePanel>
						)}
					</Section>

					<Section title={m.VISIBILITY_PERSON_COST_TITLE}>
						{spendLocked ? (
							<ModuleTeaser module={spendLocked} what="spend" />
						) : (
						<>
						<div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
							<StatTile href="#subject-activity" heading={m.VISIBILITY_PERSON_COST_BILLED} value={money(report?.totals.billed ?? 0, currency)} icon={Receipt} />
							<StatTile href="#subject-activity" heading={m.VISIBILITY_PERSON_COST_API} value={money(report?.totals.apiEquivalent ?? 0, currency)} icon={Coins} />
							<StatTile href="#subject-activity" heading={m.VISIBILITY_PERSON_COST_SAVINGS} value={money(report?.totals.savings ?? 0, currency)} icon={PiggyBank} />
							<StatTile
								href="#subject-activity"
								heading={m.VISIBILITY_PERSON_COST_RESPONSES}
								value={(report?.totals.responses ?? 0).toLocaleString()}
								icon={UserRound}
							/>
						</div>
						<p className="text-xs text-stone-500 dark:text-stone-400">
							{person ? m.VISIBILITY_PERSON_COST_BILLED_HELP : m.VISIBILITY_COMPUTER_COST_HELP}{" "}
							{/* SHIELD: workspace isolation — spend by person is Finance's page; the figures above are the summary here. */}
							{m.VISIBILITY_PERSON_COST_API_HELP}
						</p>
						</>
						)}
					</Section>

					<Section title={m.VISIBILITY_WEEK_TITLE}>
						<WeekGrid subject={subject} linkPeople={!person} bare />
					</Section>

					{/* SHIELD: drill-down (drill3) — the activity the cost tiles above sum. */}
					<div id="subject-activity" />
					<Section title={m.VISIBILITY_PERSON_SECTION_ACTIVITY}>
						<CollectorOverview subject={subject} showWeek={false} />
					</Section>

					<Section title={m.VISIBILITY_PERSON_SECTION_WEB}>
						<CollectorWebsites subject={subject} onSubject={open} />
					</Section>

					{/* SHIELD: AI in running processes — AI hostnames and on-device AI. */}
					<Section title={m.VISIBILITY_PERSON_SECTION_AI_SIGNALS}>
						<CollectorAiSignals subject={subject} />
					</Section>

					<Section title={m.VISIBILITY_PERSON_SECTION_FLOW}>
						<CollectorFlow subject={subject} onSubject={open} />
					</Section>

					{/* SHIELD: access and erasure requests from this person. */}
					{person && (
						<Section title={m.PERSON_DATA_TITLE}>
							<PersonDataCard userName={name} />
						</Section>
					)}
				</div>
			)}
		</div>
	);
}
