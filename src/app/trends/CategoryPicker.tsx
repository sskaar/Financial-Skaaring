"use client";

import { usePathname, useRouter } from "next/navigation";
import { useTransition } from "react";
import type { GroupOption } from "@/server/budget/trends";

/** A group, or one line in a group, written as "Group" or "Group|Line" in the URL. */
export function CategoryPicker({
  groups,
  value,
  months,
}: {
  groups: GroupOption[];
  value: string;
  months: number;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();

  function choose(next: string) {
    const params = new URLSearchParams({ months: String(months), category: next });
    startTransition(() => router.replace(`${pathname}?${params.toString()}`, { scroll: false }));
  }

  return (
    <select
      aria-label="Category"
      className={`input w-full ${pending ? "opacity-70" : ""}`}
      value={value}
      onChange={(e) => choose(e.target.value)}
    >
      {groups.map((g) => (
        <optgroup key={g.name} label={g.name}>
          <option value={g.name}>All of {g.name}</option>
          {g.lines.map((line) => (
            <option key={line} value={`${g.name}|${line}`}>
              {line}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}
