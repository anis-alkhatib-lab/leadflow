export function normalizeDateInput(value: string): string | null {
  const text = value.replace(/\p{Bidi_Control}/gu, "").trim()
    .replace(/[٠-٩۰-۹]/g, (digit) => String(digit.charCodeAt(0) % 16));
  if (!text) return "";

  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || text.startsWith("0000-")) return null;
  const calendarDate = new Date(`${text}T00:00:00Z`);
  if (!Number.isFinite(calendarDate.getTime()) || calendarDate.toISOString().slice(0, 10) !== text) {
    return null;
  }
  return text;
}
