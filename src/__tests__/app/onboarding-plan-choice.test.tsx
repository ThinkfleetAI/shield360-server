/**
 * @jest-environment jsdom
 */

const fetchOrganisationList = jest.fn().mockResolvedValue(undefined);
const fetchPendingInvitations = jest.fn().mockResolvedValue(undefined);
const fetchProjectList = jest.fn().mockResolvedValue([]);
const fetchDatabaseConfigList = jest.fn(
	async (successCb?: (data: unknown[]) => void) => {
		successCb?.([]);
	}
);

let mockSessionData: unknown = null;
jest.mock("next-auth/react", () => ({
	useSession: () => ({ data: mockSessionData, update: jest.fn() }),
}));
const mockPostData = jest.fn();
jest.mock("@/utils/api", () => ({ postData: (...a: unknown[]) => mockPostData(...a) }));

jest.mock("posthog-js/react", () => ({
	usePostHog: () => ({ capture: jest.fn(), group: jest.fn() }),
}));

jest.mock("next/link", () => ({
	__esModule: true,
	default: ({ href, children }: { href: string; children: React.ReactNode }) => (
		<a href={href}>{children}</a>
	),
}));

jest.mock("@/helpers/client/organisation", () => ({
	fetchOrganisationList: (...args: unknown[]) => fetchOrganisationList(...args),
	fetchPendingInvitations: (...args: unknown[]) => fetchPendingInvitations(...args),
	acceptInvitation: jest.fn(),
	declineInvitation: jest.fn(),
}));

jest.mock("@/helpers/client/project", () => ({
	fetchProjectList: (...args: unknown[]) => fetchProjectList(...args),
}));

jest.mock("@/helpers/client/database-config", () => ({
	fetchDatabaseConfigList: (...args: any[]) => fetchDatabaseConfigList(...args),
	deleteDatabaseConfig: jest.fn(),
	projectHasDatabaseConfig: (list: unknown[] | undefined | null) =>
		Array.isArray(list) && list.length > 0,
}));

jest.mock("@/store", () => ({
	useRootStore: jest.fn(),
}));

import { fireEvent, render, screen } from "@testing-library/react";
import OnboardingPage from "@/app/(playground)/onboarding/page";
import { useRootStore } from "@/store";
import * as messages from "@/constants/messages/en";

const org = { id: "org-1", name: "My cool org", isCurrent: true, memberCount: 1 };
const project = {
	id: "proj-1",
	organisationId: "org-1",
	name: "Default Project",
	slug: "default",
	isDefault: true,
	isCurrent: true,
	createdAt: "2026-01-01T00:00:00.000Z",
};

function mockStore({
	databaseConfigs = [] as unknown[],
}: { databaseConfigs?: unknown[] } = {}) {
	const state = {
		organisation: {
			pendingInvitations: [],
			list: [],
			current: undefined,
			isLoading: false,
		},
		project: {
			list: [project],
			current: project,
			currentEnvironment: "production",
			isLoading: false,
		},
		databaseConfig: {
			list: databaseConfigs,
			isLoading: false,
		},
	};
	(useRootStore as unknown as jest.Mock).mockImplementation((selector) =>
		selector(state)
	);
}

describe("OnboardingPage first choice", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		mockStore();
		global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({}) }) as unknown as typeof fetch;
	});

	it("keeps the original form outside the hosted SaaS", async () => {
		mockSessionData = { user: { id: "u" } };
		render(<OnboardingPage />);
		expect(await screen.findByText(messages.ONBOARDING_SKIP)).toBeInTheDocument();
		expect(screen.queryByText(messages.ONBOARDING_JUST_ME_TITLE)).not.toBeInTheDocument();
	});

	it("offers Just me (free) or My team in the hosted SaaS", async () => {
		mockSessionData = { user: { id: "u" }, base316Token: "b316" };
		render(<OnboardingPage />);
		expect(await screen.findByText(messages.ONBOARDING_JUST_ME_TITLE)).toBeInTheDocument();
		expect(screen.getByText(messages.ONBOARDING_TEAM_TITLE)).toBeInTheDocument();
		expect(screen.queryByText(messages.ONBOARDING_SKIP)).not.toBeInTheDocument();
	});

	it("creates a Personal organization for Just me", async () => {
		mockSessionData = { base316Token: "b316" };
		mockPostData.mockRejectedValueOnce(new Error(messages.PERSONAL_ORGANISATION_LIMIT));
		render(<OnboardingPage />);
		fireEvent.click(await screen.findByRole("button", { name: messages.ONBOARDING_JUST_ME_ACTION }));
		expect(await screen.findByRole("alert")).toHaveTextContent(messages.PERSONAL_ORGANISATION_LIMIT);
		expect(mockPostData).toHaveBeenCalledWith({
			url: "/api/organisation",
			data: { name: messages.PERSONAL_ORGANISATION, plan: "personal" },
		});
	});

	it("creates a team organization, asking for its name first", async () => {
		mockSessionData = { base316Token: "b316" };
		mockPostData.mockRejectedValueOnce(new Error("busy"));
		render(<OnboardingPage />);
		const create = await screen.findByRole("button", { name: messages.ONBOARDING_TEAM_ACTION });
		expect(create).toBeDisabled();
		fireEvent.change(screen.getByLabelText(messages.ORGANISATION_NAME), { target: { value: "Acme" } });
		fireEvent.click(create);
		await screen.findByRole("alert");
		expect(mockPostData).toHaveBeenCalledWith({ url: "/api/organisation", data: { name: "Acme", plan: "team" } });
	});
});
