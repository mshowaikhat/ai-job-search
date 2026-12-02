import { describe, expect, test } from "bun:test";
import { postingBlocks, textLang } from "../src/lib/posting.ts";

describe("a posting's text", () => {
  test("draws its plain-text lists as lists and its sub-heads as headings, with no marker left in the words", () => {
    const text = "About the role\nWe are looking for an analyst.\n\nWhat you will do:\n- Build and maintain dashboards\n- Write SQL\n* Present findings\n\nApply by Friday.";
    expect(postingBlocks(text)).toEqual([
      { kind: "heading", text: "About the role" },
      { kind: "text", text: "We are looking for an analyst." },
      { kind: "heading", text: "What you will do" },
      { kind: "list", items: ["Build and maintain dashboards", "Write SQL", "Present findings"] },
      { kind: "text", text: "Apply by Friday." },
    ]);
  });

  test("keeps a hyphen inside a line, and a list that follows a line with no blank between", () => {
    expect(postingBlocks("We hire in Riyadh, full-time - on site.\nYou will:\n- own the data model\r\n- ship reports")).toEqual([
      { kind: "text", text: "We hire in Riyadh, full-time - on site.\nYou will:" },
      { kind: "list", items: ["own the data model", "ship reports"] },
    ]);
  });

  test("an Arabic list keeps its items whole", () => {
    expect(postingBlocks("المهام:\n• تحليل البيانات\n• إعداد التقارير")).toEqual([
      { kind: "heading", text: "المهام" },
      { kind: "list", items: ["تحليل البيانات", "إعداد التقارير"] },
    ]);
  });

  test("a label ending in a colon is a sub-head even with a blank line under it", () => {
    expect(postingBlocks("About us:\n\nWe build payment tools.\n\nRiyadh")).toEqual([
      { kind: "heading", text: "About us" },
      { kind: "text", text: "We build payment tools." },
      { kind: "text", text: "Riyadh" },
    ]);
  });

  test("a short line alone, or a sentence over more text, is not a sub-head", () => {
    expect(postingBlocks("Apply by Friday")).toEqual([{ kind: "text", text: "Apply by Friday" }]);
    expect(postingBlocks("You will join a small team.\nIt ships weekly.")).toEqual([{ kind: "text", text: "You will join a small team.\nIt ships weekly." }]);
  });

  test("text with one line break between whole paragraphs gives each its own block, and a label between two its heading", () => {
    const long = (start: string) => `${start} ${"and the rest of a paragraph a page wrote on one line ".repeat(3).trim()}.`;
    expect(postingBlocks(["About the team", long("We build"), long("We ship"), "Why this role matters", long("You will"), "What you will do", "Build pipelines", "Write SQL"].join("\n"))).toEqual([
      { kind: "heading", text: "About the team" },
      { kind: "text", text: long("We build") },
      { kind: "text", text: long("We ship") },
      { kind: "heading", text: "Why this role matters" },
      { kind: "text", text: long("You will") },
      { kind: "heading", text: "What you will do" },
      { kind: "text", text: "Build pipelines\nWrite SQL" },
    ]);
    // Lines a person wrapped by hand stay one paragraph, short line after a full stop or not.
    const wrapped = "We are a small team that ships weekly.\nWe build tools for people\nwho like them.";
    expect(postingBlocks(wrapped)).toEqual([{ kind: "text", text: wrapped }]);
  });

  test("is in the language most of its letters are written in", () => {
    expect(textLang("We are looking for an analyst in Riyadh.")).toBe("en");
    expect(textLang("نبحث عن محلل بيانات في الرياض لفريق Example Co.")).toBe("ar");
    expect(textLang("Data Analyst محلل")).toBe("en");
  });
});
