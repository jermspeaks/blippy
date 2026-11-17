"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { BookOpen, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { setBookReadingStatus } from "@/actions/book-reading";
import { parseAuthors } from "@/components/book-card";
import type { Blip, BookDetails, ReadingStatus } from "@/db/schema";

const actions: Record<ReadingStatus, { to: ReadingStatus; label: string }[]> = {
  unread: [
    { to: "reading", label: "Start reading" },
    { to: "archived", label: "Archive" },
  ],
  reading: [
    { to: "read", label: "Mark read" },
    { to: "unread", label: "Back to want to read" },
  ],
  read: [{ to: "unread", label: "Read again" }],
  archived: [{ to: "unread", label: "Restore" }],
};

export function ShelfBook({
  blip,
  book,
  status,
}: {
  blip: Blip;
  book: BookDetails | null;
  status: ReadingStatus;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [coverFailed, setCoverFailed] = useState(false);
  const heading = blip.title ?? blip.content.slice(0, 120);
  const authors = parseAuthors(book?.authors);

  function move(to: ReadingStatus) {
    startTransition(async () => {
      const r = await setBookReadingStatus(blip.id, to);
      if (!r.ok) toast.error(r.error);
      router.refresh();
    });
  }

  return (
    <article className="bg-card flex gap-3 rounded-xl border p-3">
      {blip.imageUrl && !coverFailed ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={blip.imageUrl}
          alt={`Cover of ${heading}`}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setCoverFailed(true)}
          className="bg-muted h-28 w-[4.5rem] shrink-0 rounded object-cover"
        />
      ) : (
        <div className="bg-muted text-muted-foreground flex h-28 w-[4.5rem] shrink-0 items-center justify-center rounded">
          <BookOpen className="size-6" />
        </div>
      )}
      <div className="min-w-0 flex-1 space-y-1">
        <h3 className="line-clamp-2 leading-snug font-medium">{heading}</h3>
        {authors.length > 0 && (
          <p className="text-muted-foreground line-clamp-1 text-sm">{authors.join(", ")}</p>
        )}
        <div className="flex flex-wrap items-center gap-1 pt-1">
          {actions[status].map((a) => (
            <Button key={a.to} variant="outline" size="sm" disabled={pending} onClick={() => move(a.to)}>
              {a.label}
            </Button>
          ))}
          {blip.url && (
            <a
              href={blip.url}
              target="_blank"
              rel="noopener noreferrer"
              className="text-muted-foreground inline-flex items-center gap-1 px-2 text-xs hover:underline"
            >
              <ExternalLink className="size-3" />
              Open
            </a>
          )}
        </div>
      </div>
    </article>
  );
}
