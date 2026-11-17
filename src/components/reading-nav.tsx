import Link from "next/link";
import { cn } from "@/lib/utils";

/** Articles | Books switch shown at the top of the Reading pages. */
export function ReadingNav({ current }: { current: "articles" | "books" }) {
  const tabs = [
    { key: "articles", href: "/reading", label: "Articles" },
    { key: "books", href: "/reading/books", label: "Books" },
  ] as const;
  return (
    <nav className="mb-4 flex gap-1" aria-label="Reading section">
      {tabs.map((t) => (
        <Link
          key={t.key}
          href={t.href}
          className={cn(
            "rounded-md border px-3 py-1 text-sm",
            t.key === current ? "bg-muted font-medium" : "text-muted-foreground hover:bg-muted/50"
          )}
        >
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
