import XCTest
@testable import Surfers

/// A crew member's routines read from the Mac and said in the Mac's words (app/src/shared/routines.ts).
final class RoutinesTests: XCTestCase {
    // The same cases as the Mac's app/test/routines.test.ts, and the rest of formatSchedule's branches.
    func testScheduleInTheMacsWords() {
        XCTAssertEqual(RoutineWords.schedule(RoutineSchedule(kind: "daily", hour: 9, minute: 0)), "Every day at 9:00 AM")
        XCTAssertEqual(RoutineWords.schedule(RoutineSchedule(kind: "weekdays", hour: 8, minute: 30)), "Weekdays at 8:30 AM")
        XCTAssertEqual(RoutineWords.schedule(RoutineSchedule(kind: "weekly", hour: 10, minute: 0, daysOfWeek: [1])), "Mondays at 10:00 AM")
        XCTAssertEqual(RoutineWords.schedule(RoutineSchedule(kind: "interval", everyMinutes: 240)), "Every 4 hours")
        XCTAssertEqual(RoutineWords.schedule(RoutineSchedule(kind: "monthly", hour: 9, minute: 0, dayOfMonth: 15)), "Monthly on day 15 at 9:00 AM")
        XCTAssertEqual(RoutineWords.schedule(RoutineSchedule(kind: "weekly", hour: 17, minute: 5, daysOfWeek: [5, 1, 3, 1])), "Mon, Wed, Fri at 5:05 PM")
        XCTAssertEqual(RoutineWords.schedule(RoutineSchedule(kind: "weekly", hour: 0, daysOfWeek: [1, 2, 3, 4, 5])), "Weekdays at 12:00 AM")
        XCTAssertEqual(RoutineWords.schedule(RoutineSchedule(kind: "weekly", hour: 12, daysOfWeek: Array(0...6))), "Every day at 12:00 PM")
        XCTAssertEqual(RoutineWords.schedule(RoutineSchedule(kind: "interval", everyMinutes: 60)), "Every hour")
        XCTAssertEqual(RoutineWords.schedule(RoutineSchedule(kind: "interval", everyMinutes: 1440)), "Every day")
        XCTAssertEqual(RoutineWords.schedule(RoutineSchedule(kind: "interval", everyMinutes: 2880)), "Every 2 days")
        XCTAssertEqual(RoutineWords.schedule(RoutineSchedule(kind: "interval", everyMinutes: 5)), "Every 15 minutes", "at least 15 minutes")
        XCTAssertEqual(RoutineWords.schedule(RoutineSchedule(kind: "interval", everyMinutes: 90)), "Every 90 minutes")
        XCTAssertEqual(RoutineWords.schedule(RoutineSchedule(kind: "monthly")), "Monthly on day 1 at 9:00 AM")
    }

    func testNextRunTodayTomorrowOrTheDay() throws {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = try XCTUnwrap(TimeZone(identifier: "Asia/Singapore"))
        // Tue 1 Dec 2026, 8:00 in Singapore.
        let now = try XCTUnwrap(cal.date(from: DateComponents(year: 2026, month: 12, day: 1, hour: 8)))
        func ms(_ day: Int, _ hour: Int, _ minute: Int = 0) throws -> Double {
            try XCTUnwrap(cal.date(from: DateComponents(year: 2026, month: 12, day: day, hour: hour, minute: minute))).timeIntervalSince1970 * 1000
        }
        XCTAssertEqual(RoutineWords.nextRun(try ms(1, 9), now: now, calendar: cal), "Today 9:00 AM")
        XCTAssertEqual(RoutineWords.nextRun(try ms(2, 13, 30), now: now, calendar: cal), "Tomorrow 1:30 PM")
        XCTAssertEqual(RoutineWords.nextRun(try ms(7, 10), now: now, calendar: cal), "Mon 10:00 AM")
        XCTAssertEqual(RoutineWords.nextRun(nil, now: now, calendar: cal), "Not scheduled")
        XCTAssertEqual(RoutineWords.nextRun(0, now: now, calendar: cal), "Not scheduled")

        let weekdays = Routine(id: "r1", name: "Job check", schedule: RoutineSchedule(kind: "weekdays", hour: 9), nextRunAt: try ms(2, 9))
        XCTAssertEqual(RoutineWords.line(weekdays, now: now, calendar: cal), "Weekdays at 9:00 AM · next Tomorrow 9:00 AM")
        var paused = Routine(id: "r2", name: "Report", schedule: RoutineSchedule(kind: "weekly", hour: 10, daysOfWeek: [1]), enabled: false)
        XCTAssertEqual(RoutineWords.line(paused, now: now, calendar: cal), "Paused · was Mondays at 10:00 AM")
        paused.pausedReason = "Paused after 3 failed runs: Can't reach the site"
        XCTAssertEqual(RoutineWords.line(paused, now: now, calendar: cal), "Paused after 3 failed runs · was Mondays at 10:00 AM", "the Mac paused it, and says why")
    }

    func testCountsOutcomesAndSummaries() {
        XCTAssertEqual(RoutineWords.count([]), "None")
        XCTAssertEqual(RoutineWords.count([Routine(id: "a", name: "A"), Routine(id: "b", name: "B"), Routine(id: "c", name: "C", enabled: false)]), "2 on")
        XCTAssertEqual(RoutineWords.count([Routine(id: "c", name: "C", enabled: false)]), "1 paused")
        XCTAssertEqual(RoutineWords.outcome(RoutineRun(id: "1", outcome: "running")), "Working")
        XCTAssertEqual(RoutineWords.outcome(RoutineRun(id: "1", outcome: "ready")), "Ready")
        XCTAssertEqual(RoutineWords.outcome(RoutineRun(id: "1", outcome: "done")), "Resolved", "the status word, not Done")
        XCTAssertEqual(RoutineWords.outcome(RoutineRun(id: "1", outcome: "quiet")), "Quiet")
        XCTAssertEqual(RoutineWords.outcome(RoutineRun(id: "1", outcome: "failed")), "Failed")
        XCTAssertEqual(RoutineWords.outcome(RoutineRun(id: "1", outcome: "skipped_missed")), "Skipped")
        XCTAssertEqual(RoutineWords.summary(RoutineRun(id: "1", summary: "Found **3** new jobs.\nAdded them.")), "Found 3 new jobs. Added them.")
        XCTAssertEqual(RoutineWords.summary(RoutineRun(id: "1", outcome: "failed", error: "Timed out")), "Timed out")
        XCTAssertEqual(RoutineWords.summary(RoutineRun(id: "1", outcome: "skipped_overlap")), "The last run was still going")
    }

    // GET /api/routines?projectId= answers a list of the Mac's Routine. One that doesn't read is left out; fields
    // a Mac doesn't send are optional.
    func testDecodesTheMacsList() throws {
        let json = #"""
        [
          {"id":"r_1","projectId":"p_a","name":"Job check","prompt":"Check for new jobs","schedule":{"kind":"weekdays","hour":9,"minute":0,"timezone":"Asia/Singapore"},
           "enabled":true,"notify":"changes","missedPolicy":"catch_up","nextRunAt":1796000000000,"consecutiveFailures":0,
           "runs":[{"id":"run1","taskId":"t_9","scheduledFor":1,"startedAt":1795990000000,"endedAt":1795990100000,"outcome":"done","summary":"2 new jobs"},{"bad":true}],
           "createdAt":1,"updatedAt":2,"somethingNew":{"x":1}},
          {"id":"r_2","name":"Old Mac"},
          {"name":"no id"}
        ]
        """#
        let list = try JSONDecoder().decode(Lossy<Routine>.self, from: Data(json.utf8)).items
        XCTAssertEqual(list.map(\.id), ["r_1", "r_2"])
        XCTAssertEqual(list[0].schedule, RoutineSchedule(kind: "weekdays", hour: 9, minute: 0, timezone: "Asia/Singapore"))
        XCTAssertEqual(list[0].runs.map(\.id), ["run1"])
        XCTAssertEqual(list[0].runs.first?.taskId, "t_9")
        XCTAssertEqual(list[0].nextRunAt, 1_796_000_000_000)
        XCTAssertTrue(list[1].enabled)
        XCTAssertEqual(list[1].prompt, "")
        XCTAssertTrue(list[1].runs.isEmpty)
    }

    // The last list is kept for when the Mac is out of reach, and goes at sign-out.
    @MainActor
    func testTheLastListIsKeptAndForgottenAtSignOut() throws {
        let defaults = try XCTUnwrap(UserDefaults(suiteName: "routines-test"))
        defaults.removePersistentDomain(forName: "routines-test")
        let kept = ["p_a": [Routine(id: "r_1", projectId: "p_a", name: "Job check", schedule: RoutineSchedule(kind: "weekdays", hour: 9), runs: [RoutineRun(id: "x", outcome: "failed")])]]
        AppStore.saveRoutines(kept, defaults)
        XCTAssertEqual(AppStore.loadRoutines(defaults), kept)
        let store = AppStore()
        store.routines = kept
        store.forgetAccount(defaults)
        XCTAssertTrue(store.routines.isEmpty)
        XCTAssertTrue(AppStore.loadRoutines(defaults).isEmpty)
    }

    // Routines that start when something happens (app/src/shared/routines.ts formatTrigger): their trigger reads,
    // whatever fields it has, and shows in the same words as the Mac.
    func testLifeTriggersReadAndShowInWords() throws {
        let json = #"""
        [
          {"id":"a","name":"Statements","trigger":{"kind":"folder","path":"/Users/me/Downloads","match":"*.pdf"}},
          {"id":"b","name":"Price","trigger":{"kind":"page","url":"https://www.shop.example.com/item/1","below":300,"everyMinutes":30}},
          {"id":"c","name":"Bank","trigger":{"kind":"email","from":"my bank","everyMinutes":5}},
          {"id":"d","name":"Prep","trigger":{"kind":"calendar","minutesBefore":15}},
          {"id":"e","name":"New kind","trigger":{"kind":"tide","height":2}},
          {"id":"f","name":"Odd","trigger":{"kind":"page","url":"https://example.com/news/","below":"cheap"}}
        ]
        """#
        let list = try JSONDecoder().decode(Lossy<Routine>.self, from: Data(json.utf8)).items
        XCTAssertEqual(list.map(\.id), ["a", "b", "c", "d", "e", "f"])
        XCTAssertEqual(RoutineWords.starts(list[0]), "When a file matching \"*.pdf\" lands in Downloads")
        XCTAssertEqual(RoutineWords.starts(list[1]), "When the price on shop.example.com drops below 300")
        XCTAssertEqual(RoutineWords.starts(list[2]), "When an email from my bank arrives")
        XCTAssertEqual(RoutineWords.starts(list[3]), "When an event starts in 15 minutes")
        XCTAssertEqual(RoutineWords.starts(list[4]), "When something happens")
        XCTAssertEqual(RoutineWords.starts(list[5]), "When example.com/news changes", "a bad number is left out")
        XCTAssertEqual(RoutineWords.line(list[0]), "When a file matching \"*.pdf\" lands in Downloads · listening")
        XCTAssertEqual(RoutineWords.trigger(RoutineTrigger(kind: "calendar", minutesBefore: 60, calendar: "Work")), "When a Work event starts in an hour")
        XCTAssertEqual(RoutineWords.trigger(RoutineTrigger(kind: "github", event: "ci_failed", repo: "surfers")), "On CI check fails on PR · surfers")
    }
}
