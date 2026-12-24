import { describe, expect, it } from "vitest";
import { collapsed, payerFigures, payerRows, rowOf, rowsToDraft, tapPayer, typePayer, type PayerRows } from "./payer-rows";

const one = { payers: null, payersRest: null, paidBy: "a" };
const rows = (typed: Record<string, number>, rest: string | null): PayerRows => ({ typed, rest });

describe("payerRows", () => {
  it("opens one payer on the rest", () => {
    expect(payerRows(one)).toEqual(rows({}, "a"));
  });

  it("opens payers saved before the rest as figures, nobody on it", () => {
    expect(payerRows({ payers: { a: 400, b: 100 }, payersRest: null, paidBy: "a" }))
      .toEqual(rows({ a: 400, b: 100 }, null));
  });
});

describe("typePayer", () => {
  it("leaves the rest where it is when somebody else types", () => {
    expect(typePayer(rows({}, "a"), "b", 100)).toEqual(rows({ b: 100 }, "a"));
  });

  it("takes whoever types off the rest", () => {
    expect(typePayer(rows({ b: 100 }, "a"), "a", 300)).toEqual(rows({ a: 300, b: 100 }, null));
  });

  it("puts a cleared figure on the rest if nobody is, else out", () => {
    expect(typePayer(rows({ a: 300, b: 100 }, null), "a", 0)).toEqual(rows({ b: 100 }, "a"));
    expect(typePayer(rows({ b: 100 }, "a"), "b", 0)).toEqual(rows({}, "a"));
  });

  it("makes nothing of a zero in a row with no figure", () => {
    expect(typePayer(rows({ a: 300 }, null), "b", 0)).toEqual(rows({ a: 300 }, null));
    expect(typePayer(rows({ b: 1 }, "a"), "a", 0)).toEqual(rows({ b: 1 }, "a"));
  });
});

describe("tapPayer", () => {
  it("takes a typed row out, and whoever is on the rest", () => {
    expect(tapPayer(rows({ b: 100 }, "a"), "b")).toEqual(rows({}, "a"));
    expect(tapPayer(rows({ b: 100 }, "a"), "a")).toEqual(rows({ b: 100 }, null));
  });

  it("gives the rest only when nobody has it", () => {
    expect(tapPayer(rows({ b: 100 }, null), "c")).toEqual(rows({ b: 100 }, "c"));
    expect(tapPayer(rows({}, "a"), "b")).toBe("edit");
  });

  it("moves the rest in two taps", () => {
    const off = tapPayer(rows({}, "a"), "a") as PayerRows;
    expect(tapPayer(off, "b")).toEqual(rows({}, "b"));
  });
});

describe("rowsToDraft", () => {
  it("is one payer while nobody has typed, so a figure typed and cleared changed nothing", () => {
    expect(rowsToDraft(rows({}, "a"), 500, "a")).toEqual(one);
  });

  it("keeps nobody at all as nobody", () => {
    expect(rowsToDraft(rows({}, null), 500, "a")).toEqual({ payers: {}, payersRest: null, paidBy: "a" });
  });

  it("names the largest, the rest counted", () => {
    expect(rowsToDraft(rows({ b: 100 }, "a"), 500, "b").paidBy).toBe("a");
    expect(rowsToDraft(rows({ b: 300 }, "a"), 500, "a").paidBy).toBe("b");
  });

  it("round-trips", () => {
    const r = rows({ b: 100 }, "a");
    const back = payerRows(rowsToDraft(r, 500, "a"));
    expect(back).toEqual(r);
    expect([rowOf(back, "a"), rowOf(back, "b"), rowOf(back, "c")]).toEqual(["rest", "typed", "out"]);
  });
});

describe("collapsed", () => {
  it("is one payer once somebody typed it all over a rest of nothing", () => {
    expect(collapsed({ payers: { b: 500 }, payersRest: "a", paidBy: "b" }, 500))
      .toEqual({ payers: null, payersRest: null, paidBy: "b" });
  });

  it("keeps two who paid", () => {
    const two = { payers: { b: 100 }, payersRest: "a", paidBy: "a" };
    expect(collapsed(two, 500)).toEqual(two);
  });
});

it("moves the rest with the amount", () => {
  const d = { payers: { b: 100 }, payersRest: "a", paidBy: "a" };
  expect(payerFigures(d, 500)).toEqual({ a: 400, b: 100 });
  expect(payerFigures(d, 600)).toEqual({ a: 500, b: 100 });
});
