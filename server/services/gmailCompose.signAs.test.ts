import { describe, it, expect } from "vitest";
import { replaceOwnerName } from "./gmailCompose";

describe("replaceOwnerName", () => {
  it("swaps Ana's name for the hub signer", () => {
    expect(replaceOwnerName("<div><b>Ana Haynes</b><br>Mechanical Enterprise</div>", "Mechanical Enterprise Assistant"))
      .toBe("<div><b>Mechanical Enterprise Assistant</b><br>Mechanical Enterprise</div>");
    expect(replaceOwnerName("Ana B Perez | (862) 419-1763", "Mechanical Enterprise Assistant"))
      .toBe("Mechanical Enterprise Assistant | (862) 419-1763");
    expect(replaceOwnerName("Ana&nbsp;B.&nbsp;Perez", "X")).toBe("X");
  });
  it("leaves other text alone", () => {
    expect(replaceOwnerName("Anaheim office, Banana", "X")).toBe("Anaheim office, Banana");
  });
});
