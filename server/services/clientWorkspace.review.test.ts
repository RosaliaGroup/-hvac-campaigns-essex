import { describe, expect, it } from "vitest";
import { clientView, type WorkspacePropertyDetail } from "./clientWorkspace";

const rev = (on: boolean) => ({ approvedAt: on ? "2026-12-15T20:00:00.000Z" : null, approvedBy: on ? "Daniel Perez" : null, pmNote: "team only" });
const base: WorkspacePropertyDetail = {
  id: 1, accountId: 1, name: "Waldo Lofts", address: null, accessInstructions: null, notes: null, matchTerms: ["waldo"],
  contacts: [], documents: [], estimates: [], messages: [],
  items: [
    { id: 1, number: 1, title: "Pump #2", description: null, ballInCourt: null, status: "urgent", matchTerms: [], openedAt: "", closedAt: null, messageIds: [], ...rev(true) },
    { id: 2, number: 2, title: "Draft", description: null, ballInCourt: null, status: "open", matchTerms: [], openedAt: "", closedAt: null, messageIds: [], ...rev(false) },
  ],
  visits: [
    { id: 10, visitDate: "2026-12-15", title: "Site visit", notes: null, people: "Jhon", photos: [], ...rev(false) },
    { id: 11, visitDate: "2026-12-10", title: "Test", notes: null, people: null, photos: [], ...rev(true) },
  ],
  photos: [
    { id: 100, visitId: 10, itemId: null, caption: null, createdAt: "", url: null },
    { id: 101, visitId: 11, itemId: null, caption: null, createdAt: "", url: null },
    { id: 102, visitId: null, itemId: null, caption: null, createdAt: "", url: null },
  ],
  punch: [{ id: 5, title: "Label valves", location: null, status: "open", notes: null, createdAt: "", closedAt: null, ...rev(false) }],
  activity: [{ at: "", kind: "visit", text: "Site visit" }, { at: "", kind: "email", text: "x" }],
};

describe("clientView (Ana, Dec 15 2026: the project manager approves before the client sees it)", () => {
  const v = clientView(base);
  it("keeps only approved items, visits and punch", () => {
    expect(v.items.map((i) => i.id)).toEqual([1]);
    expect(v.visits.map((x) => x.id)).toEqual([11]);
    expect(v.punch).toEqual([]);
  });
  it("shows only photos of approved visits", () => {
    expect(v.photos.map((p) => p.id)).toEqual([101]);
  });
  it("never shows the project manager's notes or name to the client", () => {
    expect(v.items[0].pmNote).toBeNull();
    expect(v.items[0].approvedBy).toBeNull();
  });
  it("drops item and visit activity that could reveal unapproved work", () => {
    expect(v.activity.map((a) => a.kind)).toEqual(["email"]);
  });
});
