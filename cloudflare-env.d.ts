import type { Ai, D1Database, Fetcher } from "@cloudflare/workers-types";

/**
 * Hand-written instead of generated with `wrangler types`: the generated file
 * redefines DOM globals (Request/Response/Body) and breaks Next.js typing.
 */
declare global {
  interface CloudflareEnv {
    ASSETS: Fetcher;
    DB: D1Database;
    /** Optional: enable Workers AI later without changing the binding name. */
    AI?: Ai;
  }
}

export {};
