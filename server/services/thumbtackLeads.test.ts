import { describe, expect, it, vi } from "vitest";
vi.mock("../db", () => ({ getDb: vi.fn(async () => null) }));
import { isThumbtackDirectLead, leadMessage, parseThumbtackDirectLead } from "./thumbtackLeads";

const body = `PB

Philip B.
Direct lead

Heating System Installation or Replacement

East Orange, NJ 07017

Dates: Dec 2-8
Open to other dates you suggest

You can call this customer after you reply.

Base Price

Property type: House

Service needed: Remove old heating system

Fuel source: Natural gas

Type of heating system: Furnace

View direct lead`;

describe("Thumbtack direct leads", () => {
  it("only treats Thumbtack 'New direct lead' emails as leads", () => {
    expect(isThumbtackDirectLead("Thumbtack <no-reply@thumbtack.com>", "🎉 New direct lead! Philip B.")).toBe(true);
    expect(isThumbtackDirectLead("no-reply@thumbtack.com", "Customer S. D. needs Thermostat Installation in Ramsey, NJ")).toBe(false);
    expect(isThumbtackDirectLead("someone@gmail.com", "New direct lead! Fake")).toBe(false);
  });
  it("reads name, service, town, dates and details", () => {
    const t = parseThumbtackDirectLead("🎉 New direct lead! Philip B.", body)!;
    expect(t.name).toBe("Philip B.");
    expect(t.service).toBe("Heating System Installation or Replacement");
    expect(t.location).toBe("East Orange, NJ 07017");
    expect(t.zip).toBe("07017");
    expect(t.dates).toBe("Dec 2-8");
    expect(t.details).toContain("Type of heating system: Furnace");
    expect(leadMessage(t)).toContain("Needs: Heating System Installation or Replacement");
  });
  it("still saves the name when the layout changes", () => {
    const t = parseThumbtackDirectLead("New direct lead! Maria G.", "something else entirely");
    expect(t?.name).toBe("Maria G.");
    expect(t?.service).toBeNull();
  });
});
