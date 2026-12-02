// Wall-clock times in 24-hour format (no AM/PM), whatever the browser's locale prefers.
const withSeconds = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const withoutSeconds = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** 14:05:09 */
export const clock = (ms: number) => withSeconds.format(ms);
/** 14:05 */
export const clockShort = (ms: number) => withoutSeconds.format(ms);

// Dates look the same whatever the browser's locale is (like the app's formatDate, with the day name
// in front). Local time.
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n: number) => String(n).padStart(2, '0');

/** Wed 2026 Dec 02 */
export function formatDay(ms: number): string {
  const d = new Date(ms);
  return `${DAYS[d.getDay()]} ${d.getFullYear()} ${MONTHS[d.getMonth()]} ${pad(d.getDate())}`;
}
