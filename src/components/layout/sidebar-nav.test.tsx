import { describe, it, expect, vi, beforeEach } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { AnchorHTMLAttributes } from "react";

const nav = vi.hoisted(() => ({
  pathname: "/",
  params: new URLSearchParams(),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useSearchParams: () => nav.params,
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

import { SidebarNav } from "./sidebar-nav";
import { useSidebarStore } from "@/stores/sidebar";
import type { SidebarSpace } from "@/lib/sidebar-spaces";

const spaces: SidebarSpace[] = [
  {
    id: "s1",
    name: "Books",
    kind: "book",
    topics: [
      { id: "g1", label: "Sci-fi" },
      { id: "g2", label: "History" },
    ],
  },
  { id: "s2", name: "Videos", kind: "video", topics: [] },
];

beforeEach(() => {
  cleanup();
  nav.pathname = "/";
  nav.params = new URLSearchParams();
  useSidebarStore.setState({ collapsed: false });
});

describe("SidebarNav", () => {
  it("expands spaces and then their topics", () => {
    render(<SidebarNav spaces={spaces} />);

    expect(screen.queryByRole("link", { name: "Books" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Expand spaces" }));
    expect(screen.getByRole("link", { name: "Books" })).toHaveAttribute(
      "href",
      "/spaces/s1"
    );
    // A space with no linked topics gets no expander.
    expect(
      screen.queryByRole("button", { name: /topics in Videos/ })
    ).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: "Show topics in Books" })
    );
    expect(screen.getByRole("link", { name: "Sci-fi" })).toHaveAttribute(
      "href",
      "/spaces/s1?group=g1"
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Hide topics in Books" })
    );
    expect(screen.queryByRole("link", { name: "Sci-fi" })).toBeNull();
  });

  it("opens the active space's branch and marks the active topic", () => {
    nav.pathname = "/spaces/s1";
    nav.params = new URLSearchParams("group=g2");
    render(<SidebarNav spaces={spaces} />);

    expect(screen.getByRole("link", { name: "History" })).toHaveAttribute(
      "aria-current",
      "page"
    );
    expect(screen.getByRole("link", { name: "Sci-fi" })).not.toHaveAttribute(
      "aria-current"
    );
    // The space link is not "current" while a topic inside it is.
    expect(screen.getByRole("link", { name: "Books" })).not.toHaveAttribute(
      "aria-current"
    );
  });

  it("hides the tree when the sidebar is collapsed", () => {
    useSidebarStore.setState({ collapsed: true });
    render(<SidebarNav spaces={spaces} />);

    expect(screen.queryByRole("link", { name: "Books" })).toBeNull();
    expect(screen.getByTitle("Spaces")).toHaveAttribute("href", "/spaces");
  });
});
