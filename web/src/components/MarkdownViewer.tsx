import { useMemo, useState } from "react";
import { Check, Copy } from "lucide-react";

interface Section {
  heading: string;
  level: number;
  lines: string[];
}

function parseSections(md: string): Section[] {
  const sections: Section[] = [];
  let cur: Section = { heading: "", level: 0, lines: [] };
  for (const line of md.split(/\r?\n/)) {
    const m = line.match(/^(#{1,3})\s+(.+)$/);
    if (m) {
      if (cur.heading || cur.lines.some((l) => l.trim())) sections.push(cur);
      cur = { heading: m[2].trim(), level: m[1].length, lines: [] };
    } else {
      cur.lines.push(line);
    }
  }
  if (cur.heading || cur.lines.some((l) => l.trim())) sections.push(cur);
  return sections;
}

function renderInline(text: string): React.ReactNode {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith("`") && part.endsWith("`")) {
      return (
        <code
          key={idx}
          className="rounded px-1.5 py-0.5 font-mono text-[11px] bg-[var(--bg-subtle)] text-[var(--accent)]"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith("**") && part.endsWith("**")) {
      return (
        <strong key={idx} className="font-semibold text-[var(--text-primary)]">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <span key={idx}>{part}</span>;
  });
}

export function MarkdownViewer({
  content,
  sectionCopyable = false,
  onCopy,
}: {
  content: string;
  sectionCopyable?: boolean;
  onCopy?: (label: string) => void;
}) {
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const sections = useMemo(() => parseSections(content || ""), [content]);

  if (!content.trim()) {
    return (
      <div className="py-12 text-center text-xs text-[var(--text-muted)]">
        暂无内容，可切换到「源码编辑」模式编写。
      </div>
    );
  }

  function copySection(idx: number, sec: Section) {
    const body = sec.lines.join("\n").trim();
    navigator.clipboard.writeText(body);
    setCopiedIdx(idx);
    onCopy?.(sec.heading || "段落");
    setTimeout(() => setCopiedIdx(null), 1600);
  }

  return (
    <div className="space-y-4 text-[13px] leading-relaxed text-[var(--text-secondary)]">
      {sections.map((sec, idx) => {
        const bodyText = sec.lines.join("\n").trim();
        return (
          <div
            key={idx}
            className={
              sec.level >= 2
                ? "rounded-xl p-4 studio-subtle space-y-2"
                : "space-y-2"
            }
          >
            {sec.heading && (
              <div className="flex items-center justify-between gap-2">
                {sec.level === 1 ? (
                  <h2 className="text-base font-bold text-[var(--text-primary)]">{sec.heading}</h2>
                ) : (
                  <h3 className="text-xs font-bold uppercase tracking-wide text-[var(--text-primary)]">
                    {sec.heading}
                  </h3>
                )}
                {sectionCopyable && sec.level >= 2 && bodyText && (
                  <button
                    onClick={() => copySection(idx, sec)}
                    className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium studio-surface hover:border-[var(--border-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition cursor-pointer"
                  >
                    {copiedIdx === idx ? (
                      <>
                        <Check className="h-3 w-3 text-emerald-500" />
                        已复制
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" />
                        复制本段
                      </>
                    )}
                  </button>
                )}
              </div>
            )}

            <div className="space-y-1.5">
              {sec.lines.map((raw, li) => {
                const trimmed = raw.trim();
                if (!trimmed) return <div key={li} className="h-1" />;
                if (trimmed.startsWith("- [ ] ") || trimmed.startsWith("- [x] ")) {
                  const checked = trimmed.startsWith("- [x] ");
                  return (
                    <div key={li} className="flex items-start gap-2">
                      <span
                        className={`mt-1 h-3.5 w-3.5 rounded border flex items-center justify-center text-[10px] shrink-0 ${
                          checked
                            ? "bg-emerald-500 border-emerald-500 text-white"
                            : "border-[var(--border-strong)]"
                        }`}
                      >
                        {checked ? "✓" : ""}
                      </span>
                      <span>{renderInline(trimmed.slice(6))}</span>
                    </div>
                  );
                }
                if (trimmed.startsWith("- ") || trimmed.startsWith("* ")) {
                  return (
                    <div key={li} className="flex items-start gap-2 pl-1">
                      <span className="mt-2 h-1.5 w-1.5 rounded-full bg-[var(--accent)] shrink-0" />
                      <span>{renderInline(trimmed.slice(2))}</span>
                    </div>
                  );
                }
                if (/^\d{2}:\d{2}\s+/.test(trimmed)) {
                  const [ts, ...rest] = trimmed.split(/\s+/);
                  return (
                    <div key={li} className="flex items-center gap-2.5 font-mono text-xs">
                      <span className="rounded px-1.5 py-0.5 bg-[var(--bg-surface)] border border-[var(--border)] text-[var(--accent)] font-semibold">
                        {ts}
                      </span>
                      <span className="font-sans text-[var(--text-primary)]">{rest.join(" ")}</span>
                    </div>
                  );
                }
                return <p key={li}>{renderInline(trimmed)}</p>;
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}
