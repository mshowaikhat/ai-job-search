// The CV as it prints: the AI's words in the profile's own entries, under the standard English headings hiring software
// looks for. Its look is styles/cv-page.css, which the PDF uses too. With `onEdit`, the summary, the line under the
// name and every bullet can be typed over where they are.
import { Fragment, memo, type ReactNode } from "react";
import type { Op } from "../../server/cv/changes.ts";
import { applyIncludes, BULLET_SECTIONS, PICK_SECTIONS, SECTIONS, value, type BulletSection, type Cv, type Entry, type SectionKey, type Tailored } from "../../server/cv/model.ts";

// A web or mail address as a link that shows a short, readable form of itself. Anything else stays as text.
function Address({ raw }: { raw: string }) {
  const url = raw.trim();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(url)) return <a href={`mailto:${url}`}>{url}</a>;
  const href = /^https?:\/\//i.test(url) ? url : `https://${url}`;
  if (/\s/.test(url) || !/\.[a-z]{2,}/i.test(url) || !URL.canParse(href)) return url;
  return <a href={href}>{url.replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/\/+$/, "")}</a>;
}

function Joined({ parts, by }: { parts: readonly (ReactNode | false)[]; by: string }) {
  return parts.filter(Boolean).map((part, i) => (
    <Fragment key={i}>
      {i > 0 && by}
      {part}
    </Fragment>
  ));
}

// In English on every page: the CV itself is, so these are not among the app's translated words.
const HEADINGS: Record<SectionKey | "summary", string> = {
  summary: "Summary", skills: "Skills", languages: "Languages", interests: "Interests",
  experience: "Work Experience", leadership: "Leadership & Activities", projects: "Projects", volunteering: "Volunteering", education: "Education",
  certifications: "Certifications", courses: "Courses & Training", awards: "Awards & Honours", publications: "Publications",
};
const DEFAULT_ORDER: readonly SectionKey[] = [...BULLET_SECTIONS, "skills", ...PICK_SECTIONS.filter((k) => k !== "interests"), "languages", "interests"];
// An entry's two names, and the fields of its line where it has no bullets.
const NAMES = { experience: ["title", "company"], leadership: ["role", "organization"], volunteering: ["role", "organization"], education: ["degree", "school"] } as const;
const LINES = { certifications: ["name", "issuer", "date"], courses: ["name", "provider", "date"], awards: ["name", "issuer", "date", "description"], publications: ["title", "venue", "date"] } as const;

const link = (raw: string) => raw && <Address raw={raw} />;

function Head({ section, e }: { section: BulletSection; e: Entry }) {
  const project = section === "projects";
  const names = project ? [value(e, "name")] : NAMES[section].map((k) => value(e, k)).filter(Boolean);
  const tech = project && value(e, "tech");
  return (
    <div className="paper-row">
      <span className="paper-left">
        {names[0]}
        {names[1] && <span className="paper-at">, {names[1]}</span>}
        {tech && <span className="paper-sub"> ({tech})</span>}
      </span>
      <span className="paper-right">
        <Joined by=" | " parts={[project ? link(value(e, "link")) : value(e, "location"), value(e, "dates")]} />
      </span>
    </div>
  );
}

// Words that can be typed over. They are saved when the person leaves them or presses Enter; Escape puts them back.
// Keyed by its text where it is used, so what is drawn is always the saved text and never a half-edited node.
function Words({ as: Tag, className, text, label, onSave }: { as: "p" | "li" | "div"; className?: string; text: string; label: string; onSave: ((text: string) => void) | undefined }) {
  if (!onSave) return <Tag className={className}>{text}</Tag>;
  return (
    <Tag
      className={className}
      contentEditable="plaintext-only"
      suppressContentEditableWarning
      spellCheck
      role="textbox"
      aria-label={label}
      onKeyDown={(e) => {
        if (e.key === "Escape") e.currentTarget.textContent = text;
        if (e.key === "Enter" || e.key === "Escape") {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
      onBlur={(e) => {
        const next = (e.currentTarget.textContent ?? "").replace(/\s+/g, " ").trim();
        if (next !== text) onSave(next);
      }}
    >
      {text}
    </Tag>
  );
}

export const Paper = memo(function Paper({ cv, result, onEdit, label = "" }: { cv: Cv; result: Tailored; onEdit?: (op: Op) => void; label?: string }) {
  const shown = applyIncludes(cv, result);
  const { contact } = cv;
  const headline = (result.headline ?? contact.headline).trim();
  const entry = (key: SectionKey, id: string) => cv[key].find((e) => e.id === id);

  const body = (key: SectionKey): ReactNode => {
    if (key === "skills") {
      return (
        shown.skills.length > 0 &&
        shown.skills.map((g, i) => (
          <p className="paper-skills-line" key={i}>
            <strong>{g.category}:</strong> {g.items.join(", ")}
          </p>
        ))
      );
    }
    if (key === "languages") {
      const spoken = cv.sectionInclude.languages === "never" ? [] : cv.languages.filter((l) => value(l, "name") && l.include !== "never");
      return spoken.length > 0 && <p>{spoken.map((l) => (value(l, "level") ? `${value(l, "name")} (${value(l, "level")})` : value(l, "name"))).join(", ")}</p>;
    }
    if (key === "interests") {
      const names = shown.interests.flatMap((id) => entry("interests", id) ?? []).map((e) => value(e, "name"));
      return names.length > 0 && <p>{names.join(", ")}</p>;
    }
    if (key === "certifications" || key === "courses" || key === "awards" || key === "publications") {
      const rows = shown[key].flatMap((id) => entry(key, id) ?? []);
      return (
        rows.length > 0 && (
          <ul>
            {rows.map((e) => (
              <li key={e.id}>
                <Joined by=", " parts={[...LINES[key].map((k) => value(e, k)), key === "publications" && link(value(e, "link"))]} />
              </li>
            ))}
          </ul>
        )
      );
    }
    const rows = shown[key].flatMap((x) => {
      const e = entry(key, x.id);
      return e ? [{ ...x, e }] : [];
    });
    return (
      rows.length > 0 &&
      rows.map(({ id, bullets, e }) => (
        <div className="paper-item" key={id}>
          <Head section={key} e={e} />
          {bullets.length > 0 && (
            <ul>
              {bullets.map((b, i) => (
                <Words
                  key={`${i}:${b}`}
                  as="li"
                  text={b}
                  label={label}
                  // An emptied bullet goes.
                  onSave={onEdit && ((next) => onEdit({ do: "bullets", section: key, id, bullets: bullets.flatMap((old, n) => (n !== i ? [old] : next ? [next] : [])) }))}
                />
              ))}
            </ul>
          )}
        </div>
      ))
    );
  };

  const asked = (result.order ?? []).filter((k) => SECTIONS.some((s) => s.key === k));
  return (
    <>
      <header>
        <h1>{contact.name.trim()}</h1>
        {headline && cv.sectionInclude.headline !== "never" && (
          <Words key={headline} as="div" className="paper-headline" text={headline} label={label} onSave={onEdit && ((text) => onEdit({ do: "headline", text }))} />
        )}
        <div className="paper-contact">
          <Joined by=" | " parts={[link(contact.email.trim()), contact.phone.trim(), contact.location.trim(), ...contact.links.split(",").map((l) => link(l.trim()))]} />
        </div>
      </header>
      {shown.summary && (
        <section>
          <h2>{HEADINGS.summary}</h2>
          <Words key={shown.summary} as="p" text={shown.summary} label={label} onSave={onEdit && ((text) => onEdit({ do: "summary", text }))} />
        </section>
      )}
      {[...asked, ...DEFAULT_ORDER.filter((k) => !asked.includes(k))].map((key) => {
        const drawn = body(key);
        return (
          drawn && (
            <section key={key}>
              <h2>{HEADINGS[key]}</h2>
              {drawn}
            </section>
          )
        );
      })}
    </>
  );
});
