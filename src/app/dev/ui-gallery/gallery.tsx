"use client";

/**
 * SHIELD: dev-only gallery of every shared ui primitive in all variants, on
 * the Untitled UI design. `?open=dialog|sheet|alert|menu|select|popover|tooltip`
 * opens one overlay on load so it can be screenshotted.
 */

import type { ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { LayoutGrid, Plus, ShieldAlert, Trash2 } from "lucide-react";
import { GALLERY as L } from "./labels";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
	AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Skeleton } from "@/components/ui/skeleton";
import { Slider } from "@/components/ui/slider";
import { Separator } from "@/components/ui/separator";
import {
	Breadcrumb,
	BreadcrumbItem,
	BreadcrumbLink,
	BreadcrumbList,
	BreadcrumbPage,
	BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import {
	Pagination,
	PaginationContent,
	PaginationEllipsis,
	PaginationItem,
	PaginationLink,
	PaginationNext,
	PaginationPrevious,
} from "@/components/ui/pagination";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import IntermediateState from "@/components/(playground)/intermediate-state";

const VARIANTS = ["default", "outline", "secondary", "ghost", "destructive", "link"] as const;
const SIZES = ["xs", "sm", "default", "lg"] as const;
const BADGES = ["default", "secondary", "destructive", "outline"] as const;

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
	return (
		<section aria-labelledby={id} className="space-y-4 border-b border-border-secondary py-8 last:border-b-0">
			<h2 id={id} className="text-lg font-semibold text-text-primary">
				{title}
			</h2>
			{children}
		</section>
	);
}

function Row({ label, children }: { label: string; children: ReactNode }) {
	return (
		<div className="flex flex-wrap items-center gap-3">
			<span className="w-24 shrink-0 text-xs font-medium text-text-quaternary">{label}</span>
			{children}
		</div>
	);
}

export default function UiGallery() {
	const open = useSearchParams()?.get("open") ?? "";
	const rows = [
		{ app: "checkout-api", model: "claude-sonnet", ok: true, cost: "$12.40" },
		{ app: "support-bot", model: "gpt-4o", ok: false, cost: "$3.10" },
		{ app: "docs-search", model: "claude-haiku", ok: true, cost: "$0.82" },
	];

	return (
		<TooltipProvider>
			<main className="min-h-screen bg-bg-primary text-text-primary">
				<FeaturePageHeader title={L.TITLE} description={L.DESCRIPTION} icon={<LayoutGrid className="size-4" />} />
				<div className="mx-auto max-w-6xl px-6">
					<Section id="buttons" title={L.SECTION_BUTTONS}>
						{VARIANTS.map((variant) => (
							<Row key={variant} label={variant}>
								{SIZES.map((size) => (
									<Button key={size} variant={variant} size={size}>
										{L.SAMPLE_BUTTON}
									</Button>
								))}
								<Button variant={variant} size="icon" aria-label={L.SAMPLE_BUTTON}>
									<Plus className="size-4" />
								</Button>
								<Button variant={variant} disabled>
									{L.DISABLED}
								</Button>
							</Row>
						))}
						<Row label="asChild">
							<Button asChild variant="outline">
								<a href="#buttons">{L.SAMPLE_LINK}</a>
							</Button>
						</Row>
					</Section>

					<Section id="badges" title={L.SECTION_BADGES}>
						<Row label={L.VARIANT}>
							{BADGES.map((variant) => (
								<Badge key={variant} variant={variant}>
									{variant}
								</Badge>
							))}
						</Row>
					</Section>

					<Section id="fields" title={L.SECTION_FIELDS}>
						<div className="grid gap-6 md:grid-cols-2">
							<div className="space-y-2">
								<Label htmlFor="g-email">{L.EMAIL_LABEL}</Label>
								<Input id="g-email" type="email" placeholder={L.EMAIL_PLACEHOLDER} />
							</div>
							<div className="space-y-2">
								<Label htmlFor="g-disabled">{L.DISABLED}</Label>
								<Input id="g-disabled" disabled placeholder={L.EMAIL_PLACEHOLDER} />
							</div>
							<div className="space-y-2">
								<Label htmlFor="g-invalid">{L.INVALID_LABEL}</Label>
								<Input id="g-invalid" aria-invalid="true" defaultValue="not-an-email" />
							</div>
							<div className="space-y-2">
								<Label htmlFor="g-select">{L.SELECT_LABEL}</Label>
								<Select defaultOpen={open === "select"}>
									<SelectTrigger id="g-select">
										<SelectValue placeholder={L.SELECT_PLACEHOLDER} />
									</SelectTrigger>
									<SelectContent>
										<SelectItem value="production">{L.OPTION_PRODUCTION}</SelectItem>
										<SelectItem value="staging">{L.OPTION_STAGING}</SelectItem>
										<SelectItem value="development">{L.OPTION_DEVELOPMENT}</SelectItem>
									</SelectContent>
								</Select>
							</div>
							<div className="space-y-2 md:col-span-2">
								<Label htmlFor="g-notes">{L.NOTES_LABEL}</Label>
								<Textarea id="g-notes" placeholder={L.NOTES_PLACEHOLDER} />
							</div>
						</div>
					</Section>

					<Section id="choices" title={L.SECTION_CHOICES}>
						<Row label="checkbox">
							<div className="flex items-center gap-2">
								<Checkbox id="g-c1" />
								<Label htmlFor="g-c1">{L.CHECKBOX_LABEL}</Label>
							</div>
							<Checkbox defaultChecked aria-label={L.CHECKBOX_LABEL} />
							<Checkbox checked="indeterminate" aria-label={L.CHECKBOX_LABEL} />
							<Checkbox disabled aria-label={L.DISABLED} />
						</Row>
						<Row label="radio">
							<RadioGroup defaultValue="weekly" className="flex gap-4">
								<div className="flex items-center gap-2">
									<RadioGroupItem value="daily" id="g-r1" />
									<Label htmlFor="g-r1">{L.RADIO_DAILY}</Label>
								</div>
								<div className="flex items-center gap-2">
									<RadioGroupItem value="weekly" id="g-r2" />
									<Label htmlFor="g-r2">{L.RADIO_WEEKLY}</Label>
								</div>
							</RadioGroup>
						</Row>
						<Row label="switch">
							<div className="flex items-center gap-2">
								<Switch id="g-s1" defaultChecked />
								<Label htmlFor="g-s1">{L.SWITCH_LABEL}</Label>
							</div>
							<Switch aria-label={L.SWITCH_LABEL} />
							<Switch disabled aria-label={L.DISABLED} />
						</Row>
					</Section>

					<Section id="tabs" title={L.SECTION_TABS}>
						<Tabs defaultValue="overview">
							<TabsList>
								<TabsTrigger value="overview">{L.TAB_OVERVIEW}</TabsTrigger>
								<TabsTrigger value="activity">{L.TAB_ACTIVITY}</TabsTrigger>
								<TabsTrigger value="settings" disabled>
									{L.TAB_SETTINGS}
								</TabsTrigger>
							</TabsList>
							<TabsContent value="overview" className="text-sm text-text-tertiary">
								{L.TAB_BODY}
							</TabsContent>
						</Tabs>
					</Section>

					<Section id="table" title={L.SECTION_TABLE}>
						<div className="overflow-hidden rounded-xl border border-border-secondary shadow-xs">
							<Table>
								<TableCaption className="mb-3">{L.TABLE_CAPTION}</TableCaption>
								<TableHeader>
									<TableRow>
										<TableHead>{L.COL_APP}</TableHead>
										<TableHead>{L.COL_MODEL}</TableHead>
										<TableHead>{L.COL_STATUS}</TableHead>
										<TableHead className="text-right">{L.COL_COST}</TableHead>
									</TableRow>
								</TableHeader>
								<TableBody>
									{rows.map((row) => (
										<TableRow key={row.app}>
											<TableCell className="font-medium text-text-primary">{row.app}</TableCell>
											<TableCell className="text-text-tertiary">{row.model}</TableCell>
											<TableCell>
												<Badge variant={row.ok ? "secondary" : "destructive"}>{row.ok ? L.STATUS_OK : L.STATUS_BLOCKED}</Badge>
											</TableCell>
											<TableCell className="text-right text-text-tertiary">{row.cost}</TableCell>
										</TableRow>
									))}
								</TableBody>
							</Table>
						</div>
					</Section>

					<Section id="cards" title={L.SECTION_CARDS}>
						<div className="grid gap-6 md:grid-cols-2">
							<Card>
								<CardHeader>
									<CardTitle>{L.CARD_TITLE}</CardTitle>
									<CardDescription>{L.CARD_DESCRIPTION}</CardDescription>
								</CardHeader>
								<CardContent className="text-sm text-text-secondary">{L.CARD_BODY}</CardContent>
								<CardFooter className="gap-2">
									<Button size="sm" variant="outline">
										{L.CANCEL}
									</Button>
									<Button size="sm">{L.SAVE}</Button>
								</CardFooter>
							</Card>
							<div className="space-y-4">
								<Alert>
									<ShieldAlert className="size-4" />
									<AlertTitle>{L.ALERT_TITLE}</AlertTitle>
									<AlertDescription>{L.ALERT_BODY}</AlertDescription>
								</Alert>
								<Alert variant="destructive">
									<Trash2 className="size-4" />
									<AlertTitle>{L.ALERT_ERROR_TITLE}</AlertTitle>
									<AlertDescription>{L.ALERT_ERROR_BODY}</AlertDescription>
								</Alert>
							</div>
						</div>
					</Section>

					<Section id="overlays" title={L.SECTION_OVERLAYS}>
						<div className="flex flex-wrap gap-3">
							<Dialog defaultOpen={open === "dialog"}>
								<DialogTrigger asChild>
									<Button variant="outline">{L.OPEN_DIALOG}</Button>
								</DialogTrigger>
								<DialogContent>
									<DialogHeader>
										<DialogTitle>{L.DIALOG_TITLE}</DialogTitle>
										<DialogDescription>{L.DIALOG_DESCRIPTION}</DialogDescription>
									</DialogHeader>
									<div className="space-y-2">
										<Label htmlFor="g-invite">{L.EMAIL_LABEL}</Label>
										<Input id="g-invite" placeholder={L.EMAIL_PLACEHOLDER} />
									</div>
									<DialogFooter className="gap-2">
										<Button variant="outline">{L.CANCEL}</Button>
										<Button>{L.SAVE}</Button>
									</DialogFooter>
								</DialogContent>
							</Dialog>
							<Sheet defaultOpen={open === "sheet"}>
								<SheetTrigger asChild>
									<Button variant="outline">{L.OPEN_SHEET}</Button>
								</SheetTrigger>
								<SheetContent>
									<SheetHeader>
										<SheetTitle>{L.SHEET_TITLE}</SheetTitle>
										<SheetDescription>{L.SHEET_DESCRIPTION}</SheetDescription>
									</SheetHeader>
								</SheetContent>
							</Sheet>
							<AlertDialog defaultOpen={open === "alert"}>
								<AlertDialogTrigger asChild>
									<Button variant="destructive">{L.OPEN_ALERT_DIALOG}</Button>
								</AlertDialogTrigger>
								<AlertDialogContent>
									<AlertDialogHeader>
										<AlertDialogTitle>{L.ALERT_DIALOG_TITLE}</AlertDialogTitle>
										<AlertDialogDescription>{L.ALERT_DIALOG_DESCRIPTION}</AlertDialogDescription>
									</AlertDialogHeader>
									<AlertDialogFooter>
										<AlertDialogCancel>{L.CANCEL}</AlertDialogCancel>
										<AlertDialogAction variant="destructive">{L.CONFIRM}</AlertDialogAction>
									</AlertDialogFooter>
								</AlertDialogContent>
							</AlertDialog>
							<DropdownMenu defaultOpen={open === "menu"}>
								<DropdownMenuTrigger asChild>
									<Button variant="outline">{L.OPEN_MENU}</Button>
								</DropdownMenuTrigger>
								<DropdownMenuContent align="start">
									<DropdownMenuLabel>{L.MENU_LABEL}</DropdownMenuLabel>
									<DropdownMenuSeparator />
									<DropdownMenuItem>{L.MENU_PROFILE}</DropdownMenuItem>
									<DropdownMenuItem>{L.MENU_BILLING}</DropdownMenuItem>
									<DropdownMenuSeparator />
									<DropdownMenuItem>{L.MENU_SIGN_OUT}</DropdownMenuItem>
								</DropdownMenuContent>
							</DropdownMenu>
							<Popover defaultOpen={open === "popover"}>
								<PopoverTrigger asChild>
									<Button variant="outline">{L.OPEN_POPOVER}</Button>
								</PopoverTrigger>
								<PopoverContent className="text-sm text-text-secondary">{L.POPOVER_BODY}</PopoverContent>
							</Popover>
							<Tooltip defaultOpen={open === "tooltip"}>
								<TooltipTrigger asChild>
									<Button variant="ghost">{L.HOVER_TOOLTIP}</Button>
								</TooltipTrigger>
								<TooltipContent>{L.TOOLTIP_TEXT}</TooltipContent>
							</Tooltip>
						</div>
						<Command className="max-w-md border border-border-secondary shadow-xs">
							<CommandInput placeholder={L.COMMAND_PLACEHOLDER} />
							<CommandList>
								<CommandEmpty>{L.COMMAND_EMPTY}</CommandEmpty>
								<CommandGroup heading={L.COMMAND_GROUP}>
									<CommandItem>{L.BREADCRUMB_PAGE}</CommandItem>
									<CommandItem>{L.TAB_ACTIVITY}</CommandItem>
									<CommandItem>{L.TAB_SETTINGS}</CommandItem>
								</CommandGroup>
							</CommandList>
						</Command>
					</Section>

					<Section id="misc" title={L.SECTION_MISC}>
						<Row label="avatar">
							<Avatar>
								<AvatarFallback>RR</AvatarFallback>
							</Avatar>
							<Avatar className="size-8">
								<AvatarFallback className="text-xs">SH</AvatarFallback>
							</Avatar>
						</Row>
						<Row label="skeleton">
							<Skeleton className="h-4 w-40" />
							<Skeleton className="size-10 rounded-full" />
						</Row>
						<Row label="slider">
							<Slider defaultValue={[40]} max={100} className="w-64" aria-label={L.SECTION_MISC} />
						</Row>
						<Row label="separator">
							<Separator className="w-64" />
						</Row>
					</Section>

					<Section id="nav" title={L.SECTION_NAV}>
						<Breadcrumb>
							<BreadcrumbList>
								<BreadcrumbItem>
									<BreadcrumbLink href="#nav">{L.BREADCRUMB_HOME}</BreadcrumbLink>
								</BreadcrumbItem>
								<BreadcrumbSeparator />
								<BreadcrumbItem>
									<BreadcrumbLink href="#nav">{L.BREADCRUMB_AREA}</BreadcrumbLink>
								</BreadcrumbItem>
								<BreadcrumbSeparator />
								<BreadcrumbItem>
									<BreadcrumbPage>{L.BREADCRUMB_PAGE}</BreadcrumbPage>
								</BreadcrumbItem>
							</BreadcrumbList>
						</Breadcrumb>
						<Pagination className="justify-start">
							<PaginationContent>
								<PaginationItem>
									<PaginationPrevious href="#nav" />
								</PaginationItem>
								<PaginationItem>
									<PaginationLink href="#nav">1</PaginationLink>
								</PaginationItem>
								<PaginationItem>
									<PaginationLink href="#nav" isActive>
										2
									</PaginationLink>
								</PaginationItem>
								<PaginationItem>
									<PaginationEllipsis />
								</PaginationItem>
								<PaginationItem>
									<PaginationNext href="#nav" />
								</PaginationItem>
							</PaginationContent>
						</Pagination>
						<Accordion type="single" collapsible defaultValue="q1" className="max-w-xl">
							<AccordionItem value="q1">
								<AccordionTrigger>{L.ACCORDION_Q1}</AccordionTrigger>
								<AccordionContent>{L.ACCORDION_A1}</AccordionContent>
							</AccordionItem>
							<AccordionItem value="q2">
								<AccordionTrigger>{L.ACCORDION_Q2}</AccordionTrigger>
								<AccordionContent>{L.ACCORDION_A2}</AccordionContent>
							</AccordionItem>
						</Accordion>
					</Section>

					<Section id="shell" title={L.SECTION_SHELL}>
						<div className="overflow-hidden rounded-xl border border-border-secondary">
							<FeaturePageHeader
								title={L.SHELL_TITLE}
								description={L.SHELL_DESCRIPTION}
								icon={<ShieldAlert className="size-4" />}
								actions={
									<>
										<Button size="sm" variant="outline">
											{L.CANCEL}
										</Button>
										<Button size="sm">{L.SAVE}</Button>
									</>
								}
							/>
						</div>
						<Row label={L.SHELL_LOADING}>
							<div className="w-64 rounded-xl border border-border-secondary">
								<IntermediateState type="loading" />
							</div>
						</Row>
						<Row label={L.SHELL_EMPTY}>
							<div className="w-64 rounded-xl border border-border-secondary">
								<IntermediateState type="nodata" />
							</div>
						</Row>
					</Section>
				</div>
			</main>
		</TooltipProvider>
	);
}
