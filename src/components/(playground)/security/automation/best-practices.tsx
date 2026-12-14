"use client";

/**
 * SHIELD: best-practice playbooks — the library on the Playbooks page: one
 * card per template with what it does, why, its steps and what it needs
 * (found in this environment or not). Add opens the template for review;
 * a template already added shows its playbook's state and opens it.
 * Presentation only: the route checks permission and refuses a second add.
 */

import { CheckCircle, Circle, Plus } from "lucide-react";
import { Button } from "@/components/base/buttons/button";
import getMessage from "@/constants/messages";
import { addedFrom, templateNeeds } from "@/lib/security/playbooks/library";
import { TEMPLATE_CATEGORIES, type PlaybookList, type PlaybookTemplate, type PlaybookView } from "@/lib/security/playbooks/shared";
import { Note, Panel, Pill } from "./parts";

type Props = {
	data: PlaybookList;
	onAdd: (template: PlaybookTemplate) => void;
	onOpen: (playbook: PlaybookView) => void;
};

function TemplateCard({ template, data, onAdd, onOpen }: { template: PlaybookTemplate } & Props) {
	const m = getMessage();
	const added = addedFrom(template.key, data.items);
	const needs = templateNeeds(template, data.readiness, data.channels);
	const missing = needs.some((n) => !n.met);
	return (
		<li className="flex flex-col gap-2 rounded-lg bg-bg-secondary p-3 ring-1 ring-border-secondary" data-template={template.key}>
			<div className="flex flex-wrap items-start gap-2">
				<h4 className="min-w-0 flex-1 text-sm font-semibold text-text-primary">{template.input.name}</h4>
				{added ? (
					<span className="flex flex-wrap gap-1">
						<Pill tone="good">{m.PB_LIBRARY_ADDED}</Pill>
						{added.dryRun ? <Pill tone="info">{m.PB_DRY_RUN}</Pill> : null}
						{!added.enabled ? <Pill>{m.PB_OFF}</Pill> : null}
						{added.templateVersion !== null && added.templateVersion < template.version ? <Pill tone="warning">{m.PB_LIBRARY_NEWER}</Pill> : null}
					</span>
				) : null}
			</div>
			<p className="text-xs text-text-secondary">{template.input.description}</p>
			{m.PB_TEMPLATE_WHY[template.key] ? (
				<p className="text-xs text-tertiary">
					<span className="font-medium">{m.PB_LIBRARY_WHY}: </span>
					{m.PB_TEMPLATE_WHY[template.key]}
				</p>
			) : null}
			<p className="text-xs text-tertiary">{m.PB_LIBRARY_STEPS(template.input.steps.map((s) => m.PB_STEP_LABELS[s.type]).join(" → "))}</p>
			{needs.length ? (
				<ul className="flex flex-col gap-1" aria-label={m.PB_LIBRARY_NEEDS}>
					{needs.map((n) => (
						<li key={n.need} className="flex items-center gap-1.5 text-xs" data-need={n.need} data-met={n.met}>
							{n.met ? <CheckCircle className="size-3.5 shrink-0 text-fg-success-primary" aria-hidden /> : <Circle className="size-3.5 shrink-0 text-fg-quaternary" aria-hidden />}
							<span className={n.met ? "text-text-secondary" : "text-tertiary"}>
								{m.PB_LIBRARY_NEED_LABELS[n.need]} ({n.met ? m.PB_LIBRARY_NEED_MET : m.PB_LIBRARY_NEED_MISSING})
							</span>
						</li>
					))}
				</ul>
			) : (
				<p className="text-xs text-tertiary">{m.PB_LIBRARY_NO_NEEDS}</p>
			)}
			<div className="mt-auto flex flex-wrap gap-2 pt-1">
				{added ? (
					data.canManage ? (
						<Button size="xs" color="secondary" onPress={() => onOpen(added)}>
							{m.PB_LIBRARY_OPEN}
						</Button>
					) : null
				) : data.canManage ? (
					<Button size="xs" color={missing ? "secondary" : "primary"} iconLeading={Plus} onPress={() => onAdd(template)} aria-label={`${m.PB_LIBRARY_ADD}: ${template.input.name}`}>
						{m.PB_LIBRARY_ADD}
					</Button>
				) : null}
			</div>
		</li>
	);
}

export default function BestPractices(props: Props) {
	const m = getMessage();
	const { data } = props;
	return (
		<Panel title={m.PB_LIBRARY_TITLE}>
			<div className="flex flex-col gap-4">
				<p className="text-sm text-text-secondary">{m.PB_LIBRARY_INTRO}</p>
				{!data.canManage ? <Note>{m.PB_LIBRARY_READ_ONLY}</Note> : null}
				{!data.templates.length ? <Note>{m.PB_LOAD_FAILED}</Note> : null}
				{TEMPLATE_CATEGORIES.map((category) => {
					const templates = data.templates.filter((t) => t.category === category);
					if (!templates.length) return null;
					return (
						<section key={category} className="flex flex-col gap-2" aria-label={m.PB_LIBRARY_CATEGORY_LABELS[category]}>
							<h3 className="text-xs font-semibold tracking-wide text-tertiary uppercase">{m.PB_LIBRARY_CATEGORY_LABELS[category]}</h3>
							<ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
								{templates.map((t) => (
									<TemplateCard key={t.key} template={t} {...props} />
								))}
							</ul>
						</section>
					);
				})}
			</div>
		</Panel>
	);
}
