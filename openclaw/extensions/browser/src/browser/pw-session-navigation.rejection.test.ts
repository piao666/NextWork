import type { Page, Request, Response, Route } from "playwright-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SsrFBlockedError } from "../infra/net/ssrf.js";
import * as navigationGuard from "./navigation-guard.js";
import { gotoPageWithNavigationGuard } from "./pw-session-navigation.js";

vi.mock("./pw-session-connection.js", () => ({
  markPageRefBlocked: vi.fn(),
  markTargetBlocked: vi.fn(),
  pageTargetInfo: vi.fn(async () => ({ targetId: "test-target" })),
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function observe<T>(promise: Promise<T>) {
  return promise.then(
    (value) => ({ value, error: undefined }),
    (error: unknown) => ({ value: undefined, error }),
  );
}

function navigationFixture() {
  const load = deferred<Response | null>();
  const started = deferred<void>();
  const mainFrame = {};
  let handler!: (route: Route, request: Request) => Promise<void>;
  const page = {
    route: vi.fn(async (_pattern: string, callback: typeof handler) => {
      handler = callback;
    }),
    unroute: vi.fn(async () => {}),
    goto: vi.fn(() => {
      started.resolve();
      return load.promise;
    }),
    mainFrame: () => mainFrame,
    isClosed: () => false,
    close: vi.fn(async () => {}),
  };
  const navigate = () =>
    observe(
      gotoPageWithNavigationGuard({
        // SAFETY: The fixture implements the Page methods used by this navigation owner.
        page: page as unknown as Page,
        cdpUrl: "http://127.0.0.1:19222",
        url: "https://example.test/main",
        timeoutMs: 1000,
      }),
    );
  const dispatch = (kind: "main" | "subframe" | "resource" = "main") => {
    const route = {
      continue: vi.fn(async () => {}),
      abort: vi.fn(async () => {}),
    };
    const request = {
      frame: () => (kind === "subframe" ? {} : mainFrame),
      isNavigationRequest: () => kind !== "resource",
      resourceType: () => (kind === "resource" ? "image" : "document"),
      url: () => "https://example.test/request",
    };
    return {
      route,
      // SAFETY: These fixtures implement the Route/Request methods exercised by the guard.
      start: () => observe(handler(route as unknown as Route, request as unknown as Request)),
    };
  };
  return { page, load, started, navigate, dispatch };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("browser navigation callback rejection ownership", () => {
  it.each(["ENOTFOUND", "EAI_AGAIN"])(
    "returns main-frame %s through navigation instead of rejecting the route callback",
    async (code) => {
      const dnsError = Object.assign(new Error("DNS lookup failed"), { code });
      vi.spyOn(navigationGuard, "assertBrowserNavigationAllowed").mockRejectedValue(dnsError);
      const fixture = navigationFixture();
      const result = fixture.navigate();
      await fixture.started.promise;
      const request = fixture.dispatch();
      // Playwright dispatches this callback independently of page.goto's promise.
      const callback = await request.start();
      fixture.load.reject(new Error("net::ERR_FAILED"));
      const navigation = await result;

      expect(callback.error).toBeUndefined();
      expect(request.route.abort).toHaveBeenCalledOnce();
      expect(request.route.continue).not.toHaveBeenCalled();
      expect(navigation.error).toBe(dnsError);
      expect(fixture.page.close).not.toHaveBeenCalled();
    },
  );

  it.each(["ENOTFOUND", "EAI_AGAIN"])(
    "isolates subframe %s while preserving a successful main document",
    async (code) => {
      vi.spyOn(navigationGuard, "assertBrowserNavigationAllowed").mockRejectedValue(
        Object.assign(new Error("DNS lookup failed"), { code }),
      );
      const fixture = navigationFixture();
      const result = fixture.navigate();
      await fixture.started.promise;
      const request = fixture.dispatch("subframe");
      const callback = await request.start();
      fixture.load.resolve(null);

      expect(callback.error).toBeUndefined();
      expect(await result).toEqual({ value: null, error: undefined });
      expect(request.route.abort).toHaveBeenCalledOnce();
      expect(request.route.continue).not.toHaveBeenCalled();
      expect(fixture.page.close).not.toHaveBeenCalled();
    },
  );

  it.each(["subframe", "resource"] as const)(
    "contains %s continuation failures without treating them as ignorable DNS errors",
    async (kind) => {
      vi.spyOn(navigationGuard, "assertBrowserNavigationAllowed").mockResolvedValue();
      const fixture = navigationFixture();
      const result = fixture.navigate();
      await fixture.started.promise;
      const request = fixture.dispatch(kind);
      const transportError = Object.assign(new Error("transport failed"), { code: "ECONNRESET" });
      request.route.continue.mockRejectedValue(transportError);
      const callback = await request.start();
      fixture.load.reject(new Error("net::ERR_FAILED"));

      expect(callback.error).toBeUndefined();
      expect((await result).error).toBe(transportError);
      expect(request.route.abort).toHaveBeenCalledOnce();
    },
  );

  it.each(["resolve", "reject"] as const)(
    "aborts pending DNS at navigation timeout and observes its late %s",
    async (outcome) => {
      const dns = deferred<void>();
      vi.spyOn(navigationGuard, "assertBrowserNavigationAllowed").mockReturnValue(dns.promise);
      const fixture = navigationFixture();
      const result = fixture.navigate();
      await fixture.started.promise;
      const request = fixture.dispatch("subframe");
      const callback = request.start();
      const timeoutError = new Error("page.goto timed out");
      fixture.load.reject(timeoutError);
      const navigation = await result;
      const abortedAtReturn = request.route.abort.mock.calls.length;
      if (outcome === "resolve") {
        dns.resolve();
      } else {
        dns.reject(Object.assign(new Error("late DNS failure"), { code: "ENOTFOUND" }));
      }

      expect((await callback).error).toBeUndefined();
      expect(navigation.error).toBe(timeoutError);
      expect(abortedAtReturn).toBe(1);
      expect(request.route.continue).not.toHaveBeenCalled();
    },
  );

  it("retains main-frame policy denial precedence and closes only the blocked target", async () => {
    const denied = new SsrFBlockedError("blocked test target");
    vi.spyOn(navigationGuard, "assertBrowserNavigationAllowed").mockRejectedValue(denied);
    const fixture = navigationFixture();
    const result = fixture.navigate();
    await fixture.started.promise;
    const request = fixture.dispatch();
    await request.start();
    fixture.load.reject(new Error("navigation aborted"));

    expect((await result).error).toBe(denied);
    expect(fixture.page.close).toHaveBeenCalledOnce();
    expect(fixture.page.unroute).toHaveBeenCalledWith("**", expect.any(Function));
  });

  it("surfaces unknown subframe lookup errors without closing the page", async () => {
    const lookupError = new TypeError("invalid lookup result");
    vi.spyOn(navigationGuard, "assertBrowserNavigationAllowed").mockRejectedValue(lookupError);
    const fixture = navigationFixture();
    const result = fixture.navigate();
    await fixture.started.promise;
    const request = fixture.dispatch("subframe");
    expect((await request.start()).error).toBeUndefined();
    fixture.load.resolve(null);

    expect((await result).error).toBe(lookupError);
    expect(request.route.abort).toHaveBeenCalledOnce();
    expect(fixture.page.close).not.toHaveBeenCalled();
  });

  it("prefers a concurrent main-frame policy denial over an earlier lookup failure", async () => {
    const firstLookup = deferred<void>();
    const secondLookup = deferred<void>();
    vi.spyOn(navigationGuard, "assertBrowserNavigationAllowed")
      .mockReturnValueOnce(firstLookup.promise)
      .mockReturnValueOnce(secondLookup.promise);
    const fixture = navigationFixture();
    const result = fixture.navigate();
    await fixture.started.promise;
    const firstCallback = fixture.dispatch().start();
    const secondCallback = fixture.dispatch().start();
    firstLookup.reject(Object.assign(new Error("DNS lookup failed"), { code: "ENOTFOUND" }));
    expect((await firstCallback).error).toBeUndefined();
    const denied = new SsrFBlockedError("blocked concurrent target");
    secondLookup.reject(denied);
    expect((await secondCallback).error).toBeUndefined();
    fixture.load.reject(new Error("net::ERR_FAILED"));

    expect((await result).error).toBe(denied);
    expect(fixture.page.close).toHaveBeenCalledOnce();
  });

  it.each(["unroute", "abort"] as const)(
    "bounds a hanging %s without replacing the navigation error",
    async (owner) => {
      vi.useFakeTimers();
      const never = new Promise<void>(() => {});
      vi.spyOn(navigationGuard, "assertBrowserNavigationAllowed").mockReturnValue(never);
      const fixture = navigationFixture();
      if (owner === "unroute") {
        fixture.page.unroute.mockReturnValue(never);
      }
      const result = fixture.navigate();
      await fixture.started.promise;
      const request = fixture.dispatch("subframe");
      if (owner === "abort") {
        request.route.abort.mockReturnValue(never);
      }
      void request.start();
      const timeoutError = new Error("page.goto timed out");
      fixture.load.reject(timeoutError);
      await vi.runAllTimersAsync();

      expect((await result).error).toBe(timeoutError);
      expect(request.route.continue).not.toHaveBeenCalled();
    },
  );
});
