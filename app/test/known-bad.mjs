// Tests we already know are bad, so nobody chases them again. `make e2e` and `make check` read this list: a listed test
// gets one more try, and if it fails again it is reported as known and doesn't stop anything.
//
// suite  browser (test/<test>-e2e.mjs) or iphone (Class.testName in ios/Tests)
// kind   flaky  (fails now and then with no change) or broken (fails every time, on main too)
// until  the day somebody has to fix it or remove the test. After it, the nightly run goes red until that's done;
//        it still never stops a task. Give a new entry about four weeks.
// why    what goes wrong, in one line. No links to private things: this repo is public.
export const KNOWN_BAD = [
  { suite: 'browser', test: 'chat-send', kind: 'flaky', since: '2026-12-22', until: '2027-01-22', why: '"Send button, tall message box" says the chat moved up 16px in some runs, on main too' },
  { suite: 'browser', test: 'box-grow', kind: 'flaky', since: '2026-12-28', until: '2027-01-25', why: 'in a group chat, one frame after deleting text shows the chat off its end by as much as the box shrank, in some runs, on main too' },
  { suite: 'browser', test: 'speed', kind: 'broken', since: '2026-12-28', until: '2027-01-25', why: 'the open chat draws once (none of its rows) while another crew member works, on main too' },
  { suite: 'browser', test: 'pins', kind: 'broken', since: '2026-12-30', until: '2027-01-27', why: 'for a crew member with no repo the side panel\'s one tab reads as empty instead of Details, on main too' },
  { suite: 'iphone', test: 'ReviewFixTests.testThePagePictureWaitsForThePageToSettle', kind: 'flaky', since: '2026-12-10', until: '2027-01-22', why: 'takes the picture at "step 8" instead of "settled" when the Mac is busy' },
  { suite: 'iphone', test: 'ScreenInputTests.testPageReportsWhereTheScreenIs', kind: 'flaky', since: '2026-12-10', until: '2027-01-22', why: 'waits for a web page, which can be late when the Mac is busy' },
];

export const today = () => new Date().toISOString().slice(0, 10);
export const knownBad = (suite, test) => KNOWN_BAD.find((k) => k.suite === suite && k.test === test);
