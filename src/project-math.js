// ESTIMATOR HUB — Phase 3 deterministic project-execution math.
// Pure functions, no AI, no invented figures: every number comes from
// records the user entered. Only APPROVED change orders change the contract
// value; holdback is a straight percentage of earned value.
const num = (v) => Number(v) || 0;

export function changeOrderTotals(cos) {
  const sum = (status) =>
    cos.filter((c) => c.data.status === status).reduce((a, c) => a + num(c.data.amount), 0);
  return {
    approved: sum("Approved"),
    pending: sum("Pending"),
    rejected: sum("Rejected"),
    draft: sum("Draft"),
    count: cos.length,
  };
}

export function contractValue(project, cos) {
  return num(project.data.budget) + changeOrderTotals(cos).approved;
}

// Schedule of values: each line has scheduledValue and percentComplete
// (0-100, user-entered). Earned = scheduled * % complete. Holdback
// (retainage) is withheld from earned; previously billed is tracked per
// line so "current due" never double-bills.
export function sovTotals(lines, holdbackPct) {
  let scheduled = 0, earned = 0, previouslyBilled = 0;
  for (const l of lines) {
    const sv = num(l.data.scheduledValue);
    const pct = Math.min(100, Math.max(0, num(l.data.percentComplete)));
    scheduled += sv;
    earned += (sv * pct) / 100;
    previouslyBilled += num(l.data.previouslyBilled);
  }
  const holdback = (earned * num(holdbackPct)) / 100;
  const netEarned = earned - holdback;
  return {
    scheduled,
    earned,
    holdback,
    netEarned,
    previouslyBilled,
    currentDue: netEarned - previouslyBilled,
    balanceToFinish: scheduled - earned,
    percentComplete: scheduled > 0 ? (earned / scheduled) * 100 : 0,
  };
}

export function jobCostTotals(lines) {
  let budget = 0, committed = 0, actual = 0;
  const byCategory = {};
  for (const l of lines) {
    budget += num(l.data.budget);
    committed += num(l.data.committed);
    actual += num(l.data.actual);
    const cat = l.data.category || "Other";
    byCategory[cat] = byCategory[cat] || { budget: 0, committed: 0, actual: 0 };
    byCategory[cat].budget += num(l.data.budget);
    byCategory[cat].committed += num(l.data.committed);
    byCategory[cat].actual += num(l.data.actual);
  }
  return {
    budget, committed, actual,
    variance: budget - actual,
    remaining: budget - Math.max(committed, actual),
    percentSpent: budget > 0 ? (actual / budget) * 100 : 0,
    byCategory,
  };
}

export function scheduleSummary(tasks, todayIso) {
  const done = tasks.filter((t) => t.data.status === "Complete").length;
  const overdue = tasks.filter(
    (t) => t.data.status !== "Complete" && t.data.finish && t.data.finish < todayIso
  ).length;
  const inProgress = tasks.filter((t) => t.data.status === "In progress").length;
  return { total: tasks.length, done, inProgress, overdue };
}

export function submittalSummary(subs) {
  const count = (s) => subs.filter((x) => x.data.status === s).length;
  return {
    total: subs.length,
    draft: count("Draft"),
    submitted: count("Submitted"),
    approved: count("Approved"),
    approvedAsNoted: count("Approved as noted"),
    revise: count("Revise & resubmit"),
    rejected: count("Rejected"),
  };
}
