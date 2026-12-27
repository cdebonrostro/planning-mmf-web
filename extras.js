// Stable profile indexes. Display names never determine eligibility.
export const defaultOrder = [1, 4, 6, 3, 2];
export const canAE = (i) => defaultOrder.includes(i);
const zeros = () => Array(8).fill(0);
const rotate = (order, i) => order.slice(i).concat(order.slice(0, i));

export function settings(raw = {}) {
  const order = [
    ...new Set([...(raw.order || []), ...defaultOrder].filter(canAE)),
  ];
  const initial = zeros().map((_, i) =>
    Number.isSafeInteger(raw.initial?.[i]) ? raw.initial[i] : 0,
  );
  const dates = zeros().map((_, i) =>
    /^\d{4}-\d\d-\d\d$/.test(raw.dates?.[i]) ? raw.dates[i] : "",
  );
  const picks = Object.fromEntries(
    Object.entries(raw.picks || {}).filter(
      ([date, id]) => /^\d{4}-\d\d-\d\d$/.test(date) && canAE(id),
    ),
  );
  const legacy =
    canAE(raw.legacy?.id) && /^\d{4}-\d\d-\d\d$/.test(raw.legacy.week)
      ? { week: raw.legacy.week, id: raw.legacy.id }
      : undefined;
  return {
    order,
    initial,
    dates,
    picks,
    legacy,
    compensate: raw.compensate === true,
  };
}

export function start(options) {
  return {
    order: options.order,
    remaining: [...options.order],
    pending: [],
    advances: zeros(),
    hospital: zeros(),
    cme: zeros(),
    balance: [...options.initial],
    last: [...options.dates],
    compensate: options.compensate,
    history: [],
    pick: null,
  };
}

export function selectNext(state, id) {
  state.order = rotate(state.order, state.order.indexOf(id));
  state.remaining = [...state.order];
  state.advances = zeros();
  state.pick = id;
}

export function priority(s) {
  const sequence = [
    ...new Set(
      [s.pick, ...s.pending, ...s.remaining, ...s.order].filter(canAE),
    ),
  ];
  if (!s.compensate) return sequence;
  const fixed = sequence.filter((i) => i === s.pick || s.pending.includes(i));
  return fixed.concat(
    sequence
      .filter((i) => !fixed.includes(i))
      .sort((a, b) => s.balance[a] - s.balance[b]),
  );
}

// Replay only actual saved slots, never revisions, drafts or cached totals.
export function record(s, slot, date) {
  for (const id of slot.missed) {
    if (!s.pending.includes(id)) s.pending.push(id);
    s.remaining = s.remaining.filter((i) => i !== id);
    if (s.pick === id) s.pick = null;
  }
  const i = slot.id;
  if (canAE(i)) {
    const pending = s.pending.includes(i);
    if (pending) s.pending = s.pending.filter((x) => x !== i);
    if (!pending || s.pick === i) {
      // A repeated manual assignment uses this person's next ordinary turn.
      if (!s.remaining.includes(i)) s.advances[i]++;
      s.remaining = s.remaining.filter((x) => x !== i);
    }
    if (s.pick === i) s.pick = null;
    s[slot.kind][i]++;
    s.balance[i]++;
    if (date > s.last[i]) s.last[i] = date;
    s.history.push({ date, ...slot });
  }
  while (!s.remaining.length) {
    s.remaining = s.order.filter((id) => {
      if (!s.advances[id]) return true;
      s.advances[id]--;
      return false;
    });
  }
}

export function allocate(state, days, people) {
  const s = structuredClone(state);
  const skipped = [];
  const slots = days.map((day, d) => {
    const assigned = [];
    const reason = (id) => {
      if (!canAE(id) || !people[id]?.ae || !people[id].active)
        return "Perfil no habilitado";
      if (day.status[id] !== "Disponible") return day.status[id];
      return "";
    };
    for (const kind of ["hospital", "cme"]) {
      const manual = kind === "hospital" ? day.ae : day.manualCME || [];
      const demand = kind === "hospital" ? day.evenings : day.cme || 0;
      for (const [id, count] of manual.entries()) {
        if (!count) continue;
        const why = reason(id);
        if (why) skipped.push({ day: d, person: id, reason: why });
        else
          for (let n = 0; n < count && n < 2; n++) {
            if (
              assigned.filter((a) => a.kind === kind).length >= demand ||
              assigned.some((a) => a.id === id && a.kind !== kind) ||
              (n && !day.doubleAE[id])
            ) {
              skipped.push({
                day: d,
                person: id,
                reason: "Revisa demanda o duplicidad",
              });
              break;
            }
            const slot = { kind, id, manual: true, missed: [] };
            assigned.push(slot);
            record(s, slot);
          }
      }
    }
    for (const kind of ["hospital", "cme"]) {
      const demand = kind === "hospital" ? day.evenings : day.cme || 0;
      for (
        let n = assigned.filter((a) => a.kind === kind).length;
        n < demand;
        n++
      ) {
        const slot = { kind, id: -1, manual: false, missed: [] };
        for (const id of priority(s)) {
          if (assigned.some((a) => a.id === id)) continue;
          const why = reason(id);
          if (!why) {
            slot.id = id;
            break;
          }
          skipped.push({ day: d, person: id, reason: why });
          slot.missed.push(id);
        }
        assigned.push(slot);
        record(s, slot);
      }
    }
    return assigned;
  });
  return {
    slots,
    skipped,
    cursor: s.order.indexOf(priority(s)[0]),
    afternoons: slots.map((day) => day.map((a) => a.id)),
  };
}
