import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type, type Static } from "typebox";
import { Check } from "typebox/value";

const money = Type.Number({ minimum: 0, maximum: 1_000_000 });
const seconds = Type.Number({ minimum: 0.001, maximum: 600 });
const name = Type.String({ minLength: 1, maxLength: 100, pattern: "\\S" });
const currency = Type.String({ pattern: "^[A-Z]{3}$", description: "Use a single currency such as CNY or USD. Supply the prices and any currency conversions." });
const billingSeconds = Type.Number({ minimum: 0.001, maximum: 86_400 });
const billing = Type.Union([
  Type.Object({ unit: Type.Literal("attempt"), rate: money }, { additionalProperties: false }),
  Type.Object({ unit: Type.Literal("second"), rate: money, billedSeconds: billingSeconds,
    minimumSeconds: Type.Optional(billingSeconds), incrementSeconds: Type.Optional(billingSeconds) }, { additionalProperties: false }),
  Type.Object({ unit: Type.Literal("gpuHour"), rate: money, renderSeconds: billingSeconds }, { additionalProperties: false }),
]);
const budgetRequest = Type.Object({
  currency, fixedCost: Type.Optional(money), budget: Type.Optional(money),
  groups: Type.Array(Type.Object({ label: name, shots: Type.Integer({ minimum: 1, maximum: 1000 }), usableSeconds: seconds,
    passRate: Type.Number({ minimum: 0, maximum: 1 }), maxAttempts: Type.Integer({ minimum: 1, maximum: 30 }), billing,
  }, { additionalProperties: false }), { minItems: 1, maxItems: 60 }),
}, { additionalProperties: false });
const trialsRequest = Type.Object({
  currency,
  attempts: Type.Array(Type.Object({
    caseId: name, route: name, outcome: Type.Union([Type.Literal("accepted"), Type.Literal("rejected"), Type.Literal("failed")]),
    usableSeconds: Type.Optional(seconds), cost: Type.Optional(money),
  }, { additionalProperties: false }), { minItems: 1, maxItems: 300 }),
}, { additionalProperties: false });
type Trial = Static<typeof trialsRequest>["attempts"][number];
const rounded = (amount: number) => Number(amount.toFixed(8));

export function createFilmCostTools(): ToolDefinition[] {
  return [defineTool({
    name: "estimate_shot_budget", label: "Estimate shot budget",
    description: "Use supplied prices, success rates and retry limits to estimate shot and episode costs. Takes one currency and per-attempt, billed-second, or GPU-hour pricing. Returns expected spending and the full retry cap. Never submits a provider request.",
    parameters: budgetRequest,
    execute: async (_id, input, signal) => {
      signal?.throwIfAborted();
      return result(estimate(input));
    },
  }), defineTool({
    name: "compare_shot_trials", label: "Compare shot trials",
    description: "Compare supplied trial observations by route. Use the same case ID only for the same shot, reference version and acceptance rules. Failed attempts count. An omitted cost stays unknown and a confirmed free attempt is zero.",
    parameters: trialsRequest,
    execute: async (_id, input, signal) => {
      signal?.throwIfAborted();
      return result(compare(input));
    },
  })];
}

function result(details: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(details) }], details };
}

function estimate(input: Static<typeof budgetRequest>) {
  if (!Check(budgetRequest, input)) throw new Error("Provide a valid currency, shot groups, billing rates, and retry counts.");
  const labels = new Set<string>();
  const fixed = input.fixedCost ?? 0;
  const totals = { expectedSpend: fixed, maxSpend: fixed, expectedUsableSeconds: 0, expectedUnfilledShots: 0 };
  const groups = input.groups.map((group) => {
    const label = group.label.trim();
    if (labels.has(label)) throw new Error(`Duplicate group name: ${label}`);
    labels.add(label);
    const cost = perAttempt(group.billing);
    const miss = 1 - group.passRate;
    const success = 1 - miss ** group.maxAttempts;
    let attempts = 0;
    for (let index = 0; index < group.maxAttempts; index++) attempts += miss ** index;
    const expectedSpend = group.shots * cost.price * attempts;
    const maxSpend = group.shots * cost.price * group.maxAttempts;
    const unfilledShots = group.shots * (1 - success);
    totals.expectedSpend += expectedSpend;
    totals.maxSpend += maxSpend;
    totals.expectedUsableSeconds += group.shots * group.usableSeconds * success;
    totals.expectedUnfilledShots += unfilledShots;
    return { label, shots: group.shots, billedSeconds: cost.billedSeconds, costPerAttempt: rounded(cost.price),
      expectedAttemptsPerShot: rounded(attempts), passWithinCap: rounded(success), expectedSpend: rounded(expectedSpend), maxSpend: rounded(maxSpend), expectedUnfilledShots: rounded(unfilledShots) };
  });
  return {
    currency: input.currency, groups, fixedCost: fixed, budget: input.budget ?? null,
    expectedSpend: rounded(totals.expectedSpend), maxSpend: rounded(totals.maxSpend),
    expectedUsableSeconds: rounded(totals.expectedUsableSeconds), expectedUnfilledShots: rounded(totals.expectedUnfilledShots),
    modeledCostPerExpectedUsableSecond: totals.expectedUsableSeconds ? rounded(totals.expectedSpend / totals.expectedUsableSeconds) : null,
    expectedHeadroom: input.budget === undefined ? null : rounded(input.budget - totals.expectedSpend),
    cappedHeadroom: input.budget === undefined ? null : rounded(input.budget - totals.maxSpend),
    assumption: "Each shot stops at its first accepted result. The model assumes independent attempts with a stable group pass rate and a charge for each attempt.",
  };
}

function perAttempt(rate: Static<typeof billing>): { price: number; billedSeconds: number | null } {
  if (rate.unit === "attempt") return { price: rate.rate, billedSeconds: null };
  if (rate.unit === "gpuHour") return { price: rate.rate * rate.renderSeconds / 3600, billedSeconds: null };
  const duration = Math.max(rate.billedSeconds, rate.minimumSeconds ?? 0);
  // Avoid rounding an exact billable multiple up because of binary floating point.
  const billedSeconds = rate.incrementSeconds ? rounded(Math.ceil(duration / rate.incrementSeconds - 1e-10) * rate.incrementSeconds) : duration;
  return { price: billedSeconds * rate.rate, billedSeconds };
}

function compare(input: Static<typeof trialsRequest>) {
  if (!Check(trialsRequest, input)) throw new Error("Provide a valid currency and at least one trial observation.");
  const byRoute = new Map<string, Trial[]>();
  for (const attempt of input.attempts) {
    if (attempt.outcome === "accepted" && attempt.usableSeconds === undefined) throw new Error("Accepted trials need their usable duration.");
    const route = attempt.route.trim();
    const rows = byRoute.get(route) ?? [];
    rows.push({ ...attempt, caseId: attempt.caseId.trim() });
    byRoute.set(route, rows);
  }
  const cases = [...byRoute.values()].map((rows) => new Set(rows.map((attempt) => attempt.caseId)));
  const matchedCases = cases.length > 1 ? [...cases[0]!].filter((id) => cases.every((set) => set.has(id))).sort() : [];
  const matched = new Set(matchedCases);
  return { currency: input.currency, matchedCaseCount: matched.size, matchedCases,
    results: [...byRoute].map(([route, rows]) => ({ route, all: summarize(rows), matched: matched.size ? summarize(rows.filter((attempt) => matched.has(attempt.caseId))) : null })),
  };
}

function summarize(rows: readonly Trial[]) {
  const accepted = rows.filter((attempt) => attempt.outcome === "accepted");
  const unknownCostCount = rows.filter((attempt) => attempt.cost === undefined).length;
  const knownSpend = rows.reduce((sum, attempt) => sum + (attempt.cost ?? 0), 0);
  const usableSeconds = accepted.reduce((sum, attempt) => sum + (attempt.usableSeconds ?? 0), 0);
  return { attempts: rows.length, accepted: accepted.length, failed: rows.filter((row) => row.outcome === "failed").length, passRate: rounded(accepted.length / rows.length),
    usableSeconds: rounded(usableSeconds), unknownCostCount, knownSpend: rounded(knownSpend),
    costPerUsableSecond: !unknownCostCount && usableSeconds > 0 ? rounded(knownSpend / usableSeconds) : null,
  };
}
