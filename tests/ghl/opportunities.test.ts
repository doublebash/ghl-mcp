import { afterEach, describe, expect, it } from "vitest";
import { getOpportunities } from "../../src/ghl/opportunities.js";
import { scanPages } from "../../src/ghl/pagination.js";
import { daysFromNow, stubGhl, TEST_ENV } from "../helpers/stubGhl.js";

let stub: ReturnType<typeof stubGhl>;
afterEach(() => stub?.restore());

const SEARCH = "/opportunities/search";

/** A page of `n` opportunities, with a nextPageUrl unless it's the last. */
function page(ids: string[], hasNext: boolean, extra: Record<string, unknown> = {}) {
  return {
    opportunities: ids.map((id) => ({ id, ...extra })),
    meta: { nextPageUrl: hasNext ? "https://example.com/next" : null },
  };
}

describe("pagination", () => {
  it("walks every page until nextPageUrl is null", async () => {
    stub = stubGhl({
      [SEARCH]: (call) => {
        const p = Number(call.query.get("page"));
        if (p === 1) return page(["a", "b"], true);
        if (p === 2) return page(["c"], true);
        return page(["d"], false);
      },
    });

    const { items: result } = await getOpportunities(TEST_ENV);
    expect(result.map((o) => o.id)).toEqual(["a", "b", "c", "d"]);
    expect(stub.calls.length).toBe(3);
  });

  it("stops on an empty page even if GHL still claims there is a next one", async () => {
    stub = stubGhl({
      [SEARCH]: (call) =>
        Number(call.query.get("page")) === 1 ? page(["a"], true) : page([], true),
    });

    const { items: result } = await getOpportunities(TEST_ENV);
    expect(result.map((o) => o.id)).toEqual(["a"]);
    expect(stub.calls.length).toBe(2);
  });

  const opts = { keyOf: (x: { id: number }) => String(x.id), maxItems: 500, maxPages: 25 };

  it("stops at the record cap and admits it is incomplete", async () => {
    let n = 0;
    const scan = await scanPages(async () => ({ items: [{ id: (n += 1) }] }), { ...opts, maxItems: 5 });
    expect(scan.items).toHaveLength(5);
    expect(scan.complete).toBe(false);
  });

  // With tiny pages a record cap alone would allow hundreds of round-trips.
  it("stops at the page budget and admits it is incomplete", async () => {
    let n = 0;
    const scan = await scanPages(async () => ({ items: [{ id: (n += 1) }] }), opts);
    expect(n).toBe(25);
    expect(scan.complete).toBe(false);
  });

  it("does not loop or double-count when the upstream ignores paging", async () => {
    let n = 0;
    const scan = await scanPages(async () => ((n += 1), { items: [{ id: 1 }, { id: 2 }] }), opts);
    expect(n).toBe(2);
    expect(scan.items).toHaveLength(2);
    expect(scan.complete).toBe(false);
  });

  it("asks for full pages and for open deals unless told otherwise", async () => {
    stub = stubGhl({ [SEARCH]: page([], false) });
    await getOpportunities(TEST_ENV);
    await getOpportunities(TEST_ENV, { status: "all" });
    expect(stub.calls.map((c) => c.query.get("limit"))).toEqual(["100", "100"]);
    expect(stub.calls.map((c) => c.query.get("status"))).toEqual(["open", "all"]);
  });

  it("passes filters through as GHL's snake_case query parameters", async () => {
    stub = stubGhl({ [SEARCH]: page([], false) });
    await getOpportunities(TEST_ENV, {
      pipelineId: "pipe1",
      stageId: "stage2",
      status: "open",
      assignedTo: "user456",
    });

    const call = stub.only();
    expect(call.query.get("location_id")).toBe("loc123");
    expect(call.query.get("pipeline_id")).toBe("pipe1");
    expect(call.query.get("pipeline_stage_id")).toBe("stage2");
    expect(call.query.get("status")).toBe("open");
    expect(call.query.get("assigned_to")).toBe("user456");
  });
});

describe("client-side value filters", () => {
  const deals = {
    opportunities: [
      { id: "small", monetaryValue: 100 },
      { id: "medium", monetaryValue: 5000 },
      { id: "large", monetaryValue: 50000 },
      { id: "unvalued" },
    ],
    meta: { nextPageUrl: null },
  };

  it("filters by minValue, treating a missing value as zero", async () => {
    stub = stubGhl({ [SEARCH]: deals });
    const { items: result } = await getOpportunities(TEST_ENV, { minValue: 1000 });

    expect(result.map((o) => o.id)).toEqual(["medium", "large"]);
  });

  it("filters by a min/max band", async () => {
    stub = stubGhl({ [SEARCH]: deals });
    const { items: result } = await getOpportunities(TEST_ENV, { minValue: 1000, maxValue: 10000 });

    expect(result.map((o) => o.id)).toEqual(["medium"]);
  });
});

describe("staleDays", () => {
  it("keeps only deals whose last activity predates the cutoff", async () => {
    stub = stubGhl({
      [SEARCH]: {
        opportunities: [
          { id: "quiet", lastActivityDate: daysFromNow(-120) },
          { id: "active", lastActivityDate: daysFromNow(-3) },
        ],
        meta: { nextPageUrl: null },
      },
    });

    const { items: result } = await getOpportunities(TEST_ENV, { staleDays: 90 });
    expect(result.map((o) => o.id)).toEqual(["quiet"]);
  });

  it("falls back through updatedAt and createdAt", async () => {
    stub = stubGhl({
      [SEARCH]: {
        opportunities: [
          { id: "by-updated", updatedAt: daysFromNow(-120) },
          { id: "by-created", createdAt: daysFromNow(-200) },
          { id: "recent-update", updatedAt: daysFromNow(-1) },
        ],
        meta: { nextPageUrl: null },
      },
    });

    const { items: result } = await getOpportunities(TEST_ENV, { staleDays: 90 });
    expect(result.map((o) => o.id)).toEqual(["by-updated", "by-created"]);
  });

  it("excludes deals with no date at all rather than calling them stale", async () => {
    stub = stubGhl({
      [SEARCH]: {
        opportunities: [{ id: "undated" }, { id: "quiet", lastActivityDate: daysFromNow(-120) }],
        meta: { nextPageUrl: null },
      },
    });

    const { items: result } = await getOpportunities(TEST_ENV, { staleDays: 90 });
    expect(result.map((o) => o.id)).toEqual(["quiet"]);
  });

  it("excludes deals whose date is unparseable", async () => {
    stub = stubGhl({
      [SEARCH]: {
        opportunities: [{ id: "junk", lastActivityDate: "ages ago" }],
        meta: { nextPageUrl: null },
      },
    });

    expect((await getOpportunities(TEST_ENV, { staleDays: 90 })).items).toEqual([]);
  });
});
