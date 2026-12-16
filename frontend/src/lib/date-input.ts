export function normalizeDateInput(value: string, withTime: boolean): string | null {
  const text = value.replace(/\p{Bidi_Control}/gu, "").trim()
    .replace(/[٠-٩۰-۹]/g, (digit) => String(digit.charCodeAt(0) % 16));
  if (!text) return "";

  const parts = /^(\d{4}-\d{2}-\d{2})(?:[T ]+(\d{2}):(\d{2}))?$/.exec(text);
  if (!parts) return null;
  const [, date, hours, minutes] = parts;
  const hasTime = hours !== undefined;
  if (withTime !== hasTime || date.startsWith("0000-")) return null;
  const calendarDate = new Date(`${date}T00:00:00Z`);
  if (!Number.isFinite(calendarDate.getTime()) || calendarDate.toISOString().slice(0, 10) !== date) {
    return null;
  }
  if (!hasTime) return date;
  if (Number(hours) > 23 || Number(minutes) > 59) return null;
  return `${date}T${hours}:${minutes}`;
}
