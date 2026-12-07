export const dynamic = "force-dynamic"
export const runtime = "nodejs"

import { type NextRequest, NextResponse } from "next/server"
import { sql } from "@/lib/db"
import { validCopyDays } from "@/lib/schedule-copy"
import { broadcastScheduleChange } from "@/app/api/schedules/sse/route"

export async function POST(request: NextRequest) {
  let body
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ message: "Invalid JSON body" }, { status: 400 })
  }
  if (!validCopyDays(body?.days)) {
    return NextResponse.json(
      { message: "Choose 1 to 6 distinct source and destination dates with no overlap" },
      { status: 400 },
    )
  }

  try {
    const days = JSON.stringify(body.days)
    // One statement snapshots the source and replaces every destination atomically.
    // An entirely empty source never deletes destination schedules.
    const affected = await sql`
      WITH day_map AS (
        SELECT * FROM jsonb_to_recordset(${days}::jsonb)
          AS d("sourceDate" date, "targetDate" date)
      ), source AS MATERIALIZED (
        SELECT s.*, d."targetDate" AS target_date
        FROM schedules s JOIN day_map d ON s.schedule_date = d."sourceDate"
      ), removed AS (
        DELETE FROM schedules
        WHERE schedule_date IN (SELECT "targetDate" FROM day_map)
          AND EXISTS (SELECT 1 FROM source)
        RETURNING room_id, schedule_date
      ), copied AS (
        INSERT INTO schedules
          (room_id, video_id, schedule_date, reps, position, display_title, display_equipment,
           zoom_level, vertical_position, sets, rest_time, is_active, heart_rate_zone)
        SELECT room_id, video_id, target_date, reps, position, display_title, display_equipment,
               zoom_level, vertical_position, sets, rest_time, is_active, heart_rate_zone
        FROM source
        -- Consume the deletion first so unique destination slots are released.
        WHERE (SELECT COUNT(*) FROM removed) >= 0
        ORDER BY target_date, room_id, position, id
        RETURNING room_id, schedule_date
      )
      SELECT room_id, schedule_date::text, true AS copied FROM copied
      UNION ALL
      SELECT room_id, schedule_date::text, false AS copied FROM removed
    `
    if (!affected.length) {
      return NextResponse.json({ message: "No schedules found to copy" }, { status: 400 })
    }

    const changes = affected.map((row) => ({
      roomId: Number(row.room_id),
      scheduleDate: String(row.schedule_date),
    }))
    // Copy exactly the requested dates; CHOW synchronization would modify
    // other days (including Sunday) and overwrite the selected source workout.
    for (const change of changes) {
      broadcastScheduleChange(change.roomId, {
        type: "schedule_published", roomId: change.roomId, date: change.scheduleDate,
      })
    }
    return NextResponse.json({
      count: affected.filter((row) => row.copied).length,
    }, { status: 201 })
  } catch (error) {
    console.error("[schedules/copy] Failed to copy schedules:", error)
    return NextResponse.json({ message: "Failed to copy schedules. No destination schedules were replaced." }, { status: 500 })
  }
}
