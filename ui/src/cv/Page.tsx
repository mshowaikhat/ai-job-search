// The CV as a sheet of A4, fitted to one page when asked. It is drawn on both tabs, since the ATS score is measured on it.
import { useCallback, useLayoutEffect, useRef } from "react";
import { useLang } from "../lib/i18n.tsx";
import { atsReport, type AtsReport } from "../../server/cv/ats.ts";
import type { CvView } from "../../server/cv/model.ts";
import type { CvActions } from "./api.ts";
import { Paper } from "./Paper.tsx";

// The text sizes tried, largest first. 9.5 pt is the smallest that still reads comfortably.
const SIZES = [11, 10.5, 10, 9.5];
const SHEET_W = 210;
// A4's height less the paper's own margins: the room the words have.
const ROOM = 297 - 26;

// What the rest of the screen needs of the drawn CV: its length and report, and its words for the PDF and the clipboard.
export type Drawn = { pages: number; report: AtsReport; html: string; text: string; size: number };

export function Page({ record, shown, busy, onDrawn, onEdit }: { record: CvView; shown: boolean; busy: boolean; onDrawn: (drawn: Drawn) => void; onEdit: CvActions["edit"] }) {
  const { t } = useLang();
  const room = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const { cv, result, job, onePage } = record;

  const measure = useCallback(() => {
    const page = sheet.current;
    const box = content.current;
    if (!page || !box) return;
    let pages = 0;
    let size = SIZES[0]!;
    for (const pt of onePage ? SIZES : SIZES.slice(0, 1)) {
      size = pt;
      page.style.setProperty("--cv-fs", `${pt}pt`);
      pages = box.offsetHeight / ((page.offsetWidth / SHEET_W) * ROOM);
      if (pages <= 1) break;
    }
    const text = box.innerText;
    const bullets = [...box.querySelectorAll("li")].map((li) => li.innerText);
    onDrawn({ pages, size, text, html: box.innerHTML, report: atsReport({ cv, result, title: job.title, onePage, text, bullets, pages }) });
  }, [cv, result, job.title, onePage, onDrawn]);
  useLayoutEffect(measure, [measure]);

  // The sheet keeps A4's true size, where its lines break as they will in the PDF, and is scaled to the room there is.
  useLayoutEffect(() => {
    const outer = room.current!;
    const page = sheet.current!;
    const scale = () => {
      const by = Math.min(1, outer.clientWidth / page.offsetWidth);
      page.style.transform = `scale(${by})`;
      outer.style.blockSize = `${page.offsetHeight * by}px`;
    };
    const watch = new ResizeObserver(scale);
    watch.observe(outer);
    watch.observe(page);
    return () => watch.disconnect();
  }, []);

  return (
    <div className="cv-desk" data-away={shown ? undefined : ""} inert={!shown || busy} aria-busy={busy || undefined}>
      <div ref={room} className="cv-room">
        <article ref={sheet} className="cv-page cv-sheet" lang="en" dir="ltr">
          {/* A link here is part of the words, not a way out of the app. */}
          <div ref={content} onClick={(e) => e.preventDefault()}>
            <Paper cv={cv} result={result} onEdit={onEdit} label={t("cv.edit")} />
          </div>
        </article>
      </div>
    </div>
  );
}
