import { describe, expect, it } from "vitest";
import { isNewAccountPassword } from "../../server/core/auth";

describe("账号密码规则", () => {
  it("允许常见英文符号", () => {
    expect(isNewAccountPassword("Aa123456!")).toBe(true);
    expect(isNewAccountPassword("abc_123#XY")).toBe(true);
  });

  it("拒绝空格、中文和过短密码", () => {
    expect(isNewAccountPassword("Aa 123456")).toBe(false);
    expect(isNewAccountPassword("密码123456")).toBe(false);
    expect(isNewAccountPassword("Aa1!")).toBe(false);
  });
});
