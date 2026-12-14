import '@testing-library/jest-dom';
import './jest.response-polyfill';

// jsdom does not currently expose Node's structuredClone implementation.
// OpenPlait adapters use it to isolate server-side connection configuration.
if (typeof globalThis.structuredClone !== 'function') {
  globalThis.structuredClone = <T>(value: T): T =>
    JSON.parse(JSON.stringify(value)) as T;
}

// jsdom's global scope does not include Node's TextEncoder/TextDecoder.
// The safe-fetch streaming helpers decode response bodies with them.
if (typeof globalThis.TextEncoder === 'undefined' || typeof globalThis.TextDecoder === 'undefined') {
  const { TextEncoder, TextDecoder } = require('node:util');
  if (typeof globalThis.TextEncoder === 'undefined') {
    globalThis.TextEncoder = TextEncoder;
  }
  if (typeof globalThis.TextDecoder === 'undefined') {
    globalThis.TextDecoder = TextDecoder as unknown as typeof globalThis.TextDecoder;
  }
}

// jsdom has no fetch. Client code that calls it — the setup hook asking the
// server to provision a tenant's database — otherwise fails in tests for a
// reason that has nothing to do with what is being tested.
if (typeof globalThis.fetch !== 'function') {
  globalThis.fetch = jest.fn(async () =>
    new Response(JSON.stringify({}), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  ) as unknown as typeof globalThis.fetch;
}

// `useSession` throws outside a <SessionProvider />, and the sidebar reads the
// session to decide whether the hosted edition's billing links belong. The
// default here is signed out, which is what every test that renders navigation
// without caring about auth should see; a test that does care mocks it itself.
jest.mock('next-auth/react', () => {
  const actual = jest.requireActual('next-auth/react');
  return {
    ...actual,
    useSession: jest.fn(() => ({ data: null, status: 'unauthenticated' })),
    signIn: jest.fn(),
    signOut: jest.fn(),
    getProviders: jest.fn(async () => ({})),
  };
});

// SHIELD: activity provenance — ingest modules import provenance/register,
// which wires the real writer (Postgres chain + ClickHouse). In tests that
// write was queued in the background and failed after its test had finished
// ("Cannot log after tests are done"), which fails the whole Jest run. Tests
// that exercise provenance register their own sink (provenance/sink).
jest.mock('@/lib/platform/provenance/register', () => ({}));
