'use strict';

/* =============================================================
   TRENDLINE — TRAINING

   What is next, how the week is going, what to put in the boxes
   before a set, and what was worth celebrating after one. Pure
   functions over workout and plan records: no DOM, no storage.

   Workouts here are the Store's records. A row in `sets` is one
   planned set; `done` says whether it happened.
   ============================================================= */

var Train = (function () {

  var WL_ = (typeof WL !== 'undefined') ? WL
    : (typeof require !== 'undefined' ? require('./core.js') : null);

  function num(v) {
    return (v === null || v === undefined || v === '' || !isFinite(Number(v))) ? null : Number(v);
  }

  function doneSets(w) {
    return (Array.isArray(w && w.sets) ? w.sets : []).filter(function (r) { return r && r.done; });
  }

  function rows(w) {
    return (Array.isArray(w && w.sets) ? w.sets : []).filter(function (r) { return r && r.ex; });
  }

  /* Did this record count as training? Steps never do. A set-logger
     workout counts once it is finished with something in it; anything
     added by hand counts as it stands. */
  function counts(w) {
    if (!w || w.deletedAt || w.kind === 'steps') return false;
    if (rows(w).length) return !!w.finishedAt && doneSets(w).length > 0;
    return true;
  }

  function byTime(a, b) {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    return (a.createdAt || '') < (b.createdAt || '') ? -1 : 1;
  }

  /* ---------------------------------------------------------------
     WHAT IS NEXT

     The order of the program is what matters, not the calendar. Miss
     a Thursday and Thursday's workout is simply next; nothing is
     skipped and nothing piles up. The schedule's day numbers are used
     only for the gaps between workouts, to say when it is due.
     --------------------------------------------------------------- */

  function activeProgram(programs, workouts, chosenId, planById) {
    var list = (programs || []).filter(function (p) { return (p.schedule || []).length; });
    if (!list.length) return null;
    var i, chosen = list.filter(function (p) { return p.id === chosenId; })[0];
    if (chosen) return chosen;
    /* Nothing chosen: whichever one was last actually trained. */
    var recent = (workouts || []).filter(counts).sort(byTime).reverse();
    for (i = 0; i < recent.length; i++) {
      var hit = list.filter(function (p) {
        return p.schedule.some(function (d) { return matches(recent[i], d, planById); });
      })[0];
      if (hit) return hit;
    }
    return list.slice().sort(function (a, b) {
      return (a.updatedAt || '') < (b.updatedAt || '') ? 1 : -1;
    })[0];
  }

  function matches(w, slot, planById) {
    if (!w.templateId) return false;
    if (w.templateId === slot.planId) return true;
    var p = planById(slot.planId);
    return !!(p && p.sourceId && p.sourceId === w.templateId);
  }

  function nextWorkout(opts) {
    var pg = opts.program, planById = opts.planById;
    if (!pg) return null;
    var slots = (pg.schedule || []).filter(function (d) {
      var p = planById(d.planId);
      return p && (p.items || []).length;
    }).sort(function (a, b) { return a.day - b.day; });
    if (!slots.length) return null;

    var pos = 0, last = null, lastSlot = -1;
    (opts.workouts || []).filter(counts).sort(byTime).forEach(function (w) {
      for (var i = 0; i < slots.length; i++) {
        var at = (pos + i) % slots.length;
        if (matches(w, slots[at], planById)) {
          pos = (at + 1) % slots.length; last = w.date; lastSlot = at;
          return;
        }
      }
    });

    var due = opts.today;
    if (last) {
      var gap = slots[pos].day - slots[lastSlot].day;
      if (gap <= 0) gap += 7;
      due = WL_.addDays(last, gap);
    }
    return {
      plan: planById(slots[pos].planId), program: pg,
      position: pos + 1, of: slots.length,
      last: last, due: due, isDue: due <= opts.today,
      daysSince: last ? WL_.daysBetween(last, opts.today) : null
    };
  }

  /* ---------------------------------------------------------------
     THE WEEK

     Weeks run Monday to Sunday and the unit is a day trained. The
     streak is counted in weeks, not days, because rest days are part
     of the program and a daily streak would punish taking them. This
     week never breaks a streak while it is still going.
     --------------------------------------------------------------- */

  function weekStart(key) {
    var dow = WL_.fromKey(key).getDay();
    return WL_.addDays(key, -((dow + 6) % 7));
  }

  /* goals: [{ from: weekStart, goal }]. A changed goal applies from
     its own week on, so raising it never rewrites weeks already won. */
  function goalFor(goals, week, fallback) {
    var list = (goals || []).slice().sort(function (a, b) { return a.from < b.from ? -1 : 1; });
    var g = list.length ? (list[0].before || fallback) : fallback;
    list.forEach(function (x) { if (x.from <= week) g = x.goal; });
    return Math.max(1, Math.min(7, g || 2));
  }

  function setGoal(goals, week, goal, fallback) {
    var before = (goals && goals.length) ? (goals.slice().sort(function (a, b) {
      return a.from < b.from ? -1 : 1; })[0].before || fallback) : fallback;
    var next = (goals || []).filter(function (x) { return x.from !== week; })
      .concat([{ from: week, goal: Math.max(1, Math.min(7, goal)) }])
      .sort(function (a, b) { return a.from < b.from ? -1 : 1; });
    return next.map(function (x) { return { from: x.from, goal: x.goal, before: before }; });
  }

  function consistency(workouts, today, goals, fallback) {
    var days = {}, total = 0;
    (workouts || []).forEach(function (w) {
      if (!counts(w)) return;
      total++;
      if (w.date <= today) days[w.date] = 1;
    });
    var perWeek = {};
    Object.keys(days).forEach(function (d) {
      var k = weekStart(d); perWeek[k] = (perWeek[k] || 0) + 1;
    });
    var ws = weekStart(today), goal = goalFor(goals, ws, fallback);
    var strip = [];
    for (var i = 0; i < 7; i++) {
      var k = WL_.addDays(ws, i);
      strip.push({ date: k, trained: !!days[k], today: k === today, future: k > today });
    }
    function met(week) { return (perWeek[week] || 0) >= goalFor(goals, week, fallback); }

    var prior = 0, wk = WL_.addDays(ws, -7);
    while (met(wk)) { prior++; wk = WL_.addDays(wk, -7); }
    var hit = met(ws);

    var best = 0, run = 0, first = Object.keys(perWeek).sort()[0];
    for (wk = first; wk && wk <= ws; wk = WL_.addDays(wk, 7)) {
      run = met(wk) ? run + 1 : 0;
      if (run > best) best = run;
    }
    return {
      week: strip, done: perWeek[ws] || 0, goal: goal, hit: hit,
      streak: prior + (hit ? 1 : 0), prior: prior, best: best, total: total,
      daysLeft: 7 - WL_.daysBetween(ws, today)
    };
  }

  var MILESTONES = [1, 5, 10, 25, 50, 75, 100, 150, 200, 250, 300, 400, 500, 750, 1000];

  function nextMilestone(total) {
    for (var i = 0; i < MILESTONES.length; i++) if (MILESTONES[i] > total) return MILESTONES[i];
    return (Math.floor(total / 500) + 1) * 500;
  }

  function isMilestone(total) { return MILESTONES.indexOf(total) >= 0; }

  /* One line under the week. Says what the next workout is worth, and
     never scolds: someone reading this has already opened the app. */
  function weekLine(c) {
    var left = c.goal - c.done;
    if (!c.total) return 'Your first workout starts the count.';
    if (c.hit) {
      return c.streak > 1
        ? 'Goal met. That is ' + c.streak + ' weeks in a row.'
        : 'Goal met for this week.';
    }
    var more = left + ' more workout' + (left === 1 ? '' : 's');
    if (left > c.daysLeft) return 'Every workout still counts. Next week is a fresh start.';
    if (c.prior) return more + ' this week makes it ' + (c.prior + 1) + ' weeks in a row.';
    return more + ' to meet your goal this week.';
  }

  /* ---------------------------------------------------------------
     THE LIVE WORKOUT
     --------------------------------------------------------------- */

  /* Rows into exercises: consecutive rows for the same exercise. */
  function groups(sets) {
    var out = [];
    (sets || []).forEach(function (r, i) {
      var g = out[out.length - 1];
      if (!g || g.ex !== r.ex) {
        g = { ex: r.ex, name: r.name, rows: [], done: 0 };
        out.push(g);
      }
      g.rows.push(i);
      if (r.done) g.done++;
    });
    return out;
  }

  /* Which set to show: the first one left in the exercise being
     worked on, else the first one left anywhere. -1 when finished. */
  function currentRow(sets, startAt) {
    var gs = groups(sets), i, j;
    function open(g) {
      for (j = 0; j < g.rows.length; j++) if (!sets[g.rows[j]].done) return g.rows[j];
      return -1;
    }
    for (i = 0; i < gs.length; i++) {
      if (gs[i].rows.indexOf(startAt) >= 0) {
        var here = open(gs[i]);
        if (here >= 0) return here;
      }
    }
    for (i = 0; i < gs.length; i++) { var o = open(gs[i]); if (o >= 0) return o; }
    return -1;
  }

  /* The sets from the last workout that had this exercise in it. */
  function lastTime(workouts, exId, before) {
    var prior = (workouts || []).filter(function (w) {
      return !w.deletedAt && w.id !== before.id && byTime(w, before) < 0 &&
        doneSets(w).some(function (r) { return r.ex === exId; });
    }).sort(byTime);
    if (!prior.length) return null;
    var w = prior[prior.length - 1];
    return { date: w.date, sets: doneSets(w).filter(function (r) { return r.ex === exId; }) };
  }

  /* What goes in the boxes before a set, so that tapping Done is the
     whole job when the set goes to plan.

     Weight: what the last set today used, else what the coach says.
     Reps:   one better than last time, inside the target range. */
  function prefill(sets, i, advice, last) {
    var r = sets[i], j;
    var min = num(r.targetMin), max = num(r.targetMax);
    var out = { load: null, reps: min, rir: num(r.rirTarget) };
    if (r.done) return { load: num(r.load), reps: num(r.reps), rir: num(r.rir) };

    for (j = i - 1; j >= 0 && sets[j].ex === r.ex; j--) {
      if (sets[j].done) {
        return { load: num(sets[j].load), reps: num(sets[j].reps),
          rir: num(sets[j].rir) === null ? out.rir : num(sets[j].rir) };
      }
    }
    if (advice && num(advice.load) !== null) out.load = num(advice.load);
    if (!last || !last.sets.length) return out;

    var prev = last.sets[Math.min(r.idx - 1, last.sets.length - 1)] || last.sets[0];
    if (out.load === null) out.load = num(prev.load);
    var before = num(prev.reps);
    if (before === null) return out;
    if (r.unit !== 'reps') { out.reps = Math.max(before, min || 0); return out; }

    var act = advice && advice.action;
    if (act === 'increase' || act === 'reduce') out.reps = min;
    else if (act === 'add_reps' && num(advice.load) !== null) out.reps = before + 1;
    else out.reps = Math.max(min || 1, Math.min(max || before + 1, before + 1));
    return out;
  }

  /* Plus and minus move through weights that exist in this room. Past
     either end, or with no list, it is five pounds at a time. */
  function stepLoad(loads, current, dir) {
    var c = num(current), i;
    var list = (loads || []).slice().sort(function (a, b) { return a - b; });
    if (c === null) return dir > 0 ? (list.length ? list[0] : 5) : null;
    if (dir > 0) {
      for (i = 0; i < list.length; i++) if (list[i] > c) return list[i];
      return list.length ? c : c + 5;
    }
    for (i = list.length - 1; i >= 0; i--) if (list[i] < c) return list[i];
    return list.length ? 0 : Math.max(0, c - 5);
  }

  function repStep(unit) {
    return unit === 'seconds' ? 5 : unit === 'meters' ? 10 : 1;
  }

  /* Swapping replaces what is left. Sets already done stay logged
     against the exercise they were done on. */
  function swapExercise(sets, rowIndex, item) {
    var gs = groups(sets), g = gs.filter(function (x) { return x.rows.indexOf(rowIndex) >= 0; })[0];
    if (!g) return sets;
    var n = 0;
    return sets.map(function (r, i) {
      if (g.rows.indexOf(i) < 0 || r.done) return r;
      n++;
      return {
        ex: item.ex, name: item.name, idx: n,
        targetMin: item.min, targetMax: item.max,
        rirTarget: item.rir === undefined ? null : item.rir,
        unit: item.unit || 'reps', scope: item.scope || 'total', rest: item.rest || r.rest,
        load: null, reps: null, rir: null, done: false
      };
    });
  }

  /* ---------------------------------------------------------------
     TIME
     --------------------------------------------------------------- */

  /* Minutes from the first tap to the last set. A gap over fifteen
     minutes counts as fifteen, so a phone call, or finishing the
     workout from the sofa that evening, does not become training. */
  var MAX_GAP = 15;

  function activeMinutes(w) {
    var times = [Date.parse(w.createdAt)], logged = 0, untimed = 0;
    doneSets(w).forEach(function (r) {
      if (r.at) times.push(Date.parse(r.at)); else untimed++;
      if (r.unit === 'minutes') logged += num(r.reps) || 0;
    });
    times = times.filter(isFinite).sort(function (a, b) { return a - b; });
    var total = 0;
    for (var i = 1; i < times.length; i++) {
      total += Math.min(MAX_GAP, (times[i] - times[i - 1]) / 60000);
    }
    /* Sets logged before times were kept: about three minutes each. */
    total += untimed * 3;
    return Math.max(1, Math.round(Math.max(total, logged)));
  }

  /* ---------------------------------------------------------------
     RECORDS

     Only claimed against real history: the first time doing something
     is a starting point, not a record.
     --------------------------------------------------------------- */

  function record(workouts, w, row) {
    if (!row || !row.done || num(row.reps) === null || row.reps <= 0) return null;
    var earlier = [];
    (workouts || []).forEach(function (x) {
      if (x.deletedAt || x.id === w.id || byTime(x, w) > 0) return;
      doneSets(x).forEach(function (r) {
        if (r.ex === row.ex && (r.unit || 'reps') === (row.unit || 'reps')) earlier.push(r);
      });
    });
    if (!earlier.length) return null;

    var load = num(row.load) || 0, heaviest = 0, mostReps = 0, comparable = false;
    earlier.forEach(function (r) {
      var l = num(r.load) || 0;
      if (l > heaviest) heaviest = l;
      if (l >= load) { comparable = true; mostReps = Math.max(mostReps, num(r.reps) || 0); }
    });
    if (heaviest > 0 && load > heaviest) return { type: 'weight', load: load, reps: row.reps, was: heaviest };
    if (comparable && row.reps > mostReps) {
      return { type: 'reps', load: load, reps: row.reps, was: mostReps, unit: row.unit || 'reps' };
    }
    return null;
  }

  /* The best record per exercise, for the summary. */
  function records(workouts, w) {
    var by = {}, order = [];
    doneSets(w).forEach(function (r) {
      var hit = record(workouts, w, r);
      if (!hit) return;
      hit.ex = r.ex; hit.name = r.name;
      var cur = by[r.ex];
      if (!cur) { by[r.ex] = hit; order.push(r.ex); return; }
      if (hit.type === 'weight' && (cur.type !== 'weight' || hit.load > cur.load)) by[r.ex] = hit;
      else if (hit.type === cur.type && hit.load === cur.load && hit.reps > cur.reps) by[r.ex] = hit;
    });
    return order.map(function (k) { return by[k]; });
  }

  function volume(w) {
    var v = 0;
    doneSets(w).forEach(function (r) { v += (num(r.load) || 0) * (num(r.reps) || 0); });
    return Math.round(v);
  }

  /* The same workout, last time round. */
  function previousOf(workouts, w) {
    var same = (workouts || []).filter(function (x) {
      return x.id !== w.id && counts(x) && rows(x).length && byTime(x, w) < 0 &&
        (w.templateId ? x.templateId === w.templateId : x.name === w.name);
    }).sort(byTime);
    return same.length ? same[same.length - 1] : null;
  }

  return {
    counts: counts, doneSets: doneSets, weekStart: weekStart,
    activeProgram: activeProgram, nextWorkout: nextWorkout,
    goalFor: goalFor, setGoal: setGoal, consistency: consistency, weekLine: weekLine,
    nextMilestone: nextMilestone, isMilestone: isMilestone,
    groups: groups, currentRow: currentRow, lastTime: lastTime, prefill: prefill,
    stepLoad: stepLoad, repStep: repStep, swapExercise: swapExercise,
    activeMinutes: activeMinutes, record: record, records: records,
    volume: volume, previousOf: previousOf
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = Train;
