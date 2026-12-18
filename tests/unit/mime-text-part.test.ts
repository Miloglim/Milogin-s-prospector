import { describe, expect, it } from "vitest";
import { preferredTextPart } from "../../src/main/core/mime-text-part";

describe("preferredTextPart", () => {
  it("prefers HTML over plain text in multipart alternatives", () => {
    expect(preferredTextPart({
      type: "multipart/alternative",
      childNodes: [
        { part: "1", type: "text/plain" },
        { part: "2", type: "text/html" },
      ],
    })).toEqual({ part: "2", type: "text/html" });
  });

  it("ignores text attachments and finds nested body parts", () => {
    expect(preferredTextPart({
      type: "multipart/mixed",
      childNodes: [
        { type: "multipart/alternative", childNodes: [
          { part: "1", type: "text/plain", disposition: "attachment", dispositionParameters: { filename: "a.txt" } },
          { part: "2", type: "text/html" },
        ] },
        { part: "3", type: "text/plain", disposition: "attachment", dispositionParameters: { filename: "x.txt" } },
      ],
    })).toEqual({ part: "2", type: "text/html" });
  });

  it("uses part 1 for a single-part text message", () => {
    expect(preferredTextPart({ type: "text/plain" })).toEqual({ part: "1", type: "text/plain" });
  });
});
