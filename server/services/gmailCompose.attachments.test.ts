import { describe, expect, it } from "vitest";
import { composeMimeWithAttachments } from "./gmailCompose";

const decode = (raw: string) => Buffer.from(raw, "base64url").toString("utf8");

describe("composeMimeWithAttachments", () => {
  it("builds multipart/mixed with the body and a base64 file", () => {
    const pdf = Buffer.from("%PDF-1.4 test").toString("base64");
    const m = decode(composeMimeWithAttachments("dan@example.com", "Form", "Hi Danny", [{ fileName: "Reference Form.pdf", mimeType: "application/pdf", dataBase64: pdf }], "sales@mechanicalenterprise.com"));
    expect(m).toMatch(/Content-Type: multipart\/mixed; boundary="mx_/);
    expect(m).toMatch(/Content-Type: application\/pdf; name="=\?UTF-8\?B\?/);
    expect(m).toContain("Content-Disposition: attachment;");
    expect(m).toContain(pdf);
    expect(m).toContain(Buffer.from("Hi Danny").toString("base64"));
  });
  it("keeps the signature as an html alternative", () => {
    const m = decode(composeMimeWithAttachments("a@b.co", "S", "Body", [{ fileName: "x.txt", dataBase64: Buffer.from("x").toString("base64") }], undefined, "<b>Sig</b>"));
    expect(m).toMatch(/multipart\/alternative/);
    expect(m).toMatch(/text\/html/);
  });
  it("rejects header injection and empty files", () => {
    expect(() => composeMimeWithAttachments("a@b.co", "S\nBcc: x@y.z", "B", [{ fileName: "x", dataBase64: "eA==" }])).toThrow();
    expect(() => composeMimeWithAttachments("a@b.co", "S", "B", [{ fileName: "x", dataBase64: "" }])).toThrow();
  });
});
