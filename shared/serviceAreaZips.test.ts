import { describe, expect, it } from "vitest";
import { isZipInServiceArea, normalizeZip, zipFromFormMessage } from "./serviceAreaZips";

describe("service area ZIPs", () => {
  it("accepts ZIPs near Newark", () => {
    for (const z of ["07105", "07102", "07039", "07017", "07030"]) expect(isZipInServiceArea(z)).toBe(true);
  });
  it("rejects South Jersey, far North Jersey and out of state", () => {
    expect(isZipInServiceArea("08080")).toBe(false); // Sewell (Rose Ciros lead, Dec 14)
    expect(isZipInServiceArea("07430")).toBe(false); // Mahwah, 24.6 mi
    expect(isZipInServiceArea("10001")).toBe(false); // NYC
  });
  it("returns null when there is no ZIP to judge", () => {
    expect(isZipInServiceArea("")).toBeNull();
    expect(isZipInServiceArea("0710")).toBeNull();
    expect(normalizeZip(" 07105-1234 ")).toBe("07105");
  });
  it("reads the ZIP line the inline form writes", () => {
    const msg = "Inline lead capture\nPage: blog:nj-hvac-rebate-income-limits-2026\nVariant: rebate\nService: Rebate Consultation\nZIP: 08080";
    expect(zipFromFormMessage(msg)).toBe("08080");
    expect(zipFromFormMessage("ZIP: not provided")).toBeNull();
  });
});
