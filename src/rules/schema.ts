import * as z from "zod/v4";

export const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

/**
 * Personal rules used by check_red_flags. They live in a private JSON file OUTSIDE the repo
 * (see loadRules), because they describe the user's own situation (visa, home postcode, hours).
 * Every field has a default, so a missing file or a partial file still works.
 */
export const rulesSchema = z.strictObject({
  /** Only used to word commute reminders, e.g. "check the commute from <postcode>". Never sent anywhere. */
  homePostcode: z.string().min(1).optional(),

  /** True when the user needs an employer to sponsor, or to accept, their visa (placement search). */
  needsVisaSponsorship: z.boolean().default(true),

  /** Whole years the user has lived in the UK. Postings that need more are skipped. */
  ukResidencyYears: z.number().min(0).default(0),

  hasUkDrivingLicence: z.boolean().default(false),

  /**
   * Placement search: what a placement shorter than 12 months, or an internship, does.
   * "warn" gives CAUTION (a fallback, not a substitute for a full placement year); "note" keeps it OK.
   */
  shortPlacement: z.enum(["warn", "note"]).default("warn"),

  /** Picks the National Minimum Wage band. */
  ageBand: z.enum(["21+", "18-20", "under-18"]).default("21+"),

  /** From this date (YYYY-MM-DD) the 21+ band applies, whatever ageBand says. */
  turns21On: z.iso.date().optional(),

  /** Personal minimum (GBP per hour). It only raises the floor: the legal minimum for the band still applies when higher. */
  minHourlyWageGbp: z.number().positive().optional(),

  partTime: z
    .strictObject({
      /** Weekly hours the user is allowed to work. */
      maxHoursPerWeek: z.number().positive().default(20),
      /** Up to this many hours it is worth asking the employer to cap the contract at maxHoursPerWeek. */
      negotiableUpToHours: z.number().positive().default(25),
      /** Days the user can never work: a fixed shift on one of them is SKIP. */
      unavailableDays: z.array(z.enum(DAYS)).default([]),
      /** Days the user is not yet sure about: a fixed shift on one of them is CAUTION. */
      unconfirmedDays: z.array(z.enum(DAYS)).default([]),
    })
    .refine((p) => p.negotiableUpToHours >= p.maxHoursPerWeek, {
      message: "negotiableUpToHours must be at least maxHoursPerWeek",
    })
    .prefault({}),

  commute: z
    .strictObject({
      /** Limit when working in the office only a few days a week. */
      hybridMaxMinutes: z.number().positive().default(60),
      /** Up to this many office days a week counts as hybrid. */
      hybridMaxOfficeDays: z.number().int().min(1).max(7).default(3),
      /** Limit when working on site most of the week. */
      onsiteMaxMinutes: z.number().positive().default(30),
      /** A commute at or below this fraction of the limit counts as a bonus. */
      bonusFraction: z.number().min(0).max(1).default(0.5),
      /** What a commute above the limit does: warn, or skip. */
      overLimit: z.enum(["warn", "skip"]).default("warn"),
    })
    .prefault({}),
});

export type Rules = z.output<typeof rulesSchema>;

export function defaultRules(): Rules {
  return rulesSchema.parse({});
}
