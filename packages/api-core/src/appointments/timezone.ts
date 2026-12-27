const weekdayIndex: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6
};

export interface LocalTimeParts {
  /** YYYY-MM-DD in the target IANA timezone */
  date: string;
  /** 0 (Sun) - 6 (Sat) in the target IANA timezone */
  weekday: number;
  /** HH:MM (24-hour) in the target IANA timezone */
  time: string;
  /** Minutes since local midnight [0, 1439] */
  minutes: number;
}

/** Validates an IANA timezone name using Intl.DateTimeFormat (DST-aware, zero deps). */
export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Converts a UTC Date instant into local wall-clock parts in the given IANA timezone. */
export function getLocalParts(instant: Date, timeZone: string): LocalTimeParts {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  });
  const map: Record<string, string> = {};
  for (const part of formatter.formatToParts(instant)) {
    map[part.type] = part.value;
  }
  const hour = map.hour === "24" ? "00" : map.hour;
  const minute = map.minute;
  return {
    date: `${map.year}-${map.month}-${map.day}`,
    weekday: weekdayIndex[map.weekday] ?? 0,
    time: `${hour}:${minute}`,
    minutes: Number(hour) * 60 + Number(minute)
  };
}

/** Checks that [start, end) lies completely within one calendar day in the hospital timezone. */
export function fitsSingleLocalDay(startsAt: Date, endsAt: Date, timeZone: string): boolean {
  if (endsAt.getTime() <= startsAt.getTime()) return false;
  const startParts = getLocalParts(startsAt, timeZone);
  const lastMsParts = getLocalParts(new Date(endsAt.getTime() - 1), timeZone);
  return startParts.date === lastMsParts.date;
}
