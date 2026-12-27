'use strict';

/* =============================================================
   TRENDLINE — UI
   Render-on-change. Every input writes to the store and calls
   render(); no virtual DOM and no framework, because the whole
   surface is five panels.
   ============================================================= */

(function () {

  var $ = function (id) { return document.getElementById(id); };

  /* Bumped by hand on each deploy, and shown under Setup → Version.
     Its only job is to let "it still looks old" be answered with a
     number instead of a guess. Keep it in step with CACHE in sw.js. */
  var BUILD = '2026-12-27.36';

  /* THE HALF-DEPLOYED PAGE

     A deploy changes this file and index.html together, and GitHub
     Pages puts max-age=600 on both. For ten minutes afterwards a
     browser that visited recently can pair a fresh copy of this script
     with an index.html that predates it, because the two are separate
     objects in the HTTP cache and expire independently. Until now that
     was survivable: the old markup and the old script were close
     enough that the mismatch mostly rendered.

     It is not survivable any more. This release moved the food
     composer, the amount editor and the quick-add strip, so the
     elements this file binds to on the way up do not exist in the
     previous markup — and binding a listener to null throws before the
     first render, leaving a page that is not stale but dead.

     Defending every lookup would be the wrong fix: it would turn a
     loud, correct failure into a hundred quiet ones. So notice it
     once, here. If the markup this script was built against is not on
     the page, the page is the stale half of the pair. Reload; the
     service worker fetches HTML network-first with revalidation, so
     the second attempt gets the matching copy.

     Once only, and recorded in sessionStorage rather than attempted
     again: a reload loop against a genuinely broken deploy is worse
     than the broken deploy, because it takes away the screen you would
     have read the problem off.

     The element named below has to exist in the CURRENT markup and be
     one this file would not work without. It was #quickAddCard until
     that card was deleted, then the insight card, then the deficit; a guard pointing at
     something since deleted is a reload loop that ships silently. */
  if (!$('nextCard')) {
    var RELOADED = 'tl.staleShell';
    var tried = false;
    try { tried = !!sessionStorage.getItem(RELOADED); } catch (e) {}
    if (!tried) {
      try { sessionStorage.setItem(RELOADED, '1'); } catch (e) {}
      location.reload();
      return;
    }
    /* Second time through: say so rather than throwing. */
    if (document.body) {
      document.body.insertAdjacentHTML('afterbegin',
        '<div class="note" style="margin:var(--s-4)">This page is an older copy than the code ' +
        'that runs it, and reloading did not fix it. Close the app and open it again; if it ' +
        'persists, the deploy is half-published.</div>');
    }
    return;
  }
  try { sessionStorage.removeItem('tl.staleShell'); } catch (e) {}

  var day = WL.todayKey();
  var range = 30;
  var foodFilterText = '';
  var authStage = 'idle';       /* idle | password | codeRequest | code */
  var authEmail = '';
  var authMessage = '';
  var syncing = false;
  var lookup = { results: [], status: '', open: false, exhausted: false };
  var macroKey = 'protein';     /* which macro the Trend chart is showing */
  var trendView = 'food';       /* Trend sub-tab: food | training */
  var libKind = 'food';         /* Foods panel: food | recipe */
  var microView = 'today';      /* Micronutrient card: today | 14 */
  var tagFilter = null;         /* active tag chip, or null for all */
  var trainView = 'today';      /* Train sub-tab: today | workouts | exercises */
  var exQuery = '';             /* exercise search box */
  var exOpenId = null;          /* exercise whose detail card is open */
  var gymError = '';            /* catalog load failure, shown rather than swallowed */
  var planKind = 'workout';     /* Workouts view: workout | program */
  var editing_plan = null;      /* the plan being edited, as a working copy */
  var peSearch = '';            /* exercise search inside the editor */

  function fmt(n, dp) {
    if (n === null || n === undefined || !isFinite(n)) return '—';
    return n.toFixed(dp === undefined ? 0 : dp);
  }
  function signed(n, dp) {
    if (n === null || !isFinite(n)) return '—';
    return (n > 0 ? '+' : '') + n.toFixed(dp === undefined ? 1 : dp);
  }
  function esc(s) { return Chart.esc(s); }

  function longDate(key) {
    var d = WL.fromKey(key), t = WL.todayKey();
    if (key === t) return 'Today';
    if (key === WL.addDays(t, -1)) return 'Yesterday';
    return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  }

  function ago(iso) {
    if (!iso) return 'never';
    var s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return Math.round(s / 60) + 'm ago';
    if (s < 86400) return Math.round(s / 3600) + 'h ago';
    return Math.round(s / 86400) + 'd ago';
  }

  /* ---------------------------------------------------------------
     DERIVED STATE — the single place the engine is called.
     --------------------------------------------------------------- */
  function derive() {
    var st = Store.settings();
    var pts = Store.weightPoints();
    var series = WL.trendSeries(pts, st.alpha);
    var hasWeight = pts.length > 0;

    var currentTrend = series.length ? series[series.length - 1].trend : null;
    var lastRaw = pts.length ? pts[pts.length - 1].weight : null;
    var basisLb = currentTrend !== null ? currentTrend : (lastRaw || 0);

    var profile = {
      weightLb: basisLb, heightIn: st.heightIn, age: st.age,
      sex: st.sex, activity: st.activity
    };

    var intake = Store.intakeMap();
    /* Burn is read up to yesterday, from finished days only, so the
       target holds still while today is being logged. */
    var today = WL.todayKey(), yesterday = WL.addDays(today, -1);
    var statuses = WL.dayStatuses(intake, Store.dayMarks(), today);
    var counted = WL.countedIntake(intake, statuses);
    var lastWeighed = pts.length ? pts[pts.length - 1].date : null;
    var tdee = WL.estimateTDEE({
      trend: series, intake: counted, profile: profile,
      end: lastWeighed && lastWeighed < yesterday ? lastWeighed : yesterday
    });
    var target = WL.dailyTarget({
      tdee: tdee.tdee, goalRateLbPerWk: st.goalRateLbPerWk,
      profile: profile, floorKcal: st.floorKcal
    });
    /* A manual target replaces the computed one.

       Before there are two weeks of logging, the target comes from
       Mifflin-St Jeor times an activity multiplier, and that formula
       runs high for a lot of people — an activity level chosen
       optimistically can add several hundred calories on its own. The
       adaptive estimate fixes this on its own once it has data, but
       "wait a fortnight" is not an answer to a number you do not
       believe today.

       The engine keeps running underneath. Clearing the override
       returns to it, and the measured burn is still shown, so this is
       a manual override rather than a fork in the logic. */
    var manual = (typeof st.targetOverride === 'number' && st.targetOverride > 0)
      ? Math.round(st.targetOverride) : null;
    if (manual) {
      target = Object.assign({}, target, {
        target: manual, manual: true, computed: target.target,
        actualRate: ((tdee.tdee - manual) * 7) / WL.KCAL_PER_LB
      });
    }

    var macros = WL.macroTargets({
      targetKcal: target.target, weightLb: basisLb,
      proteinPerLb: st.proteinPerLb, fatPerLb: st.fatPerLb
    });
    /* Exercise buys food only while burn is a formula. A measured burn
       already includes the training, so the credit goes to zero. */
    var measured = tdee.method === 'adaptive';
    var training = WL.dayTraining(Store.workoutsFor(day), profile, measured);

    /* The seven days ending on the one being read, or the day before
       it if that one is not finished yet. */
    var deficit = WL.averageDeficit({
      end: statuses[day] === 'counted' ? day : WL.addDays(day, -1),
      intake: counted, burn: tdee.tdee,
      extra: measured ? null : function (k) {
        return WL.dayTraining(Store.workoutsFor(k), profile, false).credit;
      }
    });

    var rate = WL.trendRate(series, 21);
    var projection = (hasWeight && typeof st.goalWeight === 'number' && rate !== null)
      ? WL.projectGoal(currentTrend, st.goalWeight, rate, series[series.length - 1].date)
      : null;

    return {
      st: st, pts: pts, series: series, hasWeight: hasWeight,
      currentTrend: currentTrend, lastRaw: lastRaw, basisLb: basisLb,
      intake: intake, tdee: tdee, target: target, macros: macros,
      rate: rate, projection: projection, training: training, profile: profile,
      statuses: statuses, deficit: deficit, measured: measured,
      engine: Store.engineEntries()
    };
  }

  /* ---------------------------------------------------------------
     TODAY
     --------------------------------------------------------------- */

  var recentAll = [], recentIndex = {}, pickRows = [];
  var weightOpen = false;

  function renderToday(D) {
    $('dayLabel').textContent = longDate(day);
    $('nextDay').disabled = day >= WL.todayKey();

    /* Ranked once per render and read from twice: the strip takes the
       top of it, and everything that needs to know how much of a food
       you usually eat reads the rest. */
    recentAll = Store.recentFoods(day);
    recentIndex = {};
    recentAll.forEach(function (r) { recentIndex[r.foodId] = r; });

    var d = Store.peekDay(day);
    var lines = Store.entriesFor(day);
    var eaten = WL.entryTotals({ food: lines });
    /* Training is spent, so it raises the day's allowance. Half of what
       was burned, by design — see WL.EXERCISE_CREDIT. */
    var credit = D.hasWeight ? D.training.credit : 0;
    var tgt = D.hasWeight ? D.target.target + credit : null;
    var left = tgt === null ? null : tgt - eaten.kcal;

    $('eaten').textContent = fmt(eaten.kcal);
    /* The target is shown as base + credit rather than as one number,
       because a target that moves for no visible reason is a target
       nobody believes. */
    $('target').textContent = tgt === null ? '—'
      : (credit ? fmt(D.target.target) + ' + ' + fmt(credit) : fmt(tgt));
    $('remaining').textContent = left === null ? '—' : fmt(Math.abs(left));
    $('remainingLabel').textContent = left === null ? 'log a weight to set a target'
      : (left < 0 ? 'calories over' : 'calories left');
    $('budgetCard').classList.toggle('over', left !== null && left < 0);

    var pct = (tgt && tgt > 0) ? Math.min(100, (eaten.kcal / tgt) * 100) : 0;
    $('budgetBar').classList.toggle('over', left !== null && left < 0);
    $('budgetBar').firstElementChild.style.width = pct + '%';
    /* Written on every render, shown only when asked for. */
    $('targetBasis').textContent = basisText(D);

    var m = D.macros, mm = [
      { k: 'Protein', got: eaten.protein, want: m.protein },
      { k: 'Carbs',   got: eaten.carbs,   want: m.carbs },
      { k: 'Fat',     got: eaten.fat,     want: m.fat }
    ];
    $('macros').innerHTML = mm.map(function (x) {
      var p = x.want > 0 ? Math.min(100, (x.got / x.want) * 100) : 0;
      return '<div class="macro"><div class="label"><span>' + x.k + '</span></div>' +
        '<div class="val">' + fmt(x.got) + ' / ' + (D.hasWeight ? fmt(x.want) : '—') + ' g</div>' +
        '<div class="bar"><i style="width:' + p + '%"></i></div></div>';
    }).join('');

    if (document.activeElement !== $('weightInput')) {
      $('weightInput').value = (d && typeof d.weight === 'number') ? d.weight : '';
    }
    /* The trend on this day is a fact about the day. The advice about
       how to weigh yourself was a fact about the first morning, and it
       sat there every morning after. */
    var tr = D.series.length ? WL.trendAt(D.series, day) : null;
    $('weightHint').textContent = tr === null ? '' : 'Trend on this day: ' + fmt(tr, 1) + ' lb';

    /* A weigh-in happens once and is then done. Leaving its form open
       underneath the answer costs half a card of the space the things
       done eight times a day are competing for. */
    var weighed = !!(d && typeof d.weight === 'number');
    $('weightDoneVal').hidden = !weighed;
    $('weightChange').hidden = !weighed;
    $('weightDoneVal').textContent = weighed ? fmt(d.weight, 1) + ' lb' : '';
    $('weightForm').hidden = weighed && !weightOpen;

    renderDeficit(D, eaten.kcal);
    renderDayState(D);

    var log = $('foodLog');
    if (!lines.length) {
      log.innerHTML = '<li><span class="empty" style="flex:1">Nothing logged yet.</span></li>';
    } else {
      log.innerHTML = lines.map(function (line) {
        var t = WL.lineTotals(line);
        var sub = [];
        /* What was typed, not what it became. "2 oz" is checkable at a
           glance; "x0.567" is a number you have to reconstruct. */
        if (line.amount && line.unit && line.unit !== 'serving') {
          sub.push(Units.describe(line.amount, line.unit));
        } else if (line.qty && line.qty !== 1) {
          sub.push('x' + fmt(line.qty, 2));
        }
        if (t.protein || t.carbs || t.fat) {
          sub.push(fmt(t.protein) + 'p ' + fmt(t.carbs) + 'c ' + fmt(t.fat) + 'f');
        }
        /* The whole row is the edit affordance, and now it says so.
           Correcting yesterday's dinner is a normal part of tracking
           honestly rather than an exception workflow, and an
           affordance nobody can see is not an affordance. */
        return '<li><button class="rowedit" data-edit="' + esc(line.id) + '">' +
          '<span class="name"><b>' + esc(line.name || 'Quick add') + '</b>' +
          (sub.length ? '<small>' + esc(sub.join('  ·  ')) + '</small>' : '') + '</span>' +
          '<span class="edit">Edit</span>' +
          '<span class="kcal">' + fmt(t.kcal) + '</span></button>' +
          '<button class="btn ghost" data-rm="' + esc(line.id) + '" aria-label="Remove">&times;</button></li>';
      }).join('');
    }

    $('foodList').innerHTML = Store.foods().map(function (f) {
      return '<option value="' + esc(f.name) + '"></option>';
    }).join('');

    $('habitToday').innerHTML = Store.habits().map(function (h) {
      var on = !!(d && d.habits && d.habits[h.id]);
      var streak = WL.habitStreak(D.engine, h.id, day);
      return '<label class="habit"><input type="checkbox" data-habit="' + esc(h.id) + '"' +
        (on ? ' checked' : '') + '><span class="name">' + esc(h.name) + '</span>' +
        '<span class="streak' + (streak >= 3 ? ' hot' : '') + '">' +
        (streak ? streak + 'd' : '') + '</span></label>';
    }).join('') || '<p class="empty">No habits yet. Add some on the Habits tab.</p>';

    if (document.activeElement !== $('dayNote')) $('dayNote').value = (d && d.note) || '';
  }

  function balance(n) {
    return fmt(Math.abs(n)) + (n < 0 ? ' surplus' : ' deficit');
  }

  function pace(lbPerWk) {
    return Math.abs(lbPerWk) < 0.05 ? 'holding steady'
      : (lbPerWk > 0 ? 'losing ' : 'gaining ') + fmt(Math.abs(lbPerWk), 1) + ' lb/wk';
  }

  /* Today is a fact in progress; the week is the number to act on. */
  function renderDeficit(D, eaten) {
    $('deficitBox').hidden = !D.hasWeight;
    if (!D.hasWeight) return;

    var status = D.statuses[day], burn = D.tdee.tdee + D.training.credit;
    $('deficitDayLabel').textContent = status === 'open' ? 'If you stop eating now'
      : (day === WL.todayKey() ? 'Today' : 'This day');
    $('deficitDay').textContent = !status ? 'nothing logged'
      : (status === 'partial' || status === 'low') ? 'partly logged'
      : balance(burn - eaten);

    var w = D.deficit;
    $('deficitWeek').textContent = w.average === null
      ? w.days + ' of ' + w.need + ' days needed' : balance(w.average);
    $('deficitGoal').textContent = balance(D.tdee.tdee - D.target.target);

    var parts = [];
    if (w.average !== null) parts.push('Food log says ' + pace(w.lbPerWk));
    if (D.rate !== null) parts.push('scale trend says ' + pace(-D.rate));
    var line = parts.join(' · ');
    if (line) line = line.charAt(0).toUpperCase() + line.slice(1) + '.';
    if (!D.measured) line += ' Burn is still a formula estimate.';
    $('deficitPace').textContent = line.trim();
  }

  var DAY_STATE = {
    open:    { text: '', btn: 'Done logging today', to: true },
    counted: { text: 'Counted in your average.', btn: 'I missed something', to: false },
    partial: { text: 'Partly logged, so it is not counted.', btn: 'Count it', to: true },
    low:     { text: 'Looks partly logged, so it is not counted.', btn: 'That was everything', to: true }
  };

  function renderDayState(D) {
    var s = DAY_STATE[D.statuses[day]];
    $('dayState').hidden = !s;
    if (!s) return;
    var closedToday = day === WL.todayKey() && D.statuses[day] === 'counted';
    $('dayStateText').textContent = s.text;
    $('dayStateText').hidden = !s.text;
    $('dayStateBtn').textContent = closedToday ? 'Reopen' : s.btn;
    /* Reopening today clears the mark, so it goes back to being a day
       in progress rather than one flagged as incomplete. */
    $('dayStateBtn').dataset.to = closedToday ? '' : String(s.to);
  }

  $('dayStateBtn').addEventListener('click', function () {
    var to = this.dataset.to;
    Store.setDayLogged(day, to === 'true' ? true : to === 'false' ? false : null);
    render();
  });

  /* Says out loud where the target came from. A number you cannot
     explain is a number you stop trusting in week three — so this text
     has not gone anywhere, it has stopped being permanent furniture.
     It is one tap from the number it explains, which is where somebody
     asking the question would look for it. */
  function basisText(D) {
    if (!D.hasWeight) return 'Add a weigh-in to start the adaptive loop.';
    if (D.target.manual) {
      var m = 'Target set by hand to ' + fmt(D.target.target) + '. ' +
        'The formula would have said ' + fmt(D.target.computed) + '. ';
      m += D.tdee.method === 'adaptive'
        ? 'Your measured burn is ' + fmt(D.tdee.tdee) + ', so this is about ' +
          fmt(D.target.actualRate, 2) + ' lb/wk.'
        : 'Once two weeks of weight and food are logged, the measured number will tell you ' +
          'whether this is the right one.';
      if (D.training.credit) m += ' Training added ' + fmt(D.training.credit) + '.';
      return m;
    }
    var t = D.tdee, s;
    if (t.method === 'baseline') {
      s = 'Estimated from the formula (' + fmt(t.tdee) + ' cal/day). ' +
        'Log weight and food for two weeks and this switches to your real numbers.';
    } else {
      s = 'Your measured burn: ' + fmt(t.tdee) + ' cal/day (' + t.confidence + ' confidence).';
    }
    if (D.target.clamped) {
      s += ' Target held at the ' + D.target.floor + ' floor — that is ' +
        fmt(D.target.actualRate, 2) + ' lb/wk, not ' + fmt(D.target.requestedRate, 2) + '.';
    }
    if (D.training.credit) {
      s += ' Training added ' + fmt(D.training.credit) + ' — half of the ' +
        fmt(D.training.gross) + ' you worked off.';
    }
    return s;
  }

  /* ---------------------------------------------------------------
     ADDED · UNDO

     Confirmation without a dialog. Logging is the thing this app is
     for and it happens while walking, so it must not stop to ask.
     What it does instead is say what landed and offer a few seconds
     to take it back.

     Undo over confirm, deliberately. A confirm step on the action
     performed eight times a day is a toll paid eight times, to
     prevent a mistake that costs one tap to reverse.
     --------------------------------------------------------------- */

  var toastTimer = null, toastAction = null;

  function showToast(text, undo) {
    toastAction = undo || null;
    $('toastText').textContent = text;
    $('toastUndo').hidden = !undo;
    $('toast').hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, undo ? 6000 : 3000);
  }

  function hideToast() {
    if (toastTimer) { clearTimeout(toastTimer); toastTimer = null; }
    $('toast').hidden = true;
    toastAction = null;
  }

  $('toastUndo').addEventListener('click', function () {
    var fn = toastAction;
    hideToast();
    if (fn) fn();
  });

  /* ---------------------------------------------------------------
     ONE WAY INTO THE LOG

     The strip, the suggestions and the composer all end up here, so a
     logged line is built in one place and "Added · Undo" means the
     same thing wherever it appears.
     --------------------------------------------------------------- */

  function amountLabel(amount, unit, qty) {
    if (unit && unit !== 'serving') return Units.describe(amount, unit);
    var n = (typeof amount === 'number' && amount > 0) ? amount
      : ((typeof qty === 'number' && qty > 0) ? qty : 1);
    return n === 1 ? '1 serving' : fmt(n, 2) + ' servings';
  }

  function logFood(f, amount, unit, qty) {
    if (typeof qty !== 'number' || !(qty > 0)) qty = Units.toServings(amount, unit, f);
    /* A unit the food cannot answer for should be unreachable here —
       every caller takes its unit from something already logged. If
       one ever is not, one serving is the honest fallback rather than
       a number quietly computed from nothing. */
    if (qty === null || !(qty > 0)) { amount = 1; unit = 'serving'; qty = 1; }

    var e = Store.addEntry(day, {
      foodId: f.id, name: f.name, qty: qty, amount: amount, unit: unit,
      kcal: f.kcal, protein: f.protein, carbs: f.carbs, fat: f.fat
    });
    render();
    showToast('Added ' + f.name + '  ·  ' + amountLabel(amount, unit, qty), function () {
      Store.removeEntry(e.id);
      render();
    });
    return e;
  }

  /* How much of this food you usually eat, from the ranking built at
     the top of the render. One serving when there is no history worth
     the name — which is also what a brand new food gets. */
  function usualFor(foodId) {
    var r = recentIndex && recentIndex[foodId];
    return r ? { amount: r.amount, unit: r.unit, qty: r.qty }
      : { amount: 1, unit: 'serving', qty: 1 };
  }

  /* ---------------------------------------------------------------
     WHAT IS WORKING

     The analysis lives in js/insight.js and is pure. This assembles
     the days it reads, renders what comes back, and — only when there
     is something worth a sentence and an account to run it on — asks
     the model to write it up.

     Every finding renders without the model. The prose is an
     improvement on the wording, never the source of the claim, so a
     gym basement with no signal loses nothing but polish.
     --------------------------------------------------------------- */

  var insightState = { findings: [], prose: null, busy: false, error: '' };

  /* Written once, kept until the findings themselves change. There is
     no reason to spend a call, or a second of somebody's morning, on
     rewording a conclusion that has not moved. */
  (function () {
    var saved = Store.settings().insightProse;
    if (saved && saved.key && saved.insights) insightState.prose = saved;
  })();

  /* One record per day the log knows about, in the shape insight.js
     asks for. Built from the same engine data everything else reads. */
  function insightDays(D) {
    var goal = num0(Store.settings().waterGoalOz, 64);
    var seen = {}, keys = [];
    Object.keys(D.engine).forEach(function (k) { seen[k] = 1; });
    Store.loggedDates().forEach(function (k) { seen[k] = 1; });
    D.series.forEach(function (p) { seen[p.date] = 1; });
    keys = Object.keys(seen).sort();
    if (!keys.length) return [];

    /* Every day between the first and last, so a gap is a day with
       nothing on it rather than a day that does not exist. */
    var all = [], cursor = keys[0], last = keys[keys.length - 1], guard = 0;
    while (cursor <= last && guard++ < 2000) { all.push(cursor); cursor = WL.addDays(cursor, 1); }

    return all.map(function (k) {
      var e = D.engine[k] || {};
      var food = e.food || [];
      var totals = WL.entryTotals({ food: food });
      var trained = Store.workoutsFor(k).length > 0;
      return {
        date: k,
        trend: D.series.length ? WL.trendAt(D.series, k) : null,
        weighed: typeof e.weight === 'number',
        logged: food.length > 0,
        kcal: food.length ? totals.kcal : null,
        target: D.hasWeight ? D.target.target : null,
        protein: food.length ? totals.protein : null,
        proteinTarget: D.hasWeight ? D.macros.protein : null,
        water: Store.waterOn(k),
        waterGoal: goal,
        steps: Store.stepsOn(k),
        trained: trained,
        habits: e.habits || {}
      };
    });
  }

  /* The sentence the app writes for itself. Deliberately flat: it
     states the comparison and nothing else, and it is what shows when
     there is no account, no signal, or no reason to spend a call. */
  function plainSentence(f) {
    var size = fmt(Math.abs(f.effect), 2) + ' lb a week';
    return 'On the days you ' + f.label + ', the trend moved ' + size +
      (f.helps ? ' further toward your goal.' : ' further away from it.');
  }

  function evidenceLine(f) {
    return f.n.on + ' days on, ' + f.n.off + ' off, across ' +
      Math.max(f.weeks.on, f.weeks.off) + ' weeks' +
      (f.note ? '  ·  ' + f.note : '') + '.';
  }

  function renderInsights(D) {
    var body = $('insightBody'), note = $('insightNote');

    if (!D.hasWeight) {
      body.innerHTML = '<p class="empty">Nothing to compare yet. This needs weigh-ins.</p>';
      note.textContent = '';
      $('insightRefresh').hidden = true;
      return;
    }

    var res = Insight.observe({
      days: insightDays(D),
      habitNames: Store.habits().reduce(function (m, h) { m[h.id] = h.name; return m; }, {}),
      goalRateLbPerWk: Store.settings().goalRateLbPerWk
    });
    insightState.findings = res.findings.slice(0, 3);
    $('insightRefresh').hidden = !insightState.findings.length;

    if (!insightState.findings.length) {
      /* A refusal, written as one. There is a difference between "no
         pattern" and "not enough to look", and the person can act on
         the second. */
      body.innerHTML = '<p class="empty">Nothing separates itself yet.</p>';
      /* "What would help" is only worth saying when something would.
         A flat result is an answer, not a shortage. */
      note.textContent = res.shortfall.detail +
        (res.shortfall.kind === 'flat' ? '' : ' What would help: ' + res.shortfall.need + '.');
      return;
    }

    var prose = {};
    if (insightState.prose && insightState.prose.key === proseKey(insightState.findings)) {
      (insightState.prose.insights || []).forEach(function (i) { prose[i.id] = i; });
    }

    body.innerHTML = insightState.findings.map(function (f) {
      var written = prose[f.id];
      return '<div class="finding' + (f.helps ? ' helps' : ' hurts') + '">' +
        '<p class="said">' + esc(written && written.headline ? written.headline : plainSentence(f)) + '</p>' +
        (written && written.context
          ? '<p class="context">' + esc(written.context) + '</p>' : '') +
        '<p class="evidence">' + esc(evidenceLine(f)) + '</p>' +
        '</div>';
    }).join('');

    /* Short, and staying. It is the line that keeps this card from
       being a horoscope, and the day counts above it are the proof. */
    note.textContent = insightState.busy
      ? 'Writing these up…'
      : (insightState.error || 'Associations, not causes.');
  }

  /* A signature for the findings, so cached prose is never shown
     against numbers it was not written for. */
  function proseKey(findings) {
    return findings.map(function (f) {
      return f.id + ':' + fmt(f.effect, 2) + ':' + f.n.on + '/' + f.n.off;
    }).join('|');
  }

  /* The model half. Only the findings travel — never the log. */
  function writeUpInsights(force) {
    if (insightState.busy || !insightState.findings.length) return;
    var key = proseKey(insightState.findings);
    if (!force && insightState.prose && insightState.prose.key === key) return;

    var c = (typeof CONFIG !== 'undefined' && CONFIG) || {};
    if (!c.SUPABASE_URL || typeof Sync === 'undefined' || !Sync.signedIn()) return;

    insightState.busy = true;
    insightState.error = '';
    $('insightNote').textContent = 'Writing these up…';

    var payload = insightState.findings.map(function (f) {
      return {
        id: f.id, behaviour: f.label, note: f.note || '',
        lbPerWeekDifference: Math.round(f.effect * 100) / 100,
        towardGoal: f.helps,
        daysOn: f.n.on, daysOff: f.n.off,
        weeksSpanned: Math.max(f.weeks.on, f.weeks.off)
      };
    });

    Sync.accessToken().then(function (token) {
      return fetch(c.SUPABASE_URL.replace(/\/+$/, '') + '/functions/v1/plate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + token,
          'apikey': c.SUPABASE_ANON_KEY
        },
        body: JSON.stringify({ mode: 'insight', findings: payload })
      });
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (b) {
        if (!res.ok) throw new Error(b.error || 'Could not write these up.');
        if (!b.insights) {
          throw new Error('The reader on your Supabase project predates this. ' +
            'Redeploy it: supabase functions deploy plate --no-verify-jwt');
        }
        insightState.prose = { key: key, insights: b.insights, at: Store.now() };
        Store.setSetting('insightProse', insightState.prose);
      });
    }).catch(function (e) {
      insightState.error = String(e.message || e);
    }).then(function () {
      insightState.busy = false;
      render();
    });
  }

  $('insightRefresh').addEventListener('click', function () { writeUpInsights(true); });

  /* ---------------------------------------------------------------
     AS YOU TYPE

     Matches from your own library, drawn on the page. There has always
     been a <datalist> behind the box and on a phone it may as well not
     exist: iOS renders it as a cramped dropdown that matches only from
     the START of a name, so a recipe called "Slow cooker chicken tikka
     masala" is invisible to anyone typing "tikka" — which is what a
     person types.

     Worse, since the add sheet was built these matches have been
     rendering into a list that lives inside it, and the sheet is
     hidden. The suggestions were being drawn into a closed drawer.

     When nothing matches, the panel does not simply go quiet. USDA is
     generic and half useless on brands, and the routes that answer
     when it misses are named right here rather than left behind a
     plus for somebody to remember.
     --------------------------------------------------------------- */

  function renderPick() {
    var q = $('foodPick').value.trim();

    /* Empty and focused: the foods you actually eat, at the amount you
       usually eat them, one tap each. This is the quick-add strip that
       used to sit under the calorie number, moved to where the cursor
       already is rather than deleted. */
    if (!q) {
      if (document.activeElement !== $('foodPick') || !recentAll.length) {
        $('pickList').hidden = true; pickRows = []; return;
      }
      pickRows = recentAll.slice(0, 5).map(function (r) { return r.food; });
      $('pickList').hidden = false;
      $('pickNext').hidden = true;
      $('pickResults').hidden = false;
      $('pickStatus').textContent = '';
      $('pickResults').innerHTML = pickRows.map(pickRow).join('');
      return;
    }

    if (q.length < 2) { $('pickList').hidden = true; pickRows = []; return; }

    pickRows = Store.searchLibrary(q, 6);
    $('pickList').hidden = false;
    $('pickNext').hidden = !!pickRows.length;
    $('pickResults').hidden = !pickRows.length;

    if (!pickRows.length) {
      $('pickStatus').textContent = 'Nothing of yours matches “' + q + '”. Where to look:';
      $('pickResults').innerHTML = '';
      return;
    }

    $('pickStatus').textContent = '';
    $('pickResults').innerHTML = pickRows.map(pickRow).join('');
  }

  /* One row, used for the recents and for the typed matches alike:
     they are the same thing reached two ways. */
  function pickRow(f, i) {
    var u = usualFor(f.id);
    var kcal = (f.kcal === null || f.kcal === undefined) ? null : f.kcal * u.qty;
    var sub = amountLabel(u.amount, u.unit, u.qty) +
      ((f.kind || 'food') === 'recipe' ? '  ·  recipe' : '');
    return '<li><button class="rowedit" data-pickrow="' + i + '">' +
      '<span class="name"><b>' + esc(f.name) + '</b><small>' + esc(sub) + '</small></span>' +
      '<span class="kcal">' + (kcal === null ? '—' : fmt(kcal)) + '</span></button>' +
      '<button class="btn ghost" data-pickedit="' + i + '" aria-label="Change the amount of ' +
      esc(f.name) + '">&#9998;</button></li>';
  }

  $('foodPick').addEventListener('focus', renderPick);
  $('foodPick').addEventListener('blur', function () {
    /* A moment's grace, so a tap on a row lands before the list it is
       in disappears out from under the finger. */
    setTimeout(function () {
      if (document.activeElement !== $('foodPick') && !$('foodPick').value.trim()) renderPick();
    }, 180);
  });

  function clearComposer() {
    $('foodPick').value = '';
    renderPick();
    /* The composer stays open and focused. Two foods in a row is the
       normal case rather than the exception, and sending the cursor
       away after each one makes the second cost as much as the first. */
    $('foodPick').focus();
  }

  $('pickResults').addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-pickrow]');
    if (b) {
      var f = pickRows[Number(b.dataset.pickrow)];
      if (f) { var u = usualFor(f.id); logFood(f, u.amount, u.unit, u.qty); clearComposer(); }
      return;
    }
    var ed = ev.target.closest('[data-pickedit]');
    if (ed) {
      var g = pickRows[Number(ed.dataset.pickedit)];
      if (g) { var v = usualFor(g.id); openAmountForFood(g, v.amount, v.unit); }
    }
  });

  $('pickNext').addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-route]');
    if (!b) return;
    routeTo(b.dataset.route, $('foodPick').value.trim());
  });

  /* The exception routes, from wherever the dead end was hit. */
  function routeTo(route, name) {
    openAddSheet(route === 'manual' ? 'manual' : route);
    if (route === 'manual') openManualFor(name);
    if (route === 'search' && name) { $('addSearchText').value = name; $('searchOnline').click(); }
  }

  /* ---------------------------------------------------------------
     CATCH UP

     A weekend that went unlogged used to cost a back arrow per day
     and a label to re-read between each. The strip is the last week
     with a dot on the days that have something in them, one tap to
     any of them, opened and closed from the date itself so it costs
     nothing on a day nobody is catching up.
     --------------------------------------------------------------- */

  var DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  function renderDateStrip() {
    var open = !$('dateStrip').hidden;
    $('dayLabel').setAttribute('aria-expanded', String(open));
    if (!open) return;

    var today = WL.todayKey(), days = [], i;
    for (i = 6; i >= 0; i--) days.push(WL.addDays(today, -i));
    /* The day being read is always on the strip. Walking back a
       fortnight with the arrows and then opening this to seven days
       none of which is the one you are on would be a fine way to lose
       your place. */
    if (days.indexOf(day) < 0) days.unshift(day);

    var logged = {};
    Store.loggedDates().forEach(function (k) { logged[k] = 1; });

    $('dateStripIn').innerHTML = days.map(function (k) {
      var dt = new Date(k + 'T12:00:00');
      return '<button class="dchip" data-day="' + k + '" aria-pressed="' +
        (k === day ? 'true' : 'false') + '">' +
        '<span>' + (k === today ? 'Today' : DAY_SHORT[dt.getDay()]) + '</span>' +
        '<b>' + dt.getDate() + '</b>' +
        '<i class="' + (logged[k] ? '' : 'none') + '"></i></button>';
    }).join('');

    /* Seven chips do not always fit, and the one that must be visible
       is the one the header claims you are looking at. */
    var here = $('dateStripIn').querySelector('[aria-pressed="true"]');
    if (here) {
      try { here.scrollIntoView({ block: 'nearest', inline: 'center' }); }
      catch (e) { $('dateStripIn').scrollLeft = here.offsetLeft; }
    }
  }

  $('dayLabel').addEventListener('click', function () {
    $('dateStrip').hidden = !$('dateStrip').hidden;
    renderDateStrip();
  });

  $('dateStripIn').addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-day]');
    if (b) goToDay(b.dataset.day);
  });

  /* One way to change the day, because three things now depend on
     which one it is. */
  function goToDay(key) {
    day = key;
    weightOpen = false;
    hideToast();
    render();
  }

  /* ---------------------------------------------------------------
     TREND
     --------------------------------------------------------------- */

  function renderTrend(D) {
    var series = D.series;
    if (range < 9999 && series.length) {
      var from = WL.addDays(series[series.length - 1].date, -range);
      series = series.filter(function (p) { return p.date >= from; });
    }
    $('weightChart').innerHTML = Chart.weight(series, { goal: D.st.goalWeight });

    var first = D.series.length ? D.series[0] : null;
    var totalChange = (first && D.currentTrend !== null) ? D.currentTrend - first.trend : null;
    var wk = D.series.length ? WL.trendAt(D.series, WL.addDays(D.series[D.series.length - 1].date, -7)) : null;
    var weekChange = (wk !== null && D.currentTrend !== null) ? D.currentTrend - wk : null;

    /* Shown as a distance, not a signed difference: "-15.9" next to a
       goal reads as if you are already under it. */
    var toGoal = { v: '—', n: 'lb' };
    if (typeof D.st.goalWeight === 'number' && D.currentTrend !== null) {
      var diff = D.currentTrend - D.st.goalWeight;
      toGoal = Math.abs(diff) < 0.1
        ? { v: '0.0', n: 'you are there' }
        : { v: fmt(Math.abs(diff), 1), n: diff > 0 ? 'lb to go' : 'lb below goal' };
    }

    var stats = [
      { k: 'Trend weight', v: fmt(D.currentTrend, 1), n: D.lastRaw !== null ? 'last weigh-in ' + fmt(D.lastRaw, 1) : '' },
      { k: 'Rate', v: D.rate === null ? '—' : signed(D.rate, 2), n: 'lb / week, 21-day' },
      { k: '7-day change', v: signed(weekChange, 1), n: 'lb of trend' },
      { k: 'Since start', v: signed(totalChange, 1), n: first ? 'from ' + fmt(first.trend, 1) : '' },
      { k: 'Burn (TDEE)', v: fmt(D.tdee.tdee), n: D.tdee.method === 'adaptive' ? 'measured, ' + D.tdee.confidence : 'formula estimate' },
      { k: 'Target', v: D.hasWeight ? fmt(D.target.target) : '—', n: 'cal / day' },
      { k: 'To goal', v: toGoal.v, n: toGoal.n },
      { k: 'Arrives', v: D.projection ? longDate(D.projection.date) : '—',
        n: D.projection ? Math.round(D.projection.weeks) + ' weeks' : 'need a steady rate' }
    ];
    $('trendStats').innerHTML = stats.map(function (s) {
      return '<div class="stat"><div class="k">' + esc(s.k) + '</div><div class="v">' + esc(s.v) +
        '</div><div class="n">' + esc(s.n || '') + '</div></div>';
    }).join('');

    /* Caveats, shown only when they actually apply. */
    var notes = [];
    if (D.pts.length && D.pts.length < 10) {
      notes.push('Ten weigh-ins is roughly where the trend stops lying. You have ' + D.pts.length + '.');
    }
    if (D.tdee.method === 'baseline' && D.pts.length >= 10) {
      notes.push('Still on the formula because under 75% of days have a full food log. The adaptive number needs the intake side to be honest.');
    }
    if (D.tdee.clamped) {
      notes.push('The measured burn came out physiologically implausible and has been clamped. Usually that means a mistyped weight or a week of under-logging.');
    }
    if (D.rate !== null && D.st.goalRateLbPerWk > 0 && D.rate > -0.05 && D.pts.length >= 14) {
      notes.push('The trend is flat or rising against a loss goal. Before cutting the target, check that the food log is complete — under-logging is the usual answer, not metabolism.');
    }
    if (D.currentTrend !== null && D.st.goalRateLbPerWk / (D.currentTrend / 100) > 1.05) {
      notes.push('That rate is over 1% of bodyweight per week. It works, but expect to give some of it back.');
    }
    $('trendNotes').innerHTML = notes.map(function (t) {
      return '<div class="note">' + esc(t) + '</div>';
    }).join('');

    var end = WL.todayKey(), days = [];
    for (var i = 20; i >= 0; i--) {
      var k = WL.addDays(end, -i);
      days.push({ date: k, kcal: D.intake[k] || 0 });
    }
    $('intakeChart').innerHTML = Chart.intake(days, { target: D.hasWeight ? D.target.target : 0 });

    var logged = days.filter(function (x) { return x.kcal > 0; });
    if (!logged.length) {
      $('intakeSummary').textContent = 'No food logged in the last three weeks.';
    } else {
      var mean = logged.reduce(function (a, x) { return a + x.kcal; }, 0) / logged.length;
      var over = D.hasWeight ? logged.filter(function (x) { return x.kcal > D.target.target; }).length : 0;
      $('intakeSummary').textContent = logged.length + ' of 21 days logged · average ' +
        fmt(mean) + ' cal' + (D.hasWeight ? ' · ' + over + ' over target' : '');
    }

    renderMacroChart(D, end);
    renderTrendWater(end);
    renderTrendTraining(D, end);

    $('trendFood').hidden = trendView !== 'food';
    $('trendWater').hidden = trendView !== 'water';
    $('trendTraining').hidden = trendView !== 'training';
  }

  /* ---------------------------------------------------------------
     WATER OVER TIME

     A day with no water logged is absent, not zero — the same rule the
     intake chart and the TDEE estimate use. "Drank nothing" and
     "did not record it" are different facts, and averaging the second
     as the first invents a dehydration problem out of a logging habit.
     --------------------------------------------------------------- */

  function renderTrendWater(end) {
    var goal = num0(Store.settings().waterGoalOz, 64);
    var days = [], logged = [], met = 0, streak = 0, best = 0;

    for (var i = 29; i >= 0; i--) {
      var k = WL.addDays(end, -i);
      var oz = Store.waterOn(k);
      days.push({ date: k, kcal: oz });
      if (oz > 0) {
        logged.push(oz);
        if (goal > 0 && oz >= goal) {
          met++; streak++; if (streak > best) best = streak;
        } else { streak = 0; }
      } else { streak = 0; }
    }

    var mean = logged.length
      ? logged.reduce(function (a, b) { return a + b; }, 0) / logged.length : 0;

    $('waterTrendStats').innerHTML = [
      { k: 'Days logged', v: String(logged.length), n: 'of the last 30' },
      { k: 'Average', v: fmt(mean) + ' oz', n: 'on the days logged' },
      { k: 'Goal met', v: String(met), n: goal ? 'at ' + fmt(goal) + ' oz' : 'no goal set' },
      { k: 'Best run', v: String(best), n: best === 1 ? 'day' : 'days in a row' }
    ].map(function (x) {
      return '<div class="stat"><div class="k">' + esc(x.k) + '</div><div class="v">' + esc(x.v) +
        '</div><div class="n">' + esc(x.n) + '</div></div>';
    }).join('');

    $('waterTrendNote').textContent = !logged.length
      ? 'Nothing logged yet. The buttons on Today take about a second each.'
      : (logged.length < 7
        ? 'Only ' + logged.length + ' day' + (logged.length === 1 ? '' : 's') +
          ' logged so far, which is too few to read a pattern into.'
        : 'Averaging ' + fmt(mean) + ' oz on the days you logged, and hitting ' +
          fmt(goal) + ' on ' + met + ' of them. Days you did not record are left out ' +
          'rather than counted as nothing.');

    $('waterTrendChart').innerHTML = Chart.intake(days, {
      target: goal,
      empty: 'Log some water and the days appear here.'
    });
    $('waterTrendSummary').textContent = logged.length
      ? logged.length + ' of 30 days logged' + (goal ? ' \u00b7 line is the ' + fmt(goal) + ' oz goal' : '')
      : '';
  }

  /* The training half of the Trend page. The Train tab is for logging;
     this is for looking back, which is a different question and wants a
     longer window than "today". */
  function renderTrendTraining(D, end) {
    var days = [], total = 0, active = 0, sessions = 0, steps = 0;
    for (var i = 29; i >= 0; i--) {
      var k = WL.addDays(end, -i);
      var list = Store.workoutsFor(k);
      var d = WL.dayTraining(list, D.profile);
      days.push({ date: k, kcal: d.gross });
      if (d.gross > 0) { total += d.gross; active++; }
      list.forEach(function (w) {
        if (w.kind === 'steps') steps += (w.steps || 0); else sessions++;
      });
    }
    var credit = D.measured ? 0 : Math.round(total * WL.EXERCISE_CREDIT);

    $('trainTrendStats').innerHTML = [
      { k: 'Days trained', v: String(active), n: 'of the last 30' },
      { k: 'Sessions', v: String(sessions), n: 'not counting steps' },
      { k: 'Worked off', v: fmt(total), n: 'net calories' },
      D.measured ? { k: 'Given back', v: '0', n: 'already in your burn' }
        : { k: 'Given back', v: '+' + fmt(credit), n: 'as food' }
    ].map(function (x) {
      return '<div class="stat"><div class="k">' + esc(x.k) + '</div><div class="v">' + esc(x.v) +
        '</div><div class="n">' + esc(x.n) + '</div></div>';
    }).join('');

    $('trainTrendNote').textContent = active
      ? 'Averaging ' + fmt(total / 30) + ' net calories a day across the month, or ' +
        fmt(total / Math.max(1, active)) + ' on the days you trained. ' +
        (steps ? 'Steps over the same period: ' + fmt(steps) + '.' : '')
      : 'Nothing logged in the last 30 days, so there is nothing to read into yet.';

    $('trainTrendChart').innerHTML = Chart.intake(days, {
      target: 0, empty: 'Log a session and the days appear here.'
    });
    $('trainTrendSummary').textContent = active
      ? active + ' of 30 days trained'
      : '';
  }

  /* ---------------------------------------------------------------
     MACROS OVER TIME

     Same 21-day window as the intake chart above it, so the two read
     as one picture rather than two arguments.

     Only protein is scored against its target. Protein is a floor —
     hitting it is the win, and on a deficit it is the macro worth
     protecting. Carbs and fat are the remainder after protein and
     calories are settled; they land where they land, and colouring a
     day red for exceeding a number the app itself derived would be
     inventing a failure that does not exist.
     --------------------------------------------------------------- */

  var MACRO_LABEL = { protein: 'Protein', carbs: 'Carbs', fat: 'Fat' };

  function renderMacroChart(D, end) {
    var macros = Store.macroMap();
    var days = [];
    for (var i = 20; i >= 0; i--) {
      var k = WL.addDays(end, -i);
      var m = macros[k];
      days.push({ date: k, value: m ? m[macroKey] : 0 });
    }

    var target = D.hasWeight ? D.macros[macroKey] : 0;
    $('macroChart').innerHTML = Chart.macro(days, {
      target: target,
      scored: macroKey === 'protein',
      empty: 'Log some food and the days appear here.'
    });

    var logged = days.filter(function (x) { return x.value > 0; });
    var name = MACRO_LABEL[macroKey];
    if (!logged.length) {
      $('macroSummary').textContent = 'No food logged in the last three weeks.';
      return;
    }
    var mean = logged.reduce(function (a, x) { return a + x.value; }, 0) / logged.length;
    var parts = [logged.length + ' of 21 days logged', 'average ' + fmt(mean) + ' g'];
    if (target > 0) parts.push('target ' + fmt(target) + ' g');

    if (macroKey === 'protein' && target > 0) {
      var hit = logged.filter(function (x) { return x.value >= target * 0.9; }).length;
      parts.push('within reach of target on ' + hit + ' of ' + logged.length);
    }
    $('macroSummary').textContent = parts.join(' · ') +
      (macroKey === 'protein'
        ? '. Protein is the one to defend on a deficit — it is what decides whether the weight you lose is fat.'
        : '. ' + name + ' is the remainder after protein and calories, so there is no such thing as being over on it.');
  }

  /* ---------------------------------------------------------------
     WATER

     One running total for the day rather than a list of glasses.
     Nobody wants to audit their own hydration; they want to know
     whether to have another one.
     --------------------------------------------------------------- */

  function renderWater() {
    var goal = num0(Store.settings().waterGoalOz, 64);
    var oz = Store.waterOn(day);
    var pct = goal > 0 ? Math.min(100, (oz / goal) * 100) : 0;

    $('waterReadout').textContent = fmt(oz) + ' / ' + fmt(goal) + ' oz';
    $('waterBar').style.width = pct + '%';
    /* The slider runs past the goal on purpose. A scale that stops at
       the target cannot show the days you went past it, and quietly
       suggests there is something wrong with having done so. */
    $('waterSlider').max = String(Math.max(128, Math.ceil(goal * 1.5 / 4) * 4));
    if (document.activeElement !== $('waterSlider')) $('waterSlider').value = String(oz);
    if (document.activeElement !== $('waterInput')) $('waterInput').value = oz ? String(oz) : '';

    var left = goal - oz;
    $('waterHint').textContent = goal <= 0
      ? 'No goal set. Setup \u2192 Water and steps.'
      : (left > 0
        ? fmt(left) + ' oz to go'
        : (oz === goal ? 'Goal met.' : 'Goal met, ' + fmt(oz - goal) + ' oz past it.'));
  }

  function num0(v, fallback) {
    return (typeof v === 'number' && isFinite(v) && v >= 0) ? v : fallback;
  }

  function setWater(oz) {
    Store.setWater(day, Math.max(0, oz));
    renderWater();
    scheduleSync();
  }

  /* ---------------------------------------------------------------
     MICRONUTRIENTS

     Every figure is shown with the share of the day it was computed
     from. A percentage without its coverage is the kind of number that
     makes someone buy supplements over a gap in a database.
     --------------------------------------------------------------- */

  function microLinesFor(date) {
    return Store.entriesFor(date).map(function (e) {
      var f = e.foodId ? Store.food(e.foodId) : null;
      return { kcal: e.kcal, qty: e.qty, micros: f && f.micros ? f.micros : null };
    });
  }

  function renderMicroRow(r) {
    var v = Micros.verdict(r);
    var pct = r.percent === null ? null : Math.round(r.percent);
    var amt = r.amount === null ? '—'
      : fmt(r.amount, r.amount < 10 ? 1 : 0) + ' ' + (r.unit === 'ug' ? '\u00b5g' : r.unit);
    var width = pct === null ? 0 : Math.max(0, Math.min(100, pct));

    return '<div class="micro-row ' + esc(v) + '">' +
      '<span class="mname">' + esc(r.label) + '</span>' +
      '<span class="mamt">' + esc(amt) + '</span>' +
      '<span class="micro-track"><i style="width:' + width + '%"></i></span>' +
      '<span class="mpct">' + (pct === null ? '' : pct + '%') + '</span>' +
      '</div>';
  }

  function renderMicros() {
    if (typeof Micros === 'undefined') return;

    var data, days = 1;
    if (microView === 'today') {
      data = Micros.totals(microLinesFor(day));
    } else {
      var perDay = [];
      for (var i = 13; i >= 0; i--) perDay.push(Micros.totals(microLinesFor(WL.addDays(day, -i))));
      data = Micros.average(perDay);
      days = data.days;
    }

    var rows = data.rows || [];
    if (!rows.length || (microView === 'today' && !data.kcalTotal)) {
      $('microBody').innerHTML = '<p class="empty">Nothing logged yet.</p>';
      $('microCoverage').textContent = '';
      return;
    }

    /* The headline sentence. It leads with coverage on purpose: it is
       the number that decides whether any of the others mean anything. */
    var cov = data.coverage;
    if (cov === null) {
      $('microCoverage').textContent = '';
    } else if (microView === 'today') {
      $('microCoverage').textContent = Math.round(cov) + '% of today\u2019s calories came from foods ' +
        'that report micronutrients' +
        (cov < 60 ? '. Below about 60% these figures are a floor, not a measurement \u2014 ' +
          'look foods up rather than typing them and the coverage climbs.' : '.');
    } else {
      $('microCoverage').textContent = 'Averaged over ' + days + ' logged day' +
        (days === 1 ? '' : 's') + '. ' + Math.round(cov) + '% of those calories report micronutrients.';
    }

    function section(title, group, note) {
      var list = rows.filter(function (r) { return r.group === group; });
      if (!list.length) return '';
      return '<div class="micro-head">' + esc(title) + '</div>' +
        (note ? '<div class="hint" style="margin:0 0 var(--s-2)">' + esc(note) + '</div>' : '') +
        list.map(renderMicroRow).join('');
    }

    $('microBody').innerHTML =
      section('Day to day', 'daily') +
      section('Worth watching over weeks', 'watch',
        microView === 'today'
          ? 'One day says little about any of these. The 14-day view is the one to read.'
          : '') +
      '<div class="hint">Against the FDA Daily Values printed on packets \u2014 a general adult ' +
      'reference, not a prescription. Total sugars has no percentage because the Daily Value ' +
      'is for added sugar, and scoring one against the other would mark fruit as a failure.</div>';
  }

  /* ---------------------------------------------------------------
     FOODS / HABITS
     --------------------------------------------------------------- */

  function renderFoods() {
    var isRecipe = libKind === 'recipe';
    var all = Store.foods().filter(function (f) {
      return (f.kind || 'food') === libKind;
    });

    $('libTitle').innerHTML = (isRecipe ? 'Your recipes (' : 'Your foods (') +
      '<span id="foodCount">' + all.length + '</span>)';
    $('nfTitle').textContent = isRecipe ? 'Add a recipe' : 'Add a food';
    $('nfServingsRow').hidden = !isRecipe;
    /* A packaged food is found by barcode; a recipe is found by its
       link. Offering the link box on the Foods tab would be offering a
       route that mostly does not exist there. */
    $('recipeImport').hidden = !isRecipe;
    $('foodFilter').placeholder = isRecipe ? 'Filter by name' : 'Filter by name';

    /* Chips come from what is tagged within THIS tab. Offering a tag
       that only exists on recipes while looking at foods is a filter
       that can only ever return nothing. */
    var counts = {};
    all.forEach(function (f) {
      (f.tags || []).forEach(function (t) { counts[t] = (counts[t] || 0) + 1; });
    });
    var tags = Object.keys(counts).sort(function (a, b) {
      return counts[b] - counts[a] || (a < b ? -1 : 1);
    });
    if (tagFilter && !counts[tagFilter]) tagFilter = null;

    $('tagFilter').innerHTML = tags.map(function (t) {
      return '<button class="chip" data-tag="' + esc(t) + '" aria-pressed="' +
        (tagFilter === t) + '">' + esc(t) + '<span class="n">' + counts[t] + '</span></button>';
    }).join('');

    var q = foodFilterText.toLowerCase();
    var shown = all.filter(function (f) {
      if (tagFilter && (f.tags || []).indexOf(tagFilter) < 0) return false;
      if (q && f.name.toLowerCase().indexOf(q) < 0) return false;
      return true;
    });

    $('foodLibrary').innerHTML = shown.length ? shown.map(function (f) {
      var t = WL.lineTotals({ kcal: f.kcal, protein: f.protein, carbs: f.carbs, fat: f.fat, qty: 1 });
      var sub = [];
      if (f.serving) sub.push(f.serving);
      if (isRecipe && f.servings) sub.push('makes ' + fmt(f.servings));
      sub.push(fmt(t.protein) + 'p ' + fmt(t.carbs) + 'c ' + fmt(t.fat) + 'f');
      return '<li><span class="name"><b>' + esc(f.name) + '</b><small>' + esc(sub.join('  ·  ')) +
        '</small>' + ((f.tags || []).length
          ? '<small class="tags">' + esc(f.tags.join(' · ')) + '</small>' : '') +
        '</span><span class="kcal">' + fmt(t.kcal) + '</span>' +
        '<button class="btn ghost" data-food-rm="' + esc(f.id) + '" aria-label="Delete">&times;</button></li>';
    }).join('') : '<li><span class="empty" style="flex:1">' +
      (q || tagFilter ? 'Nothing matches.'
        : isRecipe
          ? 'No recipes yet. A recipe is something you assembled — save it once with what one serving costs.'
          : 'Your library is empty. Add the ten things you eat most and you are basically done.') +
      '</span></li>';
  }

  function renderHabits(D) {
    var today = WL.todayKey();
    var hs = Store.habits();
    $('habitBoard').innerHTML = hs.length ? hs.map(function (h) {
      var cells = '';
      for (var i = 29; i >= 0; i--) {
        var k = WL.addDays(today, -i);
        var e = D.engine[k];
        var on = !!(e && e.habits && e.habits[h.id]);
        cells += '<i class="' + (on ? 'on' : '') + '" title="' + esc(k) + '"></i>';
      }
      var streak = WL.habitStreak(D.engine, h.id, today);
      var rate = WL.habitRate(D.engine, h.id, 30, today);
      return '<div style="margin-bottom:var(--s-5)">' +
        '<div class="habit" style="border:0;padding:0 0 var(--s-1)">' +
        '<span class="name">' + esc(h.name) + '</span>' +
        '<span class="streak' + (streak >= 3 ? ' hot' : '') + '">' + streak + 'd · ' +
        Math.round(rate * 100) + '%</span>' +
        '<button class="btn ghost" data-habit-rm="' + esc(h.id) + '" aria-label="Delete">&times;</button>' +
        '</div><div class="grid30">' + cells + '</div></div>';
    }).join('') : '<p class="empty">No habits yet.</p>';
  }

  /* ---------------------------------------------------------------
     TRAIN
     --------------------------------------------------------------- */

  var ACTIVITY_LABEL = {
    walk_easy: 'Walk — easy', walk_brisk: 'Walk — brisk', hike: 'Hike',
    jog: 'Jog', run: 'Run', cycle_easy: 'Bike — easy', cycle_hard: 'Bike — hard',
    swim: 'Swim', row: 'Row', elliptical: 'Elliptical', stairs: 'Stairs',
    lift_moderate: 'Lifting — moderate', lift_hard: 'Lifting — hard', other: 'Other'
  };

  function workoutLabel(w) {
    if (w.kind === 'steps') return 'Steps';
    if (w.name) return w.name;
    return ACTIVITY_LABEL[w.activity] || 'Session';
  }

  /* What the Train screens need to know about history, worked out once
     per render: the program, what is next, and how the week stands. */
  function trainState() {
    var st = Store.settings(), all = Store.workouts(), today = WL.todayKey();
    var program = Train.activeProgram(Store.plans('program'), all, st.activeProgramId, Store.plan);
    var perWeek = 2;
    if (program) {
      var seen = {};
      program.schedule.forEach(function (d) { seen[d.day] = 1; });
      perWeek = Object.keys(seen).length;
    }
    return {
      all: all, today: today, program: program, perWeek: perWeek,
      next: Train.nextWorkout({ program: program, planById: Store.plan, workouts: all, today: today }),
      week: Train.consistency(all, today, st.trainGoals, perWeek)
    };
  }

  /* The workout being done. Usually today's; just after midnight it is
     still last night's, and it must not vanish between two sets. */
  function liveWorkout() {
    var w = Store.openSession(day);
    if (w || day !== WL.todayKey()) return w;
    var prev = Store.openSession(WL.addDays(day, -1));
    if (!prev) return null;
    var last = prev.createdAt;
    (prev.sets || []).forEach(function (r) { if (r.at && r.at > last) last = r.at; });
    return Date.now() - Date.parse(last) < 4 * 3600000 ? prev : null;
  }

  function dayName(key) {
    var diff = WL.daysBetween(WL.todayKey(), key);
    if (diff === 0) return 'today';
    if (diff === 1) return 'tomorrow';
    if (diff === -1) return 'yesterday';
    return WL.fromKey(key).toLocaleDateString(undefined, Math.abs(diff) < 7
      ? { weekday: 'long' } : { month: 'short', day: 'numeric' });
  }

  function plural(n, word) { return fmt(n) + ' ' + word + (n === 1 ? '' : 's'); }

  /* About how long a workout runs: rest plus time under the bar. */
  function planMinutes(items) {
    var sec = 0;
    items.forEach(function (it) {
      var work = it.unit === 'minutes' ? (it.min || 10) * 60 : it.scope === 'per_side' ? 80 : 45;
      sec += (it.sets || 1) * (work + (it.unit === 'minutes' ? 0 : (it.rest || 60)));
    });
    return Math.max(5, Math.round(sec / 300) * 5);
  }

  function renderTrain(D) {
    var T = trainState(), live = liveWorkout(), list = Store.workoutsFor(day);
    var stepRec = Store.stepsOn(day);

    renderLiveSession(live, T);
    renderNudge(T, live);

    /* With a workout running, the workout is the page. */
    ['nextCard', 'weekCard', 'stepsCard', 'loggedCard', 'quickCard'].forEach(function (id) {
      $(id).hidden = !!live;
    });
    $('trainSeg').hidden = !!live && trainView === 'today';
    $('doneCard').hidden = true;
    $('staleCard').hidden = true;
    if (!live) {
      renderDone(T, list);
      renderStale(T);
      renderNext(T);
      renderWeek(T);
    }

    if (document.activeElement !== $('stepsInput')) {
      $('stepsInput').value = (stepRec && stepRec.steps) ? stepRec.steps : '';
    }
    if (!D.hasWeight) {
      $('stepsHint').textContent = 'Log a weight first \u2014 step calories depend on what you are carrying.';
    } else if (stepRec && stepRec.steps) {
      $('stepsHint').textContent = fmt(stepRec.steps) + ' steps \u2248 ' +
        fmt(WL.stepsKcal(stepRec.steps, D.profile)) + ' cal, worked out from your weight and height.';
    } else {
      $('stepsHint').textContent = 'One number for the whole day. Saving again replaces it rather than adding to it.';
    }

    $('loggedTitle').textContent = 'Logged ' + dayName(day);
    $('workoutLog').innerHTML = list.map(function (w) {
      var kc = WL.workoutKcal(w, D.profile);
      var sub = [];
      if (w.kind === 'steps') sub.push(fmt(w.steps) + ' steps');
      else {
        if (w.activity && ACTIVITY_LABEL[w.activity] && w.name) sub.push(ACTIVITY_LABEL[w.activity]);
        if (w.minutes) sub.push(fmt(w.minutes) + ' min');
        var done = countDone(w);
        if (done.total) sub.push(done.done + ' of ' + done.total + ' sets');
        var vol = sessionVolume(w);
        if (vol) sub.push(fmt(vol) + ' lb moved');
      }
      if (typeof w.kcal === 'number' && w.kcal > 0) sub.push('entered by hand');
      return '<li><span class="name"><b>' + esc(workoutLabel(w)) + '</b>' +
        (sub.length ? '<small>' + esc(sub.join('  \u00b7  ')) + '</small>' : '') + '</span>' +
        '<span class="kcal">' + fmt(kc) + '</span>' +
        '<button class="btn ghost" data-wo-rm="' + esc(w.id) + '" aria-label="Remove">&times;</button></li>';
    }).join('') ||
      '<li><span class="empty" style="flex:1">Nothing logged for this day.</span></li>';

    $('trainToday').hidden = trainView !== 'today';
    $('trainWorkouts').hidden = trainView !== 'workouts';
    $('trainExercises').hidden = trainView !== 'exercises';

    if (trainView === 'workouts') renderWorkoutTemplates();
    if (trainView === 'exercises') renderExerciseIndex();
  }

  /* ---- what is next ---- */

  function renderNext(T) {
    var html = '', n = T.next;
    if (day !== T.today) {
      $('nextLabel').textContent = 'Looking at ' + dayName(day);
      $('nextBody').innerHTML = '<div class="hint" style="margin-top:0">Workouts start on today\u2019s ' +
        'page.</div><button class="btn primary tap" data-next="today" style="margin-top:var(--s-3)">Go to today</button>';
      return;
    }
    if (!n) {
      $('nextLabel').textContent = 'Pick a schedule';
      if (!Gym.ready()) {
        html = '<div class="hint" style="margin-top:0">' + esc(gymError || 'Loading\u2026') + '</div>';
      } else {
        html = '<div class="hint" style="margin-top:0">Choose how often you can train on a normal ' +
          'week. The next workout will be waiting here each time.</div><ul class="list">' +
          Gym.programs().map(function (p) {
            return '<li><button class="rowedit" data-pick="' + esc(p.id) + '"><span class="name"><b>' +
              esc(p.name) + '</b><small>' + plural(p.days_per_week, 'day') + ' a week</small></span>' +
              '<span class="kcal">Use</span></button></li>';
          }).join('') + '</ul>';
      }
      $('nextBody').innerHTML = html;
      return;
    }

    var items = n.plan.items, trainedToday = n.last === T.today;
    var when = !n.last ? 'Day 1 of ' + esc(n.program.name)
      : n.isDue ? (n.daysSince > 9 ? 'It has been ' + n.daysSince + ' days. Go easy and just get this one in.'
        : 'Ready today. Last workout was ' + dayName(n.last) + '.')
      : trainedToday ? 'You trained today. This one is planned for ' + dayName(n.due) + '.'
      : 'Rest day. This one is planned for ' + dayName(n.due) + ', or do it now.';
    $('nextLabel').textContent = n.isDue ? 'Today\u2019s workout' : 'Next workout';
    html = '<div class="next-name">' + esc(n.plan.name) + '</div>' +
      '<div class="next-when">' + when + '</div>' +
      '<div class="hint">' + plural(items.length, 'exercise') + ', about ' + planMinutes(items) + ' min: ' +
        esc(items.map(function (it) { return it.name; }).join(', ')) + '</div>' +
      '<button class="btn ' + (n.isDue ? 'primary' : '') + ' bigdone" data-next="full">Start</button>';
    if (items.length > 3) {
      html += '<button class="btn ghost tap" data-next="short">Short on time? First 3 exercises, about ' +
        planMinutes(items.slice(0, 3)) + ' min</button>';
    }
    $('nextBody').innerHTML = html;
  }

  /* ---- the week ---- */

  function renderWeek(T) {
    var c = T.week;
    $('weekDots').innerHTML = c.week.map(function (d) {
      var name = WL.fromKey(d.date).toLocaleDateString(undefined, { weekday: 'long' });
      return '<span class="wd' + (d.trained ? ' on' : '') + (d.today ? ' now' : '') + '" role="img" aria-label="' +
        esc(name + (d.trained ? ', trained' : '')) + '"><i>' + (d.trained ? '\u2713' : '') + '</i>' +
        esc(name.charAt(0)) + '</span>';
    }).join('');
    $('weekStreak').hidden = c.streak < 1;
    $('weekStreak').textContent = c.streak + '-week streak';
    $('weekLine').textContent = c.done + ' of ' + c.goal + ' done. ' + Train.weekLine(c);
    var more = [];
    if (c.total) more.push(plural(c.total, 'workout') + ' in all, ' + (Train.nextMilestone(c.total) - c.total) +
      ' to go until ' + fmt(Train.nextMilestone(c.total)));
    if (c.best > c.streak) more.push('best streak ' + plural(c.best, 'week'));
    $('weekMore').textContent = more.length ? more.join(' \u00b7 ') + '.' : '';
    $('goalVal').textContent = c.goal;
    $('goalDown').disabled = c.goal <= 1;
    $('goalUp').disabled = c.goal >= 7;
  }

  /* The same thing in one line on the Today tab, because that is the
     screen that opens every day. */
  function renderNudge(T, live) {
    var box = $('trainNudge'), n = T.next, c = T.week;
    box.hidden = day !== T.today || (!live && !n);
    if (box.hidden) return;
    var title, sub = c.done + ' of ' + c.goal + ' this week' +
      (c.streak ? ' \u00b7 ' + c.streak + '-week streak' : '');
    if (live) {
      var k = countDone(live);
      title = 'Workout in progress'; sub = live.name + ', ' + k.done + ' of ' + k.total + ' sets';
    } else if (n.last === T.today) title = 'Workout done';
    else if (n.isDue) title = 'Today: ' + n.plan.name;
    else title = 'Rest day. Next: ' + n.plan.name;
    $('nudgeTitle').textContent = title;
    $('nudgeSub').textContent = sub;
    $('nudgeGo').textContent = live ? 'Resume' : n.last === T.today ? 'See it' : n.isDue ? 'Go' : 'View';
  }

  /* ---- after a workout ---- */

  function recordText(r) {
    if (r.type === 'weight') return fmt(r.load) + ' lb \u00d7 ' + fmt(r.reps) + ', heaviest yet (was ' + fmt(r.was) + ' lb)';
    var unit = r.unit === 'reps' ? 'reps' : r.unit;
    return fmt(r.reps) + ' ' + unit + (r.load ? ' at ' + fmt(r.load) + ' lb' : '') + ', most yet (was ' + fmt(r.was) + ')';
  }

  function renderDone(T, list) {
    var w = list.filter(function (x) {
      return x.finishedAt && Train.doneSets(x).length && countDone(x).total;
    }).pop();
    $('doneCard').hidden = !w;
    if (!w) return;
    var c = countDone(w), vol = sessionVolume(w), best = Train.records(T.all, w);
    var prev = Train.previousOf(T.all, w), prevVol = prev ? sessionVolume(prev) : 0;

    var stats = [{ k: 'Minutes', v: fmt(w.minutes || 0) }, { k: 'Sets', v: String(c.done) }];
    if (vol) stats.push({ k: 'Pounds moved', v: fmt(vol), n: prevVol && vol > prevVol
      ? 'up ' + fmt(vol - prevVol) + ' on last time' : '' });
    if (best.length) stats.push({ k: 'New bests', v: String(best.length) });

    var html = '<h2>Workout done</h2><div class="next-name">' + esc(w.name) + '</div><div class="stats" ' +
      'style="margin-top:var(--s-3)">' + stats.map(function (x) {
        return '<div class="stat"><div class="k">' + x.k + '</div><div class="v">' + x.v + '</div><div class="n">' +
          (x.n || '') + '</div></div>';
      }).join('') + '</div>';
    if (best.length) {
      html += '<ul class="list bests">' + best.map(function (r) {
        return '<li><span class="name"><b>' + esc(r.name) + '</b><small>' + esc(recordText(r)) + '</small></span></li>';
      }).join('') + '</ul>';
    }
    if (day === T.today) {
      html += '<div class="weekline">' + (Train.isMilestone(T.week.total)
        ? (T.week.total === 1 ? 'First workout logged. ' : 'That is workout number ' + fmt(T.week.total) + '. ') : '') +
        esc(Train.weekLine(T.week)) + '</div>';
      var up = [], seen = {};
      Train.doneSets(w).forEach(function (r) {
        if (seen[r.ex]) return;
        seen[r.ex] = 1;
        var a = adviceFor(r.ex, { min: r.targetMin, max: r.targetMax, rir: r.rirTarget });
        if (a && a.action === 'increase') up.push(r.name + ' ' + fmt(a.load) + ' lb');
      });
      if (up.length) html += '<div class="hint">You earned more weight next time: ' + esc(up.join(', ')) + '.</div>';
    }
    $('doneCard').innerHTML = html;
  }

  /* A workout nobody finished, from an earlier day. It holds real sets,
     and until it is closed it counts for nothing. */
  function staleWorkout(T) {
    return T.all.filter(function (w) {
      return w.kind === 'lifting' && !w.finishedAt && w.date < T.today &&
        w.date >= WL.addDays(T.today, -14) && countDone(w).done > 0;
    }).sort(function (a, b) { return a.date < b.date ? 1 : -1; })[0] || null;
  }

  function renderStale(T) {
    var w = day === T.today ? staleWorkout(T) : null;
    $('staleCard').hidden = !w;
    if (!w) return;
    var c = countDone(w);
    $('staleText').textContent = w.name + ' from ' + dayName(w.date) + ' was never finished. ' +
      c.done + ' of ' + c.total + ' sets are logged, about ' + Train.activeMinutes(w) + ' minutes.';
    $('staleCard').dataset.id = w.id;
  }

  /* What the progression model says about an exercise, given the
     prescription in front of you. Returns null when there is nothing
     worth saying rather than a placeholder — a coach that speaks on
     every rep is a coach nobody reads.

     `without` leaves one workout out: the one in progress. Counting
     sets as they are logged would change the advice halfway through. */
  function adviceFor(exId, pres, without) {
    if (!Gym.ready()) return null;
    var ex = Gym.byId(exId);
    if (!ex) return null;
    return Progress.recommend({
      history: Store.exerciseHistory(exId).filter(function (h) { return h.workoutId !== without; }),
      pres: pres,
      loads: Gym.selectableLoads(ex),
      tracking: ex.tracking_mode,
      bodyweight: !(ex.equipment || []).length
    });
  }

  var ADVICE_LABEL = {
    increase: 'Go up', add_reps: 'More reps', reduce: 'Back off',
    hold: 'Repeat', establish: 'First time', progress_variation: 'Harder variation'
  };

  function countDone(w) {
    var rows = Array.isArray(w.sets) ? w.sets : [];
    var structured = rows.filter(function (r) { return r && r.ex; });
    return { total: structured.length,
             done: structured.filter(function (r) { return r.done; }).length };
  }

  /* Total external load moved in a session. Zero for bodyweight work,
     which is honest: this measures external load, not effort. */
  function sessionVolume(w) {
    return Train.volume(w) || Math.round(WL.setsVolume(Array.isArray(w.sets) ? w.sets : []));
  }

  /* ---------------------------------------------------------------
     THE LIVE SESSION

     One exercise at a time with the boxes already filled in, so a set
     that goes to plan is one tap on one big button. The interaction
     being optimised is the one performed forty times in an hour with
     a phone in one hand.

     `draft` is what is in the boxes. It lives here rather than in the
     inputs because a sync can re-render the page between typing a
     number and tapping Done.
     --------------------------------------------------------------- */

  var liveFocus = -1;      /* a row in the exercise being worked on */
  var liveEdit = -1;       /* a logged set being corrected */
  var liveEnding = false;  /* Finish early was tapped */
  var liveHow = false;
  var draft = null;        /* { key, load, reps, rir } */

  function resetLive() {
    liveFocus = liveEdit = -1; liveEnding = liveHow = false; draft = null;
    $('lfWin').textContent = ''; $('lfHint').textContent = ''; $('liveMinutes').value = '';
    clearRest();
  }

  function setText(r) {
    return (r.load ? fmt(r.load, 1).replace(/\.0$/, '') + '\u00d7' : '') + fmt(r.reps) +
      (r.unit === 'seconds' ? 's' : r.unit === 'minutes' ? ' min' : r.unit === 'meters' ? ' m' : '');
  }

  function rowLoads(r) {
    var ex = Gym.ready() ? Gym.byId(r.ex) : null;
    return ex ? Gym.selectableLoads(ex) : [];
  }

  function currentLive(w) {
    var sets = w.sets || [];
    if (liveEdit >= 0 && sets[liveEdit] && sets[liveEdit].done) return liveEdit;
    liveEdit = -1;
    return Train.currentRow(sets, liveFocus);
  }

  function showNumber(input, v) {
    if (document.activeElement === input) return;
    input.value = v === null || v === undefined ? '' : v;
  }

  function suggestedMinutes(w) {
    /* Logged after the fact, the taps say nothing about the training. */
    if (WL.toKey(new Date(w.createdAt)) !== w.date) return Math.max(1, countDone(w).done * 3);
    return Train.activeMinutes(w);
  }

  function renderLiveSession(w, T) {
    $('liveCard').hidden = !w;
    if (!w) return;
    var sets = w.sets || [], c = countDone(w), i = currentLive(w);
    var over = i < 0, ending = over || (liveEnding && liveEdit < 0);

    $('liveName').textContent = w.name || 'Workout';
    $('liveProgress').textContent = c.done + ' of ' + c.total + ' sets';
    $('liveBar').firstElementChild.style.width = (c.total ? 100 * c.done / c.total : 0) + '%';
    $('liveFocus').hidden = ending;
    $('liveEnd').hidden = !ending;
    $('liveFinishEarly').hidden = ending || !c.done;
    tickLive();

    var gs = Train.groups(sets);
    $('liveList').innerHTML = gs.map(function (g) {
      var here = !ending && g.rows.indexOf(i) >= 0;
      var logged = g.rows.filter(function (k) { return sets[k].done; })
        .map(function (k) { return setText(sets[k]); }).join(', ');
      return '<li><button class="rowedit" data-jump="' + g.rows[0] + '"' + (here ? ' aria-current="true"' : '') +
        '><span class="name"><b>' + esc(g.name) + '</b><small>' + esc(logged || 'Not started') + '</small></span>' +
        '<span class="kcal">' + (g.done === g.rows.length ? '\u2713' : g.done + '/' + g.rows.length) +
        '</span></button></li>';
    }).join('');

    if (ending) {
      $('liveEndTitle').textContent = over ? 'All sets done' : 'Finish early?';
      $('liveKeepGoing').hidden = over;
      if (document.activeElement !== $('liveMinutes') && !$('liveMinutes').value) {
        $('liveMinutes').value = suggestedMinutes(w);
      }
      $('liveHint').textContent = (over ? '' : c.done + ' of ' + c.total + ' sets logged, and they all count. ') +
        'Minutes come from when you started and your last set. Change them if they look off.';
      return;
    }

    var r = sets[i], g = gs.filter(function (x) { return x.rows.indexOf(i) >= 0; })[0];
    var ex = Gym.ready() ? Gym.byId(r.ex) : null, loads = rowLoads(r);
    var adv = adviceFor(r.ex, { min: r.targetMin, max: r.targetMax, rir: r.rirTarget }, w.id);
    var last = Train.lastTime(T.all, r.ex, w);
    var key = w.id + ':' + i + ':' + r.ex + ':' + (r.done ? 'e' : 'n');
    /* The catalog can arrive after the first render, bringing advice. */
    if (!draft || draft.key !== key || (!draft.touched && !draft.adv && adv)) {
      var p = Train.prefill(sets, i, adv, last);
      draft = { key: key, load: p.load, reps: p.reps, rir: p.rir, adv: !!adv, touched: false };
    }

    $('lfCount').textContent = 'Exercise ' + (gs.indexOf(g) + 1) + ' of ' + gs.length;
    $('lfName').textContent = r.name;
    $('lfLast').textContent = last
      ? 'Last time (' + dayName(last.date) + '): ' + last.sets.map(setText).join(', ')
      : r.rirTarget === null || r.rirTarget === undefined
        ? 'First time. Stop while your form is still good.'
        : 'First time. Start light and leave ' + r.rirTarget + ' reps in the tank.';
    $('lfAdvice').hidden = !last || !adv || adv.action === 'establish';
    $('lfAdvice').innerHTML = $('lfAdvice').hidden ? '' : '<span class="advice ' + esc(adv.action) + '">' +
      esc(ADVICE_LABEL[adv.action] || adv.action) + (adv.load ? ' \u00b7 ' + fmt(adv.load) + ' lb' : '') +
      '</span>' + (g.done ? '' : '<small>' + esc(adv.why) + '</small>');

    $('lfHow').hidden = $('lfSwap').hidden = !ex;
    $('lfHow').setAttribute('aria-expanded', String(liveHow));
    $('lfHowBody').hidden = !liveHow || !ex;
    if (ex) {
      $('lfHowBody').innerHTML = '<ul>' + (ex.setup || []).concat(ex.cues || [], ex.contraindication_notes || [], Gym.loadNote(ex) || [])
        .map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>';
    }

    $('lfSets').innerHTML = g.rows.map(function (k, n) {
      var s = sets[k];
      return '<button class="' + (s.done ? 'done' : '') + (k === i ? ' now' : '') + '" data-chip="' + k + '"' +
        (k === i ? ' aria-current="step"' : '') + '><small>Set ' + (n + 1) + '</small>' +
        (s.done ? esc(setText(s)) : '\u2013') + '</button>';
    }).join('');

    var note = ex && (ex.equipment || []).indexOf('dumbbell') >= 0 && ex.laterality !== 'unilateral'
      ? 'Holding two? Use the total.' : '';
    $('lfLoadRow').hidden = !!ex && !loads.length;
    $('lfLoadLabel').innerHTML = 'Weight (lb)' + (note ? '<small>' + esc(note) + '</small>' : '');
    var target = r.targetMin === r.targetMax ? String(r.targetMin) : r.targetMin + '\u2013' + r.targetMax;
    var unit = r.unit === 'reps' ? 'Reps' : r.unit.charAt(0).toUpperCase() + r.unit.slice(1);
    $('lfRepsLabel').innerHTML = esc(unit) + '<small>Target ' + esc(target) +
      (r.scope === 'per_side' ? ' each side' : '') + '</small>';
    showNumber($('lfLoad'), draft.load);
    showNumber($('lfReps'), draft.reps);
    $('lfRirRow').hidden = r.rirTarget === null || r.rirTarget === undefined;
    Array.prototype.forEach.call($('lfRir').children, function (b) {
      b.setAttribute('aria-pressed', String(Number(b.dataset.rir) === Math.min(5, draft.rir === null ? -1 : draft.rir)));
    });

    var setNo = g.rows.indexOf(i) + 1;
    $('lfDone').textContent = r.done ? 'Save set ' + setNo : 'Done: set ' + setNo + ' of ' + g.rows.length;
    $('lfUndo').hidden = $('lfCancel').hidden = !r.done;
    $('lfAddSet').hidden = $('lfSkip').hidden = $('restSound').hidden = r.done;
    $('restSound').textContent = Store.settings().restSound === false ? 'Sound off' : 'Sound on';
    $('restBox').hidden = r.done;
    renderRest(r.rest);
  }

  /* ---------------------------------------------------------------
     THE REST TIMER

     Kept as the moment it ends, not a count that ticks down: iOS stops
     timers when the phone locks, and a clock that slept through the
     rest would come back wrong. In sessionStorage so a reload between
     sets does not lose it.
     --------------------------------------------------------------- */

  var rest = null, audio = null, wake = null;
  try { rest = JSON.parse(sessionStorage.getItem('tl.rest') || 'null'); } catch (e) {}

  function keepRest() {
    try {
      if (rest) sessionStorage.setItem('tl.rest', JSON.stringify(rest));
      else sessionStorage.removeItem('tl.rest');
    } catch (e) {}
  }
  function startRest(sec) {
    rest = sec > 0 ? { until: Date.now() + sec * 1000, rang: false } : null;
    keepRest();
  }
  function clearRest() { rest = null; keepRest(); }

  function mmss(sec) {
    var s = Math.max(0, Math.round(sec));
    var h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
    return (h ? h + ':' + (m < 10 ? '0' : '') : '') + m + ':' + (s % 60 < 10 ? '0' : '') + s % 60;
  }

  function renderRest(planned) {
    if (planned !== undefined) $('restBox').dataset.planned = planned || 0;
    var next = Number($('restBox').dataset.planned) || 0;
    var left = rest ? (rest.until - Date.now()) / 1000 : 0;
    $('restBox').classList.toggle('on', !!rest && left > 0);
    $('restBox').classList.toggle('over', !!rest && left <= 0);
    $('restBtns').hidden = !rest;
    $('restMore').hidden = $('restLess').hidden = left <= 0;
    $('restSkip').textContent = left > 0 ? 'Skip' : 'Clear';
    $('restLabel').textContent = !rest ? (next ? 'Rest after this set' : 'No rest set')
      : left > 0 ? 'Rest' : 'Rest over. Next set.';
    $('restClock').textContent = !rest ? (next ? mmss(next) : '') : left > 0 ? mmss(Math.ceil(left)) : '';
  }

  /* iOS only lets a page make sound from inside a tap, so the Done tap
     opens the audio and the timer uses it later. */
  function openAudio() {
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!audio && AC) audio = new AC();
      if (audio && audio.state !== 'running') audio.resume();
    } catch (e) { audio = null; }
  }

  function ring() {
    if (navigator.vibrate) { try { navigator.vibrate([200, 100, 200]); } catch (e) {} }
    if (Store.settings().restSound === false || !audio) return;
    try {
      [0, 0.25, 0.5].forEach(function (at) {
        var o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime + at;
        o.frequency.value = 880;
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.4, t + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
        o.connect(g); g.connect(audio.destination);
        o.start(t); o.stop(t + 0.2);
      });
    } catch (e) {}
  }

  /* The screen stays on during a workout, where the phone allows it. A
     locked phone cannot ring. */
  function holdWake() {
    var want = !$('liveCard').hidden && $('panel-train').classList.contains('active') &&
      trainView === 'today' && document.visibilityState === 'visible';
    if (!want) { if (wake) { wake.release().catch(function () {}); wake = null; } return; }
    if (wake || holdWake.asking || !navigator.wakeLock) return;
    holdWake.asking = true;
    navigator.wakeLock.request('screen').then(function (l) {
      wake = l;
      l.addEventListener('release', function () { if (wake === l) wake = null; });
    }).catch(function () { holdWake.refused = Date.now(); }).then(function () {
      /* A refusal (low power mode) is asked again in a minute, not
         every second. */
      setTimeout(function () { holdWake.asking = false; }, holdWake.refused ? 60000 : 0);
    });
  }

  function tickLive() {
    var w = liveWorkout();
    if (!w) return;
    var sec = (Date.now() - Date.parse(w.createdAt)) / 1000;
    $('liveClock').textContent = sec < 4 * 3600 ? mmss(sec) : '';
  }

  setInterval(function () {
    if (document.visibilityState !== 'visible') return;
    if (!$('liveCard').hidden) { tickLive(); renderRest(); }
    if (rest && !rest.rang && Date.now() >= rest.until) {
      rest.rang = true; keepRest();
      /* Coming back long after it ended, there is nothing to announce. */
      if (Date.now() - rest.until < 5000) ring();
    }
    holdWake();
  }, 500);

  /* ---------------------------------------------------------------
     WORKOUT TEMPLATES
     --------------------------------------------------------------- */

  /* ---------------------------------------------------------------
     WORKOUTS AND PROGRAMS

     A workout is a list of exercises. A program is a list of workouts
     against days. The catalog ships both as read-only seeds: copying
     one gives you an editable plan of your own and leaves the original
     alone, so a later catalog update can never quietly rewrite
     something you changed.
     --------------------------------------------------------------- */

  function planItemLine(it) {
    var t = it.min === it.max ? String(it.min) : it.min + '\u2013' + it.max;
    var bits = [it.sets + ' \u00d7 ' + t + (it.unit === 'reps' ? '' : ' ' + it.unit)];
    if (it.rir !== null && it.rir !== undefined) bits.push(it.rir + ' RIR');
    if (it.scope === 'per_side') bits.push('each side');
    return bits.join('  \u00b7  ');
  }

  function renderWorkoutTemplates() {
    $('planListTitle').textContent = planKind === 'program' ? 'Your programs' : 'Your workouts';
    $('catalogTitle').textContent = planKind === 'program'
      ? 'Programs from the catalog' : 'Workouts from the catalog';

    var mine = Store.plans(planKind);
    var active = planKind === 'program' ? trainState().program : null, current = active && active.id;
    $('planList').innerHTML = mine.length ? mine.map(function (p) {
      var sub = planKind === 'program'
        ? (p.schedule || []).length + ' days'
        : (p.items || []).length + ' exercises';
      return '<li><button class="rowedit" data-plan-open="' + esc(p.id) + '">' +
        '<span class="name"><b>' + esc(p.name) + '</b><small>' + esc(sub) + '</small></span>' +
        '</button>' +
        (planKind === 'workout'
          ? '<button class="btn ghost grow-0" data-plan-start="' + esc(p.id) + '">Start</button>'
          : p.id === current ? '<span class="pill ok">Current</span>'
          : '<button class="btn ghost grow-0" data-plan-use="' + esc(p.id) + '">Use</button>') + '</li>';
    }).join('') : '<li><span class="empty" style="flex:1">' +
      (planKind === 'program'
        ? 'No programs yet. A program schedules your workouts across a week.'
        : 'No workouts of your own yet. Build one, or copy a catalog session below.') +
      '</span></li>';

    if (!Gym.ready()) {
      $('sessionList').innerHTML = '<li><span class="empty" style="flex:1">' +
        esc(gymError || 'Loading the catalog\u2026') + '</span></li>';
      $('programList').innerHTML = '';
      renderPlanEditor();
      return;
    }

    if (planKind === 'workout') {
      $('sessionList').hidden = false;
      $('programList').innerHTML = '';
      $('sessionList').innerHTML = Gym.sessions().map(function (se) {
        var mins = se.estimated_minutes || [];
        var sub = [];
        if (mins.length === 2) sub.push(mins[0] + '\u2013' + mins[1] + ' min');
        sub.push(se.items.length + ' exercises');
        return '<li><button class="rowedit" data-start="' + esc(se.id) + '">' +
          '<span class="name"><b>' + esc(se.name) + '</b><small>' + esc(sub.join('  \u00b7  ')) +
          '</small></span><span class="kcal">Start</span></button>' +
          '<button class="btn ghost grow-0" data-copy="' + esc(se.id) + '">Copy</button></li>';
      }).join('');
    } else {
      $('sessionList').innerHTML = '';
      $('programList').innerHTML = Gym.programs().map(function (p) {
        var days = p.schedule.map(function (d) {
          var se = Gym.sessions().filter(function (x) { return x.id === d.session_id; })[0];
          return 'Day ' + d.day + ': ' + (se ? se.name : d.session_id);
        });
        return '<div style="margin-bottom:var(--s-5)">' +
          '<div class="habit" style="border:0;padding:0 0 var(--s-1)">' +
          '<span class="name">' + esc(p.name) + '</span>' +
          '<button class="btn ghost grow-0" data-copy-prog="' + esc(p.id) + '">Copy</button></div>' +
          '<div class="hint" style="margin:0">' + esc(days.join(' \u00b7 ')) + '</div>' +
          '<div class="hint">' + esc(p.notes || '') + '</div></div>';
      }).join('');
    }
    renderPlanEditor();
  }

  function renderPlanEditor() {
    var e = editing_plan;
    $('planEdit').hidden = !e;
    if (!e) return;

    $('peTitle').textContent = e.id ? 'Edit' : (e.kind === 'program' ? 'New program' : 'New workout');
    if (document.activeElement !== $('peName')) $('peName').value = e.name || '';
    $('peItemsWrap').hidden = e.kind !== 'workout';
    $('peDaysWrap').hidden = e.kind !== 'program';
    $('peDelete').hidden = !e.id;

    if (e.kind === 'workout') {
      $('peItems').innerHTML = (e.items || []).map(function (it, i) {
        return '<li><span class="name"><b>' + esc(it.name) + '</b><small>' +
          esc(planItemLine(it)) + '</small></span>' +
          '<button class="btn ghost grow-0" data-item-up="' + i + '" aria-label="Up">\u2191</button>' +
          '<button class="btn ghost grow-0" data-item-edit="' + i + '">Edit</button>' +
          '<button class="btn ghost grow-0" data-item-rm="' + i + '" aria-label="Remove">&times;</button></li>';
      }).join('') || '<li><span class="empty" style="flex:1">No exercises yet. Search below to ' +
        'add one.</span></li>';

      if (peSearch && Gym.ready()) {
        var r = Gym.search(peSearch, { equipmentOnly: true });
        $('peAddResults').innerHTML = r.primary.slice(0, 12).map(function (x) {
          return '<li><button class="rowedit" data-add-ex="' + esc(x.id) + '">' +
            '<span class="name"><b>' + esc(x.name) + '</b><small>' +
            esc(String(x.movement_pattern).replace(/_/g, ' ')) + '</small></span>' +
            '<span class="kcal">Add</span></button></li>';
        }).join('') || '<li><span class="empty" style="flex:1">Nothing matches.</span></li>';
      } else {
        $('peAddResults').innerHTML = '';
      }
      $('peHint').textContent = (e.items || []).length
        ? 'A full-body session wants lower-body work, a push and a pull. Across the week, a ' +
          'squat or lunge and a hinge.'
        : '';
    } else {
      var mineW = Store.plans('workout');
      $('peDayPlan').innerHTML = mineW.map(function (w) {
        return '<option value="' + esc(w.id) + '">' + esc(w.name) + '</option>';
      }).join('') || '<option value="">\u2014 build a workout first \u2014</option>';

      $('peDays').innerHTML = (e.schedule || []).slice().sort(function (a, b) {
        return a.day - b.day;
      }).map(function (d, i) {
        var w = Store.plan(d.planId);
        return '<li><span class="name"><b>Day ' + d.day + '</b><small>' +
          esc(w ? w.name : 'this workout was deleted') + '</small></span>' +
          '<button class="btn ghost grow-0" data-day-rm="' + esc(d.day) + '" aria-label="Remove">&times;</button></li>';
      }).join('') || '<li><span class="empty" style="flex:1">No days yet.</span></li>';

      $('peHint').textContent = mineW.length
        ? 'Unlisted days are rest days.'
        : 'Programs schedule your own workouts, so build at least one first.';
    }
  }

  /* ---------------------------------------------------------------
     EXERCISE INDEX
     --------------------------------------------------------------- */

  var QUICK_PARTS = ['chest', 'back', 'shoulders', 'biceps', 'triceps',
                     'quads', 'hamstrings', 'glutes', 'calves', 'core', 'cardio'];

  function exRow(e) {
    var sub = [];
    sub.push(String(e.movement_pattern || '').replace(/_/g, ' '));
    sub.push((e.equipment && e.equipment.length)
      ? e.equipment.map(function (q) { return q.replace(/_/g, ' '); }).join(', ')
      : 'bodyweight');
    return '<li><button class="rowedit" data-ex="' + esc(e.id) + '">' +
      '<span class="name"><b>' + esc(e.name) + '</b><small>' + esc(sub.join('  \u00b7  ')) +
      '</small></span><span class="kcal">' + esc(e.difficulty.slice(0, 3)) + '</span></button></li>';
  }

  function renderExerciseIndex() {
    if (!Gym.ready()) {
      $('exStatus').textContent = gymError || 'Loading the catalog\u2026';
      $('exResults').innerHTML = '';
      $('exQuick').innerHTML = '';
      return;
    }
    $('exQuick').innerHTML = QUICK_PARTS.map(function (p) {
      return '<button class="chip" data-part="' + esc(p) + '" aria-pressed="' +
        (exQuery === p) + '">' + esc(p) + '</button>';
    }).join('');

    var r = Gym.search(exQuery, { equipmentOnly: true });
    $('exResults').innerHTML = r.primary.map(function (e) { return exRow(e); }).join('') ||
      '<li><span class="empty" style="flex:1">Nothing matches. Try a body part, a movement ' +
      'like \u201chinge\u201d, or a piece of kit like \u201cdumbbell\u201d.</span></li>';

    $('exSecondaryWrap').hidden = !r.secondary.length;
    $('exSecondary').innerHTML = r.secondary.map(function (e) { return exRow(e); }).join('');

    $('exStatus').textContent = !exQuery
      ? Gym.exercises().length + ' exercises, all of them possible with your kit.'
      : r.mode === 'muscle'
        ? r.primary.length + ' train this directly' +
          (r.secondary.length ? ', ' + r.secondary.length + ' involve it' : '')
        : r.primary.length + ' match \u201c' + exQuery + '\u201d';

    renderExerciseDetail();
  }

  function renderExerciseDetail() {
    var e = exOpenId && Gym.ready() ? Gym.byId(exOpenId) : null;
    $('exDetail').hidden = !e;
    if (!e) return;

    $('exdName').textContent = e.name;
    $('exdMeta').textContent = [
      String(e.movement_pattern).replace(/_/g, ' '),
      e.mechanic, e.laterality, e.difficulty,
      (e.equipment && e.equipment.length
        ? e.equipment.map(function (q) { return q.replace(/_/g, ' '); }).join(', ')
        : 'bodyweight')
    ].join('  \u00b7  ');

    function block(title, arr) {
      if (!arr || !arr.length) return '';
      return '<div style="margin-top:var(--s-3)"><div style="font-size:0.6875rem;' +
        'letter-spacing:0.08em;text-transform:uppercase;color:var(--text-muted)">' + esc(title) +
        '</div><ul style="margin:var(--s-1) 0 0;padding-left:1.1em;font-size:0.875rem">' +
        arr.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul></div>';
    }

    var muscles = (e.primary_muscles || []).map(function (m) { return m.replace(/_/g, ' '); });
    var also = (e.secondary_muscles || []).map(function (m) { return m.replace(/_/g, ' '); });

    var subs = Gym.substitutes(e.id);
    var same = subs.filter(function (x) { return x.samePattern; });
    var partial = subs.filter(function (x) { return !x.samePattern; });

    var html = block('Works', muscles) + block('Also', also) +
      block('Setup', e.setup) + block('Cues', e.cues) +
      block('Watch for', e.contraindication_notes);

    if (same.length) {
      html += '<div style="margin-top:var(--s-3)"><div style="font-size:0.6875rem;' +
        'letter-spacing:0.08em;text-transform:uppercase;color:var(--text-muted)">Swap for</div>' +
        same.map(function (x) {
          return '<button class="chip" data-ex="' + esc(x.exercise.id) + '" ' +
            'style="margin:var(--s-2) var(--s-2) 0 0">' + esc(x.exercise.name) + '</button>';
        }).join('') + '</div>';
    }
    if (partial.length) {
      /* Named differently on purpose. A bridge does not replace the
         hamstring work in an RDL, and offering it as an equal swap is
         how a program quietly loses a movement. */
      html += '<div class="note" style="margin-top:var(--s-3)">Partial alternatives \u2014 these ' +
        'overlap but do not cover the same work, so check what the session loses: ' +
        partial.map(function (x) { return esc(x.exercise.name); }).join(', ') + '.</div>';
    }

    var loads = Gym.selectableLoads(e);
    if (loads.length) {
      html += '<div class="hint">Loads you can actually select: ' +
        esc(loads.slice(0, 12).join(', ')) + (loads.length > 12 ? '\u2026' : '') + ' lb.</div>';
    }
    var note = Gym.loadNote(e);
    if (note) html += '<div class="hint">' + esc(note) + '</div>';

    var hist = Store.exerciseHistory(e.id, 3);
    if (hist.length) {
      html += '<div class="hint">Last: ' + hist.map(function (h) {
        return (h.load ? fmt(h.load) + '\u00d7' : '') + fmt(h.reps) +
          (h.rir !== null && h.rir !== undefined ? ' @' + fmt(h.rir) : '');
      }).join(', ') + '</div>';
    }

    var full = Store.exerciseHistory(e.id);
    var est = Progress.currentStrength(full);
    if (est) {
      var n = Progress.countSessions(full);
      html += '<div class="hint">Estimated one-rep max: ' + fmt(est) + ' lb, smoothed across ' +
        n + ' session' + (n === 1 ? '' : 's') +
        '. One set is mostly noise, so this is a trend rather than a reading.</div>';
    }
    var advice = adviceFor(e.id, { min: 8, max: 12, rir: 3 });
    if (advice && advice.action !== 'establish') {
      html += '<div class="note plain">Next time, at 8-12 reps and 3 RIR: ' +
        esc(advice.why) + ' (' + esc(advice.confidence) + ' confidence)</div>';
    }

    $('exdBody').innerHTML = html;
  }

  /* ---------------------------------------------------------------
     FOOD LOOKUP

     Results are held in module state rather than read back out of the
     DOM, so logging one does not depend on the markup surviving a
     re-render. Each row carries its index and nothing else.
     --------------------------------------------------------------- */

  function renderLookup() {
    var panel = $('lookupPanel');
    panel.hidden = !lookup.open;
    if (!lookup.open) return;

    $('lookupStatus').textContent = lookup.status || '';
    $('lookupNext').hidden = !lookup.exhausted;
    $('lookupResults').innerHTML = lookup.results.map(function (r, i) {
      var sub = [];
      if (r.serving) sub.push(r.serving);
      sub.push(fmt(r.protein) + 'p ' + fmt(r.carbs) + 'c ' + fmt(r.fat) + 'f');
      sub.push(r.source === 'library'
        ? (r.kind === 'recipe' ? 'Your recipe' : 'Your food')
        : (r.source === 'usda' ? 'USDA' : 'Open Food Facts'));
      /* USDA lab foods publish macros and no calorie figure. Saying so
         is the difference between a number you trust and one you don't. */
      if (r.kcalDerived) sub.push('cal from macros');
      return '<li style="padding:0"><button class="result" data-pick="' + i + '">' +
        '<span class="name"><b>' + esc(r.name) + '</b><small>' + esc(sub.join('  ·  ')) +
        '</small></span><span class="kcal">' + fmt(r.kcal) + '</span></button></li>';
    }).join('');
  }

  function setLookup(status, results, exhausted) {
    lookup.open = true;
    lookup.status = status || '';
    lookup.results = results || [];
    /* Set when the search has finished and come back thin. Not while
       it is still running: offering a barcode scan under the word
       "Searching..." reads as a failure that has not happened yet. */
    lookup.exhausted = !!exhausted;
    renderLookup();
  }

  function closeLookup() {
    lookup.open = false; lookup.results = []; lookup.status = '';
    lookup.exhausted = false;
    renderLookup();
  }

  /* ---------------------------------------------------------------
     THE AMOUNT EDITOR

     One panel doing two jobs, because they are the same job: deciding
     what numbers a line in the log should carry.

       'new'    a lookup result on its way in. USDA lab foods are
                stated per 100g, which is a laboratory convention and
                not a portion anybody eats, so the grams have to be
                settable before it lands.
       'entry'  a line already logged. Previously the only way to fix
                one was delete and re-add, which loses the food and
                retypes everything.

     Every number stays editable by hand in both modes. The databases
     are good, not right, and the person who ate the thing is a better
     authority than a national average.
     --------------------------------------------------------------- */

  var editing = null;   /* {mode:'new', rec} | {mode:'entry', id} */

  function feSet(id, v) { $(id).value = (v === null || v === undefined) ? '' : v; }

  /* ---------------------------------------------------------------
     THE AMOUNT EDITOR

     One control, the same one as the main food row: a number and a
     unit.

     It used to be a grams box with no unit beside it, which meant
     anything looked up from USDA — and USDA states everything per
     100 g — opened at 100 g and could not be moved off grams at all.
     Eat four ounces of chicken and you had to do the conversion in
     your head, which is the arithmetic this app exists to do.
     --------------------------------------------------------------- */

  var feUnitChoice = 'serving';

  /* How much food the editor is currently describing, in servings.

     The box on screen holds that same amount expressed in whatever
     unit is selected, so changing the unit re-expresses it rather than
     reinterpreting the digits. Without this, opening at "1 serving"
     and switching to grams left the box reading 1 — one gram of
     cottage cheese, four fifths of a calorie — and the number
     underneath duly said so. Answering the serving-weight question and
     watching 180 calories become 1 is not a rounding surprise; it
     reads as the app having lost the plot. */
  var feServings = 1;

  function feBase() { return editing ? editing.base : null; }

  function round0(v) { return (v === null || v === undefined) ? null : Math.round(v); }
  function round1(v) { return (v === null || v === undefined) ? null : Math.round(v * 10) / 10; }

  function feRenderUnits() {
    var b = feBase();
    if (ALL_UNITS.indexOf(feUnitChoice) < 0) feUnitChoice = 'serving';
    $('feUnit').innerHTML = ALL_UNITS.map(function (u) {
      var known = !b || Units.servingsPerUnit(b, u) !== null;
      return '<option value="' + u + '"' + (u === feUnitChoice ? ' selected' : '') + '>' +
        esc(Units.label(u)) + (known ? '' : ' \u2026') + '</option>';
    }).join('');

    var needs = (b && Units.servingsPerUnit(b, feUnitChoice) === null) ? feUnitChoice : null;
    $('feLearn').hidden = !needs;
    if (needs) {
      var asMass = (needs === 'g' || needs === 'oz');
      /* The question names the macros it applies to, because on its
         own it is ambiguous in a way that goes wrong quietly. "One
         serving weighs how much" invites the weight of the tub, or of
         the portion on the label, or of what was just eaten — and
         whichever you answer, the app silently declares the stored
         calories to be for THAT weight. Showing the numbers makes it
         answerable: this many calories, for how many grams? */
      var macro = (b.kcal === null || b.kcal === undefined) ? ''
        : (fmt(b.kcal) + ' cal' +
          (b.protein !== null && b.protein !== undefined
            ? ', ' + fmt(b.protein) + 'p ' + fmt(b.carbs) + 'c ' + fmt(b.fat) + 'f' : ''));
      $('feLearnLabel').textContent = asMass
        ? (macro ? macro + ' — how many grams is that?' : 'One serving weighs, in grams')
        : (macro ? macro + ' — how many cups is that?' : 'One serving is, in cups');
      $('feLearnValue').value = '';
      $('feLearnValue').placeholder = asMass ? '226' : '0.5';
    }
  }

  /* Scale the source figures to the amount showing. They stay editable
     afterwards: the numbers are a starting point, and a label that
     disagrees with a database is the label's problem, not yours. */
  /* Two decimals for anything measured, none for grams: nobody weighs
     to a hundredth of a gram, and "226.00" reads like false precision
     the scale did not offer. */
  function feRound(v, unit) {
    return unit === 'g' ? Math.round(v) : Math.round(v * 100) / 100;
  }

  /* Show feServings in the unit now selected. Silently does nothing
     when the food cannot yet answer for that unit — the learn row is
     on screen at that moment asking the question that would let it. */
  function feShowAmount() {
    var b = feBase();
    if (!b) return;
    var v = Units.fromServings(feServings, feUnitChoice, b);
    if (v === null || !(v > 0)) return;
    $('feAmount').value = String(feRound(v, feUnitChoice));
  }

  function feRecompute() {
    var b = feBase();
    if (!b) return;
    var servings = Units.toServings($('feAmount').value, feUnitChoice, b);
    if (servings === null) return;
    feServings = servings;
    function s(v) { return (v === null || v === undefined) ? null : v * servings; }
    feSet('feKcal', round0(s(b.kcal)));
    feSet('feP', round1(s(b.protein)));
    feSet('feC', round1(s(b.carbs)));
    feSet('feF', round1(s(b.fat)));
  }

  function feLearnBasis() {
    var b = feBase();
    if (!b) return;
    var v = Units.parseAmount($('feLearnValue').value);
    if (v === null || v <= 0) { $('feLearnValue').focus(); return; }
    var asMass = (feUnitChoice === 'g' || feUnitChoice === 'oz');
    var label = String(b.serving || '').trim();
    var addition = asMass ? v + ' g' : v + ' cup';
    /* The working copy only. Nothing is saved until Log it, and a
       serving weight learned for a food that is then cancelled should
       not outlive the cancel. */
    b.serving = label ? label + ' (' + addition + ')' : addition;
    if (asMass) b.servingGrams = v;
    feRenderUnits();
    /* The question has been answered, so the amount can finally be
       written in the unit that prompted it. */
    feShowAmount();
    feRecompute();
    $('feAmount').focus();
    $('feAmount').select();
  }

  function openFoodEditForResult(rec) {
    var b = {
      name: rec.name, serving: rec.serving, servingGrams: rec.servingGrams || null,
      kcal: rec.kcal, protein: rec.protein, carbs: rec.carbs, fat: rec.fat,
      micros: rec.micros || null
    };
    editing = { mode: 'new', rec: rec, base: b };
    feUnitChoice = Units.basisFor(b).mass ? 'g' : 'serving';

    $('feTitle').textContent = rec.name;
    $('feAmount').value = feUnitChoice === 'g'
      ? String(Math.round(Units.basisFor(b).mass)) : '1';
    feServings = 1;

    feRenderUnits();
    feRecompute();

    $('feSave').textContent = 'Log it';
    openAmountSheet();
  }

  /* A food already in the library, at an amount other than the usual
     one. Nothing about the food itself is rewritten: the numbers on
     screen scale the record, and what gets stored is the line. */
  function openAmountForFood(f, amount, unit) {
    editing = {
      mode: 'food', food: f,
      base: {
        name: f.name, serving: f.serving, servingGrams: null,
        kcal: f.kcal, protein: f.protein, carbs: f.carbs, fat: f.fat,
        micros: f.micros || null
      }
    };
    feUnitChoice = unit || 'serving';
    $('feTitle').textContent = f.name;
    $('feAmount').value = String((typeof amount === 'number' && amount > 0) ? amount : 1);
    feServings = Units.toServings($('feAmount').value, feUnitChoice, editing.base) || 1;
    feRenderUnits();
    feRecompute();
    $('feSave').textContent = 'Log it';
    openAmountSheet();
  }

  function openFoodEditForEntry(id) {
    var e = Store.entry(id);
    if (!e) return;
    /* The food behind the line is what knows how to convert units. A
       quick add has none, so it stays in servings — which is honest:
       nobody weighed it. */
    var f = e.foodId ? Store.food(e.foodId) : null;
    editing = {
      mode: 'entry', id: id,
      base: {
        name: e.name, serving: f ? f.serving : '', servingGrams: null,
        kcal: e.kcal, protein: e.protein, carbs: e.carbs, fat: e.fat,
        micros: f ? f.micros : null
      }
    };
    feUnitChoice = e.unit || 'serving';
    $('feTitle').textContent = e.name || 'Logged food';
    $('feAmount').value = String(
      (typeof e.amount === 'number' && e.amount > 0) ? e.amount
        : (typeof e.qty === 'number' ? e.qty : 1));
    feServings = (typeof e.qty === 'number' && e.qty > 0) ? e.qty : 1;

    feRenderUnits();
    feRecompute();

    $('feSave').textContent = 'Save';
    lookup.open = false; renderLookup();
    openAmountSheet();
  }

  /* A sheet rather than a panel in the page.

     It used to sit inside the add sheet, which meant correcting a line
     in today's log went through a sheet about adding new food — and
     landed off-screen behind the keyboard often enough to need a
     scroll-into-view to paper over it. A sheet opens over whatever
     asked for it, in the same place every time, and closes back to
     it. */
  function openAmountSheet() {
    $('amountSheet').hidden = false;
    $('feAmount').focus();
    $('feAmount').select();
  }

  function closeFoodEdit() {
    editing = null;
    $('amountSheet').hidden = true;
  }

  function saveFoodEdit() {
    if (!editing) return;
    var b = editing.base;

    /* The macro boxes show the numbers for the amount on screen, not
       for one serving. So whatever is in them — computed or typed over
       — divides back down before anything is stored, and the library
       keeps one canonical per-serving record however much was eaten.

       That is what retires the old duplicate-food problem: eating 150 g
       of chicken used to create a SECOND library entry called "Chicken
       breast (150 g)" beside the first, because the food record was the
       only place an amount could live. The entry carries the amount
       now, so the library holds foods and the log holds meals. */
    var amount = Units.parseAmount($('feAmount').value);
    if (amount === null || amount <= 0) amount = 1;
    var servings = Units.toServings(amount, feUnitChoice, b);
    if (servings === null || servings <= 0) servings = amount;

    var shown = {
      kcal: num($('feKcal')), protein: num($('feP')),
      carbs: num($('feC')), fat: num($('feF'))
    };
    function per(v) { return (v === null || v === undefined) ? null : v / servings; }
    var vals = {
      kcal: per(shown.kcal), protein: per(shown.protein),
      carbs: per(shown.carbs), fat: per(shown.fat)
    };

    /* A serving weight answered in here belongs to the food, not to
       this one line. Being asked "how many grams is that?" twice for
       the same tub of cottage cheese is how people stop answering. */
    var learnOn = editing.mode === 'food' ? editing.food
      : (editing.mode === 'entry' ? entryFood(editing.id) : null);
    if (learnOn && b.serving && b.serving !== learnOn.serving) {
      Store.addFood({
        id: learnOn.id, name: learnOn.name, serving: b.serving,
        kcal: learnOn.kcal, protein: learnOn.protein,
        carbs: learnOn.carbs, fat: learnOn.fat
      });
    }

    if (editing.mode === 'food') {
      var lf = editing.food;
      Store.addEntry(day, {
        foodId: lf.id, name: lf.name, qty: servings,
        amount: amount, unit: feUnitChoice,
        kcal: vals.kcal, protein: vals.protein, carbs: vals.carbs, fat: vals.fat
      });
      closeFoodEdit();
      closeLookup();
      closeAddSheet();
      $('foodPick').value = '';
      render();
      showToast('Added ' + lf.name + '  ·  ' + amountLabel(amount, feUnitChoice, servings));
      return;
    }

    if (editing.mode === 'entry') {
      Store.updateEntry(editing.id, {
        qty: servings, amount: amount, unit: feUnitChoice,
        kcal: vals.kcal, protein: vals.protein, carbs: vals.carbs, fat: vals.fat
      });
      closeFoodEdit();
      render();
      /* The day total has already moved by the time this is read.
         Saying so is what makes a correction feel as cheap as an
         entry, which is the point: corrections are normal. */
      showToast('Updated · ' +
        fmt(WL.entryTotals({ food: Store.entriesFor(day) }).kcal) + ' cal logged today');
      return;
    }

    var rec = editing.rec;
    /* Keep the gram weight the source stated even when the amount was
       not touched, so the food can be logged in ounces tomorrow. */
    var serving = b.serving;
    if (rec.servingGrams && serving && !Units.basisFor(b).mass) {
      serving = serving + ' (' + Math.round(rec.servingGrams) + ' g)';
    }

    var existing = Store.findFoodByName(b.name);
    var f = Store.addFood({
      id: existing ? existing.id : undefined,
      /* undefined, not null: addFood keeps what it already had when a
         field is absent, and only a real panel should replace one. */
      name: b.name, serving: serving, micros: b.micros || undefined,
      kcal: vals.kcal, protein: vals.protein, carbs: vals.carbs, fat: vals.fat
    });

    Store.addEntry(day, {
      foodId: f.id, name: f.name, qty: servings,
      amount: amount, unit: feUnitChoice,
      kcal: f.kcal, protein: f.protein, carbs: f.carbs, fat: f.fat
    });

    $('foodPick').value = '';
    closeFoodEdit();
    closeLookup();
    closeAddSheet();
    render();
    showToast('Added ' + f.name + '  ·  ' + amountLabel(amount, feUnitChoice, servings));
  }

  /* The library record behind a logged line, when there is one. */
  function entryFood(id) {
    var e = Store.entry(id);
    return (e && e.foodId) ? Store.food(e.foodId) : null;
  }
  /* ---------------------------------------------------------------
     ACCOUNT / SYNC
     --------------------------------------------------------------- */

  function renderAccount() {
    var body = $('accountBody');

    if (!Sync.configured()) {
      body.innerHTML =
        '<p class="hint" style="margin:0 0 var(--s-3)">Sync is off. Everything works and stays on this device.</p>' +
        '<div class="note plain">Create a free Supabase project, run <code>supabase/schema.sql</code> ' +
        'in its SQL editor, then paste the two values from <b>Project Settings &rarr; API</b> below. ' +
        'No credit card. Full steps are in the README.</div>' +
        '<label class="field" style="margin-top:var(--s-4)"><span>Project URL</span>' +
        '<input type="text" id="cfgUrl" inputmode="url" autocapitalize="off" autocorrect="off" ' +
        'spellcheck="false" placeholder="https://abcdefgh.supabase.co"></label>' +
        '<label class="field"><span>Anon / public key</span>' +
        '<textarea id="cfgKey" rows="3" autocapitalize="off" autocorrect="off" spellcheck="false" ' +
        'placeholder="eyJhbGciOi…"></textarea></label>' +
        '<button class="btn primary" id="cfgSave">Turn on sync</button>' +
        '<div class="note" id="authMsg"' + (authMessage ? '' : ' hidden') + '>' + esc(authMessage) + '</div>';
      return;
    }

    if (!Sync.signedIn()) {
      if (authStage === 'password' || authStage === 'idle' || authStage === 'busy') {
        return renderPasswordForm(body);
      }
      if (authStage === 'code') {
        body.innerHTML =
          '<p class="hint" style="margin:0 0 var(--s-3)">Six-digit code sent to <b>' + esc(authEmail) + '</b>.</p>' +
          '<div class="row">' +
          '<label class="field" style="margin:0"><span class="sr">Code</span>' +
          '<input type="text" id="authCode" inputmode="numeric" autocomplete="one-time-code" ' +
          'maxlength="6" placeholder="123456"></label>' +
          '<button class="btn primary grow-0" id="authVerify">Verify</button></div>' +
          '<button class="btn ghost" id="authBack" style="margin-top:var(--s-2)">Use a different email</button>' +
          '<div class="note" id="authMsg"' + (authMessage ? '' : ' hidden') + '>' + esc(authMessage) + '</div>' +
          /* Supabase ships a Magic Link template by default, which sends a
             link rather than a code. Without this hint the first sign-in
             looks like a broken app instead of a one-line settings change. */
          '<p class="hint">Got a <b>link</b> in the email instead of a code? In Supabase go to ' +
          '<b>Authentication &rarr; Emails &rarr; Magic Link</b> and put <code>{{ .Token }}</code> ' +
          'in the template. See SETUP.md.</p>';
      } else {
        body.innerHTML =
          '<p class="hint" style="margin:0 0 var(--s-3)">A one-time code by email. This needs the ' +
          'Supabase <b>Magic Link</b> template to contain <code>{{ .Token }}</code>; the stock ' +
          'template sends a link instead.</p>' +
          '<div class="row">' +
          '<label class="field" style="margin:0"><span class="sr">Email</span>' +
          '<input type="email" id="authEmail" inputmode="email" autocomplete="email" ' +
          'placeholder="you@example.com" value="' + esc(authEmail) + '"></label>' +
          '<button class="btn primary grow-0" id="authSend">Send code</button></div>' +
          '<button class="btn ghost" id="usePassword">Use a password instead</button>' +
          '<div class="note" id="authMsg"' + (authMessage ? '' : ' hidden') + '>' + esc(authMessage) + '</div>';
      }
      return;
    }

    var s = Store.sync();
    var pending = Sync.pendingCount();
    body.innerHTML =
      '<div class="stats" style="grid-template-columns:repeat(2,1fr)">' +
      '<div class="stat"><div class="k">Account</div><div class="v" style="font-size:0.9375rem">' +
      esc((Sync.account() || {}).email || '') + '</div></div>' +
      '<div class="stat"><div class="k">Last sync</div><div class="v" style="font-size:0.9375rem">' +
      esc(ago(s.lastSyncAt)) + '</div><div class="n">' +
      (pending ? pending + ' waiting to upload' : 'everything uploaded') + '</div></div>' +
      '</div>' +
      (s.lastError ? '<div class="note">Last sync failed: ' + esc(s.lastError) + '</div>' : '') +
      '<div class="row" style="margin-top:var(--s-4);flex-wrap:wrap">' +
      '<button class="btn primary" id="syncNow"' + (syncing ? ' disabled' : '') + '>' +
      (syncing ? 'Syncing…' : 'Sync now') + '</button>' +
      '<button class="btn grow-0" id="signOut">Sign out</button></div>' +
      (Sync.configSource() === 'device'
        ? '<p class="hint">Project details were entered on this device. Put them in ' +
          '<code>config.js</code> and they apply everywhere automatically. ' +
          '<button class="btn ghost" id="cfgClear" style="padding:0 4px">Forget them</button></p>'
        : '');
  }

  /* Show an error without re-rendering.

     Re-rendering a form to show a message wipes everything already typed
     in it — mistype a password and the email goes too, and in the setup
     form a bad paste takes the long anon key with it. So the message gets
     its own slot and only that slot changes. */
  function setAuthMessage(text) {
    authMessage = text || '';
    var slot = $('authMsg');
    if (!slot) { renderAccount(); return; }
    slot.textContent = authMessage;
    slot.hidden = !authMessage;
  }

  function setAuthBusy(busy) {
    ['pwSignIn', 'pwSignUp', 'authSend', 'authVerify', 'cfgSave'].forEach(function (id) {
      var b = $(id);
      if (b) b.disabled = busy;
    });
  }

  /* Password first. It works with no email configuration at all, which is
     the difference between sync working tonight and sync waiting on a
     dashboard setting. */
  function renderPasswordForm(body) {
    /* An empty form is the same shape whether you have never signed in
       or were signed in five minutes ago, and those need different
       words. On iOS the second case is common and looks like a bug:
       the installed app has its own storage, separate from Safari, so
       signing in on the website leaves the app asking again. Naming
       the account it remembers turns "why is this broken" into "oh,
       right". */
    var known = Sync.lastAccount();
    if (authEmail === '' && known) authEmail = known;

    var intro = known
      ? 'This device is signed out of <b>' + esc(known) + '</b>. Sign in again and your log comes back — ' +
        'nothing was lost, it is all still in the cloud and on any device you are signed in on. ' +
        'On iPhone the app you installed to the home screen keeps its own separate login from Safari, ' +
        'so signing in here is a separate step from signing in on the website.'
      : 'Sign in to sync across your devices. Use the same account on each one.';

    body.innerHTML =
      '<p class="hint" style="margin:0 0 var(--s-3)">' + intro + '</p>' +
      '<label class="field"><span>Email</span>' +
      '<input type="email" id="pwEmail" inputmode="email" autocomplete="username" ' +
      'autocapitalize="off" spellcheck="false" placeholder="you@example.com" value="' + esc(authEmail) + '"></label>' +
      '<label class="field"><span>Password</span>' +
      '<input type="password" id="pwPass" autocomplete="current-password" ' +
      'placeholder="at least 6 characters"></label>' +
      '<div class="row">' +
      '<button class="btn primary" id="pwSignIn">Sign in</button>' +
      '<button class="btn" id="pwSignUp">Create account</button>' +
      '</div>' +
      '<button class="btn ghost" id="useCode" style="margin-top:var(--s-2)">Email me a code instead</button>' +
      '<div class="note" id="authMsg"' + (authMessage ? '' : ' hidden') + '>' + esc(authMessage) + '</div>';
  }

  function renderSyncPill() {
    var pill = $('syncPill');
    var cls = 'pill', text = '';
    if (!Sync.configured()) { cls += ' muted'; text = 'local'; }
    else if (!Sync.signedIn()) { cls += ' warn'; text = 'sign in'; }
    else if (syncing) { text = 'syncing'; }
    else if (typeof navigator !== 'undefined' && navigator.onLine === false) { cls += ' muted'; text = 'offline'; }
    else if (Store.sync().lastError) { cls += ' warn'; text = 'retry'; }
    else {
      var pending = Sync.pendingCount();
      if (pending) { cls += ' muted'; text = pending + ' ↑'; }
      else { cls += ' ok'; text = 'synced'; }
    }
    pill.className = cls;
    pill.textContent = text;
  }

  /* ---------------------------------------------------------------
     SETTINGS
     --------------------------------------------------------------- */

  function renderSettings() {
    var st0 = Store.settings();
    if (document.activeElement !== $('stWaterGoal')) {
      $('stWaterGoal').value = String(num0(st0.waterGoalOz, 64));
    }
    if (document.activeElement !== $('stStepsShortcut')) {
      $('stStepsShortcut').value = st0.stepsShortcut || '';
    }
    var s = Store.settings();
    function setIf(id, v) { if (document.activeElement !== $(id)) $(id).value = v; }
    setIf('stAge', s.age);
    setIf('stHeight', s.heightIn);
    $('stSex').value = s.sex;
    $('stActivity').value = s.activity;
    setIf('stGoalWeight', (typeof s.goalWeight === 'number') ? s.goalWeight : '');
    setIf('stRate', s.goalRateLbPerWk);
    setIf('stProtein', s.proteinPerLb);
    setIf('stFat', s.fatPerLb);
    setIf('stTargetOverride', (typeof s.targetOverride === 'number') ? s.targetOverride : '');
    $('stAlpha').value = s.alpha;
    $('alphaVal').textContent = Number(s.alpha).toFixed(2);

    /* The USDA key lives in config.js and applies to every device, so
       there is nothing here to configure. The card that used to sit in
       Setup was a control for a decision already made — clutter on the
       one screen that should stay legible. Set FoodAPI.setUsdaKey() from
       the console if a device ever needs its own.

     */
    $('buildHint').textContent = 'Build ' + BUILD +
      (('serviceWorker' in navigator)
        ? '. Updates are fetched on every launch and applied straight away.'
        : '. This browser has no offline support, so you are always on the latest.');

    $('storageNote').textContent = (Sync.configured() && Sync.signedIn())
      ? 'This device keeps a full local copy and works offline; the cloud copy is the backup. ' +
        'Clearing site data here is recoverable — sign in again and it comes back.'
      : 'Everything lives in this browser only. Nothing is uploaded and no one else can see it — ' +
        'which also means clearing site data erases it. Export occasionally, or turn on sync.';
  }

  /* ---------------------------------------------------------------
     RENDER
     --------------------------------------------------------------- */

  function render() {
    var D = derive();
    renderToday(D);
    renderPick();
    renderDateStrip();
    renderWater();
    renderMicros();
    renderTrend(D);
    renderInsights(D);
    renderTrain(D);
    renderFoods();
    renderHabits(D);
    renderLookup();
    renderAccount();
    renderSettings();
    renderSyncPill();
  }

  /* ---------------------------------------------------------------
     SYNC SCHEDULING
     --------------------------------------------------------------- */

  var syncTimer = null;

  function doSync(reason) {
    if (!Sync.configured() || !Sync.signedIn() || syncing) return Promise.resolve();
    syncing = true;
    renderSyncPill();
    return Sync.run().then(function (r) {
      syncing = false;
      /* Only a full re-render when something actually arrived. */
      if (r && (r.pulled || r.pushed)) render();
      else { renderSyncPill(); renderAccount(); }
    }).catch(function () {
      syncing = false;
      renderSyncPill();
      renderAccount();
    });
  }

  /* Debounced: a burst of edits while logging a meal is one upload. */
  function scheduleSync() {
    renderSyncPill();
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(function () { doSync('edit'); }, 2500);
  }
  window.__tlChanged = scheduleSync;

  /* A heartbeat, for the app left open rather than opened.

     Everything else that triggers a sync is an event: an edit, coming
     back to the foreground, the network returning. None of those fire
     for a phone sitting on the counter with the app up, or a laptop
     tab open all afternoon — so a weigh-in logged on one device could
     sit unseen on the other for hours despite both being online.

     Only when visible. A background tab syncing achieves nothing and
     spends battery, and on iOS a suspended app does not run timers at
     all — which is fine, because the foreground handler covers exactly
     that case the moment it wakes. The two together mean the data is
     never more than ten minutes stale on any device that is awake. */
  var SYNC_EVERY_MS = 10 * 60 * 1000;

  setInterval(function () {
    if (document.visibilityState !== 'visible') return;
    doSync('periodic');
  }, SYNC_EVERY_MS);

  /* ---------------------------------------------------------------
     EVENTS
     --------------------------------------------------------------- */

  function num(el) {
    var v = parseFloat(el.value);
    return isFinite(v) ? v : null;
  }

  /* Navigation.

     The bottom bar holds the three things done daily; Foods, Habits and
     Setup moved behind the header menu. Six tabs across a phone gave
     each one about sixty pixels, and the two that were hardest to hit
     were the ones opened least — a bad trade in both directions.

     One function drives everything, because the same destination is now
     reachable from two places and having each set its own highlighting
     is how they drift apart. */
  function goTab(name) {
    Array.prototype.forEach.call(document.querySelectorAll('.tabs button'), function (x) {
      x.setAttribute('aria-selected', String(x.dataset.tab === name));
    });
    Array.prototype.forEach.call(document.querySelectorAll('#menu button'), function (x) {
      x.setAttribute('aria-current', x.dataset.tab === name ? 'page' : 'false');
    });
    Array.prototype.forEach.call(document.querySelectorAll('.panel'), function (p) {
      p.classList.toggle('active', p.id === 'panel-' + name);
    });
    closeMenu();
    if (name === 'train') ensureGym();
    window.scrollTo(0, 0);
  }

  function openMenu() {
    $('menu').hidden = false;
    $('menuBtn').setAttribute('aria-expanded', 'true');
  }
  function closeMenu() {
    $('menu').hidden = true;
    $('menuBtn').setAttribute('aria-expanded', 'false');
  }

  $('menuBtn').addEventListener('click', function (ev) {
    ev.stopPropagation();
    if ($('menu').hidden) openMenu(); else closeMenu();
  });

  $('menu').addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-tab]');
    if (b) goTab(b.dataset.tab);
  });

  /* Tapping anywhere else closes it. An open menu covering the screen
     with no obvious way out is the thing people complain about. */
  document.addEventListener('click', function (ev) {
    if ($('menu').hidden) return;
    if (ev.target.closest('#menu') || ev.target.closest('#menuBtn')) return;
    closeMenu();
  });
  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape' && !$('menu').hidden) closeMenu();
  });

  Array.prototype.forEach.call(document.querySelectorAll('.tabs button'), function (b) {
    b.addEventListener('click', function () { goTab(b.dataset.tab); });
  });

  $('prevDay').addEventListener('click', function () { goToDay(WL.addDays(day, -1)); });
  $('nextDay').addEventListener('click', function () {
    if (day < WL.todayKey()) goToDay(WL.addDays(day, 1));
  });

  $('targetToggle').addEventListener('click', function () {
    var opening = $('targetBasis').hidden;
    $('targetBasis').hidden = !opening;
    $('targetToggle').setAttribute('aria-expanded', String(opening));
  });

  $('syncPill').addEventListener('click', function () {
    if (!Sync.configured() || !Sync.signedIn()) { goTab('settings'); return; }
    doSync('manual');
  });

  /* weight */
  function saveWeight() {
    var v = num($('weightInput'));
    Store.setWeight(day, v);
    weightOpen = false;
    render();
  }

  $('weightChange').addEventListener('click', function () {
    weightOpen = true;
    render();
    $('weightInput').focus();
    $('weightInput').select();
  });
  $('saveWeight').addEventListener('click', saveWeight);
  $('weightInput').addEventListener('change', saveWeight);
  $('weightInput').addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter') { ev.preventDefault(); $('weightInput').blur(); saveWeight(); }
  });

  /* ---------------------------------------------------------------
     FOOD ENTRY

     One place to type, not two. The name box, an amount, and a unit
     drawn from what the food actually states about itself.

     The unit list is rebuilt whenever the name changes, because it is
     a property of the food and not of the app: a yoghurt sold by the
     cup can be logged in tablespoons, a chicken breast sold by weight
     cannot, and nothing in the world converts between them without a
     density this app was never told. See js/units.js.
     --------------------------------------------------------------- */

  var pendingMicros = null;    /* a panel read from a recipe page, awaiting Save */

  /* Every unit is offered in the amount editor, always. An earlier
     version listed only the ones a food could already justify, which
     was honest and useless: most foods are typed in by hand with no
     serving description at all, so the list collapsed to "servings"
     and stayed there, with nothing on screen suggesting a way out.

     Refusing to guess is still the rule. But there is a third option
     between guessing and refusing, and it is the obvious one: ask.
     Choose grams for a food that has never been weighed and it asks
     what one serving weighs, once, and knows from then on — and it
     asks in the editor, where grams were deliberately chosen, rather
     than halfway through logging a breakfast. */
  var ALL_UNITS = ['serving', 'g', 'oz', 'cup', 'tbsp', 'tsp'];

  /* Add is for a name typed out in full. Anything already in the
     library logs at the amount it is usually logged at; anything else
     is not a logging problem but a new-food problem, and those live in
     the sheet. */
  function addFoodLine() {
    var name = $('foodPick').value.trim();
    if (!name) { $('foodPick').focus(); return; }

    var f = Store.findFoodByName(name);
    if (!f) { routeTo('manual', name); return; }

    var u = usualFor(f.id);
    logFood(f, u.amount, u.unit, u.qty);
    clearComposer();
  }
  $('addFoodLine').addEventListener('click', addFoodLine);
  $('foodPick').addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter') { ev.preventDefault(); addFoodLine(); }
  });
  $('foodPick').addEventListener('input', renderPick);

  /* Two ways out of the new-food panel, because there are two things
     people mean by "I ate this".

       Save & log it   it joins the library and autocompletes forever
       Log once        a restaurant plate, someone's birthday cake:
                       the calories count today and nothing is kept

     The second is what the old quick-add box did, in the one place
     where the question is already being asked. */
  function finishNew(save) {
    var name = $('inlineName').textContent;
    var vals = {
      kcal: num($('inKcal')), protein: num($('inP')),
      carbs: num($('inC')), fat: num($('inF'))
    };
    if (vals.kcal === null && vals.protein === null && vals.carbs === null && vals.fat === null) {
      $('inKcal').focus();
      return;
    }
    /* One serving, because that is what the numbers just typed in
       describe. Any other amount is a job for the editor. */
    var amount = 1;

    if (save) {
      var f = Store.addFood({
        /* Whatever they said a serving is. Blank is fine and costs
           nothing now, because the unit picker asks when it needs to —
           but every food saved with a blank serving used to be stuck on
           servings forever, which is how cottage cheese ended up
           impossible to log in ounces. */
        name: name, serving: $('inServing').value.trim(),
        kcal: vals.kcal, protein: vals.protein, carbs: vals.carbs, fat: vals.fat,
        /* A food typed in by hand has no micronutrients and should not
           pretend to. One read off a label has eleven of them, and
           dropping them here would throw away the entire reason for
           photographing the panel instead of typing four numbers.
           undefined rather than null, because addFood keeps what it
           already had when a field is absent. */
        micros: pendingMicros || undefined
      });
      Store.addEntry(day, {
        foodId: f.id, name: f.name, qty: amount, amount: amount, unit: 'serving',
        kcal: f.kcal, protein: f.protein, carbs: f.carbs, fat: f.fat
      });
    } else {
      /* No foodId: nothing to point at, because nothing was kept. */
      Store.addEntry(day, {
        name: name, qty: amount, amount: amount, unit: 'serving',
        kcal: vals.kcal, protein: vals.protein, carbs: vals.carbs, fat: vals.fat
      });
    }

    ['inServing', 'inKcal', 'inP', 'inC', 'inF'].forEach(function (id) { $(id).value = ''; });
    $('inlineNew').hidden = true;
    $('foodPick').value = '';
    pendingMicros = null;
    closeLookup();
    closeAddSheet();
    render();
    showToast('Added ' + name);
  }

  $('inSave').addEventListener('click', function () { finishNew(true); });
  $('inOnce').addEventListener('click', function () { finishNew(false); });
  $('inCancel').addEventListener('click', function () { $('inlineNew').hidden = true; });

  /* Typing macros by hand gets calories and nothing else: no vitamins,
     no minerals, and a food that drags the micronutrient coverage down
     every time it is eaten. Both routes that bring a full panel with
     them belong right here, where the choice is actually made. */
  $('inLookup').addEventListener('click', function () {
    var name = $('inlineName').textContent;
    showAddPane('search');
    $('addSearchText').value = name;
    $('searchOnline').click();
  });
  $('inScan').addEventListener('click', function () {
    showAddPane('scan');
    openScanner();
  });
  $('inlineNew').addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter') { ev.preventDefault(); finishNew(true); }
  });


  $('foodLog').addEventListener('click', function (ev) {
    var rm = ev.target.closest('[data-rm]');
    if (rm) {
      var gone = Store.entry(rm.dataset.rm);
      Store.removeEntry(rm.dataset.rm);
      render();
      /* Put back as a new line rather than resurrected in place: the
         soft delete has already gone to the sync queue, and racing it
         back out again buys nothing a fresh line does not. */
      if (gone) showToast('Removed ' + (gone.name || 'that line'), function () {
        Store.addEntry(gone.date, gone);
        render();
      });
      return;
    }
    var ed = ev.target.closest('[data-edit]');
    if (ed) openFoodEditForEntry(ed.dataset.edit);
  });

  /* train */
  var workoutKind = 'cardio';

  /* The catalog is 59KB and only the Train tab needs it, so it is
     fetched the first time that tab is opened rather than on launch.
     A failure is shown, not swallowed: an empty exercise list with no
     explanation reads as a broken app. */
  function ensureGym() {
    if (Gym.ready()) return Promise.resolve(true);
    return Gym.load().then(function () {
      gymError = '';
      render();
      return true;
    }).catch(function (e) {
      gymError = String(e.message || e) + ' Reload once while online and it will be cached.';
      render();
      return false;
    });
  }

  $('trainSeg').addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-train]');
    if (!b) return;
    trainView = b.dataset.train;
    Array.prototype.forEach.call($('trainSeg').children, function (x) {
      x.setAttribute('aria-pressed', String(x === b));
    });
    ensureGym();
    render();
    window.scrollTo(0, 0);
  });

  /* ---- custom workouts and programs ---- */

  /* Eight to twelve is a rep range. Eight seconds is not a plank, and
     nobody has three metres left in reserve. */
  var DEFAULT_TARGET = {
    reps:    { sets: 3, min: 8,  max: 12, rest: 90, rir: 3 },
    seconds: { sets: 3, min: 20, max: 40, rest: 60, rir: null },
    meters:  { sets: 3, min: 20, max: 40, rest: 90, rir: null },
    minutes: { sets: 1, min: 10, max: 20, rest: 0,  rir: null }
  };

  function defaultItemFor(ex) {
    var unit = ex.tracking_mode || 'reps';
    return Object.assign({
      ex: ex.id, name: ex.name, unit: unit,
      scope: ex.laterality === 'unilateral' ? 'per_side' : 'total'
    }, DEFAULT_TARGET[unit] || DEFAULT_TARGET.reps);
  }

  function openPlan(rec) {
    /* A working copy. Editing the stored record directly would make
       Cancel impossible and would write half-finished plans into sync
       on every keystroke. */
    editing_plan = JSON.parse(JSON.stringify(rec));
    peSearch = '';
    $('peAddSearch').value = '';
    renderWorkoutTemplates();
    $('planEdit').scrollIntoView({ block: 'start', behavior: 'smooth' });
  }

  $('planSeg').addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-plan]');
    if (!b) return;
    planKind = b.dataset.plan;
    editing_plan = null;
    Array.prototype.forEach.call($('planSeg').children, function (x) {
      x.setAttribute('aria-pressed', String(x === b));
    });
    renderWorkoutTemplates();
  });

  $('planNew').addEventListener('click', function () {
    openPlan(planKind === 'program'
      ? { kind: 'program', name: '', schedule: [] }
      : { kind: 'workout', name: '', items: [] });
    $('peName').focus();
  });

  $('planList').addEventListener('click', function (ev) {
    var open = ev.target.closest('[data-plan-open]');
    if (open) {
      var rec = Store.plan(open.dataset.planOpen);
      if (rec) openPlan(rec);
      return;
    }
    var st = ev.target.closest('[data-plan-start]');
    if (st) {
      var w = Store.plan(st.dataset.planStart);
      if (!w || !(w.items || []).length) return;
      startPlan(w.name, w.id, w.items);
      return;
    }
    var use = ev.target.closest('[data-plan-use]');
    if (use) { Store.setSetting('activeProgramId', use.dataset.planUse); render(); }
  });

  /* Copying a catalog session. The copy is yours from that moment: it
     keeps sourceId so it is obvious where it came from, but nothing
     downstream reads back through it, so editing the copy is safe and a
     catalog update cannot reach it. */
  $('sessionList').addEventListener('click', function (ev) {
    var c = ev.target.closest('[data-copy]');
    if (!c || !Gym.ready()) return;
    ev.stopPropagation();
    var se = Gym.sessions().filter(function (x) { return x.id === c.dataset.copy; })[0];
    if (!se) return;
    var rec = Store.savePlan({
      kind: 'workout', name: se.name + ' (copy)', sourceId: se.id,
      items: catalogItems(se)
    });
    openPlan(rec);
  });

  /* A catalog program schedules catalog sessions. Copying it has to
     copy those too, or the new program points at things the plan
     editor cannot show or edit. */
  function copyProgram(pg, name) {
    var made = {};
    var schedule = pg.schedule.map(function (d) {
      if (!made[d.session_id]) {
        var se = Gym.sessions().filter(function (x) { return x.id === d.session_id; })[0];
        if (!se) return null;
        made[d.session_id] = Store.savePlan({
          kind: 'workout', name: se.name, sourceId: se.id, items: catalogItems(se)
        }).id;
      }
      return { day: d.day, planId: made[d.session_id] };
    }).filter(Boolean);
    return Store.savePlan({
      kind: 'program', name: name, sourceId: pg.id, schedule: schedule, notes: pg.notes || ''
    });
  }

  $('programList').addEventListener('click', function (ev) {
    var c = ev.target.closest('[data-copy-prog]');
    if (!c || !Gym.ready()) return;
    var pg = Gym.programs().filter(function (x) { return x.id === c.dataset.copyProg; })[0];
    if (!pg) return;
    openPlan(copyProgram(pg, pg.name + ' (copy)'));
  });

  /* editor: exercises */
  $('peAddSearch').addEventListener('input', function () {
    peSearch = $('peAddSearch').value.trim();
    renderPlanEditor();
  });

  $('peAddResults').addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-add-ex]');
    if (!b || !editing_plan || !Gym.ready()) return;
    var ex = Gym.byId(b.dataset.addEx);
    if (!ex) return;
    editing_plan.items = (editing_plan.items || []).concat([defaultItemFor(ex)]);
    peSearch = '';
    $('peAddSearch').value = '';
    renderPlanEditor();
  });

  $('peItems').addEventListener('click', function (ev) {
    if (!editing_plan) return;
    var rm = ev.target.closest('[data-item-rm]');
    if (rm) {
      editing_plan.items.splice(Number(rm.dataset.itemRm), 1);
      renderPlanEditor();
      return;
    }
    var up = ev.target.closest('[data-item-up]');
    if (up) {
      var i = Number(up.dataset.itemUp);
      if (i > 0) {
        var t = editing_plan.items[i - 1];
        editing_plan.items[i - 1] = editing_plan.items[i];
        editing_plan.items[i] = t;
        renderPlanEditor();
      }
      return;
    }
    var ed = ev.target.closest('[data-item-edit]');
    if (ed) {
      var idx = Number(ed.dataset.itemEdit);
      var it = editing_plan.items[idx];
      var setsStr = prompt(it.name + '\nHow many sets?', String(it.sets));
      if (setsStr === null) return;
      var rangeStr = prompt(it.name + '\nTarget ' + (it.unit === 'reps' ? 'reps' : it.unit) +
        ' \u2014 as "8-12" or a single number', it.min + '-' + it.max);
      if (rangeStr === null) return;
      var rirStr = prompt(it.name + '\nReps in reserve to aim for. Blank for none \u2014 timed ' +
        'holds and carries have no meaningful RIR.',
        it.rir === null || it.rir === undefined ? '' : String(it.rir));
      if (rirStr === null) return;

      var sets = parseInt(setsStr, 10);
      if (isFinite(sets) && sets > 0) it.sets = sets;
      var m = String(rangeStr).match(/(\d+)\s*(?:[-\u2013]\s*(\d+))?/);
      if (m) {
        it.min = Number(m[1]);
        it.max = m[2] ? Number(m[2]) : Number(m[1]);
        if (it.max < it.min) { var q = it.min; it.min = it.max; it.max = q; }
      }
      var rir = parseFloat(rirStr);
      it.rir = isFinite(rir) ? rir : null;
      renderPlanEditor();
    }
  });

  /* editor: program days */
  $('peAddDay').addEventListener('click', function () {
    if (!editing_plan) return;
    var d = parseInt($('peDayNum').value, 10);
    var pid = $('peDayPlan').value;
    if (!isFinite(d) || d < 1 || d > 7 || !pid) return;
    var sched = (editing_plan.schedule || []).filter(function (x) { return x.day !== d; });
    /* One workout per day. Two on the same day is a schedule with no
       answer for which one "today's workout" means. */
    sched.push({ day: d, planId: pid });
    editing_plan.schedule = sched;
    renderPlanEditor();
  });

  $('peDays').addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-day-rm]');
    if (!b || !editing_plan) return;
    var d = Number(b.dataset.dayRm);
    editing_plan.schedule = (editing_plan.schedule || []).filter(function (x) { return x.day !== d; });
    renderPlanEditor();
  });

  $('peSave').addEventListener('click', function () {
    if (!editing_plan) return;
    var name = $('peName').value.trim();
    if (!name) { $('peName').focus(); return; }
    editing_plan.name = name;
    Store.savePlan(editing_plan);
    editing_plan = null;
    render();
  });

  $('peClose').addEventListener('click', function () {
    editing_plan = null;
    renderWorkoutTemplates();
  });

  $('peDelete').addEventListener('click', function () {
    if (!editing_plan || !editing_plan.id) return;
    if (editing_plan.kind === 'workout') {
      /* A program pointing at a deleted workout is a schedule with a
         hole in it, which is worse than refusing to make one. */
      var used = Store.programsUsing(editing_plan.id);
      if (used.length && !confirm('This workout is used by ' +
          used.map(function (p) { return p.name; }).join(', ') +
          '. Delete it anyway? Those days will point at nothing.')) return;
    }
    if (!confirm('Delete "' + editing_plan.name + '"? Sessions you already logged from it stay.')) return;
    Store.removePlan(editing_plan.id);
    editing_plan = null;
    render();
  });

  /* ---- starting and running a session ---- */

  function showTrainView(name) {
    trainView = name;
    Array.prototype.forEach.call($('trainSeg').children, function (x) {
      x.setAttribute('aria-pressed', String(x.dataset.train === name));
    });
  }

  /* A catalog session's exercises, in the shape a plan stores them. */
  function catalogItems(se) {
    return se.items.map(function (it) {
      return {
        ex: it.exercise_id, name: Gym.name(it.exercise_id), sets: it.sets,
        min: it.target.min, max: it.target.max, unit: it.target.unit,
        scope: it.target_scope, rest: it.rest_seconds, rir: it.rir_target
      };
    });
  }

  function startPlan(name, templateId, items) {
    var existing = liveWorkout();
    if (existing) {
      var logged = countDone(existing).done;
      if (logged && !confirm('There is already a workout in progress. Start ' + name +
          ' instead? The one in progress is saved with what you logged.')) return;
      /* Nothing logged means nothing to keep. */
      if (logged) Store.finishSession(existing.id, existing.minutes || suggestedMinutes(existing));
      else Store.removeWorkout(existing.id);
    }
    resetLive();
    /* Mixed sessions are logged as moderate lifting for the calorie
       estimate. Minutes are what that estimate actually turns on. */
    Store.startSession(day, {
      name: name, templateId: templateId, intensity: 'lift_moderate', items: items
    });
    openAudio();
    editing_plan = null;
    showTrainView('today');
    render();
    window.scrollTo(0, 0);
  }

  $('sessionList').addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-start]');
    if (!b || !Gym.ready()) return;
    var se = Gym.sessions().filter(function (x) { return x.id === b.dataset.start; })[0];
    if (se) startPlan(se.name, se.id, catalogItems(se));
  });

  $('nextBody').addEventListener('click', function (ev) {
    var pick = ev.target.closest('[data-pick]');
    if (pick && Gym.ready()) {
      var pg = Gym.programs().filter(function (x) { return x.id === pick.dataset.pick; })[0];
      if (!pg) return;
      Store.setSetting('activeProgramId', copyProgram(pg, pg.name).id);
      render();
      return;
    }
    var b = ev.target.closest('[data-next]');
    if (!b) return;
    if (b.dataset.next === 'today') { day = WL.todayKey(); render(); return; }
    var n = trainState().next;
    if (!n) return;
    startPlan(n.plan.name, n.plan.id, b.dataset.next === 'short' ? n.plan.items.slice(0, 3) : n.plan.items);
  });

  function changeGoal(by) {
    var T = trainState();
    Store.setSetting('trainGoals', Train.setGoal(Store.settings().trainGoals,
      Train.weekStart(T.today), T.week.goal + by, T.perWeek));
    render();
  }
  $('goalDown').addEventListener('click', function () { changeGoal(-1); });
  $('goalUp').addEventListener('click', function () { changeGoal(1); });

  $('nudgeGo').addEventListener('click', function () { showTrainView('today'); goTab('train'); render(); });

  $('staleFinish').addEventListener('click', function () {
    var w = staleWorkout(trainState());
    if (!w) return;
    Store.finishSession(w.id, w.minutes || suggestedMinutes(w));
    render();
  });
  $('staleDrop').addEventListener('click', function () {
    var w = staleWorkout(trainState());
    if (!w || !confirm('Discard this workout and everything logged in it?')) return;
    Store.removeWorkout(w.id);
    render();
  });

  /* ---- the boxes ---- */

  function parsed(input) { var v = parseFloat(input.value); return isFinite(v) && v >= 0 ? v : null; }

  [['lfLoad', 'load'], ['lfReps', 'reps']].forEach(function (p) {
    $(p[0]).addEventListener('input', function () {
      if (!draft) return;
      draft[p[1]] = parsed($(p[0]));
      draft.touched = true;
    });
    /* A tap selects what is there, so typing replaces it. */
    $(p[0]).addEventListener('focus', function () { this.select(); });
    $(p[0]).addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') { ev.preventDefault(); this.blur(); }
    });
  });

  function bump(field, dir) {
    var w = liveWorkout();
    if (!w || !draft) return;
    var r = (w.sets || [])[currentLive(w)];
    if (!r) return;
    if (field === 'load') draft.load = Train.stepLoad(rowLoads(r), draft.load, dir);
    else draft.reps = Math.max(0, (draft.reps || 0) + dir * Train.repStep(r.unit));
    draft.touched = true;
    $('lfLoad').value = draft.load === null ? '' : draft.load;
    $('lfReps').value = draft.reps === null ? '' : draft.reps;
    $('lfHint').textContent = '';
  }
  $('lfLoadDown').addEventListener('click', function () { bump('load', -1); });
  $('lfLoadUp').addEventListener('click', function () { bump('load', 1); });
  $('lfRepsDown').addEventListener('click', function () { bump('reps', -1); });
  $('lfRepsUp').addEventListener('click', function () { bump('reps', 1); });

  $('lfRir').addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-rir]');
    if (!b || !draft) return;
    draft.rir = Number(b.dataset.rir);
    draft.touched = true;
    render();
  });

  /* ---- done ---- */

  var lastDone = 0;

  $('lfDone').addEventListener('click', function () {
    var w = liveWorkout();
    if (!w || !draft) return;
    /* A second tap from the same press would log the next set too. */
    if (Date.now() - lastDone < 600) return;
    var i = currentLive(w), r = (w.sets || [])[i];
    if (!r) return;
    var editing = r.done;
    if (!$('lfLoadRow').hidden && draft.load === null && rowLoads(r).length) {
      $('lfHint').textContent = 'Set the weight first. Use 0 for no added weight.';
      return;
    }
    if (draft.reps === null) {
      $('lfHint').textContent = 'How many did you get?';
      return;
    }
    lastDone = Date.now();
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    openAudio();
    Store.logSet(w.id, i, {
      load: $('lfLoadRow').hidden ? null : draft.load, reps: draft.reps,
      rir: $('lfRirRow').hidden ? null : draft.rir, done: true
    });
    var best = Train.record(Store.workouts(), w, w.sets[i]);
    $('lfWin').textContent = best ? 'New best: ' + setText(w.sets[i]) + (best.type === 'weight' ? ' lb, your heaviest' : ', your most') : '';
    $('lfHint').textContent = '';
    draft = null;
    liveFocus = i;
    if (editing) liveEdit = -1;
    else {
      liveHow = false;
      if (Train.currentRow(w.sets, i) >= 0) startRest(r.rest || 0);
      else { clearRest(); $('liveMinutes').value = ''; }
    }
    render();
    /* The next set belongs where this one was. */
    if (!editing && $('liveCard').getBoundingClientRect().top < 0) window.scrollTo(0, 0);
  });

  $('lfSets').addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-chip]');
    var w = liveWorkout();
    if (!b || !w) return;
    var k = Number(b.dataset.chip);
    liveEdit = w.sets[k] && w.sets[k].done ? k : -1;
    liveFocus = k; draft = null;
    render();
  });
  $('lfCancel').addEventListener('click', function () { liveEdit = -1; draft = null; render(); });
  $('lfUndo').addEventListener('click', function () {
    var w = liveWorkout();
    if (!w || liveEdit < 0) return;
    Store.logSet(w.id, liveEdit, { load: null, reps: null, rir: null, done: false });
    liveFocus = liveEdit; liveEdit = -1; draft = null;
    $('lfWin').textContent = '';
    clearRest();
    render();
  });

  $('liveList').addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-jump]');
    var w = liveWorkout();
    if (!b || !w) return;
    var k = Number(b.dataset.jump), done = true;
    Train.groups(w.sets).forEach(function (g) {
      if (g.rows.indexOf(k) >= 0) done = g.done === g.rows.length;
    });
    liveFocus = k; liveEdit = done ? k : -1; liveEnding = liveHow = false; draft = null;
    render();
    window.scrollTo(0, 0);
  });

  $('lfHow').addEventListener('click', function () { liveHow = !liveHow; render(); });

  $('lfAddSet').addEventListener('click', function () {
    var w = liveWorkout();
    if (!w) return;
    var i = currentLive(w), g = Train.groups(w.sets).filter(function (x) { return x.rows.indexOf(i) >= 0; })[0];
    if (!g) return;
    var at = g.rows[g.rows.length - 1], src = w.sets[at], rows = w.sets.slice();
    rows.splice(at + 1, 0, Object.assign({}, src, {
      idx: src.idx + 1, load: null, reps: null, rir: null, done: false, at: undefined
    }));
    Store.updateWorkout(w.id, { sets: rows });
    render();
  });

  $('lfSkip').addEventListener('click', function () {
    var w = liveWorkout();
    if (!w) return;
    var before = w.sets, i = currentLive(w);
    var g = Train.groups(before).filter(function (x) { return x.rows.indexOf(i) >= 0; })[0];
    if (!g) return;
    var rows = before.filter(function (r, k) { return r.done || g.rows.indexOf(k) < 0; });
    if (!rows.length) { $('abandonSession').click(); return; }
    Store.updateWorkout(w.id, { sets: rows });
    liveFocus = -1; draft = null; liveHow = false;
    clearRest();
    render();
    showToast('Skipped ' + g.name + '.', function () {
      /* Only if nothing has been logged on top of it since. */
      var cur = liveWorkout();
      if (!cur || cur.id !== w.id || cur.sets !== rows) return;
      Store.updateWorkout(w.id, { sets: before });
      liveFocus = g.rows[0]; draft = null;
      render();
    });
  });

  /* ---- rest buttons ---- */
  function nudgeRest(sec) {
    if (!rest) return;
    rest.until += sec * 1000;
    rest.rang = false;
    keepRest(); renderRest();
  }
  $('restMore').addEventListener('click', function () { nudgeRest(15); });
  $('restLess').addEventListener('click', function () { nudgeRest(-15); });
  $('restSkip').addEventListener('click', function () { clearRest(); renderRest(); });
  $('restSound').addEventListener('click', function () {
    var on = Store.settings().restSound === false;
    Store.setSetting('restSound', on);
    openAudio();
    render();
    if (on) ring();
  });

  /* ---- swapping ---- */
  var swapRow = -1;

  function planOf(w) { return w.templateId ? Store.plan(w.templateId) : null; }

  $('lfSwap').addEventListener('click', function () {
    var w = liveWorkout();
    if (!w || !Gym.ready()) return;
    swapRow = currentLive(w);
    var r = w.sets[swapRow], ex = Gym.byId(r.ex), used = {}, seen = {};
    if (!ex) return;
    w.sets.forEach(function (x) { used[x.ex] = 1; });
    function row(e, sub) {
      if (used[e.id] || seen[e.id]) return '';
      seen[e.id] = 1;
      var eq = (e.equipment || []).map(function (q) { return q.replace(/_/g, ' '); }).join(', ') || 'bodyweight';
      return '<li><button class="rowedit" data-swap="' + esc(e.id) + '"><span class="name"><b>' + esc(e.name) +
        '</b><small>' + esc(sub + '  \u00b7  ' + eq) + '</small></span><span class="kcal">Swap</span></button></li>';
    }
    var subs = Gym.substitutes(r.ex).filter(function (s) { return s.available; });
    var html = subs.filter(function (s) { return s.samePattern; })
      .map(function (s) { return row(s.exercise, 'Same movement'); }).join('');
    html += Gym.exercises().filter(function (e) {
      return e.body_part === ex.body_part && e.movement_pattern === ex.movement_pattern && Gym.available(e);
    }).map(function (e) { return row(e, 'Same movement'); }).join('');
    html += subs.map(function (s) { return row(s.exercise, 'Covers part of it'); }).join('');
    html += Gym.exercises().filter(function (e) { return e.body_part === ex.body_part && Gym.available(e); })
      .slice(0, 8).map(function (e) { return row(e, 'Same area'); }).join('');
    $('swapTitle').textContent = 'Swap ' + r.name;
    $('swapList').innerHTML = html || '<li><span class="empty" style="flex:1">Nothing in your gym covers this ' +
      'one. Skip it, or add another from Exercises.</span></li>';
    $('swapKeep').checked = false;
    $('swapKeepRow').hidden = !planOf(w);
    $('swapSheet').hidden = false;
  });

  function closeSwap() { $('swapSheet').hidden = true; }
  $('swapClose').addEventListener('click', closeSwap);
  $('swapSheet').addEventListener('click', function (ev) {
    if (ev.target === $('swapSheet')) { closeSwap(); return; }
    var b = ev.target.closest('[data-swap]'), w = liveWorkout();
    if (!b || !w) return;
    var r = w.sets[swapRow], ex = Gym.byId(b.dataset.swap);
    if (!r || !ex) { closeSwap(); return; }
    var item = defaultItemFor(ex), old = r.ex;
    /* Same kind of counting: the program's own target carries over. */
    if (item.unit === r.unit) { item.min = r.targetMin; item.max = r.targetMax; item.rir = r.rirTarget; }
    item.rest = r.rest || item.rest;
    Store.updateWorkout(w.id, { sets: Train.swapExercise(w.sets, swapRow, item) });
    var p = planOf(w);
    if (p && $('swapKeep').checked) {
      Store.savePlan({ id: p.id, name: p.name, items: (p.items || []).map(function (it) {
        return it.ex === old ? Object.assign({}, item, { sets: it.sets }) : it;
      }) });
    }
    liveFocus = swapRow; liveEdit = -1; draft = null; liveHow = false;
    closeSwap();
    render();
  });

  /* ---- finishing ---- */

  $('liveFinishEarly').addEventListener('click', function () {
    liveEnding = true; liveEdit = -1; $('liveMinutes').value = '';
    render();
    window.scrollTo(0, 0);
  });
  $('liveKeepGoing').addEventListener('click', function () { liveEnding = false; render(); });
  $('liveAddEx').addEventListener('click', function () {
    showTrainView('exercises');
    ensureGym();
    render();
    window.scrollTo(0, 0);
  });

  $('finishSession').addEventListener('click', function () {
    var w = liveWorkout();
    if (!w) return;
    if (!countDone(w).done) {
      $('liveHint').textContent = 'Nothing is logged yet. Keep going, or discard it.';
      return;
    }
    var mins = num($('liveMinutes'));
    Store.finishSession(w.id, mins !== null && mins > 0 ? mins : suggestedMinutes(w));
    resetLive();
    render();
    window.scrollTo(0, 0);
  });

  $('abandonSession').addEventListener('click', function () {
    var w = liveWorkout();
    if (!w) return;
    if (countDone(w).done && !confirm('Discard this workout and everything logged in it?')) return;
    Store.removeWorkout(w.id);
    resetLive();
    render();
  });

  /* ---- the exercise index ---- */

  $('exSearch').addEventListener('input', function () {
    exQuery = $('exSearch').value.trim();
    renderExerciseIndex();
  });

  $('exQuick').addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-part]');
    if (!b) return;
    exQuery = (exQuery === b.dataset.part) ? '' : b.dataset.part;
    $('exSearch').value = exQuery;
    renderExerciseIndex();
  });

  function openExercise(id) {
    exOpenId = id;
    renderExerciseIndex();
    $('exDetail').scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  ['exResults', 'exSecondary', 'exdBody'].forEach(function (id) {
    $(id).addEventListener('click', function (ev) {
      var b = ev.target.closest('[data-ex]');
      if (b) openExercise(b.dataset.ex);
    });
  });

  $('exdClose').addEventListener('click', function () {
    exOpenId = null;
    renderExerciseIndex();
  });

  /* Adding a single exercise to today's workout, starting one if there
     is none. This is the path for "I just want to do some curls" — a
     program is a nice-to-have, logging what you actually did is not. */
  $('exdAdd').addEventListener('click', function () {
    if (!exOpenId || !Gym.ready()) return;
    var e = Gym.byId(exOpenId);
    if (!e) return;
    var w = liveWorkout();
    var item = defaultItemFor(e);
    if (!w) {
      resetLive();
      Store.startSession(day, { name: 'Workout', items: [item] });
    } else {
      /* Appending to the live session rather than starting a second
         one: two open workouts on a day is a state with no good
         answer for which one a logged set belongs to. */
      var rows = (w.sets || []).slice();
      for (var i = 1; i <= item.sets; i++) {
        rows.push({
          ex: item.ex, name: item.name, idx: i,
          targetMin: item.min, targetMax: item.max, rirTarget: item.rir,
          unit: item.unit, scope: item.scope, rest: item.rest,
          load: null, reps: null, rir: null, done: false
        });
      }
      Store.updateWorkout(w.id, { sets: rows });
      liveEnding = false;
    }
    exOpenId = null;
    trainView = 'today';
    Array.prototype.forEach.call($('trainSeg').children, function (x) {
      x.setAttribute('aria-pressed', String(x.dataset.train === 'today'));
    });
    render();
    window.scrollTo(0, 0);
  });


  function saveSteps() {
    Store.setSteps(day, num($('stepsInput')));
    render();
  }
  /* ---------------------------------------------------------------
     FETCHING TODAY'S STEPS

     Worth being precise about what this can do, because the obvious
     reading of a refresh icon is wrong.

     A web app cannot read Apple Health. That is an iOS rule, not a
     gap in this app: Health is readable only by native apps the person
     has granted access to, and only while the phone is unlocked. So
     nothing here reaches into Health directly, and no button ever
     will.

     What it can do is both halves of the chain that already exists:

       1. ask iOS to run a Shortcut, which triggers Health Auto Export
          to send today's steps to the database. Optional, and only
          works if a Shortcut has been named in Setup.
       2. pull from the database, which is where the steps land.

     Step 2 alone is still useful — it fetches whatever the last
     automatic export left there, which on a normal day is minutes old.
     Step 1 is what makes the number current to the minute.
     --------------------------------------------------------------- */

  /* Set when the app hands off to Shortcuts, cleared when it comes back
     and re-checks. */
  var stepsAwaitingReturn = false;

  function pullSteps() {
    var note = $('stepsPullNote');
    if (!Sync.configured() || !Sync.signedIn()) {
      note.textContent = 'Sign in first — steps arrive through your account.';
      return;
    }

    var name = (Store.settings().stepsShortcut || '').trim();
    var before = Store.stepsOn(day);

    if (name) {
      /* This leaves the app. iOS runs the Shortcut, Health Auto Export
         exports, and the person comes back — at which point the sync
         fired below has long since finished and found nothing, because
         it ran before the export did.

         So the return trip is what matters: stepsAwaitingReturn makes
         visibilitychange pick the job back up. Without it the button
         reliably reported failure a second before succeeding. */
      note.textContent = 'Asking Shortcuts to run "' + name + '"…';
      stepsAwaitingReturn = true;
      try {
        window.location.href = 'shortcuts://run-shortcut?name=' + encodeURIComponent(name);
      } catch (e) { /* not iOS, or Shortcuts is not installed */ }
    }

    note.textContent = name ? 'Fetching…' : 'Fetching what your phone last sent…';
    $('pullSteps').disabled = true;
    doSync('steps').then(function () {
      $('pullSteps').disabled = false;
      var after = Store.stepsOn(day);
      render();
      if (after && (!before || after.steps !== before.steps)) {
        note.textContent = 'Updated: ' + fmt(after.steps) + ' steps.';
      } else if (after) {
        note.textContent = 'Still ' + fmt(after.steps) + ' steps — nothing newer has arrived yet.';
      } else {
        /* "Nothing for today" and "nothing ever" are different problems
           with different fixes, and the app can tell them apart: if
           yesterday has steps, the pipe works and the export window is
           the thing that is wrong. That is a real setting on the phone
           with a real name, so say it rather than shrugging. */
        var recent = null;
        for (var i = 1; i <= 10 && !recent; i++) {
          var r = Store.stepsOn(WL.addDays(day, -i));
          if (r && r.steps) recent = { date: WL.addDays(day, -i), steps: r.steps, back: i };
        }
        if (recent) {
          note.textContent = 'Nothing for today, but ' + fmt(recent.steps) + ' steps arrived for ' +
            recent.date + '. The pipe works; the export window is stopping short of today. ' +
            'In Health Auto Export set Date Range to "Default" — "Previous 7 Days" means ' +
            'the seven days BEFORE today and leaves today out.';
        } else {
          note.textContent = name
            ? 'Nothing arrived. If the Shortcut ran, give it a few seconds and try again.'
            : 'No steps have ever arrived. Health Auto Export sends them; see HEALTH-EXPORT.md.';
        }
      }
    }).catch(function (e) {
      $('pullSteps').disabled = false;
      note.textContent = 'Could not fetch: ' + String(e.message || e);
    });
  }

  /* water */
  document.querySelector('#panel-today').addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-water]');
    if (!b) return;
    setWater(Store.waterOn(day) + Number(b.dataset.water));
  });
  /* Two sizes cover almost every pour. The odd ones, the slider, the
     exact figure and taking one back are behind More: present, one tap
     away, and no longer five buttons wide across a card that food is
     competing with for the top of the screen. */
  $('waterMore').addEventListener('click', function () {
    var opening = $('waterExtra').hidden;
    $('waterExtra').hidden = !opening;
    $('waterMore').setAttribute('aria-expanded', String(opening));
    $('waterMore').textContent = opening ? 'Less' : 'More';
  });

  $('waterSlider').addEventListener('input', function () {
    /* Rendered live while dragging, saved on release: writing on every
       pixel of a drag would fill the sync queue with a hundred
       versions of one glass of water. */
    var v = Number($('waterSlider').value);
    $('waterReadout').textContent = fmt(v) + ' / ' + fmt(num0(Store.settings().waterGoalOz, 64)) + ' oz';
  });
  $('waterSlider').addEventListener('change', function () {
    setWater(Number($('waterSlider').value));
  });
  $('saveWater').addEventListener('click', function () {
    var v = num($('waterInput'));
    setWater(v === null ? 0 : v);
  });
  $('waterInput').addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter') { ev.preventDefault(); $('saveWater').click(); }
  });

  $('pullSteps').addEventListener('click', pullSteps);
  $('saveSteps').addEventListener('click', saveSteps);
  $('stepsInput').addEventListener('change', saveSteps);
  $('stepsInput').addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter') { ev.preventDefault(); $('stepsInput').blur(); saveSteps(); }
  });

  $('kindSeg').addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-kind]');
    if (!b) return;
    workoutKind = b.dataset.kind;
    Array.prototype.forEach.call($('kindSeg').children, function (x) {
      x.setAttribute('aria-pressed', String(x === b));
    });
    $('cardioFields').hidden = workoutKind !== 'cardio';
    $('liftingFields').hidden = workoutKind !== 'lifting';
  });

  $('addWorkout').addEventListener('click', function () {
    var minutes = num($('woMinutes'));
    var kcal = num($('woKcal'));
    /* Without minutes there is nothing to estimate from, so a session
       with neither minutes nor a hand-entered figure would be worth
       zero and quietly look like it counted. */
    if (minutes === null && kcal === null) {
      $('woMinutes').focus();
      return;
    }
    var w = { kind: workoutKind, minutes: minutes, kcal: kcal };
    if (workoutKind === 'lifting') {
      w.activity = $('woIntensity').value;
      w.name = $('woName').value.trim() || 'Lifting';
    } else {
      w.activity = $('woActivity').value;
      w.name = '';
    }
    Store.addWorkout(day, w);
    ['woMinutes', 'woKcal', 'woName'].forEach(function (id) { $(id).value = ''; });
    render();
  });

  $('workoutLog').addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-wo-rm]');
    if (!b) return;
    Store.removeWorkout(b.dataset.woRm);
    render();
  });

  /* food lookup — search by name */
  /* Your own library, shaped like a lookup result so both can sit in
     one list. No per100g, so it takes the plain servings path in the
     amount editor — which is right: a recipe is portions, not grams. */
  function libraryResults(q) {
    return Store.searchLibrary(q, 8).map(function (f) {
      return {
        name: f.name, serving: f.serving || '1 serving',
        kcal: f.kcal, protein: f.protein, carbs: f.carbs, fat: f.fat,
        /* The panel travels with the row. Without it, logging a food
           from your own suggestions handed saveFoodEdit a null and
           wiped seventeen nutrients off a food that had them. */
        micros: f.micros || null,
        source: 'library', kind: f.kind || 'food', localId: f.id
      };
    });
  }

  $('searchOnline').addEventListener('click', function () {
    var q = ($('addSearchText').value || $('foodPick').value).trim();
    if (!q) { $('addSearchText').focus(); setLookup('Type what you ate first, then look it up.', []); return; }

    /* Your library answers instantly and without a network, so it goes
       up first and stays put. Waiting on USDA to show you something you
       cooked last Tuesday is backwards — the public database is the
       fallback, not the first port of call. */
    var mine = libraryResults(q);
    setLookup(mine.length
      ? mine.length + ' from your library. Searching USDA too…'
      : 'Searching for “' + q + '”…', mine);

    FoodAPI.searchFoods(q).then(function (rows) {
      /* Anything already in your library is dropped from the USDA half.
         The same name twice, once yours and once theirs, is a choice
         between a thing you have eaten and a thing you have not — and
         showing both invites picking the wrong one. */
      var have = {};
      mine.forEach(function (r) { have[r.name.toLowerCase()] = 1; });
      var fresh = rows.filter(function (r) { return !have[String(r.name).toLowerCase()]; });

      /* Thin counts as a miss. Two results, neither of which is the
         thing in your hand, is the same dead end as none — so the
         routes that answer where USDA cannot are offered at the same
         moment either way. */
      var thin = (mine.length + fresh.length) < 3;
      if (!mine.length && !fresh.length) {
        setLookup('Nothing found for “' + q + '”. Where to look instead:', [], true);
      } else {
        setLookup(mine.length
          ? 'Yours first, then ' + fresh.length + ' from USDA.'
          : fresh.length + ' found. Tap one to log it — it joins your library too.',
          mine.concat(fresh), thin);
      }
    }).catch(function (e) {
      /* A failed search does not throw away the half that worked. */
      if (mine.length) {
        setLookup(mine.length + ' from your library. USDA did not answer: ' +
          String(e.message || e), mine, true);
      } else {
        setLookup(String(e.message || e), [], true);
      }
    });
  });

  $('lookupResults').addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-pick]');
    if (!b) return;
    var rec = lookup.results[Number(b.dataset.pick)];
    if (rec) openFoodEditForResult(rec);
  });

  $('lookupNext').addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-route]');
    if (!b) return;
    var name = ($('addSearchText').value || $('foodPick').value).trim();
    showAddPane(b.dataset.route);
    if (b.dataset.route === 'manual') openManualFor(name);
    if (b.dataset.route === 'link') $('addLinkUrl').focus();
  });

  /* amount editor */
  $('feAmount').addEventListener('input', feRecompute);
  $('feUnit').addEventListener('change', function () {
    feUnitChoice = $('feUnit').value;
    feRenderUnits();
    feShowAmount();
    feRecompute();
  });
  $('feLearnSave').addEventListener('click', feLearnBasis);
  $('feLearnValue').addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter') { ev.preventDefault(); feLearnBasis(); }
  });
  $('feSave').addEventListener('click', saveFoodEdit);
  $('feCancel').addEventListener('click', closeFoodEdit);
  $('feClose').addEventListener('click', closeFoodEdit);
  $('amountSheet').addEventListener('click', function (ev) {
    if (ev.target === $('amountSheet')) closeFoodEdit();
  });
  $('amountSheet').addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter') { ev.preventDefault(); saveFoodEdit(); }
  });

  /* ---------------------------------------------------------------
     SCAN A PLATE

     Results land in an editable list and are logged only on request.
     A portion read off a photograph is an estimate, and an estimate
     written straight into the calorie history would quietly poison
     every number computed from it — the TDEE most of all, since that
     is energy balance run backwards over exactly this data.
     --------------------------------------------------------------- */

  var plateItems = [];

  function renderPlate() {
    var t = Plate.totals(plateItems);
    $('plateItems').innerHTML = plateItems.length ? plateItems.map(function (it, i) {
      var macro = fmt(it.protein) + 'p ' + fmt(it.carbs) + 'c ' + fmt(it.fat) + 'f';
      return '<li><div class="plate-item">' +
        '<span class="pname">' + esc(it.name) +
          ' <span class="conf ' + esc(it.confidence) + '">' + esc(it.confidence) + '</span>' +
          ' <span class="src ' + esc(it.source) + '">' +
            (it.source === 'usda' ? 'database' : 'estimate') + '</span></span>' +
        '<span class="pamt"><input type="text" inputmode="decimal" data-plate-g="' + i +
          '" value="' + esc(String(it.grams)) + '" aria-label="Grams"></span>' +
        '<span class="pmacro">g \u00b7 ' + esc(macro) +
          (it.household ? '  \u00b7  ' + esc(it.household) : '') + '</span>' +
        '<span class="pkcal">' + fmt(it.kcal) + '</span>' +
        '<button class="btn ghost grow-0" data-plate-look="' + i + '">Look up</button>' +
        '<button class="btn ghost grow-0" data-plate-rm="' + i + '" aria-label="Remove">&times;</button>' +
        '</div></li>';
    }).join('') : '<li><span class="empty" style="flex:1">Nothing to log.</span></li>';

    $('plateFooter').textContent = plateItems.length
      ? fmt(t.kcal) + ' cal \u00b7 ' + fmt(t.protein) + 'p ' + fmt(t.carbs) + 'c ' + fmt(t.fat) + 'f. ' +
        '"Look up" swaps a row\u2019s guess for real database figures at that weight, ' +
        'and brings its micronutrients with it.'
      : '';
  }

  function openPlate() {
    plateItems = [];
    $('plateCard').hidden = false;
    $('plateStatus').textContent = 'Reading the photo\u2026';
    renderPlate();
    $('plateCard').scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  $('scanPlate').addEventListener('click', function () { $('platePhoto').click(); });

  $('platePhoto').addEventListener('change', function () {
    var file = $('platePhoto').files[0];
    $('platePhoto').value = '';
    if (!file) return;
    openPlate();
    Plate.read(file).then(function (result) {
      plateItems = result.items;
      $('plateStatus').textContent = Plate.summary(result);
      renderPlate();
    }).catch(function (e) {
      $('plateStatus').textContent = String(e.message || e);
      renderPlate();
    });
  });

  $('plateClose').addEventListener('click', function () {
    $('plateCard').hidden = true;
    plateItems = [];
  });

  $('plateItems').addEventListener('input', function (ev) {
    var g = ev.target.closest('[data-plate-g]');
    if (!g) return;
    var i = Number(g.dataset.plateG);
    var v = Units.parseAmount(g.value);
    if (v === null || v <= 0) return;
    plateItems[i] = Plate.atGrams(plateItems[i], v);
    /* Re-rendered without touching the box being typed in, which would
       eat the cursor. Only the numbers beside it move. */
    var li = g.closest('li');
    li.querySelector('.pmacro').textContent = 'g \u00b7 ' +
      fmt(plateItems[i].protein) + 'p ' + fmt(plateItems[i].carbs) + 'c ' + fmt(plateItems[i].fat) + 'f';
    li.querySelector('.pkcal').textContent = fmt(plateItems[i].kcal);
    var t = Plate.totals(plateItems);
    $('plateFooter').textContent = fmt(t.kcal) + ' cal \u00b7 ' + fmt(t.protein) + 'p ' +
      fmt(t.carbs) + 'c ' + fmt(t.fat) + 'f.';
  });

  $('plateItems').addEventListener('click', function (ev) {
    var rm = ev.target.closest('[data-plate-rm]');
    if (rm) { plateItems.splice(Number(rm.dataset.plateRm), 1); renderPlate(); return; }

    var look = ev.target.closest('[data-plate-look]');
    if (!look) return;
    var i = Number(look.dataset.plateLook);
    var item = plateItems[i];
    look.disabled = true;
    look.textContent = '\u2026';
    /* The point of the whole design: the model is good at "that is a
       chicken thigh, about 140 g" and a database is good at "140 g of
       chicken thigh contains this". Each does the half it is good at. */
    FoodAPI.searchFoods(item.name).then(function (rows) {
      var hit = rows[0];
      if (!hit || !hit.per100g || hit.per100g.kcal === null) {
        look.disabled = false; look.textContent = 'Look up';
        $('plateStatus').textContent = 'Nothing in USDA matched "' + item.name +
          '". The estimate stands.';
        return;
      }
      var k = item.grams / 100;
      plateItems[i] = {
        name: hit.name, grams: item.grams, household: item.household,
        confidence: item.confidence, source: 'usda',
        kcal: Math.round(hit.per100g.kcal * k),
        protein: Math.round(hit.per100g.protein * k * 10) / 10,
        carbs: Math.round(hit.per100g.carbs * k * 10) / 10,
        fat: Math.round(hit.per100g.fat * k * 10) / 10,
        micros: (hit.micros100g && typeof Micros !== 'undefined')
          ? Micros.scale(hit.micros100g, k) : null
      };
      /* The confidence stays as it was, deliberately. The database
         fixed what is IN the food; it knows nothing about how much of
         it was on the plate, which is the part that was uncertain. */
      $('plateStatus').textContent = 'Swapped in ' + hit.name + ' at ' + item.grams + ' g.';
      renderPlate();
    }).catch(function (e) {
      look.disabled = false; look.textContent = 'Look up';
      $('plateStatus').textContent = String(e.message || e);
    });
  });

  $('plateLogAll').addEventListener('click', function () {
    if (!plateItems.length) return;
    plateItems.forEach(function (it) {
      /* Saved as a food at the weight seen, so it autocompletes next
         time and its micros are reusable. The entry records grams,
         like everything else logged. */
      var existing = Store.findFoodByName(it.name);
      var f = Store.addFood({
        id: existing ? existing.id : undefined,
        name: it.name, serving: it.grams + ' g',
        micros: it.micros || undefined,
        kcal: it.kcal, protein: it.protein, carbs: it.carbs, fat: it.fat
      });
      Store.addEntry(day, {
        foodId: f.id, name: f.name, qty: 1,
        amount: it.grams, unit: 'g',
        kcal: f.kcal, protein: f.protein, carbs: f.carbs, fat: f.fat
      });
    });
    plateItems = [];
    $('plateCard').hidden = true;
    closeAddSheet();
    render();
  });

  /* food lookup — barcode */
  function openScanner() {
    $('scannerOverlay').hidden = false;
    $('manualBarcode').value = '';
    var why = Scanner.unavailableReason();
    if (why) {
      /* No camera is not a dead end — the digits under the bars are
         right there on the package. */
      $('scanStatus').textContent = why + ' You can still type the digits below.';
      $('manualBarcode').focus();
      return;
    }
    $('scanStatus').textContent = 'Starting the camera…';
    Scanner.start('scanView', function (err, code) {
      if (err) {
        $('scanStatus').textContent = String(err.message || err) + ' You can still type the digits below.';
        return;
      }
      $('scanStatus').textContent = 'Read ' + code + ' — looking it up…';
      resolveBarcode(code);
    }).then(function () {
      /* Specific, because "point the camera at the barcode" is what
         everyone is already doing when it fails. The bars need to fill
         the width and be about a hand span away — closer than feels
         right, and the usual reason nothing reads. */
      if (Scanner.running()) {
        $('scanStatus').textContent = 'Fill the width with the bars, about a hand span away, ' +
          'and hold still. If nothing happens in a few seconds, take a photo instead — ' +
          'the camera focuses better for a photo than it does while streaming.';
      }
    });
  }

  function closeScanner() {
    Scanner.stop();
    $('scannerOverlay').hidden = true;
  }

  /* Shared by the camera and the typed-in path, because from here they
     are the same thing: a number that may or may not be in the database. */
  function resolveBarcode(code) {
    closeScanner();
    setLookup('Looking up ' + code + '…', []);
    FoodAPI.lookupBarcode(code).then(function (rec) {
      if (!rec) {
        /* Two databases have now been asked. Say which, so this reads as
           a gap in the world's data rather than a broken scanner — and
           say what to do about it, since typing it once is the end of
           the problem for that product forever. */
        setLookup('Barcode ' + code + ' is in neither Open Food Facts nor USDA. Both are ' +
          'incomplete on US groceries, so this happens. Type the name and macros off the ' +
          'label once and it lives in your library from then on.' +
          (FoodAPI.hasUsdaKey() ? '' : ' (USDA was skipped — no key set under Setup → Food lookup.)'), []);
        return;
      }
      setLookup('Found it. Tap to log.', [rec]);
    }).catch(function (e) {
      setLookup(String(e.message || e), []);
    });
  }

  $('scanBarcode').addEventListener('click', openScanner);
  $('scanClose').addEventListener('click', closeScanner);

  /* The still-photo path. Also the escape hatch when the live scanner
     is running but not reading — the phone focuses properly for a
     photo in a way it does not while streaming. */
  $('photoBarcode').addEventListener('click', function () {
    $('photoBarcodeFile').click();
  });
  $('photoBarcodeFile').addEventListener('change', function () {
    var file = $('photoBarcodeFile').files[0];
    $('photoBarcodeFile').value = '';       /* so the same shot can be retried */
    if (!file) return;
    $('scanStatus').textContent = 'Reading the photo…';
    /* The reader makes several passes at a photo, and on a big one they
       take a couple of seconds between them. Saying which pass it is on
       is the difference between waiting and wondering. */
    Scanner.scanImage(file, 'scanView', function (msg) {
      $('scanStatus').textContent = msg;
    }).then(function (code) {
      $('scanStatus').textContent = 'Read ' + code + ' — looking it up…';
      resolveBarcode(code);
    }).catch(function (e) {
      /* Stays open: the whole point is to let them line up another shot. */
      $('scanStatus').textContent = String(e.message || e);
    });
  });
  $('manualBarcodeGo').addEventListener('click', function () {
    var v = $('manualBarcode').value.trim();
    if (v) resolveBarcode(v);
  });
  $('manualBarcode').addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter') { ev.preventDefault(); $('manualBarcodeGo').click(); }
  });
  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape' && !$('scannerOverlay').hidden) closeScanner();
  });

  $('habitToday').addEventListener('change', function (ev) {
    var cb = ev.target.closest('[data-habit]');
    if (!cb) return;
    Store.setHabit(day, cb.dataset.habit, cb.checked);
    render();
  });

  $('dayNote').addEventListener('input', function () { Store.setNote(day, $('dayNote').value); });

  $('trendSeg').addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-trend]');
    if (!b) return;
    trendView = b.dataset.trend;
    Array.prototype.forEach.call($('trendSeg').children, function (x) {
      x.setAttribute('aria-pressed', String(x === b));
    });
    render();
    window.scrollTo(0, 0);
  });

  $('microSeg').addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-micro]');
    if (!b) return;
    microView = b.dataset.micro;
    Array.prototype.forEach.call($('microSeg').children, function (x) {
      x.setAttribute('aria-pressed', String(x === b));
    });
    renderMicros();
  });

  $('libSeg').addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-lib]');
    if (!b) return;
    libKind = b.dataset.lib;
    tagFilter = null;
    Array.prototype.forEach.call($('libSeg').children, function (x) {
      x.setAttribute('aria-pressed', String(x === b));
    });
    $('newFoodCard').hidden = true;
    renderFoods();
  });

  $('tagFilter').addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-tag]');
    if (!b) return;
    /* Tapping the active chip clears it — the filter is its own undo. */
    tagFilter = (tagFilter === b.dataset.tag) ? null : b.dataset.tag;
    renderFoods();
  });

  $('addFoodBtn').addEventListener('click', function () {
    var card = $('newFoodCard');
    card.hidden = !card.hidden;
    if (!card.hidden) {
      ['nfName', 'nfServing', 'nfServings', 'nfKcal', 'nfP', 'nfC', 'nfF', 'nfTags']
        .forEach(function (id) { $(id).value = ''; });
      $('nfName').focus();
      card.scrollIntoView({ block: 'center' });
    }
  });

  $('cancelFood').addEventListener('click', function () { $('newFoodCard').hidden = true; });

  /* ---------------------------------------------------------------
     THE ADD SHEET

     Six ways to log a meal had accumulated on one card, all on screen
     at once, and five of them were the wrong one on any given
     occasion. The common case — something eaten before, by name —
     stays on the page. Everything else is behind the plus, one route
     at a time, chosen on purpose.

     The panels themselves were moved rather than rebuilt, so every
     behaviour they already had still applies.
     --------------------------------------------------------------- */

  var addPane = 'search';

  var ADD_PANES = {
    search: 'addSearchPane', link: 'addLinkPane', scan: 'addScanPane',
    photo: 'addPhotoPane', manual: 'addManualPane'
  };

  function showAddPane(which) {
    addPane = which;
    Object.keys(ADD_PANES).forEach(function (k) {
      $(ADD_PANES[k]).hidden = k !== which;
    });
    Array.prototype.forEach.call($('addSeg').children, function (x) {
      x.setAttribute('aria-pressed', String(x.dataset.add === which));
    });
    /* Results from one route are meaningless under another. Switching
       clears them rather than leaving a plate of food under "Barcode". */
    closeLookup();
    closeFoodEdit();
    $('plateCard').hidden = true;
    $('inlineNew').hidden = true;
  }

  function openAddSheet(which) {
    $('addSheet').hidden = false;
    showAddPane(which || 'search');
    /* Whatever was typed on the page comes with you — retyping it to
       search for it would be a silly toll. */
    var typed = $('foodPick').value.trim();
    if (which === 'manual' || addPane === 'manual') $('addManualName').value = typed;
    else $('addSearchText').value = typed;
    var first = { search: 'addSearchText', link: 'addLinkUrl', manual: 'addManualName' }[addPane];
    if (first) $(first).focus();
  }

  function closeAddSheet() {
    $('addSheet').hidden = true;
  }

  $('openAdd').addEventListener('click', function () { openAddSheet('search'); });
  $('addClose').addEventListener('click', closeAddSheet);
  $('addSheet').addEventListener('click', function (ev) {
    /* Tapping the dimmed area behind the sheet closes it. */
    if (ev.target === $('addSheet')) closeAddSheet();
  });
  $('addSeg').addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-add]');
    if (!b) return;
    showAddPane(b.dataset.add);
    var first = { search: 'addSearchText', link: 'addLinkUrl', manual: 'addManualName' }[b.dataset.add];
    if (first) $(first).focus();
  });
  document.addEventListener('keydown', function (ev) {
    if (ev.key !== 'Escape') return;
    /* Topmost first. The amount editor opens over the add sheet, and
       one Escape closing both would take the sheet out from under an
       edit that was only being reconsidered. */
    if (!$('amountSheet').hidden) closeFoodEdit();
    else if (!$('addSheet').hidden) closeAddSheet();
  });

  $('addSearchText').addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter') { ev.preventDefault(); $('searchOnline').click(); }
  });

  /* ---------------------------------------------------------------
     A LINK TO ANYTHING

     Two passes, in order of how much they can be trusted.

     Declared structured data first: exact, free, and the site's own
     published figures. When a page has it, that is the answer.

     Failing that, the page's prose goes to the reader. Most pages that
     state nutrition are not recipes and publish nothing
     machine-readable — restaurant allergen tables, product pages — and
     the numbers are printed plainly on them. What comes back is
     labelled as read rather than declared, everywhere it appears,
     because the two are not the same kind of fact.
     --------------------------------------------------------------- */

  function readLink() {
    var raw = $('addLinkUrl').value.trim();
    if (!raw) { $('addLinkUrl').focus(); return; }
    var hint = $('addLinkHint');
    $('addLinkGo').disabled = true;
    hint.textContent = 'Reading the page…';

    Recipe.lookup(raw).then(function (r) {
      /* Complete published data wins outright. */
      if (r.ok) return r;
      /* Anything short of that is worth a second pass over the prose,
         but only when there is prose to read. */
      if (!r.pageText) return r;
      hint.textContent = r.reason === 'no-recipe'
        ? 'Nothing published on that page — reading the text instead…'
        : 'Published data was incomplete — reading the text as well…';
      return Recipe.readPage(r.url || raw, r.pageText).then(function (read) {
        /* The declared half is still the better half. Only fields the
           page never declared are taken from the reading. */
        if (r.per && read.per) {
          ['kcal', 'protein', 'carbs', 'fat'].forEach(function (k) {
            if (r.per[k] === null && read.per[k] !== null) {
              r.per[k] = read.per[k];
              r.source = 'mixed';
            }
          });
          r.missing = ['kcal', 'protein', 'carbs', 'fat'].filter(function (k) {
            return r.per[k] === null;
          });
          r.ok = r.missing.length === 0;
          if (!r.micros && read.micros) r.micros = read.micros;
          if (!r.servings && read.servings) r.servings = read.servings;
          return r;
        }
        return read;
      }).catch(function () { return r; });
    }).then(function (r) {
      $('addLinkGo').disabled = false;
      hint.textContent = Recipe.summary(r);
      if (r.reason === 'no-recipe' && !r.name) return;

      /* Lands in the ordinary add form, like every other route, so it
         is checked before it counts. */
      libKind = 'recipe';
      $('nfName').value = r.name || '';
      $('nfServing').value = r.servingLabel || '1 serving';
      $('nfServings').value = r.servings ? String(r.servings) : '';
      $('nfTags').value = '';
      var per = r.per || {};
      $('nfKcal').value = per.kcal === null || per.kcal === undefined ? '' : String(per.kcal);
      $('nfP').value = per.protein === null || per.protein === undefined ? '' : String(per.protein);
      $('nfC').value = per.carbs === null || per.carbs === undefined ? '' : String(per.carbs);
      $('nfF').value = per.fat === null || per.fat === undefined ? '' : String(per.fat);

      pendingMicros = r.micros || microsFromExtras(r.extras);
      $('newFoodCard').hidden = false;
      $('newFoodCard').scrollIntoView({ block: 'center', behavior: 'smooth' });
      if (!r.ok) {
        var first = { calories: 'nfKcal', protein: 'nfP', carbs: 'nfC', fat: 'nfF' }[(r.missing || [])[0]];
        $(first || 'nfName').focus();
      }
    }).catch(function (e) {
      $('addLinkGo').disabled = false;
      hint.textContent = e.message || 'That page could not be read.';
    });
  }

  /* A recipe page's own extras, in micro keys. */
  function microsFromExtras(e) {
    if (!e || typeof Micros === 'undefined') return null;
    var panel = {};
    if (e.fiber !== null && e.fiber !== undefined) panel.fiber = e.fiber;
    if (e.sugar !== null && e.sugar !== undefined) panel.sugar = e.sugar;
    if (e.satFat !== null && e.satFat !== undefined) panel.satFat = e.satFat;
    if (e.sodium !== null && e.sodium !== undefined) panel.sodium = e.sodium;
    if (e.cholesterol !== null && e.cholesterol !== undefined) panel.chol = e.cholesterol;
    return Object.keys(panel).length ? panel : null;
  }

  $('addLinkGo').addEventListener('click', readLink);
  $('addLinkUrl').addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter') { ev.preventDefault(); readLink(); }
  });

  /* By hand: the old inline panel, reached deliberately now. */
  function openManualFor(name) {
    if (!name) { $('addManualName').focus(); return; }
    $('inlineName').textContent = name;
    $('inlineNew').hidden = false;
    ['inServing', 'inKcal', 'inP', 'inC', 'inF'].forEach(function (id) { $(id).value = ''; });
    /* A panel left over from the last thing read would attach itself
       to whatever is typed in next. */
    pendingMicros = null;
    $('inKcal').focus();
  }

  /* ---------------------------------------------------------------
     PHOTOGRAPH THE LABEL

     Typing a food in by hand gets calories and nothing else. The panel
     on the back of the package states the serving, the four macros and
     eleven micronutrients, and photographing it is the only route that
     ever brings those last eleven in — nobody has typed a vitamin D
     figure into a food log by hand and nobody is going to.

     It lands in the same panel the typing would have filled, filled
     in, rather than saving itself. A photograph of printed numbers is
     a better source than prose on a web page and still an image that
     can be blurred, cropped or half in shadow. One glance, then Save.
     --------------------------------------------------------------- */

  function readLabelPhoto(file) {
    if (!file) return;
    var status = $('labelStatus');
    status.textContent = 'Reading the label\u2026';
    $('labelShot').disabled = true;
    $('inLabel').disabled = true;

    Recipe.readLabel(file).then(function (r) {
      status.textContent = Recipe.summary(r);
      /* Nothing readable. The name is not worth carrying over from a
         photo the reader could not make sense of. */
      if (r.reason === 'no-nutrition') return;

      var typed = $('addManualName').value.trim();
      /* What the package calls itself beats what was typed before the
         photograph was taken, because the package is the authority on
         its own name — but a name already typed is not thrown away for
         a panel photographed with the front of the box out of frame. */
      var name = r.name || typed || 'Unnamed food';
      $('addManualName').value = name;
      $('inlineName').textContent = name;

      $('inServing').value = r.servingLabel || '';
      var per = r.per || {};
      $('inKcal').value = per.kcal === null || per.kcal === undefined ? '' : String(per.kcal);
      $('inP').value = per.protein === null || per.protein === undefined ? '' : String(per.protein);
      $('inC').value = per.carbs === null || per.carbs === undefined ? '' : String(per.carbs);
      $('inF').value = per.fat === null || per.fat === undefined ? '' : String(per.fat);

      pendingMicros = r.micros || null;
      $('inlineNew').hidden = false;
      /* Land on whatever the panel did not give up, so the one box
         that still needs a person is the one under the cursor. */
      var firstGap = { calories: 'inKcal', protein: 'inP', carbs: 'inC', fat: 'inF' }[(r.missing || [])[0]];
      $(firstGap || 'inSave').focus();
    }).catch(function (e) {
      status.textContent = e.message || 'That label could not be read.';
    }).then(function () {
      $('labelShot').disabled = false;
      $('inLabel').disabled = false;
      /* Cleared so photographing the same file twice still fires. */
      $('labelFile').value = '';
    });
  }

  $('labelShot').addEventListener('click', function () { $('labelFile').click(); });
  $('inLabel').addEventListener('click', function () {
    /* The same input, from inside the panel. Deliberately NOT via
       showAddPane: this button lives in the panel that call would
       hide, so cancelling the photo picker would take the half-typed
       numbers off the screen. The manual pane above is already showing
       — it is the only way to reach this panel — so the status line is
       already where it can be read. */
    $('addManualName').value = $('inlineName').textContent || $('addManualName').value;
    $('labelFile').click();
  });
  $('labelFile').addEventListener('change', function () {
    readLabelPhoto(this.files && this.files[0]);
  });
  $('addManualGo').addEventListener('click', function () {
    openManualFor($('addManualName').value.trim());
  });
  $('addManualName').addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter') { ev.preventDefault(); $('addManualGo').click(); }
  });
  /* The still-photo route, promoted out of the scanner overlay. The
     live preview is the part that struggles — a moving frame, autofocus
     hunting, and a decoder that gets one shot per frame. A sharp still
     gives the decoder a whole image to work on and lands far more
     often, so it belongs beside the camera button rather than hidden
     behind a failure. */
  $('scanPhotoBtn').addEventListener('click', function () {
    $('photoBarcodeFile').click();
  });

  /* ---------------------------------------------------------------
     A RECIPE FROM A LINK

     What comes back lands in the ordinary add-a-recipe form rather
     than saving itself. Two reasons, and neither is caution for its
     own sake: sites do get their own nutrition wrong, and the numbers
     are per serving as the site defines a serving, which may not be
     how much you actually ate. Both are one glance to check and
     impossible to notice after the fact.
     --------------------------------------------------------------- */

  function readRecipeLink() {
    var raw = $('riUrl').value.trim();
    if (!raw) { $('riUrl').focus(); return; }
    var st = $('riStatus');
    st.textContent = 'Reading the page…';
    $('riGo').disabled = true;

    Recipe.lookup(raw).then(function (r) {
      $('riGo').disabled = false;
      st.textContent = Recipe.summary(r);

      /* Nothing recipe-shaped on the page. Opening an empty form on
         top of that would suggest something had been found. */
      if (r.reason === 'no-recipe') return;

      $('nfName').value = r.name || '';
      $('nfServing').value = r.servingLabel || '1 serving';
      $('nfServings').value = r.servings ? String(r.servings) : '';
      $('nfTags').value = '';
      var per = r.per || {};
      $('nfKcal').value = per.kcal === null || per.kcal === undefined ? '' : String(per.kcal);
      $('nfP').value = per.protein === null || per.protein === undefined ? '' : String(per.protein);
      $('nfC').value = per.carbs === null || per.carbs === undefined ? '' : String(per.carbs);
      $('nfF').value = per.fat === null || per.fat === undefined ? '' : String(per.fat);

      /* A recipe page states fibre, sugars, saturated fat, sodium and
         cholesterol far more often than it states anything else. That
         is a partial panel, which is worth keeping: coverage reporting
         exists precisely so partial data can be counted honestly
         rather than discarded. */
      pendingMicros = r.micros || microsFromExtras(r.extras);

      $('newFoodCard').hidden = false;
      $('newFoodCard').scrollIntoView({ block: 'center', behavior: 'smooth' });

      /* Land the cursor on the first thing the page did not state, so
         the gap is the next thing touched rather than something to be
         spotted later. */
      if (!r.ok) {
        var first = { calories: 'nfKcal', protein: 'nfP', carbs: 'nfC', fat: 'nfF' }[(r.missing || [])[0]];
        $(first || 'nfName').focus();
      }
    }).catch(function (e) {
      $('riGo').disabled = false;
      st.textContent = e.message || 'That page could not be read.';
    });
  }

  $('riGo').addEventListener('click', readRecipeLink);
  $('riUrl').addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter') { ev.preventDefault(); readRecipeLink(); }
  });

  $('macroSeg').addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-macro]');
    if (!b) return;
    macroKey = b.dataset.macro;
    Array.prototype.forEach.call($('macroSeg').children, function (x) {
      x.setAttribute('aria-pressed', String(x === b));
    });
    render();
  });

  $('rangeSeg').addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-range]');
    if (!b) return;
    range = Number(b.dataset.range);
    Array.prototype.forEach.call($('rangeSeg').children, function (x) {
      x.setAttribute('aria-pressed', String(x === b));
    });
    render();
  });

  $('saveFood').addEventListener('click', function () {
    var name = $('nfName').value.trim();
    if (!name) { $('nfName').focus(); return; }
    /* Saving a name that already exists updates it rather than making a
       second one. Two library rows with the same name are impossible to
       tell apart at the moment you are picking between them, and the
       food picker matches by name anyway — so a duplicate is not a
       choice, it is a coin toss. */
    var dupe = Store.findFoodByName(name);
    Store.addFood({
      id: dupe ? dupe.id : undefined,
      name: name, serving: $('nfServing').value.trim(),
      micros: pendingMicros,
      kind: libKind,
      servings: libKind === 'recipe' ? num($('nfServings')) : null,
      tags: $('nfTags').value,
      kcal: num($('nfKcal')), protein: num($('nfP')), carbs: num($('nfC')), fat: num($('nfF'))
    });
    ['nfName', 'nfServing', 'nfServings', 'nfKcal', 'nfP', 'nfC', 'nfF', 'nfTags']
      .forEach(function (id) { $(id).value = ''; });
    pendingMicros = null;
    $('newFoodCard').hidden = true;
    render();
  });
  $('foodFilter').addEventListener('input', function () {
    foodFilterText = $('foodFilter').value;
    renderFoods();
  });
  $('foodLibrary').addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-food-rm]');
    if (!b) return;
    Store.removeFood(b.dataset.foodRm);
    render();
  });

  $('addHabit').addEventListener('click', function () {
    var v = $('newHabit').value.trim();
    if (!v) return;
    Store.addHabit(v);
    $('newHabit').value = '';
    render();
  });
  $('newHabit').addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter') { ev.preventDefault(); $('addHabit').click(); }
  });
  $('habitBoard').addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-habit-rm]');
    if (!b) return;
    if (!confirm('Delete this habit? Past check-ins stay in the data but stop being shown.')) return;
    Store.removeHabit(b.dataset.habitRm);
    render();
  });

  /* account */
  $('accountBody').addEventListener('click', function (ev) {
    var t = ev.target;
    if (t.closest('#pwSignIn') || t.closest('#pwSignUp')) {
      var creating = !!t.closest('#pwSignUp');
      var em = ($('pwEmail').value || '').trim();
      var pw = $('pwPass').value || '';
      authEmail = em;   /* remembered so a later re-render keeps it */
      if (!em || em.indexOf('@') < 0) { setAuthMessage('That does not look like an email address.'); return; }
      if (pw.length < 6) { setAuthMessage('Password needs at least 6 characters.'); return; }
      setAuthMessage(''); setAuthBusy(true);
      (creating ? Sync.signUp(em, pw) : Sync.signInPassword(em, pw)).then(function () {
        authStage = 'idle'; authMessage = '';
        render();
        doSync('sign-in');
      }).catch(function (e) {
        setAuthBusy(false);
        setAuthMessage(String(e.message || e));
      });
    } else if (t.closest('#useCode')) {
      authStage = 'codeRequest'; authMessage = ''; renderAccount();
    } else if (t.closest('#usePassword')) {
      authStage = 'password'; authMessage = ''; renderAccount();
    } else if (t.closest('#authSend')) {
      var email = ($('authEmail').value || '').trim();
      authEmail = email;
      if (!email || email.indexOf('@') < 0) { setAuthMessage('That does not look like an email address.'); return; }
      setAuthMessage(''); setAuthBusy(true);
      Sync.requestCode(email).then(function () {
        authStage = 'code'; authMessage = ''; renderAccount();
        var c = $('authCode'); if (c) c.focus();
      }).catch(function (e) {
        authStage = 'codeRequest'; setAuthMessage(String(e.message || e));
      });
    } else if (t.closest('#authVerify')) {
      var code = ($('authCode').value || '').trim();
      if (!code) return;
      setAuthBusy(true);
      Sync.verifyCode(authEmail, code).then(function () {
        authStage = 'idle'; authMessage = '';
        render();
        doSync('sign-in');
      }).catch(function (e) {
        setAuthBusy(false);
        setAuthMessage(String(e.message || e));
      });
    } else if (t.closest('#authBack')) {
      authStage = 'codeRequest'; authMessage = ''; renderAccount();
    } else if (t.closest('#syncNow')) {
      doSync('manual');
    } else if (t.closest('#cfgSave')) {
      try {
        Sync.setConfig($('cfgUrl').value, $('cfgKey').value);
        authMessage = '';
        render();
      } catch (e) {
        /* In place: a rejected paste must not take the key with it. */
        setAuthMessage(String(e.message || e));
      }
    } else if (t.closest('#cfgClear')) {
      if (!confirm('Forget the Supabase project details on this device? You will be signed out of sync.')) return;
      Sync.signOut();
      Sync.clearConfig();
      authStage = 'idle'; authEmail = ''; authMessage = '';
      render();
    } else if (t.closest('#signOut')) {
      if (!confirm('Sign out? Your data stays in the cloud and on this device.')) return;
      Sync.signOut();
      authStage = 'idle'; authEmail = ''; authMessage = '';
      render();
    }
  });
  $('accountBody').addEventListener('keydown', function (ev) {
    if (ev.key !== 'Enter') return;
    if (ev.target.id === 'pwEmail' || ev.target.id === 'pwPass') {
      ev.preventDefault(); var si = $('pwSignIn'); if (si) si.click(); return;
    }
    if (ev.target.id === 'authEmail') { ev.preventDefault(); var b = $('authSend'); if (b) b.click(); }
    if (ev.target.id === 'authCode')  { ev.preventDefault(); var v = $('authVerify'); if (v) v.click(); }
  });

  /* settings */
  function bindSetting(id, key, parse) {
    $(id).addEventListener('change', function () {
      Store.setSetting(key, parse($(id)));
      render();
    });
  }
  bindSetting('stAge', 'age', function (el) { return num(el) || 40; });
  bindSetting('stHeight', 'heightIn', function (el) { return num(el) || 70; });
  bindSetting('stSex', 'sex', function (el) { return el.value; });
  bindSetting('stActivity', 'activity', function (el) { return el.value; });
  bindSetting('stGoalWeight', 'goalWeight', function (el) { return num(el); });
  bindSetting('stRate', 'goalRateLbPerWk', function (el) { var v = num(el); return v === null ? 0 : v; });
  bindSetting('stProtein', 'proteinPerLb', function (el) { var v = num(el); return v === null ? 0.8 : v; });
  bindSetting('stFat', 'fatPerLb', function (el) { var v = num(el); return v === null ? 0.35 : v; });
  bindSetting('stTargetOverride', 'targetOverride', function (el) { return num(el); });
  bindSetting('stWaterGoal', 'waterGoalOz', function (el) { var v = num(el); return v === null ? 0 : v; });
  bindSetting('stStepsShortcut', 'stepsShortcut', function (el) { return el.value.trim(); });
  $('stAlpha').addEventListener('input', function () {
    $('alphaVal').textContent = parseFloat($('stAlpha').value).toFixed(2);
  });
  $('stAlpha').addEventListener('change', function () {
    Store.setSetting('alpha', parseFloat($('stAlpha').value));
    render();
  });

  /* data */
  $('exportBtn').addEventListener('click', function () {
    var blob = new Blob([Store.exportJSON()], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'trendline-' + WL.todayKey() + '.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  });
  $('importBtn').addEventListener('click', function () { $('importFile').click(); });
  $('importFile').addEventListener('change', function () {
    var file = $('importFile').files[0];
    if (!file) return;
    if (!confirm('Import replaces everything on this device. Continue?')) {
      $('importFile').value = '';
      return;
    }
    var r = new FileReader();
    r.onload = function () {
      if (Store.importJSON(String(r.result))) {
        day = WL.todayKey(); render(); doSync('import'); alert('Imported.');
      } else {
        alert('That file did not look like a Trendline export. Nothing was changed.');
      }
      $('importFile').value = '';
    };
    r.readAsText(file);
  });
  /* The manual escape hatch. The automatic path should make this
     unnecessary, but "unnecessary" is not what you want to be told
     while looking at a screen that is visibly out of date. */
  $('updateBtn').addEventListener('click', function () {
    if (!('serviceWorker' in navigator)) { window.location.reload(); return; }
    $('updateStatus').textContent = 'Checking…';
    navigator.serviceWorker.getRegistration().then(function (reg) {
      if (!reg) { window.location.reload(); return; }
      return reg.update().then(function () {
        /* If an update was found, the controllerchange handler reloads
           the page and this message is never read. */
        $('updateStatus').textContent = reg.installing || reg.waiting
          ? 'Update found — reloading…'
          : 'Already on the latest build.';
      });
    }).catch(function (e) {
      $('updateStatus').textContent = 'Could not check: ' + String(e.message || e);
    });
  });

  $('resetBtn').addEventListener('click', function () {
    if (!confirm('Erase every weigh-in, food and habit on this device? Export first if you want a copy.')) return;
    if (!confirm('Last check — this cannot be undone.')) return;
    Store.reset();
    day = WL.todayKey();
    render();
  });

  window.__tlSaveError = function () {
    alert('Could not save — this browser\'s storage is full or blocked. Export your data before doing anything else.');
  };

  /* ---------------------------------------------------------------
     MIDNIGHT

     A phone app is almost never closed; it is backgrounded. So the
     view can be hours or days older than the clock, and the failure
     mode is quiet and expensive: breakfast logged into yesterday,
     found a week later when two days look wrong and neither can be
     trusted.

     anchorToday is what the app last believed today to be. Comparing
     against it — rather than against the day on screen — is what makes
     this safe in both directions:

       sitting on today, date changes    move forward with it
       browsing an earlier day           leave it alone, silently

     Without that distinction, rolling over would yank you off the
     Tuesday you deliberately opened.

     The old version checked for a gap of exactly one day, which meant
     a phone left alone over a weekend never rolled over at all. Any
     gap counts now.
     --------------------------------------------------------------- */

  var anchorToday = WL.todayKey();

  function checkDayRollover() {
    var t = WL.todayKey();
    if (t === anchorToday) return;
    var wasOnToday = (day === anchorToday);
    anchorToday = t;
    if (wasOnToday) day = t;
    /* Re-render either way: even when the view stays put, "next day"
       has a new bound and the date label a new meaning. */
    render();
  }

  /* Every thirty seconds while visible. Backgrounded pages have their
     timers throttled or stopped outright, which is exactly why this is
     not the only check. */
  setInterval(function () {
    if (document.visibilityState === 'visible') checkDayRollover();
  }, 30000);

  /* Writes are debounced by 120ms so that a burst of edits while
     logging a meal is one write rather than nine. That is the right
     trade while the app is in front of you and the wrong one the
     instant it is not: a quick add is designed to be a tap and then a
     pocket, and a tap that lands inside the debounce and is never
     written is the one failure a personal log cannot have.

     pagehide rather than beforeunload, because iOS fires beforeunload
     unreliably on a home-screen app and pagehide on every path out of
     the page — including the one into the back/forward cache. */
  window.addEventListener('pagehide', function () { Store.flush(); });

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState !== 'visible') { Store.flush(); return; }
    if (document.visibilityState === 'visible') {
      /* Before the sync, not after. Coming back to the app in the
         morning, the date has to be right in the first frame you see —
         waiting on a network round trip leaves a window where the
         obvious thing to do is log breakfast into yesterday. */
      checkDayRollover();
      /* Back from the Shortcut: the export has had its moment now, so
         this is the sync that was actually worth doing. A couple of
         seconds of grace, because the upload and the write are not
         instant. */
      if (stepsAwaitingReturn) {
        stepsAwaitingReturn = false;
        $('stepsPullNote').textContent = 'Back — checking for what the Shortcut sent…';
        setTimeout(pullSteps, 2500);
        return;
      }
      doSync('foreground');
      return;
    }
    /* Leaving the camera running in the background keeps the indicator
       light on and, on iOS, comes back as a black frame. */
    if (Scanner.running()) closeScanner();
  });

  /* Belt and braces for iOS, where a PWA resumed from the background
     often restores from the back/forward cache and fires pageshow
     rather than visibilitychange. */
  window.addEventListener('pageshow', checkDayRollover);
  window.addEventListener('focus', checkDayRollover);
  window.addEventListener('online', function () { renderSyncPill(); doSync('online'); });
  window.addEventListener('offline', renderSyncPill);

  /* ---------------------------------------------------------------
     STAYING UP TO DATE

     A home-screen app has no address bar and no reload button, so if
     it does not go looking for a new version there is no way for the
     person holding it to ask for one. Three things together:

       1. sw.js is network-first for the app's own code, so a launch
          with signal already gets current files.
       2. The registration is asked to update on launch and every time
          the app comes back to the foreground.
       3. When a new worker takes over, the page reloads itself once.

     The reload is guarded by a flag rather than a timestamp: the
     classic failure here is a worker that keeps activating and a page
     that keeps reloading, and a flag makes that impossible within a
     page's lifetime. Reloading at all is only safe because everything
     typed into this app is written to localStorage on the keystroke —
     there is no in-flight form state to lose. */
  var reloading = false;

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').then(function (reg) {
      function check() {
        if (document.visibilityState !== 'visible') return;
        reg.update().catch(function () { /* offline: try again next time */ });
      }
      check();
      document.addEventListener('visibilitychange', check);

      /* A worker that installs while an old one is still controlling
         the page sits in `waiting` until every tab closes. Telling it
         to skip means the update lands on this launch, not the next. */
      reg.addEventListener('updatefound', function () {
        var next = reg.installing;
        if (!next) return;
        next.addEventListener('statechange', function () {
          if (next.state === 'installed' && navigator.serviceWorker.controller) {
            next.postMessage({ type: 'SKIP_WAITING' });
          }
        });
      });
    }).catch(function () { /* offline is a bonus, not a requirement */ });

    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (reloading) return;
      reloading = true;
      window.location.reload();
    });
  }

  render();
  doSync('startup');
})();
