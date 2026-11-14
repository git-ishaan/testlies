import { expect, it } from "vitest";
import { money } from "../src/format.js";

it("formats money", () => {
  expect(money(1234)).toBe("$12.34");
  expect(money(-5)).toBe("-$0.05");
});
