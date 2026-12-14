import {
  DEFAULT_LOGGED_IN_ROUTE,
  ALLOWED_SHIELD360_ROUTES_WITHOUT_TOKEN,
  ALLOWED_SHIELD360_ROUTES_WITH_TOKEN,
  ALLOWED_SHIELD360_ROUTE_PREFIXES_WITH_TOKEN,
  CRON_JOB_ROUTES,
  ONBOARDING_WHITELIST_ROUTES,
  ONBOARDING_WHITELIST_API_ROUTES,
  RESTRICTED_DEMO_ACCOUNT_ROUTES,
} from '@/constants/route';

describe('DEFAULT_LOGGED_IN_ROUTE', () => {
  it('is the /home route', () => {
    expect(DEFAULT_LOGGED_IN_ROUTE).toBe('/home');
  });
});

describe('ALLOWED_SHIELD360_ROUTES_WITHOUT_TOKEN', () => {
  it('is an array', () => {
    expect(Array.isArray(ALLOWED_SHIELD360_ROUTES_WITHOUT_TOKEN)).toBe(true);
  });

  it('includes the prompt get-compiled route', () => {
    expect(ALLOWED_SHIELD360_ROUTES_WITHOUT_TOKEN).toContain('/api/prompt/get-compiled');
  });

  it('includes the vault get-secrets route', () => {
    expect(ALLOWED_SHIELD360_ROUTES_WITHOUT_TOKEN).toContain('/api/vault/get-secrets');
  });
});

describe('ALLOWED_SHIELD360_ROUTES_WITH_TOKEN', () => {
  it('includes the db-config route for Bearer auth', () => {
    expect(ALLOWED_SHIELD360_ROUTES_WITH_TOKEN).toContain('/api/db-config');
  });

  // SHIELD: a key can never manage keys (list, create, revoke).
  it.each(['/api/api-key', '/api/api-key/key-1'])('never lets a Bearer key reach %s', (path) => {
    expect(ALLOWED_SHIELD360_ROUTES_WITH_TOKEN).not.toContain(path);
    expect(ALLOWED_SHIELD360_ROUTE_PREFIXES_WITH_TOKEN.some((prefix) => path.startsWith(prefix))).toBe(false);
  });

  it('allows Bearer poll but not unauthenticated poll or a controller prefix', () => {
    expect(ALLOWED_SHIELD360_ROUTES_WITH_TOKEN).toContain('/api/controller/poll');
    expect(ALLOWED_SHIELD360_ROUTES_WITHOUT_TOKEN).not.toContain('/api/controller/poll');
    expect(ALLOWED_SHIELD360_ROUTE_PREFIXES_WITH_TOKEN).not.toContain('/api/controller/');
  });

  it('allows pricing export with Bearer auth instead of anonymous access', () => {
    expect(ALLOWED_SHIELD360_ROUTE_PREFIXES_WITH_TOKEN).toContain('/api/pricing/export/');
  });

  // SHIELD: `shield360 scan` uploads with an API key; before this entry the
  // middleware answered every CI upload 403 before the handler ran.
  it('lets a Bearer key upload a code scan, and nothing else under code security', () => {
    expect(ALLOWED_SHIELD360_ROUTES_WITH_TOKEN).toContain('/api/code-security/scans');
    for (const path of ['/api/code-security/findings', '/api/code-security/components', '/api/code-security/history', '/api/code-security/repositories']) {
      expect(ALLOWED_SHIELD360_ROUTES_WITH_TOKEN).not.toContain(path);
      expect(ALLOWED_SHIELD360_ROUTE_PREFIXES_WITH_TOKEN.some((prefix) => path.startsWith(prefix))).toBe(false);
    }
  });
});

describe('CRON_JOB_ROUTES', () => {
  it('is an array', () => {
    expect(Array.isArray(CRON_JOB_ROUTES)).toBe(true);
  });

  it('includes the evaluation auto route', () => {
    expect(CRON_JOB_ROUTES).toContain('/api/evaluation/auto');
  });

  it('includes the ClickHouse migration route', () => {
    expect(CRON_JOB_ROUTES).toContain('/api/clickhouse/migrate');
  });

  // SHIELD: a route that checks the cron secret but is not listed is refused by
  // middleware (403) before the check runs, so its scheduled job never works.
  it('lists every route that accepts the cron secret', () => {
    const { readdirSync, readFileSync } = require('fs');
    const { join, relative, sep } = require('path');
    const apiRoot = join(__dirname, '../../app/api');
    const routes: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (entry.name === 'route.ts' && readFileSync(path, 'utf8').includes('isValidCronJobRequest(')) {
          routes.push(`/api/${relative(apiRoot, dir).split(sep).join('/')}`);
        }
      }
    };
    walk(apiRoot);
    expect(routes.length).toBeGreaterThan(10);
    expect(routes.filter((route) => !route.includes('[') && !CRON_JOB_ROUTES.includes(route))).toEqual([]);
  });
});

describe('ONBOARDING_WHITELIST_ROUTES', () => {
  it('is an array', () => {
    expect(Array.isArray(ONBOARDING_WHITELIST_ROUTES)).toBe(true);
  });

  it('includes the /onboarding route', () => {
    expect(ONBOARDING_WHITELIST_ROUTES).toContain('/onboarding');
  });
});

describe('ONBOARDING_WHITELIST_API_ROUTES', () => {
  // A step that completes onboarding must be reachable before onboarding is
  // complete. Tenant provisioning was blocked by exactly this: the middleware
  // 403s every authenticated API call from a user with
  // hasCompletedOnboarding === false unless the route is listed here, so the
  // one call that would satisfy the step could never be made.
  it('POST allows tenant provisioning before onboarding completes', () => {
    expect(ONBOARDING_WHITELIST_API_ROUTES.exact.POST).toContain(
      '/api/tenancy/provision'
    );
  });

  it('has exact and prefix keys', () => {
    expect(ONBOARDING_WHITELIST_API_ROUTES).toHaveProperty('exact');
    expect(ONBOARDING_WHITELIST_API_ROUTES).toHaveProperty('prefix');
  });

  it('exact.GET includes /api/organisation', () => {
    expect(ONBOARDING_WHITELIST_API_ROUTES.exact.GET).toContain('/api/organisation');
  });

  it('exact.POST includes /api/organisation', () => {
    expect(ONBOARDING_WHITELIST_API_ROUTES.exact.POST).toContain('/api/organisation');
  });

  it('allows database config setup APIs before onboarding is complete', () => {
    expect(ONBOARDING_WHITELIST_API_ROUTES.exact.GET).toContain('/api/db-config');
    expect(ONBOARDING_WHITELIST_API_ROUTES.exact.GET).toContain('/api/project/environment');
    expect(ONBOARDING_WHITELIST_API_ROUTES.exact.POST).toContain('/api/db-config');
    expect(ONBOARDING_WHITELIST_API_ROUTES.exact.POST).toContain('/api/clickhouse');
    expect(ONBOARDING_WHITELIST_API_ROUTES.exact.POST).toContain('/api/project/environment');
  });

  it('prefix.POST includes /api/organisation/current/', () => {
    expect(ONBOARDING_WHITELIST_API_ROUTES.prefix.POST).toContain('/api/organisation/current/');
  });

  it('prefix.POST includes /api/db-config/ for setting the active config', () => {
    expect(ONBOARDING_WHITELIST_API_ROUTES.prefix.POST).toContain('/api/db-config/');
  });

  it('prefix.DELETE includes /api/organisation/invitation/', () => {
    expect(ONBOARDING_WHITELIST_API_ROUTES.prefix.DELETE).toContain('/api/organisation/invitation/');
  });
});

describe('RESTRICTED_DEMO_ACCOUNT_ROUTES', () => {
  it('is an object', () => {
    expect(typeof RESTRICTED_DEMO_ACCOUNT_ROUTES).toBe('object');
  });

  it('has POST, PUT, and DELETE keys', () => {
    expect(RESTRICTED_DEMO_ACCOUNT_ROUTES).toHaveProperty('POST');
    expect(RESTRICTED_DEMO_ACCOUNT_ROUTES).toHaveProperty('PUT');
    expect(RESTRICTED_DEMO_ACCOUNT_ROUTES).toHaveProperty('DELETE');
  });

  it('POST restricts /api/db-config and /api/user/profile', () => {
    expect(RESTRICTED_DEMO_ACCOUNT_ROUTES.POST).toContain('/api/db-config');
    expect(RESTRICTED_DEMO_ACCOUNT_ROUTES.POST).toContain('/api/user/profile');
  });

  it('DELETE restricts /api/vault and /api/prompt-hub', () => {
    expect(RESTRICTED_DEMO_ACCOUNT_ROUTES.DELETE).toContain('/api/vault');
    expect(RESTRICTED_DEMO_ACCOUNT_ROUTES.DELETE).toContain('/api/prompt-hub');
  });
});
