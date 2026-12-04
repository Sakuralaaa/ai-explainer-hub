import { Fragment } from "react";
import { ChevronRight } from "lucide-react";

export interface Crumb {
  label: string;
  href?: string;
}

/** 项目 / 项目名 / 第N期 — the last crumb is the current page. */
export function Breadcrumbs({ items }: { items: Crumb[] }) {
  return (
    <nav aria-label="位置" className="flex min-w-0 items-center gap-1 text-sm text-[var(--text-muted)]">
      {items.map((c, i) => (
        <Fragment key={i}>
          {i > 0 && <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-60" />}
          {c.href && i < items.length - 1 ? (
            <a href={c.href} className="truncate hover:text-[var(--text-primary)]">
              {c.label}
            </a>
          ) : (
            <span aria-current="page" className="truncate text-[var(--text-secondary)]">
              {c.label}
            </span>
          )}
        </Fragment>
      ))}
    </nav>
  );
}
