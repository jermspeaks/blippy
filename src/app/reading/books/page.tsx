import Link from "next/link";
import { listShelfBooks, shelfCounts } from "@/actions/book-reading";
import { readingStatuses, type ReadingStatus } from "@/db/schema";
import { ReadingNav } from "@/components/reading-nav";
import { ShelfBook } from "@/components/shelf-book";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";

const labels: Record<ReadingStatus, string> = {
  unread: "Want to read",
  reading: "Reading",
  read: "Read",
  archived: "Archived",
};
const empty: Record<ReadingStatus, string> = {
  unread: "No books waiting. Books saved to your Books space show up here.",
  reading: "No book in progress.",
  read: "No books finished yet.",
  archived: "Nothing archived.",
};

export default async function BookShelfPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string }>;
}) {
  const raw = (await searchParams).status;
  const status = (readingStatuses as readonly string[]).includes(raw ?? "")
    ? (raw as ReadingStatus)
    : "unread";
  const [books, counts] = await Promise.all([listShelfBooks(status), shelfCounts()]);

  return (
    <div className="container mx-auto max-w-5xl px-8 py-8">
      <h1 className="mb-4 text-2xl font-semibold">Reading</h1>
      <ReadingNav current="books" />
      <nav className="mb-4 flex gap-1 border-b" aria-label="Book status">
        {readingStatuses.map((s) => (
          <Link
            key={s}
            href={s === "unread" ? "/reading/books" : `/reading/books?status=${s}`}
            className={cn(
              "-mb-px border-b-2 px-3 py-2 text-sm",
              s === status
                ? "border-primary font-medium"
                : "text-muted-foreground hover:text-foreground border-transparent"
            )}
          >
            {labels[s]}{" "}
            <span className="text-muted-foreground text-xs tabular-nums">{counts[s]}</span>
          </Link>
        ))}
      </nav>
      {books.length === 0 ? (
        <p className="text-muted-foreground">{empty[status]}</p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {books.map((b) => (
            <ShelfBook key={b.blip.id} blip={b.blip} book={b.book} status={b.status} />
          ))}
        </div>
      )}
      <p className="text-muted-foreground mt-6 text-sm">
        These are the books in your <Link href="/spaces" className="underline">Books space</Link>; managing them
        (editing details, returning to the feed) still happens there.
      </p>
    </div>
  );
}
