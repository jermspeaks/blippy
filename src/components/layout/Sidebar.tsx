import { connection } from "next/server";
import { listSidebarSpaces } from "@/actions/spaces";
import { SidebarNav } from "@/components/layout/sidebar-nav";

/**
 * Sidebar shell with the spaces tree. `connection()` keeps the SQLite read out
 * of prerendering, so every request sees the current spaces and topics.
 */
export async function Sidebar() {
  await connection();
  const spaces = await listSidebarSpaces();
  return <SidebarNav spaces={spaces} />;
}
