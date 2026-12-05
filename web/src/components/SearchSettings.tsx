import { useEffect, useMemo, useState } from "react";
import { CheckCircle2, ChevronDown, Loader2, RefreshCw, Search, XCircle } from "lucide-react";
import type { SearchModel, SearchResult, SearchSettings as Settings } from "../lib/types";
import { api } from "../lib/api";
import { useToast } from "../lib/toast";
import { Button } from "../ui/Button";
import { Input } from "../ui/Field";

type Status = { ok: boolean; text: string } | null;

const selectClass =
  "h-10 w-full min-w-0 flex-1 rounded-xl bg-[var(--bg-surface)] px-3 text-sm text-[var(--text-primary)] ring-1 ring-[var(--border-strong)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)] disabled:opacity-60 cursor-pointer";

export default function SearchSettings() {
  const toast = useToast();
  const [saved, setSaved] = useState<Settings | null>(null);
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState("");
  const [models, setModels] = useState<SearchModel[] | null>(null);
  const [busy, setBusy] = useState<"" | "models" | "test" | "save">("");
  const [status, setStatus] = useState<Status>(null);

  useEffect(() => {
    api
      .searchSettings()
      .then((s) => {
        setSaved(s);
        setBaseUrl(s.base_url);
        setModel(s.model);
      })
      .catch(() => {});
  }, []);

  // Only send what was typed; empty means "use what is already saved".
  const probe = () => {
    const p: { base_url?: string; api_key?: string } = {};
    if (baseUrl.trim() && baseUrl.trim() !== saved?.base_url) p.base_url = baseUrl.trim();
    if (apiKey.trim()) p.api_key = apiKey.trim();
    return p;
  };

  async function fetchModels() {
    setBusy("models");
    setStatus(null);
    try {
      const r = await api.searchModels(probe());
      setModels(r.models);
      const chat = r.models.filter((m) => m.chat);
      if (!model) {
        const pick = chat.find((m) => m.recommended) || chat[0];
        if (pick) setModel(pick.id);
      }
      const rec = chat.filter((m) => m.recommended).length;
      setStatus({ ok: true, text: `拿到 ${chat.length} 个对话模型${rec ? `，其中 ${rec} 个推荐用来搜索` : ""}。选好后记得保存。` });
    } catch (e) {
      setStatus({ ok: false, text: (e as Error).message });
    } finally {
      setBusy("");
    }
  }

  async function test() {
    setBusy("test");
    setStatus(null);
    try {
      const r = await api.searchTest({ ...probe(), model: model || undefined });
      setStatus({ ok: r.ok, text: r.message });
    } catch (e) {
      setStatus({ ok: false, text: (e as Error).message });
    } finally {
      setBusy("");
    }
  }

  async function save() {
    setBusy("save");
    try {
      const s = await api.saveSearchSettings({
        base_url: baseUrl.trim(),
        model,
        ...(apiKey.trim() ? { api_key: apiKey.trim() } : {}),
      });
      setSaved(s);
      setApiKey("");
      toast("success", s.configured ? "已保存，助手现在可以联网搜索了" : "已保存");
    } catch (e) {
      toast("error", (e as Error).message);
    } finally {
      setBusy("");
    }
  }

  const { recommended, others } = useMemo(() => {
    const chat = (models || []).filter((m) => m.chat);
    return { recommended: chat.filter((m) => m.recommended), others: chat.filter((m) => !m.recommended) };
  }, [models]);
  const modelKnown = !!model && (models || []).some((m) => m.id === model);
  const dirty =
    !!saved && (baseUrl.trim() !== saved.base_url || model !== saved.model || apiKey.trim() !== "");

  const keyHint = saved?.has_key
    ? saved.key_source === "env"
      ? `已在服务器上配置（${saved.key_masked}），不改就留空`
      : `已保存（${saved.key_masked}），不改就留空`
    : "粘贴网关给你的密钥";

  return (
    <section className="space-y-3">
      <div>
        <h3 className="text-sm font-medium">搜索助手</h3>
        <p className="mt-0.5 text-xs text-[var(--text-muted)]">让助手能联网查资料、互相核对事实。填好网关的地址和密钥，选一个模型就行。</p>
      </div>

      <label className="block space-y-1">
        <span className="text-xs text-[var(--text-secondary)]">接口地址</span>
        <Input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="例如 https://你的网关地址" autoComplete="off" spellCheck={false} />
      </label>

      <label className="block space-y-1">
        <span className="text-xs text-[var(--text-secondary)]">密钥</span>
        <Input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder={keyHint} autoComplete="new-password" spellCheck={false} />
      </label>

      <div className="space-y-1">
        <span className="text-xs text-[var(--text-secondary)]">模型</span>
        <div className="flex gap-2">
          <select className={selectClass} value={model} onChange={(e) => setModel(e.target.value)} disabled={!models && !model} aria-label="模型">
            {!model && <option value="">先点右边「获取模型」</option>}
            {model && !modelKnown && <option value={model}>{model}</option>}
            {recommended.length > 0 && (
              <optgroup label="推荐（多智能体，适合联网搜索）">
                {recommended.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.id}
                  </option>
                ))}
              </optgroup>
            )}
            {others.length > 0 && (
              <optgroup label="其他模型">
                {others.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.id}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
          <Button
            onClick={fetchModels}
            disabled={busy !== "" || (!baseUrl.trim() && !saved?.base_url)}
            icon={busy === "models" ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
          >
            获取模型
          </Button>
        </div>
      </div>

      {status && (
        <p className={`flex items-start gap-1.5 text-xs ${status.ok ? "text-emerald-600" : "text-rose-600"}`}>
          {status.ok ? <CheckCircle2 className="mt-px h-3.5 w-3.5 shrink-0" /> : <XCircle className="mt-px h-3.5 w-3.5 shrink-0" />}
          <span>{status.text}</span>
        </p>
      )}

      <div className="flex gap-2">
        <Button variant="primary" onClick={save} disabled={busy !== "" || !dirty}>
          {busy === "save" ? "保存中…" : "保存"}
        </Button>
        <Button onClick={test} disabled={busy !== "" || (!baseUrl.trim() && !saved?.base_url)} icon={busy === "test" ? <Loader2 className="h-4 w-4 animate-spin" /> : undefined}>
          测试
        </Button>
      </div>

      {saved?.configured && <TryIt />}
    </section>
  );
}

// Turn [[1]](url) into a small numbered link and [text](url) into a plain link; everything else stays as text.
function renderAnswer(text: string) {
  const re = /\[\[(\d+)\]\]\((https?:[^)\s]+)\)|\[([^\]\n]+)\]\((https?:[^)\s]+)\)/g;
  const out: React.ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const url = m[2] || m[4];
    out.push(
      <a key={m.index} href={url} target="_blank" rel="noreferrer noopener" className="text-[var(--accent)] hover:underline">
        {m[1] ? <sup>[{m[1]}]</sup> : m[3]}
      </a>
    );
    last = re.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function TryIt() {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [running, setRunning] = useState(false);
  const [res, setRes] = useState<SearchResult | null>(null);
  const [err, setErr] = useState("");

  async function run() {
    if (!q.trim() || running) return;
    setRunning(true);
    setRes(null);
    setErr("");
    try {
      setRes(await api.search({ query: q.trim() }));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="rounded-xl ring-1 ring-[var(--border)]">
      <button onClick={() => setOpen(!open)} className="flex w-full items-center justify-between px-3 py-2.5 text-sm cursor-pointer">
        <span>试一试</span>
        <ChevronDown className={`h-4 w-4 text-[var(--text-muted)] transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div className="space-y-3 border-t border-[var(--border)] p-3">
          <div className="flex gap-2">
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="问点什么，比如：今年诺贝尔物理学奖颁给了谁？" onKeyDown={(e) => e.key === "Enter" && run()} />
            <Button variant="primary" onClick={run} disabled={!q.trim() || running} icon={running ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}>
              搜索
            </Button>
          </div>
          {running && <p className="text-xs text-[var(--text-muted)]">正在联网搜索，多智能体模型可能要一两分钟……</p>}
          {err && <p className="text-xs text-rose-600">{err}</p>}
          {res && (
            <div className="space-y-2">
              <div className="max-h-72 overflow-auto whitespace-pre-wrap rounded-lg bg-[var(--bg-subtle)] p-3 text-sm leading-relaxed">{renderAnswer(res.answer)}</div>
              {res.sources.length > 0 && (
                <>
                <p className="text-xs text-[var(--text-muted)]">来源</p>
                <ol className="space-y-0.5 text-xs">
                  {res.sources.map((s, i) => (
                    <li key={s.url} className="flex min-w-0 gap-1.5">
                      <span className="shrink-0 text-[var(--text-muted)]">{i + 1}.</span>
                      <a href={s.url} target="_blank" rel="noreferrer noopener" className="truncate text-[var(--accent)] hover:underline" title={s.url}>
                        {s.title || s.url}
                      </a>
                    </li>
                  ))}
                </ol>
                </>
              )}
              <p className="text-[11px] text-[var(--text-muted)]">
                {res.model} · 用时 {(res.elapsed_ms / 1000).toFixed(1)} 秒
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
