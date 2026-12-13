import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
import { m12Fixture, type Arrived, type M12Fixture } from "./helpers/stage2CardFixture";
import { AgentMissionCardBody } from "../src/components/mission/AgentMissionCard";
import type { LiveData } from "../src/lib/agentMission/stage2/livePoller";

const P1: Arrived = { v: 2, c: 12, r: 0 };

let fx: M12Fixture;
beforeAll(async () => { fx = await m12Fixture(); }, 120_000);

const body = (view: ReturnType<M12Fixture["view"]>, live?: LiveData | null) =>
  renderToStaticMarkup(createElement(AgentMissionCardBody, { view, isGuest: false, ...(live !== undefined ? { live } : {}) }));

const element = (html: string, testid: string): string =>
  new RegExp(`<[a-z]+[^>]*data-testid="${testid}"[^>]*>[\\s\\S]*?</(?:span|div|p)>`).exec(html)?.[0] ?? "";

describe("DT-20261213-sheet-next PR-5 (#833 P2): sr-only fallback line on AgentMissionCard", () => {
  it("1. totalRows=0 and collectLineAr=null renders «نجمع نتائج طلبك»; COUNTER: totalRows=5 renders «نجمع ٥ صفوف»; COUNTER: liveProgress+collectLineAr uses agent-started-line-phone", async () => {
    const baseView = fx.view(P1, "executing");

    const zeroHtml = body({ ...baseView, totalRows: 0, totalRowsAr: "٠ صفوف", collectLineAr: null });
    expect(element(zeroHtml, "agent-started-line")).toContain("نجمع نتائج طلبك");

    const fiveHtml = body({ ...baseView, totalRows: 5, totalRowsAr: "٥ صفوف", collectLineAr: null });
    const fiveLine = element(fiveHtml, "agent-started-line");
    expect(fiveLine).toContain("نجمع ٥ صفوف");
    expect(fiveLine).not.toContain("نجمع نتائج طلبك");

    const live = await fx.live(P1, "running");
    const liveHtml = body(baseView, live);
    expect(element(liveHtml, "agent-started-line-phone")).toContain(">نجمع العناصر<");
  });
});
