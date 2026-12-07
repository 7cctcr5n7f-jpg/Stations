import assert from "node:assert/strict"
import { test, before, after } from "node:test"
import { readFileSync, mkdtempSync, rmSync } from "node:fs"
import { join, dirname, resolve } from "node:path"
import { tmpdir } from "node:os"
import { spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { runInNewContext } from "node:vm"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import ts from "typescript"

const moduleRequire = createRequire(import.meta.url)
const scriptDirectory = dirname(fileURLToPath(import.meta.url))

function loadTs(path, mocks = {}) {
  const filename = resolve(scriptDirectory, "..", path)
  const { outputText } = ts.transpileModule(readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  })
  const exports = {}
  runInNewContext(outputText, {
    exports,
    console: { error() {} },
    require(id) {
      if (Object.hasOwn(mocks, id)) return mocks[id]
      if (id.startsWith(".")) return loadTs(resolve(dirname(filename), `${id}.ts`), mocks)
      return moduleRequire(id)
    },
  }, { filename })
  return exports
}

const helpers = loadTs("lib/schedule-copy.ts")

test("training weeks use Monday through Saturday across year and DST boundaries", () => {
  assert.equal(helpers.scheduleWeekStart("2027-01-03"), "2026-12-28")
  assert.equal(helpers.scheduleWeekDates("2027-01-03").join(","), "2026-12-28,2026-12-29,2026-12-30,2026-12-31,2027-01-01,2027-01-02")
  assert.equal(helpers.shiftScheduleDate("2026-03-28", 2), "2026-03-30")
})

test("copy validation rejects impossible dates, repeated days, and overlapping weeks", () => {
  assert.equal(helpers.isScheduleDate("2026-02-30"), false)
  assert.equal(helpers.isScheduleDate("2024-02-29"), true)
  assert.equal(helpers.validCopyDays([]), false)
  assert.equal(helpers.validCopyDays([{ sourceDate: "2026-11-30", targetDate: "2026-12-07" }]), true)
  assert.equal(helpers.validCopyDays([{ sourceDate: "2026-11-30", targetDate: "2026-11-30" }]), false)
  assert.equal(helpers.validCopyDays([
    { sourceDate: "2026-11-30", targetDate: "2026-12-07" },
    { sourceDate: "2026-12-07", targetDate: "2026-12-08" },
  ]), false)
  assert.equal(helpers.validCopyDays(Array(7).fill({ sourceDate: "2026-11-30", targetDate: "2026-12-07" })), false)
})

test("exercise ages use today, include today's workout, and ignore future schedules", () => {
  const latest = helpers.latestExerciseUse([
    { videoId: 1, scheduleDate: "2026-10-01" },
    { videoId: 1, scheduleDate: "2026-12-01" },
    { videoId: 1, scheduleDate: "2026-12-14" },
    { videoId: 2, scheduleDate: "2026-12-07" },
  ], "2026-12-07")
  assert.equal(latest.get(1), "2026-12-01")
  assert.equal(helpers.exerciseUseAge(latest.get(1), "2026-12-07"), "6 days ago")
  assert.equal(helpers.exerciseUseAge(latest.get(2), "2026-12-07"), "Today")
  assert.equal(helpers.exerciseUseAge("2026-12-06", "2026-12-07"), "1 day ago")
  assert.equal(helpers.exerciseUseAge(null, "2026-12-07"), "Never used")
  assert.equal(helpers.exerciseUseAge("2026-12-14", "2026-12-07"), "Never used")
})

const hasPostgres = ["postgres", "initdb", "psql"].every((command) =>
  spawnSync(command, ["--version"], { stdio: "ignore" }).status === 0)
let directory
let server

function database(query) {
  const result = spawnSync("psql", ["-h", directory, "-d", "postgres", "-X", "-qAt", "-v", "ON_ERROR_STOP=1"], {
    input: query, encoding: "utf8",
  })
  if (result.status !== 0) throw new Error(result.stderr)
  return result.stdout.trim()
}

before(async () => {
  if (!hasPostgres) return
  directory = mkdtempSync(join(tmpdir(), "stations-schedule-copy-"))
  const init = spawnSync("initdb", ["-D", join(directory, "data"), "-A", "trust", "--no-locale"], { encoding: "utf8" })
  assert.equal(init.status, 0, init.stderr)
  // Isolated socket only: never connect to an existing database or listen on TCP.
  server = spawn("postgres", ["-D", join(directory, "data"), "-k", directory, "-c", "listen_addresses=", "-c", "unix_socket_permissions=0700"], { stdio: "ignore" })
  for (let attempt = 0; attempt < 100; attempt++) {
    try { database("SELECT 1"); return } catch {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
  throw new Error("Isolated PostgreSQL did not become ready")
})

after(async () => {
  if (server && server.exitCode === null) {
    const exited = once(server, "exit")
    server.kill("SIGTERM")
    await exited
  }
  if (directory) rmSync(directory, { recursive: true, force: true })
})

function resetDatabase() {
  database(`
    DROP TABLE IF EXISTS schedules;
    CREATE TABLE schedules (
      id serial PRIMARY KEY, room_id integer, video_id integer, schedule_date date,
      reps text, position integer, display_title text, display_equipment text,
      zoom_level text, vertical_position text, sets integer, rest_time integer,
      is_active boolean, heart_rate_zone text,
      UNIQUE (schedule_date, room_id, position)
    );
    INSERT INTO schedules
      (room_id, video_id, schedule_date, reps, position, display_title, display_equipment,
       zoom_level, vertical_position, sets, rest_time, is_active, heart_rate_zone)
    VALUES
      (1, 10, '2026-11-30', '12 reps', 1, 'Custom title', 'DB', '1.2', '0.3', 3, 20, false, 'orange'),
      (2, 20, '2026-12-01', '8 reps', 1, NULL, NULL, '1', '0', 1, 0, true, 'green'),
      (1, 99, '2026-12-07', 'old workout', 1, NULL, NULL, '1', '0', 1, 0, true, NULL);
  `)
}

function copyRoute(sync = async () => [], broadcasts = []) {
  return loadTs("app/api/schedules/copy/route.ts", {
    "@/lib/schedule-copy": helpers,
    "next/server": { NextResponse: { json: (value, options) => Response.json(value, options) } },
    "@/lib/db": { sql: async (strings, ...values) => {
      const query = strings.reduce((text, part, index) => text + part + (
        index < values.length ? `'${String(values[index]).replaceAll("'", "''")}'` : ""
      ), "")
      const result = database(query)
      return result ? result.split("\n").map((line) => {
        const [room_id, schedule_date, copied] = line.split("|")
        return { room_id: Number(room_id), schedule_date, copied: copied === "t" }
      }) : []
    } },
    "@/lib/chow": { syncChowForScheduleChanges: sync },
    "@/app/api/schedules/sse/route": { broadcastScheduleChange(roomId, payload) { broadcasts.push({ roomId, ...payload }) } },
  }).POST
}

test("invalid copy requests do not touch the database", async () => {
  const response = await copyRoute()({ json: async () => ({ days: [] }) })
  assert.equal(response.status, 400)
})

test("day copy preserves all settings and leaves source and unrelated days alone", { skip: !hasPostgres }, async () => {
  resetDatabase()
  database("INSERT INTO schedules (room_id, video_id, schedule_date, position) VALUES (3, 99, '2026-12-08', 1), (3, 99, '2026-12-06', 1), (3, 99, '2026-12-13', 1), (3, 99, '2026-12-14', 1)")
  const untouched = database("SELECT row_to_json(s) FROM schedules s WHERE schedule_date <> '2026-12-07' ORDER BY id")
  const broadcasts = []
  const response = await copyRoute(async () => { throw new Error("Copy must not synchronize CHOW") }, broadcasts)({ json: async () => ({
    days: [{ sourceDate: "2026-11-30", targetDate: "2026-12-07" }],
  }) })
  assert.equal(response.status, 201, JSON.stringify(await response.clone().json()))
  assert.equal(database("SELECT video_id || '|' || reps || '|' || display_title || '|' || display_equipment || '|' || zoom_level || '|' || vertical_position || '|' || sets || '|' || rest_time || '|' || is_active || '|' || heart_rate_zone FROM schedules WHERE schedule_date = '2026-12-07'"), "10|12 reps|Custom title|DB|1.2|0.3|3|20|false|orange")
  assert.equal(database("SELECT row_to_json(s) FROM schedules s WHERE schedule_date <> '2026-12-07' ORDER BY id"), untouched)
  assert.ok(broadcasts.length > 0)
  assert.ok(broadcasts.every((event) => event.date === "2026-12-07"))
})

test("whole week copy maps weekdays and clears empty destination days", { skip: !hasPostgres }, async () => {
  resetDatabase()
  database("INSERT INTO schedules (room_id, video_id, schedule_date, position) VALUES (3, 99, '2026-12-09', 1), (3, 99, '2026-12-06', 1), (3, 99, '2026-12-13', 1), (3, 99, '2026-12-14', 1)")
  const untouched = database("SELECT row_to_json(s) FROM schedules s WHERE schedule_date NOT BETWEEN '2026-12-07' AND '2026-12-12' ORDER BY id")
  const days = helpers.scheduleWeekDates("2026-11-30").map((date, index) => ({
    sourceDate: date, targetDate: helpers.scheduleWeekDates("2026-12-07")[index],
  }))
  const broadcasts = []
  const response = await copyRoute(async () => { throw new Error("Copy must not synchronize CHOW") }, broadcasts)({ json: async () => ({ days }) })
  assert.equal(response.status, 201)
  assert.equal((await response.json()).count, 2)
  assert.equal(database("SELECT schedule_date || ':' || video_id FROM schedules WHERE schedule_date BETWEEN '2026-12-07' AND '2026-12-12' ORDER BY schedule_date"), "2026-12-07:10\n2026-12-08:20")
  assert.equal(database("SELECT row_to_json(s) FROM schedules s WHERE schedule_date NOT BETWEEN '2026-12-07' AND '2026-12-12' ORDER BY id"), untouched)
  assert.ok(broadcasts.every((event) => days.some((day) => day.targetDate === event.date)))
})

test("empty source leaves the entire destination untouched", { skip: !hasPostgres }, async () => {
  resetDatabase()
  const response = await copyRoute()({ json: async () => ({
    days: [{ sourceDate: "2026-10-01", targetDate: "2026-12-07" }],
  }) })
  assert.equal(response.status, 400)
  assert.equal(database("SELECT video_id FROM schedules WHERE schedule_date = '2026-12-07'"), "99")
})

test("a full week preserves multiple exercise positions on all six days", { skip: !hasPostgres }, async () => {
  resetDatabase()
  database("TRUNCATE schedules RESTART IDENTITY")
  const days = helpers.scheduleWeekDates("2026-11-30").map((date, index) => ({
    sourceDate: date, targetDate: helpers.scheduleWeekDates("2026-12-07")[index],
  }))
  for (const [index, day] of days.entries()) {
    database(`INSERT INTO schedules (room_id, video_id, schedule_date, reps, position)
      VALUES (1, ${10 + index}, '${day.sourceDate}', 'primary', 1),
             (1, ${20 + index}, '${day.sourceDate}', 'secondary', 2),
             (1, 99, '${day.targetDate}', 'replace me', 1)`)
  }
  const source = database("SELECT schedule_date || '|' || video_id || '|' || position || '|' || reps FROM schedules WHERE schedule_date < '2026-12-07' ORDER BY schedule_date, position")
  const response = await copyRoute()({ json: async () => ({ days }) })
  assert.equal(response.status, 201)
  assert.equal((await response.json()).count, 12)
  assert.equal(database("SELECT (schedule_date - 7) || '|' || video_id || '|' || position || '|' || reps FROM schedules WHERE schedule_date BETWEEN '2026-12-07' AND '2026-12-12' ORDER BY schedule_date, position"), source)
  assert.equal(database("SELECT schedule_date || '|' || video_id || '|' || position || '|' || reps FROM schedules WHERE schedule_date < '2026-12-07' ORDER BY schedule_date, position"), source)
})

test("a Tuesday workout can copy to Friday without changing Monday or Thursday", { skip: !hasPostgres }, async () => {
  resetDatabase()
  database("INSERT INTO schedules (room_id, video_id, schedule_date, position) VALUES (1, 99, '2026-12-10', 1)")
  const untouched = database("SELECT row_to_json(s) FROM schedules s ORDER BY id")
  const response = await copyRoute()({ json: async () => ({
    days: [{ sourceDate: "2026-12-01", targetDate: "2026-12-11" }],
  }) })
  assert.equal(response.status, 201)
  assert.equal(database("SELECT video_id FROM schedules WHERE schedule_date = '2026-12-11'"), "20")
  assert.equal(database("SELECT row_to_json(s) FROM schedules s WHERE schedule_date <> '2026-12-11' ORDER BY id"), untouched)
})

test("a failed insertion rolls back replacement of every selected day", { skip: !hasPostgres }, async () => {
  resetDatabase()
  database("ALTER TABLE schedules ADD CHECK (schedule_date <> '2026-12-08')")
  const response = await copyRoute()({ json: async () => ({
    days: [
      { sourceDate: "2026-11-30", targetDate: "2026-12-07" },
      { sourceDate: "2026-12-01", targetDate: "2026-12-08" },
    ],
  }) })
  assert.equal(response.status, 500)
  assert.equal(database("SELECT video_id FROM schedules WHERE schedule_date = '2026-12-07'"), "99")
  assert.equal(database("SELECT count(*) FROM schedules"), "3")
})

test("copy never runs week-wide CHOW synchronization", { skip: !hasPostgres }, async () => {
  resetDatabase()
  let synchronized = false
  const response = await copyRoute(async () => { synchronized = true; throw new Error("CHOW unavailable") })({ json: async () => ({
    days: [{ sourceDate: "2026-11-30", targetDate: "2026-12-07" }],
  }) })
  assert.equal(response.status, 201)
  assert.equal(synchronized, false)
  assert.equal(database("SELECT video_id FROM schedules WHERE schedule_date = '2026-12-07'"), "10")
})
