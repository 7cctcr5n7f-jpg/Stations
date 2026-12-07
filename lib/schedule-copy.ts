import { formatLocalDate } from "./local-date"
import type { Schedule } from "./shared/schema"

export interface ScheduleCopyDay {
  sourceDate: string
  targetDate: string
}

export function isScheduleDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T12:00:00`)
  return !Number.isNaN(date.getTime()) && formatLocalDate(date) === value
}

export function shiftScheduleDate(value: string, days: number): string {
  const date = new Date(`${value}T12:00:00`)
  date.setDate(date.getDate() + days)
  return formatLocalDate(date)
}

export function scheduleWeekStart(value: string): string {
  const day = new Date(`${value}T12:00:00`).getDay()
  return shiftScheduleDate(value, -(day === 0 ? 6 : day - 1))
}

// The scheduler's training week runs Monday through Saturday.
export function scheduleWeekDates(value: string): string[] {
  const monday = scheduleWeekStart(value)
  return Array.from({ length: 6 }, (_, index) => shiftScheduleDate(monday, index))
}

export function validCopyDays(value: unknown): value is ScheduleCopyDay[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 6) return false
  const sourceDates = new Set<string>()
  const targetDates = new Set<string>()
  for (const day of value) {
    if (!day || !isScheduleDate(day.sourceDate) || !isScheduleDate(day.targetDate)) return false
    if (sourceDates.has(day.sourceDate) || targetDates.has(day.targetDate)) return false
    sourceDates.add(day.sourceDate)
    targetDates.add(day.targetDate)
  }
  return !Array.from(sourceDates).some((date) => targetDates.has(date))
}

export function latestExerciseUse(schedules: Schedule[], today: string): Map<number, string> {
  const latest = new Map<number, string>()
  for (const schedule of schedules) {
    if (schedule.scheduleDate > today) continue
    if (!latest.has(schedule.videoId) || latest.get(schedule.videoId)! < schedule.scheduleDate) {
      latest.set(schedule.videoId, schedule.scheduleDate)
    }
  }
  return latest
}

export function exerciseUseAge(lastUsed: string | null | undefined, today: string): string {
  const date = lastUsed?.slice(0, 10)
  if (!isScheduleDate(date) || date > today) return "Never used"
  const days = Math.round((Date.parse(today) - Date.parse(date)) / 86_400_000)
  if (days === 0) return "Today"
  if (days === 1) return "1 day ago"
  return `${days} days ago`
}
