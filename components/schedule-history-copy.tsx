"use client"

import { useMemo, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ChevronLeft, ChevronRight, Copy, Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Input } from "@/components/ui/input"
import ImageThumbnail from "@/components/image-thumbnail"
import { useToast } from "@/hooks/use-toast"
import { apiRequest } from "@/lib/queryClient"
import { formatLocalDate } from "@/lib/local-date"
import {
  exerciseUseAge, latestExerciseUse, scheduleWeekDates, scheduleWeekStart, shiftScheduleDate,
  type ScheduleCopyDay,
} from "@/lib/schedule-copy"
import type { Room, Schedule, Video } from "@/lib/shared/schema"

function dateLabel(date: string): string {
  return new Date(`${date}T12:00:00`).toLocaleDateString("en-US", {
    weekday: "short", day: "numeric", month: "short", year: "numeric",
  })
}

function weekLabel(week: string): string {
  return `${dateLabel(week)} - ${dateLabel(shiftScheduleDate(week, 5))}`
}

export function ScheduleHistoryCopy({ destinationDate, rooms, videos, onClose }: {
  destinationDate: string
  rooms: Room[]
  videos: Video[]
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const destinationWeek = scheduleWeekStart(destinationDate)
  const destinationDates = scheduleWeekDates(destinationDate)
  const [chosenWeek, setChosenWeek] = useState<string | null>(null)
  const [dayIndex, setDayIndex] = useState(0)
  const [targetDate, setTargetDate] = useState(
    destinationDates.includes(destinationDate) ? destinationDate : destinationWeek,
  )
  const [confirmation, setConfirmation] = useState<ScheduleCopyDay[] | null>(null)
  const today = formatLocalDate(new Date())
  const history = useQuery<Schedule[]>({
    queryKey: ["/api/schedules", "history"],
    queryFn: async () => {
      const response = await apiRequest("GET", "/api/schedules?window=all")
      return response.json()
    },
    staleTime: 0,
  })
  const availableWeeks = useMemo(() => Array.from(new Set(
    (history.data ?? [])
      .filter((schedule) => schedule.scheduleDate < destinationWeek)
      .map((schedule) => scheduleWeekStart(schedule.scheduleDate)),
  )).sort().reverse(), [history.data, destinationWeek])
  const sourceWeek = chosenWeek ?? availableWeeks[0] ?? shiftScheduleDate(destinationWeek, -7)
  const sourceDates = scheduleWeekDates(sourceWeek)
  const sourceDate = sourceDates[dayIndex]
  const sourceSchedules = (history.data ?? []).filter((schedule) => sourceDates.includes(schedule.scheduleDate))
  const daySchedules = sourceSchedules.filter((schedule) => schedule.scheduleDate === sourceDate)
  const videoById = useMemo(() => new Map(videos.map((video) => [video.id, video])), [videos])
  const lastUsedById = useMemo(() => latestExerciseUse(history.data ?? [], today), [history.data, today])
  const previewRooms = [...rooms]
  for (const schedule of daySchedules) {
    if (!previewRooms.some((room) => room.id === schedule.roomId)) {
      previewRooms.push({ id: schedule.roomId, number: schedule.roomId, name: "Historical room", isActive: false })
    }
  }
  previewRooms.sort((a, b) => a.number - b.number)
  const copy = useMutation({
    mutationFn: async (days: ScheduleCopyDay[]): Promise<{ count: number }> => {
      const response = await apiRequest("POST", "/api/schedules/copy", { days })
      return response.json()
    },
    onSuccess: (result, days) => {
      queryClient.invalidateQueries({ queryKey: ["/api/schedules"] })
      queryClient.invalidateQueries({ queryKey: ["/api/videos"] })
      queryClient.invalidateQueries({ queryKey: ["/api/stats"] })
      toast({
        title: "Schedule copied successfully",
        description: `${result.count} ${result.count === 1 ? "exercise" : "exercises"} copied into ${days.length === 1 ? dateLabel(days[0].targetDate) : weekLabel(destinationWeek)}.`,
      })
      onClose()
    },
    onError: (error: Error) => {
      toast({ title: "Failed to copy schedule", description: error.message, variant: "destructive" })
    },
  })
  const ready = history.isSuccess && !history.isFetching
  const changedTargets = confirmation?.map((day) => day.targetDate) ?? []
  const existingCount = (history.data ?? []).filter((schedule) => changedTargets.includes(schedule.scheduleDate)).length
  const emptyDays = confirmation?.filter((day) => !sourceSchedules.some((schedule) => schedule.scheduleDate === day.sourceDate)).length ?? 0

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !copy.isPending) onClose() }}>
      <DialogContent className="max-w-5xl max-h-[90vh] flex flex-col overflow-hidden rounded-2xl border-gray-200 p-4 shadow-xl sm:p-6">
        <DialogHeader className="pr-6">
          <DialogTitle>Copy from previous schedules</DialogTitle>
          <DialogDescription>
            Destination week: <strong>{weekLabel(destinationWeek)}</strong>. Browse earlier weeks without changing it.
            Exercise ages are measured from today ({dateLabel(today)}), not the week being previewed.
          </DialogDescription>
        </DialogHeader>
        {history.isPending && <p role="status" className="flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" />Loading schedule history...</p>}
        {history.isError && (
          <div role="alert" className="text-sm text-red-700">
            Could not load schedule history: {history.error.message}
            <Button variant="outline" className="ml-2" onClick={() => history.refetch()}>Retry</Button>
          </div>
        )}
        {history.isSuccess && (
          <>
            <fieldset disabled={copy.isPending || !!confirmation} className="flex flex-wrap items-center gap-2 rounded-xl border border-gray-100 bg-gray-50 p-3">
              <Button variant="outline" size="icon" aria-label="Earlier source week"
                onClick={() => setChosenWeek(shiftScheduleDate(sourceWeek, -7))}>
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <div className="flex-1 min-w-[200px]">
                <Select value={sourceWeek} onValueChange={setChosenWeek} disabled={copy.isPending || !!confirmation}>
                  <SelectTrigger aria-label="Historical week"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {!availableWeeks.includes(sourceWeek) && <SelectItem value={sourceWeek}>{weekLabel(sourceWeek)} (empty)</SelectItem>}
                    {availableWeeks.map((week) => <SelectItem key={week} value={week}>{weekLabel(week)}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <Button variant="outline" size="icon" aria-label="Later source week"
                disabled={shiftScheduleDate(sourceWeek, 7) >= destinationWeek}
                onClick={() => setChosenWeek(shiftScheduleDate(sourceWeek, 7))}>
                <ChevronRight className="h-4 w-4" />
              </Button>
              <label className="flex items-center gap-2 text-sm">
                Jump to date
                <Input type="date" className="w-40" value={sourceWeek} max={shiftScheduleDate(destinationWeek, -1)}
                  onChange={(event) => {
                    const value = event.target.value
                    if (value && scheduleWeekStart(value) < destinationWeek) setChosenWeek(scheduleWeekStart(value))
                  }} />
              </label>
            </fieldset>
            <div className="flex gap-2 overflow-x-auto shrink-0" role="group" aria-label="Preview source day">
              {sourceDates.map((date, index) => {
                const count = sourceSchedules.filter((schedule) => schedule.scheduleDate === date).length
                return <Button key={date} variant={index === dayIndex ? "default" : "outline"} size="sm"
                  disabled={copy.isPending || !!confirmation} aria-pressed={index === dayIndex}
                  className="shrink-0" onClick={() => setDayIndex(index)}>
                  {new Date(`${date}T12:00:00`).toLocaleDateString("en-US", { weekday: "short", day: "numeric" })} ({count})
                </Button>
              })}
            </div>
            <div className="overflow-y-auto min-h-0 flex-1 space-y-2">
              <h3 className="font-medium">{dateLabel(sourceDate)} - {daySchedules.length} {daySchedules.length === 1 ? "exercise" : "exercises"}</h3>
              {!daySchedules.length ? <p className="text-sm text-gray-500 py-6">No workout scheduled on this day. Choose another day or week.</p> :
                previewRooms.map((room) => {
                  const assignments = daySchedules.filter((schedule) => schedule.roomId === room.id)
                    .sort((a, b) => a.position - b.position || a.id - b.id)
                  return (
                    <section key={room.id} className="rounded-xl border border-gray-200 bg-white p-4">
                      <h4 className="font-semibold text-sm mb-2">Round {room.number} - {assignments.length} {assignments.length === 1 ? "exercise" : "exercises"}</h4>
                      {!assignments.length && <p className="text-sm text-gray-500">Empty round</p>}
                      <div className="grid gap-3 sm:grid-cols-2">
                        {assignments.map((schedule) => {
                          const video = videoById.get(schedule.videoId)
                          const recorded = lastUsedById.get(schedule.videoId)
                          const legacy = video?.lastUsed?.slice(0, 10)
                          const lastUsed = legacy && legacy <= today && (!recorded || legacy > recorded) ? legacy : recorded
                          return (
                            <div key={schedule.id} className="flex gap-3 text-sm">
                              {video && <div className="w-20 h-14 shrink-0 overflow-hidden rounded">
                                <ImageThumbnail video={video} className="w-full h-full object-cover" />
                              </div>}
                              <div className="min-w-0">
                                <p className="font-medium break-words">{schedule.displayTitle || video?.title || `Exercise #${schedule.videoId}`}</p>
                                <p className="text-gray-500">{schedule.displayEquipment ?? video?.equipment}</p>
                                <p className="whitespace-pre-line">{schedule.reps}{schedule.sets && schedule.sets > 1 ? ` | ${schedule.sets} sets` : ""}</p>
                                <p className="text-blue-700" title={lastUsed ? `Last scheduled use: ${dateLabel(lastUsed)}` : undefined}>
                                  Last used: {exerciseUseAge(lastUsed, today)}
                                </p>
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    </section>
                  )
                })}
            </div>
            {confirmation ? (
              <div className="rounded-md border border-amber-300 bg-amber-50 p-3 space-y-2 shrink-0" role="alert">
                <p className="font-medium">Replace {confirmation.length === 1 ? dateLabel(confirmation[0].targetDate) : `the whole week (${weekLabel(destinationWeek)})`}?</p>
                <p className="text-sm">
                  Copying from {confirmation.length === 1 ? dateLabel(confirmation[0].sourceDate) : weekLabel(sourceWeek)} will replace {existingCount} existing {existingCount === 1 ? "exercise" : "exercises"}.
                  {emptyDays > 0 && ` ${emptyDays} empty source days will also clear their destination days.`}
                  {" "}Only these destination dates will change. Challenge Of The Week settings and all other dates stay unchanged.
                </p>
                <div className="flex gap-2">
                  <Button disabled={copy.isPending || !ready} onClick={() => copy.mutate(confirmation)}>
                    {copy.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Confirm copy
                  </Button>
                  <Button variant="outline" disabled={copy.isPending} onClick={() => setConfirmation(null)}>Cancel</Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-end gap-2 border-t pt-3 shrink-0">
                <span className="text-sm">Copy selected day to</span>
                <Select value={targetDate} onValueChange={setTargetDate}>
                  <SelectTrigger className="w-44" aria-label="Destination day"><SelectValue /></SelectTrigger>
                  <SelectContent>{destinationDates.map((date) => <SelectItem key={date} value={date}>{dateLabel(date)}</SelectItem>)}</SelectContent>
                </Select>
                <Button variant="outline" disabled={!ready || !daySchedules.length}
                  onClick={() => setConfirmation([{ sourceDate, targetDate }])}>
                  <Copy className="mr-2 h-4 w-4" />Copy day
                </Button>
                <Button disabled={!ready || !sourceSchedules.length}
                  onClick={() => setConfirmation(sourceDates.map((date, index) => ({ sourceDate: date, targetDate: destinationDates[index] })))}>
                  <Copy className="mr-2 h-4 w-4" />Copy whole week
                </Button>
              </div>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
