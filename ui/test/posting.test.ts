import { describe, expect, test } from "bun:test";
import { postingBlocks, textLang } from "../src/lib/posting.ts";

describe("a posting's text", () => {
  test("draws its plain-text lists as lists, with no marker left in the words", () => {
    const text = "About the role\nWe are looking for an analyst.\n\nWhat you will do:\n- Build and maintain dashboards\n- Write SQL\n* Present findings\n\nApply by Friday.";
    expect(postingBlocks(text)).toEqual([
      { kind: "text", text: "About the role\nWe are looking for an analyst." },
      { kind: "text", text: "What you will do:" },
      { kind: "list", items: ["Build and maintain dashboards", "Write SQL", "Present findings"] },
      { kind: "text", text: "Apply by Friday." },
    ]);
  });

  test("keeps a hyphen inside a line, and a list that follows a line with no blank between", () => {
    expect(postingBlocks("Full-time role - Riyadh\nYou will:\n- own the data model\r\n- ship reports")).toEqual([
      { kind: "text", text: "Full-time role - Riyadh\nYou will:" },
      { kind: "list", items: ["own the data model", "ship reports"] },
    ]);
  });

  test("an Arabic list keeps its items whole", () => {
    expect(postingBlocks("المهام:\n• تحليل البيانات\n• إعداد التقارير")).toEqual([
      { kind: "text", text: "المهام:" },
      { kind: "list", items: ["تحليل البيانات", "إعداد التقارير"] },
    ]);
  });

  test("is in the language most of its letters are written in", () => {
    expect(textLang("We are looking for an analyst in Riyadh.")).toBe("en");
    expect(textLang("نبحث عن محلل بيانات في الرياض لفريق Example Co.")).toBe("ar");
    expect(textLang("Data Analyst محلل")).toBe("en");
  });
});
