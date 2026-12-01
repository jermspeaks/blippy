import type { NextConfig } from "next";
import { initOpenNextCloudflareForDev } from "@opennextjs/cloudflare";

const nextConfig: NextConfig = {
  /* config options here */
};

export default nextConfig;

// Makes D1/other bindings available to `next dev` via local Wrangler state.
initOpenNextCloudflareForDev();
