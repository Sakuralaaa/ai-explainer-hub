export interface TabItem<T extends string> {
  id: T;
  label: string;
  badge?: number;
}

export function Tabs<T extends string>({
  items,
  value,
  onChange,
}: {
  items: TabItem<T>[];
  value: T;
  onChange: (id: T) => void;
}) {
  return (
    <div role="tablist" className="flex gap-1 overflow-x-auto border-b border-[var(--border)]">
      {items.map((t) => {
        const active = t.id === value;
        return (
          <button
            key={t.id}
            role="tab"
            aria-selected={active}
            onClick={() => onChange(t.id)}
            className={`relative -mb-px inline-flex h-11 shrink-0 items-center gap-1.5 border-b-2 px-3 text-sm font-medium transition-colors cursor-pointer ${
              active
                ? "border-[var(--accent)] text-[var(--text-primary)]"
                : "border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
          >
            {t.label}
            {!!t.badge && (
              <span className="rounded-full bg-[var(--accent-soft)] px-1.5 text-[11px] leading-5 text-[var(--accent)]">{t.badge}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
