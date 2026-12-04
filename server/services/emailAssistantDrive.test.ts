import { describe, expect, it } from "vitest";
import { clientFolderName, destinationFor, drawingLinks, folderSafe, sameAddress, sameClient } from "./emailAssistantDrive";
import { shouldArchive, CATEGORY_LABELS } from "./emailAssistantInbox";

describe("Drive folder matching", () => {
  it("matches Dan's client folders to CRM customer names", () => {
    expect(sameClient("Atlantic Construction", "Atlantic Construction Services INC")).toBe(true);
    expect(sameClient("Modern Building Group LLC", "Modern Building Group LLC")).toBe(true);
    expect(sameClient("Level Construction", "Atlantic Construction Services INC")).toBe(false);
  });
  it("matches job folders by house number and street", () => {
    expect(sameAddress("255 E 77th St New York, NY 10075", "255 East 77th St, New York, NY")).toBe(true);
    expect(sameAddress("59W 21th St New York NY", "255 East 77th St")).toBe(false);
    expect(sameAddress("2151 - 131 1st Ave New York NY", "131 1st Ave, New York")).toBe(true);
  });
  it("makes safe folder names", () => {
    expect(folderSafe('A/B: "C"')).toBe("A B C");
    expect(clientFolderName("Atlantic Construction Services INC")).toBe("Atlantic Construction Services");
  });
});

describe("where an attachment goes", () => {
  it("routes mechanical sheets, full sets and photos", () => {
    expect(destinationFor({ filename: "MEP 255 e 77th St NY.pdf", mimeType: "application/pdf", size: 5e6 })).toBe("mechanical");
    expect(destinationFor({ filename: "M-101 HVAC Plan.pdf", mimeType: "application/pdf", size: 1e6 })).toBe("mechanical");
    expect(destinationFor({ filename: "26-11-23_S&S-NYC_Combined-Bid-Set.pdf", mimeType: "application/pdf", size: 3e7 })).toBe("architectural");
    expect(destinationFor({ filename: "IMG_2312.jpeg", mimeType: "image/jpeg", size: 2e6 })).toBe("photos");
  });
  it("routes COIs, contracts, estimates, invoices and submittals", () => {
    const pdf = (filename: string) => ({ filename, mimeType: "application/pdf", size: 2e5 });
    expect(destinationFor(pdf("09252026 CERT FOR - 5MW Retail Fee Owner LLC.pdf"))).toBe("insurance");
    expect(destinationFor(pdf("acord25 (61).pdf"))).toBe("insurance");
    expect(destinationFor(pdf("Atlantic Con COI.pdf"))).toBe("insurance");
    expect(destinationFor(pdf("W9 Mechanical enterprise.pdf"))).toBe("insurance");
    expect(destinationFor(pdf("Atlantic Construction Services Inc Subcontractor agreement.pdf"))).toBe("contracts");
    expect(destinationFor(pdf("Estimate 2196R1.pdf"))).toBe("estimates");
    expect(destinationFor(pdf("Invoice 1055.pdf"))).toBe("invoices");
    expect(destinationFor(pdf("83_Metropolitan_Ave_HVAC_Submittals_Branded.pdf"))).toBe("submittals");
    expect(destinationFor(pdf("scan0001.pdf"), "insurance_compliance")).toBe("insurance");
    expect(destinationFor(pdf("scan0001.pdf"), "customer_request")).toBe("documents");
    expect(destinationFor(pdf("scan0001.pdf"), "new_bid")).toBe("architectural");
  });
  it("skips logos and signature images", () => {
    expect(destinationFor({ filename: "image001.png", mimeType: "image/png", size: 9000 })).toBe("skip");
    expect(destinationFor({ filename: "invite.ics", mimeType: "text/calendar", size: 2000 })).toBe("skip");
  });
  it("finds shared drawing links but ignores other links", () => {
    const body = "Drawings: https://1drv.ms/b/c/abc/IQC1 and https://www.dropbox.com/s/x/plans.pdf?dl=0. Site: https://example.com";
    expect(drawingLinks(body)).toEqual(["https://1drv.ms/b/c/abc/IQC1", "https://www.dropbox.com/s/x/plans.pdf?dl=0"]);
  });
});

describe("inbox cleanup", () => {
  it("archives only junk, never starred or important mail", () => {
    expect(shouldArchive("marketing_spam")).toBe(true);
    expect(shouldArchive("automated", ["INBOX"])).toBe(true);
    expect(shouldArchive("automated", ["INBOX", "STARRED"])).toBe(false);
    expect(shouldArchive("marketing_spam", ["IMPORTANT"])).toBe(false);
    expect(shouldArchive("new_bid")).toBe(false);
    expect(shouldArchive("customer_request")).toBe(false);
  });
  it("has a label for every category", () => {
    for (const c of ["new_bid", "bid_followup", "customer_request", "service_request", "scheduling", "invoice_payment", "insurance_compliance", "vendor", "internal", "marketing_spam", "automated", "other"])
      expect(CATEGORY_LABELS[c]).toMatch(/^AI\//);
  });
});
