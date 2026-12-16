// The register-interest section on the Companies screen (src/companies/Interest.tsx). Seen on a real install: it started
// folded, the owner did not see it and thought the rows were gone. It now starts open whenever it has something to do.
import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { InterestSection } from "../src/companies/Interest.tsx";
import type { Followed } from "../src/lib/api.ts";
import type { Lang } from "../src/lib/format.ts";
import { LangProvider } from "../src/lib/i18n.tsx";

const company = (name: string, interest: Followed["interest"]) => ({ name, interest }) as unknown as Followed;
const render = (lang: Lang, companies: readonly Followed[]) =>
  renderToStaticMarkup(createElement(LangProvider, { initial: lang, children: createElement(InterestSection, { companies, onChange: () => {} }) }));
const TASK = { url: "https://careers.example-foods.sa/talent", how: "form", label: "Talent network", program: "jobs", state: "todo" } as const;

describe("the register-interest section", () => {
  for (const lang of ["en", "ar"] as const) {
    test(`starts open with its tasks in reach (${lang})`, () => {
      const out = render(lang, [company("Example Foods", [TASK])]);
      expect(out).toContain('aria-expanded="true"');
      expect(out).toMatch(/class="co-fold-body"[^>]*data-open=""/);
      expect(out).not.toContain("inert");
      expect(out).toContain('data-action="interest-done"');
    });
  }

  test("with nothing left to do it is not shown", () => {
    expect(render("en", [company("Example Foods", [{ ...TASK, state: "done" }])])).toBe("");
  });
});
