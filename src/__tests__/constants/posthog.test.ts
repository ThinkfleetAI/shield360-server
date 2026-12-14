describe('posthog constants', () => {
  const originalEnv = process.env;
  const FAKE_KEY = ['test', 'project', 'key'].join('-');

  afterEach(() => {
    process.env = originalEnv;
    jest.resetModules();
  });

  const load = (env: Record<string, string | undefined>) => {
    process.env = { ...originalEnv, ...env };
    jest.resetModules();
    return require('@/constants/posthog') as typeof import('@/constants/posthog');
  };

  it('ships no PostHog key by default', () => {
    const { POSTHOG_API_KEY } = load({ NEXT_PUBLIC_POSTHOG_API_KEY: undefined });
    expect(POSTHOG_API_KEY).toBe('');
  });

  it('keeps telemetry off when no key is configured', () => {
    const { isTelemetryEnabled } = load({
      NEXT_PUBLIC_POSTHOG_API_KEY: undefined,
      TELEMETRY_ENABLED: 'true',
    });
    expect(isTelemetryEnabled()).toBe(false);
  });

  it('keeps telemetry off by default, even when a key is configured', () => {
    const { isTelemetryEnabled } = load({
      NEXT_PUBLIC_POSTHOG_API_KEY: FAKE_KEY,
      TELEMETRY_ENABLED: undefined,
    });
    expect(isTelemetryEnabled()).toBe(false);
  });

  it('enables telemetry only when explicitly turned on and a key is configured', () => {
    const { isTelemetryEnabled, POSTHOG_API_HOST } = load({
      NEXT_PUBLIC_POSTHOG_API_KEY: FAKE_KEY,
      TELEMETRY_ENABLED: 'true',
    });
    expect(isTelemetryEnabled()).toBe(true);
    expect(POSTHOG_API_HOST).toContain('posthog.com');
    const loose = load({ NEXT_PUBLIC_POSTHOG_API_KEY: FAKE_KEY, TELEMETRY_ENABLED: 'yes' });
    expect(loose.isTelemetryEnabled()).toBe(false);
  });

  it('respects TELEMETRY_ENABLED=false even with a key', () => {
    const { isTelemetryEnabled } = load({
      NEXT_PUBLIC_POSTHOG_API_KEY: FAKE_KEY,
      TELEMETRY_ENABLED: 'false',
    });
    expect(isTelemetryEnabled()).toBe(false);
  });
});
