import { describe, expect, it } from "vitest";
import { barFloorMinor } from "./bar-floor";

describe("barFloorMinor", () => {
  it("is about €5 in minor units, whatever the currency's decimals", () => {
    expect(barFloorMinor("EUR")).toBe(500);
    expect(barFloorMinor("PLN")).toBe(2000);
    expect(barFloorMinor("JPY")).toBe(1000);
    expect(barFloorMinor("KWD")).toBe(2000);
  });

  it("is one whole unit for a code it doesn't know", () => {
    expect(barFloorMinor("CRD")).toBe(100);
  });
});
