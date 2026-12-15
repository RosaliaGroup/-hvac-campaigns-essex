import { describe, expect, it } from "vitest";
import { extractZip, firstZip } from "./serviceArea";

describe("extractZip", () => {
  it("reads labeled ZIPs, including non-NJ ones", () => {
    expect(extractZip("zip_code: 07039")).toBe("07039");
    expect(extractZip("What's your ZIP code? 10001")).toBe("10001");
    expect(extractZip("Postal code - 18017")).toBe("18017");
  });

  it("reads ZIPs after a state", () => {
    expect(extractZip("Where: Newark, NJ 07105")).toBe("07105");
    expect(extractZip("12 Main St, Nyack, NY 10960-1234")).toBe("10960");
  });

  it("reads a bare NJ ZIP", () => {
    expect(extractZip("Lives in 07452, wants a heat pump")).toBe("07452");
  });

  it("ignores phone numbers, BTUs and other numbers", () => {
    expect(extractZip("Call (973) 071-2345")).toBeNull();
    expect(extractZip("call 9730712345")).toBeNull();
    expect(extractZip("needs a 12000 BTU unit, 2 zones")).toBeNull();
    expect(extractZip("installed 1989")).toBeNull();
    expect(extractZip(null)).toBeNull();
  });
});

describe("firstZip", () => {
  it("prefers the first field that has a ZIP", () => {
    expect(firstZip(null, "07017", "Where: Newark, NJ 07105")).toBe("07017");
    expect(firstZip("", "no zip here", "zip: 08816")).toBe("08816");
    expect(firstZip(undefined, null)).toBeNull();
  });
});
