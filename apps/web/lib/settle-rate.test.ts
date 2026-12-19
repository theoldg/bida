import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetSettleIn, keepSettleIn, settleIn, wantsFresh } from "./settle-rate";

beforeEach(() => {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("settleIn", () => {
  it("is the group's own currency until something is picked", () => {
    expect(settleIn("g1", "EUR")).toEqual({ currency: "EUR", rates: {} });
  });

  it("keeps each group's pick and rates apart, and forgets one with its group", () => {
    keepSettleIn("g1", { currency: "PLN", rates: { PLN: { rate: "0.2345", source: "fetched", day: "2026-12-19" } } });
    keepSettleIn("g2", { currency: "USD", rates: { USD: { rate: "0.95", source: "typed", day: "2026-12-01" } } });
    expect(settleIn("g1", "EUR").currency).toBe("PLN");
    expect(settleIn("g2", "EUR").rates.USD?.source).toBe("typed");
    forgetSettleIn("g1");
    expect(settleIn("g1", "EUR")).toEqual({ currency: "EUR", rates: {} });
    expect(settleIn("g2", "EUR").currency).toBe("USD");
  });

  it("falls back to the group's currency when the pick has no usable rate", () => {
    keepSettleIn("g1", { currency: "PLN", rates: { PLN: { rate: "nope", source: "fetched", day: "2026-12-19" } } });
    expect(settleIn("g1", "EUR")).toEqual({ currency: "EUR", rates: {} });
    localStorage.setItem("bida.settle", "{broken");
    expect(settleIn("g1", "EUR")).toEqual({ currency: "EUR", rates: {} });
  });
});

describe("wantsFresh", () => {
  it("asks again for a rate from an earlier day, never for a typed one", () => {
    expect(wantsFresh(undefined, "2026-12-19")).toBe(true);
    expect(wantsFresh({ rate: "0.2", source: "fetched", day: "2026-12-19" }, "2026-12-19")).toBe(false);
    expect(wantsFresh({ rate: "0.2", source: "fetched", day: "2026-12-18" }, "2026-12-19")).toBe(true);
    expect(wantsFresh({ rate: "0.2", source: "copied", day: "2026-12-18" }, "2026-12-19")).toBe(true);
    expect(wantsFresh({ rate: "0.2", source: "typed", day: "2026-11-01" }, "2026-12-19")).toBe(false);
  });
});
