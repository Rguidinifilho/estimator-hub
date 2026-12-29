import assert from "node:assert";
import { changeOrderTotals, contractValue, sovTotals, jobCostTotals, scheduleSummary } from "../src/project-math.js";

const rec = (data) => ({ data });

// Change orders: only approved change the contract.
const cos = [rec({ status: "Approved", amount: 10000 }), rec({ status: "Pending", amount: 5000 }),
             rec({ status: "Rejected", amount: 3000 }), rec({ status: "Approved", amount: -2000 })];
assert.equal(changeOrderTotals(cos).approved, 8000);
assert.equal(changeOrderTotals(cos).pending, 5000);
assert.equal(contractValue(rec({ budget: 100000 }), cos), 108000);

// SOV + holdback: 10% holdback on earned, current due nets previous billing.
const sov = sovTotals([
  rec({ scheduledValue: 60000, percentComplete: 50, previouslyBilled: 20000 }),
  rec({ scheduledValue: 40000, percentComplete: 100, previouslyBilled: 36000 }),
  rec({ scheduledValue: 0, percentComplete: 150, previouslyBilled: 0 }), // pct clamped
], 10);
assert.equal(sov.scheduled, 100000);
assert.equal(sov.earned, 70000);
assert.equal(sov.holdback, 7000);
assert.equal(sov.netEarned, 63000);
assert.equal(sov.currentDue, 7000);
assert.equal(sov.balanceToFinish, 30000);
assert.equal(sov.percentComplete, 70);

// Empty SOV must not divide by zero.
assert.equal(sovTotals([], 10).percentComplete, 0);

// Job cost variance/remaining.
const jc = jobCostTotals([
  rec({ category: "Material", budget: 50000, committed: 48000, actual: 30000 }),
  rec({ category: "Labour", budget: 20000, committed: 0, actual: 22000 }),
]);
assert.equal(jc.budget, 70000);
assert.equal(jc.actual, 52000);
assert.equal(jc.variance, 18000);
assert.equal(jc.remaining, 18000);
assert.equal(jc.byCategory.Material.actual, 30000);

// Schedule overdue excludes complete tasks.
const sch = scheduleSummary([
  rec({ status: "Complete", finish: "2026-01-01" }),
  rec({ status: "In progress", finish: "2026-01-02" }),
  rec({ status: "Not started", finish: "2027-01-01" }),
], "2026-06-01");
assert.deepEqual(sch, { total: 3, done: 1, inProgress: 1, overdue: 1 });

console.log("project-math tests: all passed");
