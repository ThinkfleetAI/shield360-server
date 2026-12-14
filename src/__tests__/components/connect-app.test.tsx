/**
 * @jest-environment jsdom
 */
// SHIELD: Connect an app — name, runtime, where it runs, a key created in
// place and shown only inside the configuration, and the live check.

jest.mock("@/store", () => ({
  useRootStore: (selector: (s: unknown) => unknown) =>
    selector({ project: { currentEnvironment: "production" } }),
}));
jest.mock("next/link", () => ({
  __esModule: true,
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
jest.mock("@/components/(playground)/feature-page-header", () => ({
  __esModule: true,
  default: ({ title }: { title: string }) => <h1>{title}</h1>,
}));
jest.mock("@/components/common/code-block", () => ({
  __esModule: true,
  default: ({ code }: { code: string }) => (
    <pre data-testid="snippet">{code}</pre>
  ),
}));

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import ConnectApp from "@/components/(playground)/connect/connect-app";
import * as m from "@/constants/messages/en";

type Reply = { status: number; body: unknown };
let status: Reply;
let key: Reply;
const fetchMock = jest.fn(async (url: string) => {
  const reply = url === "/api/api-key" ? key : status;
  return {
    ok: reply.status < 400,
    status: reply.status,
    json: async () => reply.body,
  } as Response;
});

beforeEach(() => {
  jest.useFakeTimers();
  fetchMock.mockClear();
  global.fetch = fetchMock as unknown as typeof fetch;
  status = {
    status: 200,
    body: { data: { traces: null, logs: null, heartbeat: null, rasp: null } },
  };
  key = { status: 200, body: { apiKey: "shield360-secret-value=" } };
});
afterEach(() => {
  // Unmount first, so the live check's poll timer is cleared under the fake clock.
  cleanup();
  jest.clearAllTimers();
  jest.useRealTimers();
});

const snippets = () =>
  screen
    .getAllByTestId("snippet")
    .map((n) => n.textContent)
    .join("\n");

it("names the app in the configuration, with a placeholder until a key is created", () => {
  render(<ConnectApp />);
  fireEvent.change(screen.getByLabelText(m.CONNECT_STEP_NAME), {
    target: { value: "orders-api" },
  });
  expect(snippets()).toContain("orders-api");
  expect(snippets()).toContain("<your API key>");
});

it("creates a key named for the app and its environment, and puts it only in the configuration", async () => {
  render(<ConnectApp />);
  fireEvent.change(screen.getByLabelText(m.CONNECT_STEP_NAME), {
    target: { value: "orders-api" },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: m.CONNECT_KEY_CREATE }));
  });
  const call = fetchMock.mock.calls.find(
    ([url]) => url === "/api/api-key",
  ) as unknown as [string, { body: string }];
  expect(JSON.parse(call[1].body)).toEqual({ name: "orders-api (production)" });
  await waitFor(() => expect(snippets()).toContain("shield360-secret-value="));
  expect(screen.getByText(m.CONNECT_KEY_CREATED("production"))).toBeTruthy();
  expect(
    screen
      .getByRole("button", { name: m.CONNECT_KEY_CREATE })
      .hasAttribute("disabled"),
  ).toBe(true);
});

it("says why a key was refused", async () => {
  key = { status: 403, body: { error: "Your role cannot create API keys." } };
  render(<ConnectApp />);
  fireEvent.change(screen.getByLabelText(m.CONNECT_STEP_NAME), {
    target: { value: "orders-api" },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: m.CONNECT_KEY_CREATE }));
  });
  expect(await screen.findByRole("alert")).toHaveProperty(
    "textContent",
    "Your role cannot create API keys.",
  );
});

it("does not create a key before the app is named, and drops it when the app is renamed", async () => {
  render(<ConnectApp />);
  expect(
    screen
      .getByRole("button", { name: m.CONNECT_KEY_CREATE })
      .hasAttribute("disabled"),
  ).toBe(true);
  fireEvent.change(screen.getByLabelText(m.CONNECT_STEP_NAME), {
    target: { value: "orders-api" },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: m.CONNECT_KEY_CREATE }));
  });
  await waitFor(() => expect(snippets()).toContain("shield360-secret-value="));
  fireEvent.change(screen.getByLabelText(m.CONNECT_STEP_NAME), {
    target: { value: "billing-api" },
  });
  await waitFor(() =>
    expect(snippets()).not.toContain("shield360-secret-value="),
  );
});

it("lists runtimes that are not published as coming soon, without configuration", () => {
  render(<ConnectApp />);
  fireEvent.click(
    screen.getByRole("button", { name: m.CONNECT_MODE_LABELS.sdk }),
  );
  const python = screen.getByRole("button", { name: /Python/ });
  expect(python.hasAttribute("disabled")).toBe(true);
  expect(python.textContent).toContain(m.CONNECT_RUNTIME_SOON);
});

it("polls the live check for the app and turns green when something arrives", async () => {
  render(<ConnectApp />);
  expect(screen.getByText(m.CONNECT_CHECK_NEEDS_NAME)).toBeTruthy();
  fireEvent.change(screen.getByLabelText(m.CONNECT_STEP_NAME), {
    target: { value: "orders-api" },
  });
  await waitFor(() =>
    expect(
      screen.getByText(m.CONNECT_CHECK_WAITING("orders-api")),
    ).toBeTruthy(),
  );
  const first = fetchMock.mock.calls.find(
    ([url]) => url === "/api/connect/status",
  ) as unknown as [string, { body: string }];
  expect(JSON.parse(first[1].body)).toEqual({ app: "orders-api" });

  status = {
    status: 200,
    body: {
      data: {
        traces: new Date().toISOString(),
        logs: null,
        heartbeat: null,
        rasp: null,
      },
    },
  };
  await act(async () => {
    jest.advanceTimersByTime(5_000);
  });
  expect(
    await screen.findByText(m.CONNECT_CHECK_CONNECTED("orders-api")),
  ).toBeTruthy();
  // SHIELD: workspace isolation — Setup is Engineering's: a connected app opens in Services.
  expect(
    screen
      .getByRole("link", { name: m.CONNECT_OPEN_SERVICES })
      .getAttribute("href"),
  ).toBe("/telemetry/services");
});

// SHIELD: no code change — the default tab: shield360 run or the operator annotation, RASP on.
describe("no code change", () => {
  it("is the default and shows shield360 run with the app, the environment and the key", async () => {
    render(<ConnectApp />);
    expect(
      screen
        .getByRole("button", { name: m.CONNECT_MODE_LABELS["no-code"] })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    fireEvent.change(screen.getByLabelText(m.CONNECT_STEP_NAME), {
      target: { value: "orders-api" },
    });
    expect(snippets()).toContain(
      "shield360 run --app orders-api --env production -- node server.js",
    );
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: m.CONNECT_KEY_CREATE }),
      );
    });
    await waitFor(() =>
      expect(snippets()).toContain(
        "export SHIELD360_API_KEY=shield360-secret-value=",
      ),
    );
  });

  it("passes a chosen protection mode and covers Kubernetes with the namespace annotation", () => {
    render(<ConnectApp />);
    fireEvent.change(screen.getByLabelText(m.CONNECT_STEP_NAME), {
      target: { value: "orders-api" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: m.CONNECT_RASP_MODE_LABELS.block }),
    );
    expect(snippets()).toContain("--rasp block");
    fireEvent.click(
      screen.getByRole("button", { name: m.CONNECT_TARGET_LABELS.kubernetes }),
    );
    fireEvent.change(screen.getByLabelText(m.CONNECT_NAMESPACE_LABEL), {
      target: { value: "shop" },
    });
    expect(snippets()).toContain("injectNamespaces.shop=auto");
    expect(snippets()).toContain("shield360.raspMode=block");
    fireEvent.change(screen.getByLabelText(m.CONNECT_NAMESPACE_LABEL), {
      target: { value: "Bad_NS" },
    });
    expect(screen.getByText(m.CONNECT_NAMESPACE_INVALID)).toBeTruthy();
  });

  it("says clearly that a Go app cannot be wrapped, with no commands", () => {
    render(<ConnectApp />);
    fireEvent.click(
      screen.getByRole("button", {
        name: new RegExp(`^${m.CONNECT_NO_CODE_RUNTIME_LABELS.go}`),
      }),
    );
    expect(screen.getByTestId("no-code-blocker").textContent).toContain(
      m.CONNECT_NO_CODE_BLOCKERS.compiled.title,
    );
    expect(screen.queryAllByTestId("snippet")).toHaveLength(0);
  });

  it("lists what to check after a minute with nothing, and names missing runtime protection", async () => {
    render(<ConnectApp />);
    fireEvent.click(
      screen.getByRole("button", {
        name: m.CONNECT_NO_CODE_RUNTIME_LABELS.python,
      }),
    );
    fireEvent.change(screen.getByLabelText(m.CONNECT_STEP_NAME), {
      target: { value: "orders-api" },
    });
    await waitFor(() =>
      expect(
        screen.getByText(m.CONNECT_CHECK_WAITING("orders-api")),
      ).toBeTruthy(),
    );
    expect(screen.queryByTestId("connect-checks")).toBeNull();
    await act(async () => {
      jest.advanceTimersByTime(60_000);
    });
    expect(screen.getByTestId("connect-checks").textContent).toContain(
      m.CONNECT_NO_CODE_CHECKS["python-sdk"],
    );

    status = {
      status: 200,
      body: {
        data: {
          traces: new Date().toISOString(),
          logs: null,
          heartbeat: null,
          rasp: null,
        },
      },
    };
    await act(async () => {
      jest.advanceTimersByTime(5_000);
    });
    expect(await screen.findByTestId("connect-issue")).toHaveProperty(
      "textContent",
      m.CONNECT_NO_CODE_ISSUES["no-rasp"],
    );
    expect(screen.queryByTestId("connect-checks")).toBeNull();
  });
});
