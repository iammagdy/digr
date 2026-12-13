import { beforeAll } from "vitest";
import { setNoCallerPlainForTests } from "../../src/lib/server/spendGate/paidCaller";

/** PR-B5: the shared test setup. The suites written before PR-B5 call the website senders below their entry routes with no caller; they keep running the sends they always tested (see paidCaller.ts TEST-ONLY SEAM). The trial suites turn it off. */
beforeAll(() => { setNoCallerPlainForTests(true); });
