import { describe, expect, it } from "vitest";
import { forwardResponse } from "./vapiForwardRoute";

describe("forward calls to owner", () => {
  it("returns a Vapi transfer destination to the owner's cell", () => {
    expect(forwardResponse()).toEqual({ destination: { type: "number", number: "+18624239396", message: "" } });
  });
});
