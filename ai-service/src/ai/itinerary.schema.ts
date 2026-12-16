import { z } from 'zod';

export const itineraryRequestSchema = z.object({
  destination: z.string().trim().min(2).max(60),
  nights: z.number().int().min(1).max(30),
  /** Optional trip budget in TND; the effective budget is min(budget, wallet balance). */
  budgetTND: z.number().positive().optional(),
  preferences: z.string().trim().max(500).optional(),
  userId: z.number().int().positive().optional(),
});
export type ItineraryRequest = z.infer<typeof itineraryRequestSchema>;

const daySchema = z.object({
  day: z.number().int().min(1).describe('1-based day number'),
  title: z.string().min(1).describe('Short theme of the day'),
  activities: z.array(z.string().min(1)).min(1).max(8).describe('Concrete activities in chronological order'),
  estimatedCost: z.number().min(0).describe('Estimated activity/meal/transport spend for the day in TND (excluding hotel)'),
});

/**
 * Shape the LLM must produce (sent to Gemini as a JSON schema by generateObject).
 * Kept free of cross-field refinements, which JSON schema cannot express.
 */
export const itineraryGenerationSchema = z.object({
  destination: z.string().min(1),
  hotelId: z.number().int().positive().describe('id of the chosen hotel, taken from the provided list'),
  hotelName: z.string().min(1),
  nights: z.number().int().min(1),
  totalCostTND: z.number().min(0).describe('Hotel cost: price_per_night x nights'),
  withinBudget: z.boolean(),
  policyViolationReason: z
    .string()
    .nullable()
    .describe('null when the trip complies with the travel policy and budget, otherwise the reason'),
  days: z.array(daySchema).min(1).max(31),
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
  return itineraryGenerationSchema.strict().superRefine((it, ctx) => {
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

export type Itinerary = z.infer<typeof itineraryGenerationSchema>;

export const round2 = (n: number) => Math.round(n * 100) / 100;
