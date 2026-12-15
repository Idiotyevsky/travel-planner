/** Calendar validation must not accept Date.parse's rollover (e.g. February 30). */
export function dateNumber(value: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
  const timestamp = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value ? timestamp : NaN;
}
export const validStayDates = (checkIn: string, checkOut: string) => Number.isFinite(dateNumber(checkIn)) && Number.isFinite(dateNumber(checkOut)) && checkOut > checkIn;
export const nightsBetween = (checkIn: string, checkOut: string) => validStayDates(checkIn, checkOut) ? (dateNumber(checkOut) - dateNumber(checkIn)) / 86400000 : 0;
