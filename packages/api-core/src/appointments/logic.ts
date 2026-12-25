import type { AuthRole } from "../auth/types.js";

export const APPOINTMENT_STATUSES = [
  "SCHEDULED",
  "CONFIRMED",
  "CHECKED_IN",
  "IN_PROGRESS",
  "COMPLETED",
  "CANCELLED",
  "NO_SHOW"
] as const;

export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];

export const TERMINAL_STATUSES: readonly AppointmentStatus[] = [
  "COMPLETED",
  "CANCELLED",
  "NO_SHOW"
];

export function isBlockingStatus(status: string): boolean {
  return !TERMINAL_STATUSES.includes(status as AppointmentStatus);
}

/**
 * Checks whether two half-open intervals [startA, endA) and [startB, endB) overlap.
 * Adjacent intervals (endA === startB) do not overlap.
 */
export function intervalsOverlap(startA: number, endA: number, startB: number, endB: number): boolean {
  return startA < endB && endA > startB;
}

/**
 * Validates that an ISO date range is strictly positive and within the allowed day bound.
 */
export function isValidDateRange(fromIso: string, toIso: string, maxDays = 31): boolean {
  const from = Date.parse(fromIso);
  const to = Date.parse(toIso);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return false;
  const duration = to - from;
  return duration > 0 && duration <= maxDays * 86_400_000;
}

/**
 * Role-aware appointment status transition matrix.
 * Super Admin is never granted access to clinical appointment workflows.
 */
export function transitionsAllowed(role: AuthRole, previous: string, next: string): boolean {
  if (!APPOINTMENT_STATUSES.includes(previous as AppointmentStatus) || !APPOINTMENT_STATUSES.includes(next as AppointmentStatus)) {
    return false;
  }

  const adminTransitions: Record<string, string[]> = {
    SCHEDULED: ["CONFIRMED", "CANCELLED", "NO_SHOW"],
    CONFIRMED: ["CHECKED_IN", "CANCELLED", "NO_SHOW"],
    CHECKED_IN: ["IN_PROGRESS", "CANCELLED", "NO_SHOW"],
    IN_PROGRESS: ["COMPLETED"],
    COMPLETED: [],
    CANCELLED: [],
    NO_SHOW: []
  };

  if (role === "hospital_admin") {
    return adminTransitions[previous]?.includes(next) ?? false;
  }
  if (role === "receptionist") {
    const allowed: Record<string, string[]> = {
      SCHEDULED: ["CONFIRMED", "CANCELLED"],
      CONFIRMED: ["CHECKED_IN", "CANCELLED", "NO_SHOW"],
      CHECKED_IN: ["CANCELLED", "NO_SHOW"]
    };
    return allowed[previous]?.includes(next) ?? false;
  }
  if (role === "nurse") {
    const allowed: Record<string, string[]> = {
      CONFIRMED: ["CHECKED_IN"],
      CHECKED_IN: ["IN_PROGRESS"]
    };
    return allowed[previous]?.includes(next) ?? false;
  }
  if (role === "doctor") {
    const allowed: Record<string, string[]> = {
      SCHEDULED: ["CONFIRMED"],
      CONFIRMED: ["CHECKED_IN", "IN_PROGRESS"],
      CHECKED_IN: ["IN_PROGRESS"],
      IN_PROGRESS: ["COMPLETED"]
    };
    return allowed[previous]?.includes(next) ?? false;
  }
  if (role === "patient") {
    return next === "CANCELLED" && ["SCHEDULED", "CONFIRMED"].includes(previous);
  }
  return false;
}
