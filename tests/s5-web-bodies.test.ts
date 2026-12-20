import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const VALID_PREFIX = '{"csp-report":{"effective-directive":"script-src-elem","blocked-uri":"https://evil.example/x.js"}}';

function makePaddedPayload(targetBytes: number, multibyte: boolean): Uint8Array {
  const encoder = new TextEncoder();
  const baseObj = {
    "csp-report": {
      "effective-directive": "script-src-elem",
      "blocked-uri": "https://evil.example/x.js",
      ...(multibyte ? { pad: "م" } : {}),
    },
  };
  const baseStr = JSON.stringify(baseObj);
  const baseBytes = encoder.encode(baseStr).byteLength;
  const extra = targetBytes - baseBytes;
  if (extra < 0) throw new Error(`Target ${targetBytes} smaller than base ${baseBytes}`);
  // Insert ASCII spaces right before the closing brace so JSON remains valid.
  const padded = baseStr.slice(0, -1) + " ".repeat(extra) + "}";
  const bytes = encoder.encode(padded);
  if (bytes.byteLength !== targetBytes) {
    throw new Error(`Expected ${targetBytes} bytes, got ${bytes.byteLength}`);
  }
  return bytes;
}

function makeObservedStream(
  chunks: Uint8Array[],
  opts?: { neverSettleCancel?: boolean; errorAfterFirst?: boolean }
) {
  let index = 0;
  let pulls = 0;
  let cancelled = false;

  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        pulls++;
        if (opts?.errorAfterFirst && pulls > 1) {
          controller.error(new Error("synthetic read failure"));
          return;
        }
        if (index >= chunks.length) {
          controller.close();
          return;
        }
        controller.enqueue(chunks[index++]);
      },
      cancel() {
        cancelled = true;
        if (opts?.neverSettleCancel) {
          return new Promise<void>(() => {});
        }
      },
    },
    { highWaterMark: 0 }
  );

  return {
    stream,
    get pulls() {
      return pulls;
    },
    get cancelled() {
      return cancelled;
    },
  };
}

function splitNonAsciiChunks(bytes: Uint8Array): Uint8Array[] {
  // Find first multibyte UTF-8 lead byte (>= 0xC0) and split right after it.
  const splitAt = bytes.findIndex((b) => b >= 0xc0);
  if (splitAt <= 0 || splitAt + 1 >= bytes.byteLength) {
    const mid = Math.floor(bytes.byteLength / 2);
    return [bytes.subarray(0, mid), bytes.subarray(mid)];
  }
  return [bytes.subarray(0, splitAt + 1), bytes.subarray(splitAt + 1)];
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Item 2: /api/csp-report byte cap and stream handling", () => {
  const cases: Array<{
    name: string;
    bytes: number;
    multibyte: boolean;
    contentLength: string | null;
    expectLog: boolean;
    expectZeroPulls?: boolean;
  }> = [
    { name: "8192 ASCII, no Content-Length", bytes: 8192, multibyte: false, contentLength: null, expectLog: true },
    { name: "8193 ASCII, no Content-Length", bytes: 8193, multibyte: false, contentLength: null, expectLog: false },
    { name: "8192 multibyte, honest Content-Length", bytes: 8192, multibyte: true, contentLength: "8192", expectLog: true },
    { name: "8193 multibyte, honest Content-Length", bytes: 8193, multibyte: true, contentLength: "8193", expectLog: false, expectZeroPulls: true },
    { name: "8192 multibyte, low declared Content-Length", bytes: 8192, multibyte: true, contentLength: "10", expectLog: true },
    { name: "8193 multibyte, low declared Content-Length", bytes: 8193, multibyte: true, contentLength: "10", expectLog: false },
  ];

  it.each(cases)("$name", async ({ bytes, multibyte, contentLength, expectLog, expectZeroPulls }) => {
    vi.resetModules();
    const { POST } = await import("../src/app/api/csp-report/route");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const payload = makePaddedPayload(bytes, multibyte);
    const chunks = multibyte ? splitNonAsciiChunks(payload) : [payload.subarray(0, 4096), payload.subarray(4096)];
    const obs = makeObservedStream(chunks);

    const headers = new Headers({ "content-type": "application/csp-report", "x-forwarded-for": "198.51.100.1" });
    if (contentLength !== null) headers.set("content-length", contentLength);

    const req = new NextRequest("http://localhost/api/csp-report", {
      method: "POST",
      headers,
      body: obs.stream,
      duplex: "half",
    } as ConstructorParameters<typeof NextRequest>[1]);

    const res = await POST(req);
    expect(res.status).toBe(204);

    if (expectLog) {
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toBe("[csp:report] directive=script-src-elem blocked=https://evil.example");
    } else {
      expect(warn).not.toHaveBeenCalled();
      if (expectZeroPulls) {
        expect(obs.pulls).toBe(0);
      } else {
        expect(obs.cancelled).toBe(true);
      }
    }
  });

  it("declared Content-Length 8193 with tiny valid body performs zero reads and stays silent", async () => {
    vi.resetModules();
    const { POST } = await import("../src/app/api/csp-report/route");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const tiny = new TextEncoder().encode(VALID_PREFIX);
    const obs = makeObservedStream([tiny]);
    const req = new NextRequest("http://localhost/api/csp-report", {
      method: "POST",
      headers: { "content-length": "8193", "x-forwarded-for": "198.51.100.2" },
      body: obs.stream,
      duplex: "half",
    } as ConstructorParameters<typeof NextRequest>[1]);

    const res = await POST(req);
    expect(res.status).toBe(204);
    expect(obs.pulls).toBe(0);
    expect(warn).not.toHaveBeenCalled();
  });

  it("oversized stream with hanging cancel callback still finishes promptly and silently", async () => {
    vi.resetModules();
    const { POST } = await import("../src/app/api/csp-report/route");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const payload = makePaddedPayload(8193, false);
    const obs = makeObservedStream([payload.subarray(0, 4096), payload.subarray(4096)], { neverSettleCancel: true });
    const req = new NextRequest("http://localhost/api/csp-report", {
      method: "POST",
      headers: { "x-forwarded-for": "198.51.100.3" },
      body: obs.stream,
      duplex: "half",
    } as ConstructorParameters<typeof NextRequest>[1]);

    const res = await Promise.race([
      POST(req),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("POST hung on cancel")), 500)),
    ]);
    expect(res.status).toBe(204);
    expect(obs.cancelled).toBe(true);
    expect(warn).not.toHaveBeenCalled();
  });

  it("reader errors and empty body return 204 and stay silent", async () => {
    vi.resetModules();
    const { POST } = await import("../src/app/api/csp-report/route");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const errObs = makeObservedStream([new TextEncoder().encode('{"csp-report":')], { errorAfterFirst: true });
    const errReq = new NextRequest("http://localhost/api/csp-report", {
      method: "POST",
      headers: { "x-forwarded-for": "198.51.100.4" },
      body: errObs.stream,
      duplex: "half",
    } as ConstructorParameters<typeof NextRequest>[1]);
    expect((await POST(errReq)).status).toBe(204);

    const emptyReq = new NextRequest("http://localhost/api/csp-report", {
      method: "POST",
      headers: { "x-forwarded-for": "198.51.100.5" },
    });
    expect((await POST(emptyReq)).status).toBe(204);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("Item 2: /api/csp-report per-visitor rate limiting", () => {
  it("allows 60/min per IP, isolates IPs, counts malformed/excessive reports, and recovers at +60000ms", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-20T12:00:00.000Z"));
    vi.resetModules();

    const { POST } = await import("../src/app/api/csp-report/route");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const makeValidReq = (ip?: string) => {
      const obs = makeObservedStream([new TextEncoder().encode(VALID_PREFIX)]);
      const headers = new Headers();
      if (ip) headers.set("x-forwarded-for", ip);
      return {
        obs,
        req: new NextRequest("http://localhost/api/csp-report", {
          method: "POST",
          headers,
          body: obs.stream,
          duplex: "half",
        } as ConstructorParameters<typeof NextRequest>[1]),
      };
    };

    for (let i = 0; i < 60; i++) {
      const { req } = makeValidReq("203.0.113.10");
      expect((await POST(req)).status).toBe(204);
    }
    expect(warn).toHaveBeenCalledTimes(60);

    // 61st from same IP: 204, no read, no log.
    const blocked = makeValidReq("203.0.113.10");
    expect((await POST(blocked.req)).status).toBe(204);
    expect(blocked.obs.pulls).toBe(0);
    expect(warn).toHaveBeenCalledTimes(60);

    // Another IP logs immediately.
    const other = makeValidReq("203.0.113.11");
    expect((await POST(other.req)).status).toBe(204);
    expect(warn).toHaveBeenCalledTimes(61);

    // First IP recovers at exactly +60,000 ms.
    vi.advanceTimersByTime(60_000);
    const recovered = makeValidReq("203.0.113.10");
    expect((await POST(recovered.req)).status).toBe(204);
    expect(warn).toHaveBeenCalledTimes(62);

    // Missing address shares one fallback bucket.
    for (let i = 0; i < 60; i++) {
      const { req } = makeValidReq(undefined);
      expect((await POST(req)).status).toBe(204);
    }
    expect(warn).toHaveBeenCalledTimes(122);
    const fallbackBlocked = makeValidReq(undefined);
    expect((await POST(fallbackBlocked.req)).status).toBe(204);
    expect(fallbackBlocked.obs.pulls).toBe(0);
    expect(warn).toHaveBeenCalledTimes(122);

    // Malformed & excessive reports also count against the quota.
    for (let i = 0; i < 30; i++) {
      const badReq = new NextRequest("http://localhost/api/csp-report", {
        method: "POST",
        headers: { "x-forwarded-for": "203.0.113.12" },
        body: "not-json",
      });
      expect((await POST(badReq)).status).toBe(204);
    }
    for (let i = 0; i < 30; i++) {
      const bigObs = makeObservedStream([makePaddedPayload(8193, false)]);
      const bigReq = new NextRequest("http://localhost/api/csp-report", {
        method: "POST",
        headers: { "x-forwarded-for": "203.0.113.12" },
        body: bigObs.stream,
        duplex: "half",
      } as ConstructorParameters<typeof NextRequest>[1]);
      expect((await POST(bigReq)).status).toBe(204);
    }
    const afterBad = makeValidReq("203.0.113.12");
    expect((await POST(afterBad.req)).status).toBe(204);
    expect(afterBad.obs.pulls).toBe(0);
    expect(warn).toHaveBeenCalledTimes(122);
  });
});

describe("Item 2: readBoundedText utility on synthetic Response", () => {
  it("reads exact 65536-byte limit completely and rejects 65537 bytes without exposing partial data", async () => {
    const { readBoundedText } = await import("../src/lib/server/readBoundedText");
    const cap = 65536;
    const exactBytes = new TextEncoder().encode("a".repeat(cap));
    const okRes = new Response(exactBytes);
    const ok = await readBoundedText(okRes, cap);
    expect(ok).toEqual({ ok: true, text: "a".repeat(cap) });

    const overObs = makeObservedStream([
      new TextEncoder().encode("b".repeat(cap)),
      new TextEncoder().encode("c"),
    ]);
    const overRes = new Response(overObs.stream);
    const tooLarge = await readBoundedText(overRes, cap);
    expect(tooLarge).toEqual({ ok: false, reason: "too_large" });
    expect("text" in tooLarge).toBe(false);
    expect(overObs.cancelled).toBe(true);
  });

  it("handles small forged Content-Length with streaming overflow, missing length, and distinct read errors", async () => {
    const { readBoundedText } = await import("../src/lib/server/readBoundedText");
    const cap = 65536;

    const forgedObs = makeObservedStream([
      new TextEncoder().encode("x".repeat(40000)),
      new TextEncoder().encode("y".repeat(30000)),
    ]);
    const forgedRes = new Response(forgedObs.stream, { headers: { "content-length": "100" } });
    const forgedOut = await readBoundedText(forgedRes, cap);
    expect(forgedOut).toEqual({ ok: false, reason: "too_large" });
    expect(forgedObs.cancelled).toBe(true);

    const noLenObs = makeObservedStream([
      new TextEncoder().encode("x".repeat(40000)),
      new TextEncoder().encode("y".repeat(30000)),
    ]);
    const noLenRes = new Response(noLenObs.stream);
    const noLenOut = await readBoundedText(noLenRes, cap);
    expect(noLenOut).toEqual({ ok: false, reason: "too_large" });
    expect(noLenObs.cancelled).toBe(true);

    const errObs = makeObservedStream([new TextEncoder().encode("ok")], { errorAfterFirst: true });
    const errRes = new Response(errObs.stream);
    await expect(readBoundedText(errRes, cap)).rejects.toThrow("synthetic read failure");
  });
});
