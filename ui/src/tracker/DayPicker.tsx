import {
  CalendarDay, CalendarGrid, CalendarHeading, CalendarNext, CalendarPrevious, CalendarWeekday, CalendarWeekdays, CalendarWeeks, DatePicker, DatePickerContent,
  DatePickerTrigger, type DatePickerOptions,
} from "@ui-sdk/react/date-picker";
import { localeOf } from "../lib/format.ts";
import { useLang } from "../lib/i18n.tsx";
import { Icon } from "../ui/Icon.tsx";

// What every day picker shares: the week starts on Sunday, as it does in Saudi Arabia, and Arabic, which has no short
// weekday names, heads its columns with one letter each, as printed calendars are.
export function useCalendarLocale(): Pick<DatePickerOptions, "locale" | "weekStartsOn" | "weekdayFormat"> {
  const { lang } = useLang();
  return { locale: localeOf(lang), weekStartsOn: 0, weekdayFormat: lang === "ar" ? "narrow" : "short" };
}

// The month inside a day picker's popover: its name, the way to the months either side, and the days.
export function Month() {
  const { t } = useLang();
  return (
    <>
      <div className="calendar-head">
        <CalendarPrevious className="icon-btn" aria-label={t("tracker.cal.prev")}>
          <Icon name="caret-left" size={16} />
        </CalendarPrevious>
        <CalendarHeading className="calendar-month" />
        <CalendarNext className="icon-btn" aria-label={t("tracker.cal.next")}>
          <Icon name="caret-right" size={16} />
        </CalendarNext>
      </div>
      <CalendarGrid className="calendar-grid">
        <CalendarWeekdays>{(index) => <CalendarWeekday index={index} />}</CalendarWeekdays>
        <CalendarWeeks>{(cell) => <CalendarDay value={cell.date} />}</CalendarWeeks>
      </CalendarGrid>
    </>
  );
}

// A button that opens a month to pick one day from, drawn in the app's own style. `value` and what `onChange` gets
// are "YYYY-MM-DD" days.
export function DayPicker({ value, label, onChange }: { value: string | null; label: string; onChange: (day: string) => void }) {
  const { t } = useLang();
  return (
    <DatePicker value={value} onValueChange={(day) => typeof day === "string" && day !== value && onChange(day)} {...useCalendarLocale()}>
      <DatePickerTrigger className="btn btn-sm" data-action="pick-day" aria-label={label}>
        <Icon name="calendar-blank" size={15} />
        {label}
      </DatePickerTrigger>
      <DatePickerContent className="calendar" aria-label={t("tracker.day.title")} side="bottom" align="start" sideOffset={6} collisionPadding={12}>
        <Month />
      </DatePickerContent>
    </DatePicker>
  );
}
