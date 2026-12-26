/* Calculs purs (aucun acces au DOM ni au stockage) : derniere perf, records,
   1RM estime, bilans hebdomadaires, historique d'un exercice.
   Teste par tests/stats.test.js. */
(function (root) {
  'use strict';

  const DAY = 86400000;

  function live(map) {
    return Object.keys(map || {}).map(function (k) { return map[k]; })
      .filter(function (o) { return o && !o.deleted; });
  }

  /* Seances visibles, de la plus ancienne a la plus recente. */
  function sessions(doc) {
    return live(doc.sessions).sort(function (a, b) { return a.start < b.start ? -1 : a.start > b.start ? 1 : 0; });
  }

  /* 1RM estime (Epley). Une serie a 1 rep vaut sa charge. */
  function e1rm(kg, reps) {
    kg = +kg || 0; reps = +reps || 0;
    if (kg <= 0 || reps <= 0) return 0;
    return reps === 1 ? kg : kg * (1 + reps / 30);
  }

  function setsOf(session, exId) {
    let out = [];
    (session.entries || []).forEach(function (e) {
      if (e.exId === exId) out = out.concat(e.sets || []);
    });
    return out;
  }

  /* Derniere seance (hors seance exclue) ou l'exercice a au moins une serie. */
  function lastPerf(doc, exId, excludeSessionId) {
    const list = sessions(doc);
    for (let i = list.length - 1; i >= 0; i--) {
      const s = list[i];
      if (s.id === excludeSessionId) continue;
      const sets = setsOf(s, exId);
      if (sets.length) return { sessionId: s.id, date: s.start, sets: sets };
    }
    return null;
  }

  function bestsFrom(sets) {
    let maxKg = 0, maxE1 = 0, maxReps = 0;
    sets.forEach(function (st) {
      if ((+st.reps || 0) > maxReps) maxReps = +st.reps;
      if ((+st.kg || 0) > maxKg) maxKg = +st.kg;
      const e = e1rm(st.kg, st.reps);
      if (e > maxE1) maxE1 = e;
    });
    return { maxKg: maxKg, maxE1rm: maxE1, maxReps: maxReps };
  }

  function allSets(doc, exId) {
    let out = [];
    sessions(doc).forEach(function (s) { out = out.concat(setsOf(s, exId)); });
    return out;
  }

  function bests(doc, exId) { return bestsFrom(allSets(doc, exId)); }

  /* Record battu par `set` ? On compare a tout ce qui precede : les autres
     seances, plus les series de la seance en cours enregistrees avant elle.
     Premiere fois sur l'exercice = pas de record (rien a battre). */
  function prCheck(doc, exId, sessionId, set) {
    let prior = [];
    const list = sessions(doc);
    const me = list.find(function (s) { return s.id === sessionId; });
    list.forEach(function (s) {
      const sets = setsOf(s, exId);
      if (s.id !== sessionId) { if (!me || s.start < me.start) prior = prior.concat(sets); }
      else prior = prior.concat(sets.filter(function (x) { return x !== set && x.at < set.at; }));
    });
    if (!prior.length) return null;
    const b = bestsFrom(prior);
    if ((+set.kg || 0) > b.maxKg) return 'kg';
    if (e1rm(set.kg, set.reps) > b.maxE1rm + 0.01) return 'e1rm';
    /* Exercice toujours fait au poids du corps : le record se joue aux reps. */
    if (!b.maxKg && !(+set.kg > 0) && (+set.reps || 0) > b.maxReps) return 'reps';
    return null;
  }

  function volume(sets) {
    return sets.reduce(function (a, st) { return a + (+st.kg || 0) * (+st.reps || 0); }, 0);
  }

  /* Une ligne par seance ou l'exercice a ete fait, dans l'ordre chronologique. */
  function exerciseHistory(doc, exId) {
    const out = [];
    sessions(doc).forEach(function (s) {
      const sets = setsOf(s, exId);
      if (!sets.length) return;
      const b = bestsFrom(sets);
      out.push({
        sessionId: s.id, date: s.start, sets: sets,
        maxKg: b.maxKg, e1rm: b.maxE1rm, maxReps: b.maxReps, volume: volume(sets), count: sets.length,
        reps: sets.reduce(function (a, st) { return a + (+st.reps || 0); }, 0)
      });
    });
    return out;
  }

  /* Les n dernieres seances de l'exercice, la plus recente d'abord. */
  function recentPerfs(doc, exId, excludeSessionId, n) {
    return exerciseHistory(doc, exId).filter(function (x) { return x.sessionId !== excludeSessionId; }).reverse().slice(0, n);
  }

  /* ---------- Supersets ----------
     Des lignes VOISINES qui portent le meme `g` sont enchainees. Vaut pour les
     entries d'une seance et les items d'une seance type. */
  function newGroupId() { return 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

  /* Bornes [debut, fin] du groupe contenant l'indice i ([i, i] si exercice seul). */
  function runAt(list, i) {
    let a = i, b = i;
    const g = list[i] && list[i].g;
    if (g) {
      while (a > 0 && list[a - 1].g === g) a--;
      while (b < list.length - 1 && list[b + 1].g === g) b++;
    }
    return [a, b];
  }
  function groupOf(list, item) {
    const i = list.indexOf(item);
    if (i < 0) return [item];
    const r = runAt(list, i);
    return list.slice(r[0], r[1] + 1);
  }

  /* Un groupe d'un seul exercice n'en est plus un ; deux groupes separes n'ont jamais le meme id. */
  function cleanGroups(list) {
    const seen = {};
    for (let i = 0; i < list.length;) {
      const r = runAt(list, i), g = list[i].g;
      if (r[0] === r[1]) delete list[i].g;
      else {
        const id = seen[g] ? newGroupId() : g;
        seen[id] = 1;
        for (let k = i; k <= r[1]; k++) list[k].g = id;
      }
      i = r[1] + 1;
    }
    return list;
  }

  /* Enchaine le groupe de i avec l'exercice (ou le groupe) qui suit. */
  function linkNext(list, i) {
    const r = runAt(list, i);
    if (r[1] >= list.length - 1) return false;
    const end = runAt(list, r[1] + 1)[1], id = newGroupId();
    for (let k = r[0]; k <= end; k++) list[k].g = id;
    return true;
  }

  /* Coupe l'enchainement entre i et i + 1. */
  function splitAfter(list, i) {
    const r = runAt(list, i), id = newGroupId();
    for (let k = i + 1; k <= r[1]; k++) list[k].g = id;
    cleanGroups(list);
  }

  /* Sort l'exercice i de son superset : il se place juste apres. */
  function detach(list, i) {
    const r = runAt(list, i), it = list[i];
    if (r[0] === r[1]) return;
    if (r[1] - r[0] > 1) { list.splice(i, 1); list.splice(r[1], 0, it); }
    delete it.g;
    cleanGroups(list);
  }

  /* Monter / descendre. Dans un superset : change l'ordre interne ; au bord, tout le superset bouge. */
  function moveItem(list, i, d) {
    const j = i + d;
    if (j < 0 || j >= list.length) return false;
    const r = runAt(list, i);
    if (j >= r[0] && j <= r[1]) { list.splice(j, 0, list.splice(i, 1)[0]); return true; }
    const n = runAt(list, j);
    const block = list.splice(r[0], r[1] - r[0] + 1);
    list.splice.apply(list, [d < 0 ? n[0] : r[0] + (n[1] - n[0] + 1), 0].concat(block));
    return true;
  }

  function entryDone(e) { return e.sets.length >= (e.target || 3); }

  /* Superset, apres une serie de e : l'exercice qui n'a pas encore fait ce tour, null si le tour est fini. */
  function nextInRound(list, e) {
    const g = groupOf(list, e), i = g.indexOf(e);
    for (let k = 1; k < g.length; k++) {
      const c = g[(i + k) % g.length];
      if (!entryDone(c) && c.sets.length < e.sets.length) return c;
    }
    return null;
  }
  /* Exercice qui ouvre le tour suivant (le moins avance, dans l'ordre), null si tout est fini. */
  function roundStart(list, e) {
    let best = null;
    groupOf(list, e).forEach(function (c) { if (!entryDone(c) && (!best || c.sets.length < best.sets.length)) best = c; });
    return best;
  }

  /* Lundi 00:00 (heure locale) de la semaine contenant d. */
  function weekStart(d) {
    const x = new Date(d);
    x.setHours(0, 0, 0, 0);
    x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
    return x;
  }

  function addDays(d, n) {
    const x = new Date(d);
    x.setDate(x.getDate() + n);
    return x;
  }

  /* Bilan d'une semaine : seances avec au moins une serie, series, tonnage,
     series par muscle principal. */
  function weekSummary(doc, ws) {
    const from = weekStart(ws).getTime();
    const to = addDays(new Date(from), 7).getTime();
    const res = { sessions: 0, sets: 0, tonnage: 0, reps: 0, byMuscle: {} };
    sessions(doc).forEach(function (s) {
      const t = new Date(s.start).getTime();
      if (t < from || t >= to) return;
      let n = 0;
      (s.entries || []).forEach(function (e) {
        const sets = e.sets || [];
        if (!sets.length) return;
        n += sets.length;
        const ex = doc.exercises[e.exId];
        const m = ex ? ex.muscle : 'Autre';
        res.byMuscle[m] = (res.byMuscle[m] || 0) + sets.length;
        res.tonnage += volume(sets);
        res.reps += sets.reduce(function (a, st) { return a + (+st.reps || 0); }, 0);
      });
      if (n) { res.sessions++; res.sets += n; }
    });
    return res;
  }

  function sessionSummary(doc, s) {
    let sets = 0, tonnage = 0, exos = 0, prs = 0;
    (s.entries || []).forEach(function (e) {
      const st = e.sets || [];
      if (st.length) exos++;
      sets += st.length;
      tonnage += volume(st);
      st.forEach(function (x) { if (prCheck(doc, e.exId, s.id, x)) prs++; });
    });
    const end = s.end ? new Date(s.end).getTime() : Date.now();
    return { sets: sets, tonnage: tonnage, exercises: exos, prs: prs, duration: Math.max(0, end - new Date(s.start).getTime()) };
  }

  const Stats = {
    DAY: DAY, live: live, sessions: sessions, e1rm: e1rm, setsOf: setsOf, lastPerf: lastPerf,
    bests: bests, prCheck: prCheck, volume: volume, exerciseHistory: exerciseHistory,
    weekStart: weekStart, addDays: addDays, weekSummary: weekSummary, sessionSummary: sessionSummary,
    recentPerfs: recentPerfs, runAt: runAt, groupOf: groupOf, cleanGroups: cleanGroups, linkNext: linkNext, splitAfter: splitAfter,
    detach: detach, moveItem: moveItem, entryDone: entryDone, nextInRound: nextInRound, roundStart: roundStart
  };
  root.Stats = Stats;
  if (typeof module !== 'undefined' && module.exports) module.exports = Stats;
})(typeof self !== 'undefined' ? self : this);
