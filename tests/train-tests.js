'use strict';

/* Tests for the training layer: what is next, the week, prefilled
   sets, swaps, minutes and records. */

(function (root) {
  var WL = root.WL || require('../js/core.js');
  var Train = root.Train || require('../js/train.js');
  var failures = [], passes = 0;

  function check(name, cond, detail) {
    if (cond) passes++;
    else failures.push({ test: name, detail: detail === undefined ? '' : String(detail) });
  }
  function eq(name, got, want) {
    check(name, JSON.stringify(got) === JSON.stringify(want), JSON.stringify(got) + ' vs ' + JSON.stringify(want));
  }

  var n = 0;
  function set(ex, load, reps, x) {
    return Object.assign({ ex: ex, name: ex, idx: 1, targetMin: 8, targetMax: 12, rirTarget: 3,
      unit: 'reps', load: load, reps: reps, rir: 3, done: true }, x || {});
  }
  function todo(ex, idx, x) {
    return set(ex, null, null, Object.assign({ idx: idx, rir: null, done: false }, x || {}));
  }
  function wo(date, tpl, sets, x) {
    n++;
    return Object.assign({ id: 'w' + n, date: date, kind: 'lifting', templateId: tpl, name: tpl,
      createdAt: date + 'T10:00:00.000Z', finishedAt: date + 'T11:00:00.000Z',
      sets: sets || [set('a', 50, 10)] }, x || {});
  }

  /* ---------- what is next ---------- */
  var plans = {
    A: { id: 'A', name: 'A', sourceId: 'full_a', items: [{}] },
    B: { id: 'B', name: 'B', sourceId: 'full_b', items: [{}] },
    E: { id: 'E', name: 'E', items: [] }
  };
  function byId(id) { return plans[id] || null; }
  var pg = { id: 'P', schedule: [{ day: 4, planId: 'B' }, { day: 1, planId: 'A' }] };
  function next(ws, today) { return Train.nextWorkout({ program: pg, planById: byId, workouts: ws, today: today }); }

  var r = next([], '2026-09-07');
  eq('starts at day one', [r.plan.id, r.isDue, r.last], ['A', true, null]);
  r = next([wo('2026-09-07', 'A')], '2026-09-08');
  eq('then the second, due after the gap', [r.plan.id, r.due, r.isDue], ['B', '2026-09-10', false]);
  r = next([wo('2026-09-07', 'A')], '2026-09-20');
  eq('a missed day waits rather than being skipped', [r.plan.id, r.isDue, r.daysSince], ['B', true, 13]);
  r = next([wo('2026-09-07', 'A'), wo('2026-09-10', 'B')], '2026-09-11');
  eq('wraps round to the start', [r.plan.id, r.due], ['A', '2026-09-14']);
  r = next([wo('2026-09-07', 'full_a')], '2026-09-10');
  eq('a catalog session counts as its copy', r.plan.id, 'B');
  r = next([wo('2026-09-07', 'A', null, { finishedAt: null })], '2026-09-08');
  eq('an unfinished workout does not advance it', r.plan.id, 'A');
  r = next([wo('2026-09-07', 'A', [todo('a', 1)])], '2026-09-08');
  eq('nor does one with nothing logged', r.plan.id, 'A');
  var ul = { id: 'U', schedule: [{ day: 1, planId: 'A' }, { day: 2, planId: 'B' }, { day: 4, planId: 'A' }, { day: 5, planId: 'B' }] };
  r = Train.nextWorkout({ program: ul, planById: byId, today: '2026-09-09',
    workouts: [wo('2026-09-07', 'A'), wo('2026-09-08', 'B')] });
  eq('a repeated workout keeps its place', [r.plan.id, r.position, r.due], ['A', 3, '2026-09-10']);
  eq('no usable days means nothing next', Train.nextWorkout({ program: { schedule: [{ day: 1, planId: 'E' },
    { day: 2, planId: 'gone' }] }, planById: byId, workouts: [], today: '2026-09-09' }), null);

  var other = { id: 'Q', updatedAt: '2', schedule: [{ day: 1, planId: 'E' }] };
  eq('the chosen program wins', Train.activeProgram([pg, other], [], 'P', byId).id, 'P');
  eq('else the one last trained', Train.activeProgram([other, pg], [wo('2026-09-07', 'A')], null, byId).id, 'P');
  eq('else the newest', Train.activeProgram([pg, other], [], 'deleted', byId).id, 'Q');
  eq('no programs', Train.activeProgram([], [], null, byId), null);

  /* ---------- the week ---------- */
  eq('weeks start Monday', Train.weekStart('2026-09-13'), '2026-09-07');
  eq('and Monday is its own start', Train.weekStart('2026-09-07'), '2026-09-07');
  var hist = [wo('2026-08-24', 'A'), wo('2026-08-27', 'B'), wo('2026-08-31', 'A'), wo('2026-09-03', 'B'), wo('2026-09-07', 'A')];
  var c = Train.consistency(hist, '2026-09-08', [], 2);
  eq('this week does not break a streak', [c.done, c.hit, c.streak, c.best, c.total], [1, false, 2, 2, 5]);
  eq('the line says what the next one earns', Train.weekLine(c), '1 more workout this week makes it 3 weeks in a row.');
  c = Train.consistency(hist.concat([wo('2026-09-10', 'B')]), '2026-09-10', [], 2);
  eq('meeting the goal extends it', [c.hit, c.streak, c.best], [true, 3, 3]);
  c = Train.consistency(hist, '2026-09-20', [], 2);
  eq('a missed week ends it and the best stays', [c.streak, c.best], [0, 2]);
  eq('no scolding when the goal is out of reach', Train.weekLine(c), 'Every workout still counts. Next week is a fresh start.');
  c = Train.consistency([wo('2026-09-07', 'A'), wo('2026-09-07', 'B')], '2026-09-08', [], 2);
  eq('two in a day is one day trained', c.done, 1);
  c = Train.consistency([{ id: 's', kind: 'steps', date: '2026-09-07', steps: 9000 },
    { id: 'k', kind: 'cardio', date: '2026-09-08', minutes: 30 }], '2026-09-08', [], 2);
  eq('steps are not a workout, cardio is', [c.done, c.total], [1, 1]);
  var goals = Train.setGoal([], '2026-09-07', 4, 2);
  c = Train.consistency(hist, '2026-09-08', goals, 2);
  eq('raising the goal keeps weeks already won', [c.goal, c.prior], [4, 2]);
  c = Train.consistency(hist, '2026-09-08', goals, 5);
  eq('even if the program changes later', c.prior, 2);
  eq('goal stays between one and seven', Train.setGoal([], '2026-09-07', 9, 2)[0].goal, 7);
  eq('the first line is an invitation', Train.weekLine(Train.consistency([], '2026-09-13', [], 2)), 'Your first workout starts the count.');
  eq('empty history', Train.consistency([], '2026-09-08', [], 2).best, 0);
  eq('next milestone', [Train.nextMilestone(0), Train.nextMilestone(10), Train.nextMilestone(1000)], [1, 25, 1500]);

  /* ---------- moving through the workout ---------- */
  var s = [set('a', 50, 10), todo('a', 2), todo('b', 1), todo('b', 2)];
  eq('grouped by exercise', Train.groups(s).map(function (g) { return [g.ex, g.rows.length, g.done]; }), [['a', 2, 1], ['b', 2, 0]]);
  eq('first set left', Train.currentRow(s, -1), 1);
  eq('stays on a chosen exercise', Train.currentRow(s, 3), 2);
  s[2].done = s[3].done = true;
  eq('then goes back for what was left', Train.currentRow(s, 3), 1);
  s[1].done = true;
  eq('and knows when it is over', Train.currentRow(s, 1), -1);

  /* ---------- prefill ---------- */
  var last = { sets: [set('a', 50, 9), set('a', 50, 8, { idx: 2 })] };
  var t = [todo('a', 1), todo('a', 2)];
  eq('holding aims one rep better', Train.prefill(t, 0, { action: 'hold', load: 50 }, last), { load: 50, reps: 10, rir: 3 });
  eq('set two compares with set two', Train.prefill(t, 1, { action: 'hold', load: 50 }, last).reps, 9);
  eq('more weight goes back to the bottom', Train.prefill(t, 0, { action: 'increase', load: 60 }, last), { load: 60, reps: 8, rir: 3 });
  eq('never past the top while holding', Train.prefill(t, 0, { action: 'hold', load: 50 }, { sets: [set('a', 50, 12)] }).reps, 12);
  eq('unless building reps across a big jump', Train.prefill(t, 0, { action: 'add_reps', load: 50 }, { sets: [set('a', 50, 12)] }).reps, 13);
  eq('first time has no weight to guess', Train.prefill(t, 0, { action: 'establish', load: null }, null), { load: null, reps: 8, rir: 3 });
  eq('later sets copy the one just done', Train.prefill([set('a', 55, 11, { rir: 2 }), todo('a', 2)], 1, { load: 50 }, last), { load: 55, reps: 11, rir: 2 });
  eq('editing shows what was logged', Train.prefill([set('a', 55, 11)], 0, null, null).reps, 11);

  eq('steps through real weights', [Train.stepLoad([5, 10, 15, 25], 15, 1), Train.stepLoad([5, 10, 15, 25], 15, -1)], [25, 10]);
  eq('from an odd weight to the nearest', Train.stepLoad([5, 10, 15, 25], 17, 1), 25);
  eq('stops at the heaviest, goes down to zero', [Train.stepLoad([5, 25], 25, 1), Train.stepLoad([5, 25], 5, -1)], [25, 0]);
  eq('blank starts at the lightest', [Train.stepLoad([5, 10], null, 1), Train.stepLoad([], null, 1), Train.stepLoad([5], null, -1)], [5, 5, null]);

  /* ---------- swap ---------- */
  var before = [set('a', 50, 10), todo('a', 2, { rest: 90 }), todo('b', 1)];
  var sw = Train.swapExercise(before, 1, { ex: 'z', name: 'Z', min: 6, max: 10, rir: 2 });
  eq('a swap keeps what was done', sw.map(function (x) { return x.ex; }), ['a', 'z', 'b']);
  eq('and takes the new target', [sw[1].idx, sw[1].targetMax, sw[1].rest, sw[1].done], [1, 10, 90, false]);
  eq('the original rows are untouched', before[1].ex, 'a');

  /* ---------- minutes ---------- */
  function at(m) { return new Date(Date.parse('2026-09-07T10:00:00.000Z') + m * 60000).toISOString(); }
  eq('from the start to the last set', Train.activeMinutes(wo('2026-09-07', 'A', [set('a', 50, 10, { at: at(5) }), set('a', 50, 10, { at: at(14) })])), 14);
  eq('a long gap is capped', Train.activeMinutes(wo('2026-09-07', 'A', [set('a', 50, 10, { at: at(5) }), set('a', 50, 10, { at: at(305) })])), 20);
  eq('minutes logged as a set count in full', Train.activeMinutes(wo('2026-09-07', 'A', [set('c', null, 30, { unit: 'minutes', at: at(30) })])), 30);
  eq('older sets without times', Train.activeMinutes(wo('2026-09-07', 'A', [set('a', 5, 5), set('a', 5, 5)])), 6);

  /* ---------- records ---------- */
  var old = wo('2026-09-01', 'A', [set('a', 50, 10), set('p', null, 12)]);
  function rec(row) { var w = wo('2026-09-07', 'A', [row]); var x = Train.record([old, w], w, row); return x && x.type; }
  eq('heavier than ever', rec(set('a', 60, 8)), 'weight');
  eq('more reps at the same weight', rec(set('a', 50, 11)), 'reps');
  eq('matching it is not a record', rec(set('a', 50, 10)), null);
  eq('nor is lighter for no more reps', rec(set('a', 40, 10)), null);
  eq('bodyweight counts reps', rec(set('p', null, 13)), 'reps');
  eq('the first time is not a record', rec(set('new', 50, 10)), null);
  eq('zero reps is never one', rec(set('a', 60, 0)), null);
  var big = wo('2026-09-07', 'A', [set('a', 50, 11), set('a', 60, 8), set('a', 65, 6), set('p', null, 9)]);
  eq('one per exercise, the heaviest', Train.records([old, big], big).map(function (x) { return [x.ex, x.load]; }), [['a', 65]]);
  eq('a later workout never undoes it', Train.records([old, big, wo('2026-09-09', 'A', [set('a', 90, 9)])], big).length, 1);

  eq('last time is the most recent before', Train.lastTime([old, big], 'a', wo('2026-09-08', 'A')).date, '2026-09-07');
  eq('and never the one in progress', Train.lastTime([big], 'a', big), null);
  eq('volume', Train.volume(old), 500);
  eq('the same workout last time', Train.previousOf([old, big], big).id, old.id);

  var summary = { passes: passes, failures: failures.length, detail: failures };
  root.__results = summary;
  if (typeof document !== 'undefined') {
    var el = document.getElementById('out');
    if (el) { el.textContent = JSON.stringify(summary, null, 2); el.className = failures.length ? 'fail' : 'pass'; }
  }
  if (typeof module !== 'undefined' && typeof process !== 'undefined') {
    console.log(JSON.stringify(summary, null, 2));
    if (failures.length) process.exit(1);
  }
})(typeof window !== 'undefined' ? window : globalThis);
