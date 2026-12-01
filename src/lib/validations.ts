import { z } from "zod";
import { blipStatuses } from "@/db/schema";

export const createBlipSchema = z.object({
  content: z.string().min(1, "Content is required").max(10000),
});

export const updateBlipSchema = z.object({
  content: z.string().min(1, "Content is required").max(10000).optional(),
  status: z.enum(blipStatuses).optional(),
});

export const snoozeBlipSchema = z.object({
  nextReviewAt: z.coerce.date(),
});

/** URLs accepted by the agent import API (SSRF-checked later for OG fetch only). */
const httpUrl = z
  .string()
  .url()
  .refine((value) => /^https?:\/\//i.test(value), "Only http(s) URLs are supported");

export const importItemSchema = z.object({
  /** Caller-supplied id makes retries idempotent. Omit to derive one from the URL. */
  id: z.string().uuid().optional(),
  url: httpUrl,
  title: z.string().min(1).max(300).optional(),
  summary: z.string().max(2000).optional().nullable(),
  content: z.string().min(1).max(10000).optional(),
  group: z.string().min(1).max(120).optional(),
  space: z.string().min(1).max(120).optional(),
  imageUrl: httpUrl.optional().nullable(),
  siteName: z.string().max(120).optional().nullable(),
});

export const importOptionsSchema = z
  .object({
    /** Fetch OG metadata from the URL. Off by default: costs a subrequest. */
    fetchMetadata: z.boolean().default(false),
    /** Ask the configured LLM to organize the links. Off by default: costs money. */
    organize: z.boolean().default(false),
  })
  .default({ fetchMetadata: false, organize: false });

export const importBatchSchema = z.object({
  items: z.array(importItemSchema).min(1).max(100),
  options: importOptionsSchema,
});

export type CreateBlipInput = z.infer<typeof createBlipSchema>;
export type UpdateBlipInput = z.infer<typeof updateBlipSchema>;
export type SnoozeBlipInput = z.infer<typeof snoozeBlipSchema>;
export type ImportItemInput = z.infer<typeof importItemSchema>;
export type ImportOptionsInput = z.infer<typeof importOptionsSchema>;
export type ImportBatchInput = z.infer<typeof importBatchSchema>;
