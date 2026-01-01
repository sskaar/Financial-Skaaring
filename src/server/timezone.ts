/**
 * The one timezone every month and day window uses (docs/DESIGN.md §14). Set `APP_TIMEZONE` in
 * `.env` to an IANA name such as "Europe/London" or "America/New_York". Unset, it is
 * "America/Chicago". Pick it once and leave it: changing it later moves which calendar day an
 * existing transaction near midnight belongs to.
 */
export const APP_TIMEZONE: string = process.env.APP_TIMEZONE?.trim() || "America/Chicago";
