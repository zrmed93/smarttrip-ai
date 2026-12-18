import { z } from 'zod';

/** Strict: unknown fields are rejected (400). Free text is bounded and later wrapped as untrusted data. */
export const itineraryRequestSchema = z
  .object({
    destination: z
      .string()
      .trim()
      .min(2)
      .max(60)
      .regex(/^[\p{L}\p{M}\s'.-]+$/u, 'letters, spaces, apostrophes, dots and hyphens only'),
    nights: z.number().int().min(1).max(30),
    /** Optional trip budget in TND; the effective budget is min(budget, wallet balance). */
    budgetTND: z.number().positive().max(1_000_000).optional(),
    preferences: z.string().trim().max(500).optional(),
    userId: z.number().int().positive().optional(),
  })
  .strict();
export type ItineraryRequest = z.infer<typeof itineraryRequestSchema>;

/**
 * Shape the LLM must produce (sent to Gemini as a JSON schema by generateObject).
 * Deliberately free of bounds: Gemini 3.x rejects schemas with many numeric/array limits
 * ("too many states for serving"), and zod's .int() alone emits +/-2^53 bounds.
 * enforceRules() normalises the draft and itineraryResponseSchema() validates the strict contract.
 */
const generationDaySchema = z.object({
  day: z.number().describe('1-based day number'),
  title: z.string().describe('Short theme of the day'),
  activities: z.array(z.string()).describe('3 to 6 concrete activities in chronological order'),
  estimatedCost: z.number().describe('Estimated activity/meal/transport spend for the day in TND (excluding hotel)'),
});

export const itineraryGenerationSchema = z.object({
  destination: z.string(),
  hotelId: z.number().describe('id of the chosen hotel, taken from the provided list'),
  hotelName: z.string(),
  nights: z.number(),
  totalCostTND: z.number().describe('Hotel cost: price_per_night x nights'),
  withinBudget: z.boolean(),
  policyViolationReason: z
    .string()
    .nullable()
    .describe('null when the trip complies with the travel policy and budget, otherwise the reason'),
  days: z.array(generationDaySchema),
});
export type ItineraryDraft = z.infer<typeof itineraryGenerationSchema>;

/** Strict contract returned to the frontend (mirrored in frontend/src/app/core/models.ts). */
/** Output limits (OWASP LLM05): model text is length-capped and control characters are stripped in enforceRules. */
export const MAX_TITLE_CHARS = 120;
export const MAX_ACTIVITY_CHARS = 200;
export const MAX_REASON_CHARS = 500;

const daySchema = z
  .object({
    day: z.number().int().min(1),
    title: z.string().min(1).max(MAX_TITLE_CHARS),
    activities: z.array(z.string().min(1).max(MAX_ACTIVITY_CHARS)).min(1).max(8),
    estimatedCost: z.number().min(0).max(1_000_000),
  })
  .strict();

const itineraryContractSchema = z.object({
  destination: z.string().min(1).max(60),
  hotelId: z.number().int().positive(),
  hotelName: z.string().min(1).max(120),
  nights: z.number().int().min(1).max(30),
  totalCostTND: z.number().min(0),
  withinBudget: z.boolean(),
  policyViolationReason: z.string().max(MAX_REASON_CHARS).nullable(),
  days: z.array(daySchema).min(1).max(30),
});

export interface ItineraryRules {
  pricePerNight: number;
  effectiveBudget: number;
  /** Nightly cap extracted from the policy, when known. */
  policyNightlyCap: number | null;
}

/**
 * Strict response contract returned to the frontend: the generation shape plus
 * cross-field business rules (cost arithmetic, budget and policy consistency, day numbering).
 */
export function itineraryResponseSchema(rules: ItineraryRules) {
  return itineraryContractSchema.strict().superRefine((it, ctx) => {
    const expectedCost = round2(rules.pricePerNight * it.nights);
    if (Math.abs(it.totalCostTND - expectedCost) > 0.01) {
      ctx.addIssue({ code: 'custom', path: ['totalCostTND'], message: `must equal pricePerNight x nights (${expectedCost})` });
    }
    const fits = it.totalCostTND <= rules.effectiveBudget;
    if (it.withinBudget !== fits) {
      ctx.addIssue({ code: 'custom', path: ['withinBudget'], message: `must be ${fits} for budget ${rules.effectiveBudget} TND` });
    }
    const overCap = rules.policyNightlyCap !== null && rules.pricePerNight > rules.policyNightlyCap;
    if ((!fits || overCap) && !it.policyViolationReason) {
      ctx.addIssue({ code: 'custom', path: ['policyViolationReason'], message: 'required when over budget or over the policy cap' });
    }
    if (it.days.length !== it.nights) {
      ctx.addIssue({ code: 'custom', path: ['days'], message: `must contain exactly ${it.nights} days` });
    }
    it.days.forEach((d, i) => {
      if (d.day !== i + 1) ctx.addIssue({ code: 'custom', path: ['days', i, 'day'], message: `expected ${i + 1}` });
    });
  });
}

export type Itinerary = z.infer<typeof itineraryContractSchema>;

export const round2 = (n: number) => Math.round(n * 100) / 100;
