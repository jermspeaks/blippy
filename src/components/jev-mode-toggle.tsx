"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { saveJevMode, type JevMode } from "@/actions/settings";

export function JevModeToggle({ mode, hasKey }: { mode: JevMode; hasKey: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const next: JevMode = mode === "shadow" ? "off" : "shadow";
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button
        variant="outline"
        size="sm"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            const r = await saveJevMode(next);
            if (!r.ok) toast.error(r.error);
            else toast.success(next === "shadow" ? "Jev comparison on" : "Jev comparison off");
            router.refresh();
          })
        }
      >
        {mode === "shadow" ? "Turn off" : "Turn on"}
      </Button>
      <span className="text-muted-foreground text-sm">
        {mode === "off"
          ? "Off. Jev is not asked."
          : hasKey
            ? "On. Jev is asked about undecided links; its answer is logged only."
            : "On, but TYPESAFE_AI_API_KEY is not set, so Jev is not asked."}
      </span>
    </div>
  );
}
