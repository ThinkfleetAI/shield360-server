import { getActiveApp } from '@/utils/active-app';

describe('getActiveApp', () => {
	it('names prompt hub routes as the sidebar does', () => {
		expect(getActiveApp('/prompt-hub')).toEqual({
			title: 'Prompt Hub',
			href: '/prompt-hub',
		});
		expect(getActiveApp('/prompt-hub/my-prompt')).toEqual({
			title: 'Prompt Hub',
			href: '/prompt-hub',
		});
	});

	it('returns sidebar apps for other routes', () => {
		expect(getActiveApp('/agents')).toEqual({
			title: 'Agents',
			href: '/agents',
		});
		expect(getActiveApp('/context')).toEqual({
			title: 'Contexts',
			href: '/context',
		});
	});

	// SHIELD: landing — Home is gone: /home names no page (it redirects), and the Security command center names itself.
	it('names no Home page, with or without navigation v2', () => {
		expect(getActiveApp('/home')).toBeNull();
		expect(getActiveApp('/home', { navV2: true })).toBeNull();
		expect(getActiveApp('/security/ai-defense', { navV2: true })?.href).toBe('/security/ai-defense');
	});

	it('maps coding-agents routes to Agents', () => {
		expect(getActiveApp('/coding-agents/users/test@example.com')).toEqual({
			title: 'Agents',
			href: '/agents',
		});
	});

	it('maps dashboard uuid routes to Dashboards', () => {
		expect(
			getActiveApp('/d/12345678-1234-1234-1234-123456789012')
		).toEqual({
			title: 'Dashboards',
			href: '/dashboards',
		});
	});

	it('returns null for onboarding', () => {
		expect(getActiveApp('/onboarding')).toBeNull();
	});

	it('returns the chat title for chat routes', () => {
		expect(getActiveApp('/chat')).toEqual({
			title: 'Rex',
			href: '/chat',
		});
	});

	it('returns null when the pathname matches no sidebar app', () => {
		expect(getActiveApp('/this-route-does-not-exist')).toBeNull();
	});

	it('falls back to a default Agents entry when the sidebar has no /agents link', () => {
		jest.isolateModules(() => {
			jest.doMock('@/constants/sidebar', () => ({ SIDEBAR_ITEMS: [] }));
			const { getActiveApp: getActiveAppWithoutAgentsLink } =
				require('@/utils/active-app');
			expect(
				getActiveAppWithoutAgentsLink('/coding-agents/users/test@example.com')
			).toEqual({ title: 'Agents', href: '/agents' });
		});
	});
});
