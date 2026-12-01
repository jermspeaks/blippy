"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import {
  BookMarked,
  ChevronRight,
  LayoutDashboard,
  Layers,
  PanelLeft,
  PanelLeftClose,
  PlusCircle,
  Route,
  Settings,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useSidebarStore } from "@/stores/sidebar";
import { Button } from "@/components/ui/button";
import type { SidebarSpace } from "@/lib/sidebar-spaces";

const beforeSpaces = [
  { href: "/", label: "Feed", icon: LayoutDashboard },
  { href: "/capture", label: "Capture", icon: PlusCircle },
];

const afterSpaces = [
  { href: "/reading", label: "Reading", icon: BookMarked },
  { href: "/routing", label: "Routing", icon: Route },
  { href: "/settings", label: "Settings", icon: Settings },
];

type NavItemProps = {
  href: string;
  label: string;
  icon: LucideIcon;
  active: boolean;
  collapsed: boolean;
};

function NavItem({ href, label, icon: Icon, active, collapsed }: NavItemProps) {
  return (
    <Link
      href={href}
      title={collapsed ? label : undefined}
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex items-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition-colors",
        active
          ? "bg-sidebar-accent text-sidebar-accent-foreground"
          : "text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
        collapsed && "justify-center px-2"
      )}
    >
      <Icon className="size-4 shrink-0" aria-hidden />
      {!collapsed && <span>{label}</span>}
    </Link>
  );
}

export function SidebarNav({ spaces }: { spaces: SidebarSpace[] }) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const collapsed = useSidebarStore((s) => s.collapsed);
  const toggle = useSidebarStore((s) => s.toggle);

  const isActive = (href: string) =>
    pathname === href || (href !== "/" && pathname.startsWith(href));

  const activeSpaceId =
    spaces.find((space) => pathname === `/spaces/${space.id}`)?.id ?? null;
  const activeTopicId = searchParams.get("group");

  const [spacesOpen, setSpacesOpen] = useState(() =>
    pathname.startsWith("/spaces")
  );
  // The active space's topics show by default; the user can hide them. Other
  // spaces open when the user asks. No effect needed to follow the route.
  const [openedSpaceIds, setOpenedSpaceIds] = useState<string[]>([]);
  const [closedSpaceIds, setClosedSpaceIds] = useState<string[]>([]);
  const isSpaceOpen = (id: string) =>
    openedSpaceIds.includes(id) ||
    (id === activeSpaceId && !closedSpaceIds.includes(id));

  function toggleSpace(id: string) {
    if (isSpaceOpen(id)) {
      setClosedSpaceIds((ids) => (ids.includes(id) ? ids : [...ids, id]));
      setOpenedSpaceIds((ids) => ids.filter((x) => x !== id));
    } else {
      setOpenedSpaceIds((ids) => (ids.includes(id) ? ids : [...ids, id]));
      setClosedSpaceIds((ids) => ids.filter((x) => x !== id));
    }
  }

  return (
    <aside
      className={cn(
        "border-sidebar-border bg-sidebar flex h-full flex-col border-r transition-[width]",
        collapsed ? "w-14" : "w-56"
      )}
    >
      <div className="border-sidebar-border flex h-14 items-center justify-between border-b px-2">
        {!collapsed && (
          <Link
            href="/"
            className="text-sidebar-foreground truncate font-semibold"
          >
            Blippy
          </Link>
        )}
        <Button
          variant="ghost"
          size="icon"
          onClick={toggle}
          className="text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground shrink-0"
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        >
          {collapsed ? (
            <PanelLeft className="size-4" />
          ) : (
            <PanelLeftClose className="size-4" />
          )}
        </Button>
      </div>
      <nav
        className="flex flex-1 flex-col gap-1 overflow-y-auto p-2"
        aria-label="Main navigation"
      >
        {beforeSpaces.map((item) => (
          <NavItem
            key={item.href}
            {...item}
            active={isActive(item.href)}
            collapsed={collapsed}
          />
        ))}

        <div>
          <div
            className={cn(
              "flex items-center rounded-md transition-colors",
              isActive("/spaces")
                ? "bg-sidebar-accent text-sidebar-accent-foreground"
                : "text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
            )}
          >
            <Link
              href="/spaces"
              title={collapsed ? "Spaces" : undefined}
              aria-current={pathname === "/spaces" ? "page" : undefined}
              className={cn(
                "flex min-w-0 flex-1 items-center gap-2 py-2 text-sm font-medium",
                collapsed ? "justify-center px-2" : "pl-3"
              )}
            >
              <Layers className="size-4 shrink-0" aria-hidden />
              {!collapsed && <span className="truncate">Spaces</span>}
            </Link>
            {!collapsed && spaces.length > 0 && (
              <button
                type="button"
                onClick={() => setSpacesOpen((open) => !open)}
                aria-expanded={spacesOpen}
                aria-label={spacesOpen ? "Collapse spaces" : "Expand spaces"}
                className="text-sidebar-foreground/60 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground mr-1 rounded p-1 transition-colors"
              >
                <ChevronRight
                  className={cn(
                    "size-3.5 transition-transform",
                    spacesOpen && "rotate-90"
                  )}
                  aria-hidden
                />
              </button>
            )}
          </div>

          {!collapsed && spacesOpen && (
            <ul className="mt-0.5 space-y-0.5">
              {spaces.length === 0 ? (
                <li className="text-muted-foreground py-1 pr-2 pl-8 text-xs">
                  No spaces yet
                </li>
              ) : (
                spaces.map((space) => {
                  const spaceHref = `/spaces/${space.id}`;
                  const spaceActive = pathname === spaceHref;
                  const isOpen = isSpaceOpen(space.id);
                  const hasTopics = space.topics.length > 0;
                  const activeTopic = spaceActive
                    ? space.topics.find((t) => t.id === activeTopicId)
                    : undefined;
                  return (
                    <li key={space.id}>
                      <div
                        className={cn(
                          "flex items-center rounded-md transition-colors",
                          spaceActive
                            ? "bg-sidebar-accent text-sidebar-accent-foreground"
                            : "text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
                        )}
                      >
                        <Link
                          href={spaceHref}
                          title={space.name}
                          aria-current={
                            spaceActive && !activeTopic ? "page" : undefined
                          }
                          className="min-w-0 flex-1 truncate py-1.5 pr-1 pl-8 text-sm"
                        >
                          {space.name}
                        </Link>
                        {hasTopics && (
                          <button
                            type="button"
                            onClick={() => toggleSpace(space.id)}
                            aria-expanded={isOpen}
                            aria-label={`${isOpen ? "Hide" : "Show"} topics in ${space.name}`}
                            className="text-sidebar-foreground/60 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground mr-1 rounded p-1 transition-colors"
                          >
                            <ChevronRight
                              className={cn(
                                "size-3.5 transition-transform",
                                isOpen && "rotate-90"
                              )}
                              aria-hidden
                            />
                          </button>
                        )}
                      </div>
                      {hasTopics && isOpen && (
                        <ul className="mt-0.5 space-y-0.5">
                          {space.topics.map((topic) => {
                            const topicActive =
                              spaceActive && activeTopic?.id === topic.id;
                            return (
                              <li key={topic.id}>
                                <Link
                                  href={`${spaceHref}?group=${topic.id}`}
                                  title={topic.label}
                                  aria-current={
                                    topicActive ? "page" : undefined
                                  }
                                  className={cn(
                                    "block truncate rounded-md py-1 pr-2 pl-12 text-xs transition-colors",
                                    topicActive
                                      ? "bg-sidebar-accent text-sidebar-accent-foreground font-medium"
                                      : "text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
                                  )}
                                >
                                  {topic.label}
                                </Link>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </li>
                  );
                })
              )}
            </ul>
          )}
        </div>

        {afterSpaces.map((item) => (
          <NavItem
            key={item.href}
            {...item}
            active={isActive(item.href)}
            collapsed={collapsed}
          />
        ))}
      </nav>
    </aside>
  );
}
