// @vitest-environment jsdom
import { createElement, act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  const push = vi.fn();
  const replace = vi.fn();
  const router = { push, replace, prefetch: vi.fn(), back: vi.fn() };
  return {
    push,
    replace,
    router,
    pathname: "/register",
  searchParams: new URLSearchParams(),
  sessionUser: null as null | Record<string, unknown>,
  sessionDeferred: null as null | { promise: Promise<{ data: { session: { user: Record<string, unknown> } | null } }>; resolve: (v: { data: { session: { user: Record<string, unknown> } | null } }) => void },
  authListeners: new Set<(event: string, session: { user: Record<string, unknown> } | null) => void>(),
  fetchCalls: [] as Array<{ url: string; method: string; signal?: AbortSignal }>,
  fetchHandler: null as null | ((url: string, init?: RequestInit) => Promise<Response>),
};
});

vi.mock("next/navigation", () => ({
  useRouter: () => h.router,
  usePathname: () => h.pathname,
  useSearchParams: () => h.searchParams,
}));

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode; [k: string]: unknown }) =>
    createElement("a", { href, ...rest }, children),
}));

vi.mock("next/dynamic", () => ({
  default: () => () => null,
}));

vi.mock("@supabase/ssr", () => ({
  createBrowserClient: () => ({
    auth: {
      getSession: () =>
        h.sessionDeferred
          ? h.sessionDeferred.promise
          : Promise.resolve({ data: { session: h.sessionUser ? { user: h.sessionUser } : null } }),
      onAuthStateChange: (cb: (event: string, session: { user: Record<string, unknown> } | null) => void) => {
        h.authListeners.add(cb);
        return {
          data: {
            subscription: {
              unsubscribe: () => {
                h.authListeners.delete(cb);
              },
            },
          },
        };
      },
      signOut: async () => ({ error: null }),
    },
    from: () => {
      const chain: Record<string, unknown> = {
        select: () => chain,
        eq: () => chain,
        order: () => chain,
        limit: () => chain,
        maybeSingle: () => Promise.resolve({ data: null, error: null }),
        then: (onFulfilled: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) =>
          Promise.resolve({ data: [], count: 0, error: null }).then(onFulfilled, onRejected),
      };
      return chain;
    },
  }),
}));

import { AuthProvider } from "../src/hooks/useUser";
import { HeroLens } from "../src/components/landing/HeroLens";
import RegisterPage from "../src/app/register/page";
import { AppShell } from "../src/components/app/AppShell";
import { CatalogDynamicView } from "../src/components/services/CatalogDynamicView";
import { buildLandingDemos, DEMO_LABEL_AR } from "../src/lib/landingDemos";
import { readPendingQuestion, savePendingQuestion } from "../src/lib/pendingQuestion";
import { checkCustomerText } from "../src/lib/agentMission/text";
import { getSellableCatalogView } from "../src/lib/servicesCatalogView";
import { PLATFORM_REQUEST_GROUPS, startRequestHref } from "../src/lib/servicesRequestExamples";

const prevActEnv = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
const origFetch = globalThis.fetch;
const origMatchMedia = window.matchMedia;

const VERIFIED_USER = {
  id: "u-test-1",
  email: "user@example.test",
  email_confirmed_at: "2026-12-01T00:00:00Z",
  app_metadata: {},
  user_metadata: { name: "أحمد" },
};

const flush = async (ticks = 8) => {
  await act(async () => {
    for (let i = 0; i < ticks; i++) await Promise.resolve();
  });
};

function mount(node: ReactNode): { host: HTMLElement; root: Root; unmount: () => Promise<void> } {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => {
    root.render(createElement(AuthProvider, null, node));
  });
  return {
    host,
    root,
    unmount: async () => {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    },
  };
}

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")!.set!;
  setter.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

function assertCleanArabic(line: string) {
  expect(checkCustomerText(line).issues).toEqual([]);
  expect(line).not.toMatch(/[0-9A-Za-z]/);
}

beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://mock.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "mock-anon-key");
  vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", "");
  h.push.mockReset();
  h.replace.mockReset();
  h.pathname = "/register";
  h.searchParams = new URLSearchParams();
  h.sessionUser = null;
  h.sessionDeferred = null;
  h.authListeners.clear();
  h.fetchCalls = [];
  h.fetchHandler = async () =>
    new Response(JSON.stringify({ enabled: false, points: null }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    h.fetchCalls.push({ url, method, signal: init?.signal ?? undefined });
    if (url !== "/api/register/gift" || method !== "GET") {
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    }
    return h.fetchHandler!(url, init);
  }) as typeof fetch;
  window.matchMedia = vi.fn().mockImplementation((q: string) => ({
    matches: false,
    media: q,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
  sessionStorage.clear();
  localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  globalThis.fetch = origFetch;
  window.matchMedia = origMatchMedia;
  document.body.innerHTML = "";
  sessionStorage.clear();
  localStorage.clear();
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = prevActEnv;
});

describe("P03: mounted registration journey & session-aware public links", () => {
  it("hero retains one separate example", async () => {
    const hero = mount(createElement(HeroLens));
    await flush();
    const rawQ = "  أحتاج قائمة شركات <b>تجارية</b> في القاهرة  ";
    const trimmedQ = rawQ.trim();
    const input = hero.host.querySelector<HTMLInputElement | HTMLTextAreaElement>("input, textarea")!;
    expect(input).not.toBeNull();
    act(() => {
      setInputValue(input, rawQ);
    });
    const form = hero.host.querySelector<HTMLFormElement>('[data-testid="hero-form"]')!;
    act(() => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(readPendingQuestion()).toBe(trimmedQ);
    expect(h.push.mock.calls).toEqual([["/register"]]);
    await hero.unmount();

    const reg = mount(createElement(RegisterPage));
    await flush();

    expect(h.fetchCalls.map((c) => [c.method, c.url])).toEqual([["GET", "/api/register/gift"]]);
    expect(readPendingQuestion()).toBe(trimmedQ);
    expect(reg.host.querySelectorAll("b")).toHaveLength(0);
    expect(reg.host.textContent).toContain(trimmedQ);

    const demos = reg.host.querySelectorAll('[data-testid="register-demo"]');
    expect(demos).toHaveLength(1);
    const demo = demos[0]!;
    expect(demo.textContent).not.toContain(trimmedQ);
    expect(demo.querySelectorAll("form, input, button, select, textarea")).toHaveLength(0);

    const example = buildLandingDemos().find((d) => d.id === "companies")!;
    const h3 = demo.querySelector("h3");
    expect(h3?.textContent).toBe(example.titleAr);
    expect(demo.textContent).toContain(example.requestAr);
    if (example.understoodAr) expect(demo.textContent).toContain(example.understoodAr);
    const lis = Array.from(demo.querySelectorAll("li")).map((li) => li.textContent?.trim());
    expect(lis).toEqual(example.planAr.map((p) => `— ${p}`));
    expect(demo.textContent).toContain(example.priceAr);
    expect(demo.textContent).toContain(example.outputAr);

    const panel = reg.host.querySelector("#register-example")!;
    expect(panel.querySelector("#register-example-title")?.textContent).toBe("مثال من الطلب إلى الملف");
    expect(panel.textContent).toContain(DEMO_LABEL_AR);

    const freeEl = reg.host.querySelector('[data-testid="register-free"]')!;
    expect(freeEl.textContent).toBe("التسجيل مجاني، من غير كارت، ومفيش خصم قبل موافقتك");
    expect(reg.host.querySelectorAll('[data-testid="register-free"]')).toHaveLength(1);
    assertCleanArabic(freeEl.textContent!);
    assertCleanArabic("مثال من الطلب إلى الملف");
    assertCleanArabic("هذا مثال توضيحي من طلبات أخرى وليس طلبك؛ خطتك وسعرك يظهران لك قبل أن توافق.");
    assertCleanArabic("السعر المعروض تقدير من نفس حاسبة التكلفة، والسعر النهائي يظهر في خطتك قبل الموافقة.");

    expect(reg.host.querySelectorAll("form")).toHaveLength(1);
    expect(reg.host.querySelectorAll("input[required]")).toHaveLength(3);
    await reg.unmount();
  });

  type GiftCase = {
    label: string;
    makeResponse: () => Promise<Response>;
    expectedText: string | null;
  };

  const giftCases: GiftCase[] = [
    {
      label: "enabled 300",
      makeResponse: async () => new Response(JSON.stringify({ enabled: true, points: 300 }), { status: 200 }),
      expectedText: "هدية ٣٠٠ نقطة لما تأكد بريدك",
    },
    {
      label: "enabled 1234",
      makeResponse: async () => new Response(JSON.stringify({ enabled: true, points: 1234 }), { status: 200 }),
      expectedText: "هدية ١٢٣٤ نقطة لما تأكد بريدك",
    },
    {
      label: "disabled + null",
      makeResponse: async () => new Response(JSON.stringify({ enabled: false, points: null }), { status: 200 }),
      expectedText: null,
    },
    {
      label: "disabled + 300",
      makeResponse: async () => new Response(JSON.stringify({ enabled: false, points: 300 }), { status: 200 }),
      expectedText: null,
    },
    {
      label: "missing flag + 300",
      makeResponse: async () => new Response(JSON.stringify({ points: 300 }), { status: 200 }),
      expectedText: null,
    },
    {
      label: "string flag + 300",
      makeResponse: async () => new Response(JSON.stringify({ enabled: "true", points: 300 }), { status: 200 }),
      expectedText: null,
    },
    {
      label: "true + zero",
      makeResponse: async () => new Response(JSON.stringify({ enabled: true, points: 0 }), { status: 200 }),
      expectedText: null,
    },
    {
      label: "true + null",
      makeResponse: async () => new Response(JSON.stringify({ enabled: true, points: null }), { status: 200 }),
      expectedText: null,
    },
    {
      label: "true + string amount",
      makeResponse: async () => new Response(JSON.stringify({ enabled: true, points: "300" }), { status: 200 }),
      expectedText: null,
    },
    {
      label: "malformed JSON",
      makeResponse: async () => new Response("{bad json", { status: 200 }),
      expectedText: null,
    },
    {
      label: "429 positive",
      makeResponse: async () => new Response(JSON.stringify({ enabled: true, points: 300 }), { status: 429 }),
      expectedText: null,
    },
    {
      label: "rejected fetch",
      makeResponse: async () => {
        throw new Error("network down");
      },
      expectedText: null,
    },
  ];

  it.each(giftCases)("registration gift $label", async ({ makeResponse, expectedText }) => {
    let resolvePending!: (r: Response) => void;
    h.fetchHandler = () =>
      new Promise<Response>((resolve) => {
        resolvePending = resolve;
      });

    const reg = mount(createElement(RegisterPage));
    await flush();

    expect(reg.host.querySelector("#register-name")).not.toBeNull();
    const submit = reg.host.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(submit.disabled).toBe(false);
    expect(reg.host.querySelector('[data-testid="register-gift"]')).toBeNull();

    await act(async () => {
      try {
        resolvePending(await makeResponse());
      } catch {
        // simulated fetch rejection handled inside component
      }
      for (let i = 0; i < 8; i++) await Promise.resolve();
    });

    const giftNodes = reg.host.querySelectorAll('[data-testid="register-gift"]');
    if (expectedText) {
      expect(giftNodes).toHaveLength(1);
      expect(giftNodes[0]!.textContent).toBe(expectedText);
      assertCleanArabic(expectedText);
    } else {
      expect(giftNodes).toHaveLength(0);
      expect(reg.host.querySelector('[role="alert"]')).toBeNull();
    }

    expect(reg.host.textContent).not.toContain("سؤالك محفوظ");
    expect(reg.host.querySelectorAll('[data-testid="register-demo"]')).toHaveLength(1);
    expect(reg.host.querySelectorAll('[data-testid="register-free"]')).toHaveLength(1);

    const nameInput = reg.host.querySelector<HTMLInputElement>("#register-name")!;
    act(() => {
      setInputValue(nameInput, "سارة");
    });
    await flush();
    expect(h.fetchCalls).toHaveLength(1);
    await reg.unmount();
  });

  it("late gift aborts after 2500ms while mounted", async () => {
    vi.useFakeTimers();
    let capturedSignal: AbortSignal | undefined;
    let resolveLate!: (r: Response) => void;
    h.fetchHandler = (_url, init) => {
      capturedSignal = init?.signal ?? undefined;
      return new Promise<Response>((resolve) => {
        resolveLate = resolve;
      });
    };

    const reg = mount(createElement(RegisterPage));
    await flush();
    expect(capturedSignal?.aborted).toBe(false);

    await act(async () => {
      vi.advanceTimersByTime(2501);
      for (let i = 0; i < 6; i++) await Promise.resolve();
    });
    expect(capturedSignal?.aborted).toBe(true);

    await act(async () => {
      resolveLate(new Response(JSON.stringify({ enabled: true, points: 300 }), { status: 200 }));
      for (let i = 0; i < 6; i++) await Promise.resolve();
    });
    expect(reg.host.querySelectorAll('[data-testid="register-gift"]')).toHaveLength(0);
    await reg.unmount();
  });

  it("unmount race aborts previous fetch and fresh mount stays gift-free", async () => {
    let firstSignal: AbortSignal | undefined;
    let resolveFirst!: (r: Response) => void;
    h.fetchHandler = (_url, init) => {
      firstSignal = init?.signal ?? undefined;
      return new Promise<Response>((resolve) => {
        resolveFirst = resolve;
      });
    };

    const first = mount(createElement(RegisterPage));
    await flush();
    await first.unmount();
    expect(firstSignal?.aborted).toBe(true);

    h.fetchHandler = async () => new Response(JSON.stringify({ enabled: false, points: null }), { status: 200 });
    const second = mount(createElement(RegisterPage));
    await flush();

    await act(async () => {
      resolveFirst(new Response(JSON.stringify({ enabled: true, points: 300 }), { status: 200 }));
      for (let i = 0; i < 6; i++) await Promise.resolve();
    });
    expect(second.host.querySelectorAll('[data-testid="register-gift"]')).toHaveLength(0);
    await second.unmount();
  });

  it("signed-in RegisterPage redirects to chat with zero gift reads", async () => {
    h.sessionUser = VERIFIED_USER;
    const reg = mount(createElement(RegisterPage));
    await flush();
    expect(h.replace.mock.calls).toEqual([["/dashboard/chat"]]);
    expect(h.fetchCalls).toHaveLength(0);
    await reg.unmount();
  });

  it("intro precedes form and links to one example", async () => {
    for (const enabled of [true, false]) {
      h.fetchHandler = async () =>
        new Response(JSON.stringify({ enabled, points: enabled ? 300 : null }), { status: 200 });
      const reg = mount(createElement(RegisterPage));
      await flush();

      const intro = reg.host.querySelector('[data-testid="register-intro"]')!;
      expect(intro).not.toBeNull();
      const subtitle = intro.previousElementSibling!;
      expect(subtitle.tagName).toBe("P");
      expect(subtitle.previousElementSibling?.tagName).toBe("H1");

      const noPending = intro.nextElementSibling!;
      expect(noPending.getAttribute("data-testid")).toBe("register-no-pending");
      expect(noPending.textContent).toBe("بعد التسجيل تكتب سؤالك مباشرة، ونبدأ بالتخطيط.");
      assertCleanArabic(noPending.textContent!);
      expect(noPending.nextElementSibling?.matches("form")).toBe(true);

      const children = Array.from(intro.children).map((c) => c.textContent);
      const expected = enabled
        ? [
            "التسجيل مجاني، من غير كارت، ومفيش خصم قبل موافقتك",
            "هدية ٣٠٠ نقطة لما تأكد بريدك",
            "شوف مثال توضيحي على خطة كاملة وسعرها",
          ]
        : [
            "التسجيل مجاني، من غير كارت، ومفيش خصم قبل موافقتك",
            "شوف مثال توضيحي على خطة كاملة وسعرها",
          ];
      expect(children).toEqual(expected);

      const hint = intro.lastElementChild!;
      expect(hint.tagName).toBe("A");
      expect(hint.getAttribute("href")).toBe("#register-example");
      assertCleanArabic(hint.textContent!);
      expect(reg.host.querySelectorAll("#register-example")).toHaveLength(1);
      expect(reg.host.querySelectorAll('a[href="#register-example"]')).toHaveLength(1);
      await reg.unmount();
    }

    savePendingQuestion("سؤال محفوظ للاختبار");
    h.fetchHandler = async () => new Response(JSON.stringify({ enabled: false, points: null }), { status: 200 });
    const regSaved = mount(createElement(RegisterPage));
    await flush();
    const introSaved = regSaved.host.querySelector('[data-testid="register-intro"]')!;
    expect(regSaved.host.querySelector('[data-testid="register-no-pending"]')).toBeNull();
    expect(introSaved.nextElementSibling?.matches("form")).toBe(true);
    await regSaved.unmount();
  });

  it.each(["/pricing", "/calculator"])("public actions follow session %s", async (path) => {
    h.pathname = path;
    let resolveSession!: (v: { data: { session: { user: Record<string, unknown> } | null } }) => void;
    h.sessionDeferred = {
      promise: new Promise((resolve) => {
        resolveSession = resolve;
      }),
      resolve: resolveSession,
    };

    const shell = mount(createElement(AppShell, { allowGuest: true, children: createElement("div", null, "content") }));
    await flush();

    const findBtn = (label: string) =>
      Array.from(shell.host.querySelectorAll("button")).find((b) => b.textContent?.includes(label))!;

    act(() => {
      findBtn("المساعد البحثي").click();
      findBtn("سؤال بحثي جديد").click();
    });
    expect(h.push).not.toHaveBeenCalled();

    await act(async () => {
      h.sessionDeferred!.resolve({ data: { session: null } });
      for (let i = 0; i < 8; i++) await Promise.resolve();
    });

    sessionStorage.setItem("diger_active_job_id", "job-1");
    sessionStorage.setItem("diger_canvas_open", "1");

    act(() => {
      findBtn("المساعد البحثي").click();
      findBtn("سؤال بحثي جديد").click();
    });
    expect(h.push.mock.calls).toEqual([["/register"], ["/register"]]);
    expect(sessionStorage.getItem("diger_active_job_id")).toBe("job-1");
    expect(sessionStorage.getItem("diger_canvas_open")).toBe("1");

    h.push.mockReset();
    await act(async () => {
      for (const cb of h.authListeners) cb("SIGNED_IN", { user: VERIFIED_USER });
      for (let i = 0; i < 8; i++) await Promise.resolve();
    });

    act(() => {
      findBtn("المساعد البحثي").click();
      findBtn("سؤال بحثي جديد").click();
    });
    expect(h.push.mock.calls).toEqual([["/dashboard/chat?history=1"], ["/dashboard/chat"]]);
    expect(sessionStorage.getItem("diger_active_job_id")).toBeNull();
    expect(sessionStorage.getItem("diger_canvas_open")).toBeNull();

    h.push.mockReset();
    await act(async () => {
      for (const cb of h.authListeners) cb("SIGNED_OUT", null);
      for (let i = 0; i < 8; i++) await Promise.resolve();
    });
    act(() => {
      findBtn("المساعد البحثي").click();
    });
    expect(h.push.mock.calls).toEqual([["/register"]]);

    await shell.unmount();
  });

  it("dashboard guest events stay local", async () => {
    h.pathname = "/dashboard/chat";
    const events: string[] = [];
    const onHistory = () => events.push("diger:show-history");
    const onNew = () => events.push("diger:new-chat");
    window.addEventListener("diger:show-history", onHistory);
    window.addEventListener("diger:new-chat", onNew);

    const shell = mount(createElement(AppShell, null, createElement("div", null, "chat")));
    await flush();

    const findBtn = (label: string) =>
      Array.from(shell.host.querySelectorAll("button")).find((b) => b.textContent?.includes(label))!;
    act(() => {
      findBtn("المساعد البحثي").click();
      findBtn("سؤال بحثي جديد").click();
    });

    expect(events).toEqual(["diger:show-history", "diger:new-chat"]);
    expect(h.push).not.toHaveBeenCalled();

    window.removeEventListener("diger:show-history", onHistory);
    window.removeEventListener("diger:new-chat", onNew);
    await shell.unmount();
  });

  it("catalog follows session", async () => {
    const firstGroup = getSellableCatalogView().groups[0]!;
    const item = firstGroup.items[0]!;
    const oneGroup = [{ ...firstGroup, items: [item] }];

    const populated = mount(createElement(CatalogDynamicView, { groups: oneGroup, initialMounted: true }));
    const empty = mount(createElement(CatalogDynamicView, { groups: [], initialMounted: true }));
    await flush();

    expect(populated.host.querySelector(`[data-testid="order-btn-${item.id}"]`)!.getAttribute("href")).toBe("/register");
    expect(empty.host.querySelector('[data-testid="catalog-empty-state"] a')!.getAttribute("href")).toBe("/register");

    await act(async () => {
      for (const cb of h.authListeners) cb("SIGNED_IN", { user: VERIFIED_USER });
      for (let i = 0; i < 8; i++) await Promise.resolve();
    });

    expect(populated.host.querySelector(`[data-testid="order-btn-${item.id}"]`)!.getAttribute("href")).toBe(
      `/dashboard/chat?prompt=${encodeURIComponent(item.sampleQueryAr)}`,
    );
    expect(empty.host.querySelector('[data-testid="catalog-empty-state"] a')!.getAttribute("href")).toBe("/dashboard/chat");
    expect(readPendingQuestion()).toBe("");

    await populated.unmount();
    await empty.unmount();
  });

  it("template destinations follow session", async () => {
    const mod = await import("../src/components/services/CatalogDynamicView");
    const ServiceRequestLink = (mod as Record<string, unknown>).ServiceRequestLink as React.ComponentType<{
      templateId: string;
      className: string;
      children: ReactNode;
    }>;
    expect(ServiceRequestLink).toBeTypeOf("function");

    const view = mount(
      createElement(
        "div",
        null,
        ...PLATFORM_REQUEST_GROUPS.map((g) =>
          createElement(ServiceRequestLink, { key: g.id, templateId: g.templateId, className: "btn", children: "ابدأ طلبًا" }),
        ),
      ),
    );
    await flush();

    const hrefs = () => Array.from(view.host.querySelectorAll("a")).map((a) => a.getAttribute("href"));
    expect(hrefs()).toEqual(PLATFORM_REQUEST_GROUPS.map(() => "/register"));

    await act(async () => {
      for (const cb of h.authListeners) cb("SIGNED_IN", { user: VERIFIED_USER });
      for (let i = 0; i < 8; i++) await Promise.resolve();
    });
    expect(hrefs()).toEqual(PLATFORM_REQUEST_GROUPS.map((g) => startRequestHref(g.templateId)));

    await act(async () => {
      for (const cb of h.authListeners) cb("SIGNED_OUT", null);
      for (let i = 0; i < 8; i++) await Promise.resolve();
    });
    expect(hrefs()).toEqual(PLATFORM_REQUEST_GROUPS.map(() => "/register"));

    await view.unmount();
  });
});
