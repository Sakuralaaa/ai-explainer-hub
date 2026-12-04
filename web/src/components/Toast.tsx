import { CheckCircle2, Info, X, XCircle } from "lucide-react";
import type { ToastItem } from "../types";

export function ToastStack({
  items,
  onDismiss,
}: {
  items: ToastItem[];
  onDismiss: (id: string) => void;
}) {
  if (items.length === 0) return null;
  return (
    <div className="fixed bottom-5 right-5 z-[70] flex flex-col gap-2 max-w-sm w-full pointer-events-none px-4 sm:px-0">
      {items.map((t) => (
        <div
          key={t.id}
          className="pointer-events-auto studio-elevated rounded-xl px-3.5 py-2.5 flex items-center gap-2.5 text-xs shadow-lg"
        >
          {t.kind === "success" && <CheckCircle2 className="h-4 w-4 text-emerald-500 shrink-0" />}
          {t.kind === "error" && <XCircle className="h-4 w-4 text-rose-500 shrink-0" />}
          {t.kind === "info" && <Info className="h-4 w-4 text-sky-500 shrink-0" />}
          <span className="flex-1 font-medium leading-snug">{t.message}</span>
          <button
            onClick={() => onDismiss(t.id)}
            className="text-[var(--text-muted)] hover:text-[var(--text-primary)] p-0.5"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}
