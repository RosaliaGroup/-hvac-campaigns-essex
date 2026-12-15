import { describe, expect, it } from "vitest";
import {
  categorizeProspect, isDirectBusinessEmail, isExcludedProspect,
  isVerifiedProspect, normalizeProspectEmail,
} from "./outreachProspectRules";

describe("HVAC prospect qualification", () => {
  it("normalizes email and rejects malformed addresses", () => {
    expect(normalizeProspectEmail("  Ana@Example.COM ")).toBe("ana@example.com");
    expect(normalizeProspectEmail("not-an-email")).toBeNull();
  });
  it("excludes generic and automated mailboxes", () => {
    for (const address of ["info@example.com", "no-reply@example.com", "leasing@example.com", "postmaster@example.com"]) {
      expect(isDirectBusinessEmail(address)).toBe(false);
    }
    expect(isDirectBusinessEmail("jane.doe@example.com")).toBe(true);
  });
  it("excludes blocked names and companies", () => {
    expect(isExcludedProspect({ name: "Gabriel Lopez", company: "ABC", email: "gabriel@abc.com" })).toBe(true);
    expect(isExcludedProspect({ name: "Jane Doe", company: "Giga Holdings", email: "jane@giga.com" })).toBe(true);
    for (const company of ["Ingerman", "Turner Construction Company", "OmniBuild", "Omni Build Inc", "CJS Builders"]) {
      expect(isExcludedProspect({ name: "Pat Lee", company, email: "pat@example-co.com" })).toBe(true);
    }
    expect(isExcludedProspect({ name: "Pat Lee", company: "Acme", email: "plee@tcco.com" })).toBe(true);
    expect(isExcludedProspect({ name: "Pat Turner", company: "Acme Realty", email: "pturner@acmerealty.com" })).toBe(false);
  });
  it("requires named verified business contacts with public evidence", () => {
    const candidate = { name: "Jane Doe", title: "Property Manager", company: "North NJ Properties", email: "jane@northnj.com", verificationUrl: "https://northnj.com/team" };
    expect(isVerifiedProspect(candidate)).toBe(true);
    expect(isVerifiedProspect({ ...candidate, verificationUrl: "" })).toBe(false);
    expect(isVerifiedProspect({ ...candidate, title: "" })).toBe(false);
  });
  it("categorizes contacts from their actual roles", () => {
    expect(categorizeProspect("HOA Community Manager")).toBe("HOA/Community Manager");
    expect(categorizeProspect("Chief Building Engineer")).toBe("Facilities/Engineering");
    expect(categorizeProspect("Property Manager")).toBe("Property Manager");
    expect(categorizeProspect("Commercial Broker")).toBe("Broker/Agent");
    expect(categorizeProspect("Development Director")).toBe("Developer");
  });
});

import { isPublicBidEntity as isPublic } from "./outreachProspectRules";
describe("public bodies and schools (public bidding)", () => {
  it.each([
    ["jsmith@essexcountynj.gov", "Essex County"],
    ["jsmith@state.nj.us", "NJ Department of Treasury"],
    ["jsmith@westorange.k12.nj.us", "West Orange"],
    ["jsmith@montclair.edu", "Montclair State University"],
    ["jsmith@wops.org", "West Orange Public Schools"],
    ["jsmith@twp.example.org", "Township of Livingston"],
    ["jsmith@nhha.org", "Newark Housing Authority"],
    ["jsmith@school.org", "Seton Hall Preparatory School"],
    ["jsmith@ccm.org", "County College of Morris"],
  ])("%s / %s is excluded", (email, company) => {
    expect(isPublic({ email, company })).toBe(true);
  });
  it.each([
    ["jsmith@acmeproperties.com", "Acme Properties LLC"],
    ["ops@hiltonnewark.com", "Hilton Newark Penn Station"],
    ["fm@stbarnabas.org", "Saint Barnabas Medical Center"],
    ["jdoe@prologis.com", "Prologis"],
  ])("%s / %s is allowed", (email, company) => {
    expect(isPublic({ email, company })).toBe(false);
  });
});

import { isOutsideServiceArea } from "./outreachProspectRules";
describe("isOutsideServiceArea (NJ only)", () => {
  it("flags a New York address with no NJ marker", () => {
    expect(isOutsideServiceArea({ company: "LyvWell Apartments", evidence: "Nadejda Bujor, Property Manager, 15 Cliff Street, New York, New York 10038" })).toBe(true);
    expect(isOutsideServiceArea({ company: "Acme", evidence: "Office: 100 Main St, Brooklyn, NY 11201" })).toBe(true);
  });
  it("keeps NJ prospects, including ones that also mention New York", () => {
    expect(isOutsideServiceArea({ company: "Gold Coast Mgmt", evidence: "3312 Hudson Ave, Union City, NJ 07087" })).toBe(false);
    expect(isOutsideServiceArea({ company: "Tri-State Realty", evidence: "Offices in New York and Newark, New Jersey" })).toBe(false);
  });
  it("does nothing when there is no location text", () => {
    expect(isOutsideServiceArea({ company: "Blau & Berg", evidence: "Jane Doe, Property Manager, jane@blauberg.com" })).toBe(false);
  });
});
