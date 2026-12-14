"use client";

import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import { ASSESS_AREAS, ASSESS_QUESTIONS, scoreAssessment, type Answer, type Answers } from "@/lib/platform/assessment/score";

// SHIELD: the AI risk self-assessment. Everything happens here: no request
// carries an answer, and nothing is stored.

const LEVEL_TONE: Record<string, string> = {
	exposed: "text-red-700 dark:text-red-300",
	developing: "text-amber-700 dark:text-amber-300",
	managed: "text-sky-700 dark:text-sky-300",
	leading: "text-emerald-700 dark:text-emerald-300",
};

export default function Assessment() {
	const m = getMessage();
	const [answers, setAnswers] = useState<Answers>({});
	const [done, setDone] = useState(false);
	const result = useMemo(() => scoreAssessment(answers), [answers]);
	const total = ASSESS_QUESTIONS.length;

	return (
		<main className="mx-auto flex min-h-screen w-full max-w-3xl flex-col gap-6 bg-white px-4 py-10 text-stone-900 dark:bg-stone-950 dark:text-stone-100">
			<header className="flex flex-col gap-2">
				<h1 className="text-2xl font-semibold">{m.ASSESS_HEADING}</h1>
				<p className="text-sm text-stone-600 dark:text-stone-300">{m.ASSESS_INTRO}</p>
			</header>

			{!done && (
				<>
					{ASSESS_AREAS.map((area) => (
						<section key={area} className="flex flex-col gap-3">
							<h2 className="text-sm font-semibold uppercase tracking-wide text-stone-500">{m.ASSESS_AREA_LABELS[area]}</h2>
							{ASSESS_QUESTIONS.filter((q) => q.area === area).map((q) => (
								<fieldset key={q.id} className="rounded-md border border-stone-200 p-3 dark:border-stone-800">
									<legend className="px-1 text-sm">{m.ASSESS_QUESTION_TEXT[q.id].q}</legend>
									<div className="mt-2 flex flex-wrap gap-2">
										{m.ASSESS_ANSWERS.map((label, value) => (
											<label key={label} className={`cursor-pointer rounded-md border px-3 py-1 text-sm ${answers[q.id] === value ? "border-stone-900 bg-stone-900 text-white dark:border-stone-100 dark:bg-stone-100 dark:text-stone-900" : "border-stone-300 dark:border-stone-700"}`}>
												<input type="radio" className="sr-only" name={q.id} value={value} checked={answers[q.id] === value} onChange={() => setAnswers({ ...answers, [q.id]: value as Answer })} />
												{label}
											</label>
										))}
									</div>
								</fieldset>
							))}
						</section>
					))}
					<div className="flex items-center justify-between gap-3">
						<span className="text-xs text-stone-500">{m.ASSESS_ANSWERED(result.answered, total)}</span>
						<Button onClick={() => setDone(true)} disabled={result.answered === 0}>
							{m.ASSESS_SEE_RESULT}
						</Button>
					</div>
				</>
			)}

			{done && (
				<section className="flex flex-col gap-5" aria-live="polite">
					<div className="flex flex-wrap items-end gap-4">
						<div>
							<p className="text-xs uppercase tracking-wide text-stone-500">{m.ASSESS_SCORE}</p>
							<p className="text-5xl font-semibold tabular-nums">{result.score}</p>
						</div>
						<p className={`text-lg font-medium ${LEVEL_TONE[result.level]}`}>{m.ASSESS_LEVEL_LABELS[result.level]}</p>
					</div>
					<p className="text-sm text-stone-700 dark:text-stone-200">{m.ASSESS_LEVEL_TEXT[result.level]}</p>
					<dl className="grid grid-cols-2 gap-2 sm:grid-cols-5">
						{ASSESS_AREAS.map((area) => (
							<div key={area} className="rounded-md border border-stone-200 p-2 dark:border-stone-800">
								<dt className="text-xs text-stone-500">{m.ASSESS_AREA_LABELS[area]}</dt>
								<dd className="text-lg font-semibold tabular-nums">{result.areas[area] ?? "—"}</dd>
							</div>
						))}
					</dl>
					<div className="flex flex-col gap-2">
						<h2 className="text-sm font-semibold">{m.ASSESS_NEXT_STEPS}</h2>
						{result.nextSteps.length === 0 ? (
							<p className="text-sm text-stone-600 dark:text-stone-300">{m.ASSESS_NO_STEPS}</p>
						) : (
							<ol className="flex list-decimal flex-col gap-2 pl-5 text-sm">
								{result.nextSteps.map((q) => (
									<li key={q.id}>
										{m.ASSESS_QUESTION_TEXT[q.id].fix}{" "}
										<a href={q.docs} target="_blank" rel="noopener noreferrer" className="text-stone-500 underline underline-offset-2">
											{m.ASSESS_READ_MORE}
										</a>
									</li>
								))}
							</ol>
						)}
					</div>
					<div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-stone-200 p-4 dark:border-stone-800">
						<p className="text-sm">{m.ASSESS_CTA}</p>
						<div className="flex gap-2">
							<Button variant="outline" onClick={() => { setAnswers({}); setDone(false); }}>
								{m.ASSESS_START_OVER}
							</Button>
							<Button asChild>
								<a href="/register">{m.ASSESS_CTA_BUTTON}</a>
							</Button>
						</div>
					</div>
					<p className="text-xs text-stone-500">{m.ASSESS_DISCLAIMER}</p>
				</section>
			)}
		</main>
	);
}
