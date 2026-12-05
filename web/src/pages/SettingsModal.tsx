import { useEffect, useState } from "react";
import { Check, Copy, LogOut, Monitor, Moon, Sun } from "lucide-react";
import type { ApiToken } from "../lib/types";
import { api } from "../lib/api";
import { copyText, timeAgo } from "../lib/format";
import { getThemePref, setThemePref, type ThemePref } from "../lib/theme";
import { useToast } from "../lib/toast";
import { Button } from "../ui/Button";
import { Input } from "../ui/Field";
import { Modal } from "../ui/Modal";
import SearchSettings from "../components/SearchSettings";

function configSnippet(token: string, name: string) {
  return JSON.stringify(
    {
      mcpServers: {
        "ai-explainer-hub": {
          url: `${window.location.origin}/mcp`,
          headers: { Authorization: `Bearer ${token}`, "X-Agent-Name": name },
        },
      },
    },
    null,
    2
  );
}

export default function SettingsModal({ onClose, onLoggedOut }: { onClose: () => void; onLoggedOut: () => void }) {
  const toast = useToast();
  const [theme, setTheme] = useState<ThemePref>(getThemePref());
  const [tokens, setTokens] = useState<ApiToken[]>([]);
  const [name, setName] = useState("");
  const [created, setCreated] = useState<{ token: string; name: string } | null>(null);
  const [copied, setCopied] = useState(false);

  const loadTokens = () => api.listTokens().then((r) => setTokens(r.tokens.filter((t) => !t.revoked_at)));
  useEffect(() => {
    loadTokens().catch(() => {});
  }, []);

  async function create() {
    const n = name.trim();
    if (!n) return;
    try {
      const r = await api.createToken(n);
      setCreated({ token: r.token, name: n });
      setName("");
      loadTokens();
    } catch (e) {
      toast("error", (e as Error).message);
    }
  }

  async function revoke(t: ApiToken) {
    if (!window.confirm(`停用「${t.name}」？用它连接的助手会立刻断开。`)) return;
    await api.revokeToken(t.id);
    loadTokens();
  }

  async function logout() {
    await api.logout();
    onLoggedOut();
  }

  const themes: { id: ThemePref; label: string; icon: React.ReactNode }[] = [
    { id: "light", label: "浅色", icon: <Sun className="h-4 w-4" /> },
    { id: "dark", label: "深色", icon: <Moon className="h-4 w-4" /> },
    { id: "system", label: "跟随系统", icon: <Monitor className="h-4 w-4" /> },
  ];

  return (
    <Modal open onClose={onClose} title="设置">
      <div className="space-y-7">
        <section className="space-y-2">
          <h3 className="text-sm font-medium">外观</h3>
          <div className="grid grid-cols-3 gap-2">
            {themes.map((t) => (
              <button
                key={t.id}
                onClick={() => {
                  setTheme(t.id);
                  setThemePref(t.id);
                }}
                className={`flex h-10 items-center justify-center gap-2 rounded-xl text-sm ring-1 transition cursor-pointer ${
                  theme === t.id ? "bg-[var(--accent-soft)] text-[var(--accent)] ring-[var(--accent)]" : "ring-[var(--border)] hover:bg-[var(--bg-subtle)]"
                }`}
              >
                {t.icon}
                {t.label}
              </button>
            ))}
          </div>
        </section>

        <section className="space-y-3">
          <div>
            <h3 className="text-sm font-medium">连接助手</h3>
            <p className="mt-0.5 text-xs text-[var(--text-muted)]">给每个助手起个名字生成一把钥匙，具体怎么填见项目说明文档。</p>
          </div>
          <div className="flex gap-2">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：笔记本上的助手" onKeyDown={(e) => e.key === "Enter" && create()} />
            <Button variant="primary" onClick={create} disabled={!name.trim()}>
              生成
            </Button>
          </div>

          {created && (
            <div className="space-y-2 rounded-xl bg-[var(--bg-subtle)] p-3">
              <p className="text-xs text-[var(--text-secondary)]">把下面这段填进助手的连接设置里。钥匙只显示这一次，请现在复制。</p>
              <pre className="max-h-48 overflow-auto rounded-lg bg-[var(--bg-surface)] p-3 font-mono text-[11px] leading-relaxed ring-1 ring-[var(--border)]">
                {configSnippet(created.token, created.name)}
              </pre>
              <Button
                size="sm"
                icon={copied ? <Check className="h-4 w-4 text-emerald-500" /> : <Copy className="h-4 w-4" />}
                onClick={async () => {
                  if (await copyText(configSnippet(created.token, created.name))) {
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1500);
                  }
                }}
              >
                {copied ? "已复制" : "复制"}
              </Button>
            </div>
          )}

          {tokens.length > 0 && (
            <ul className="divide-y divide-[var(--border)] rounded-xl ring-1 ring-[var(--border)]">
              {tokens.map((t) => (
                <li key={t.id} className="flex items-center gap-3 px-3 py-2.5 text-sm">
                  <span className="min-w-0 flex-1 truncate">{t.name}</span>
                  <span className="text-xs text-[var(--text-muted)]">{t.last_used_at ? `${timeAgo(t.last_used_at)}用过` : "还没用过"}</span>
                  <button onClick={() => revoke(t)} className="text-xs text-rose-600 hover:underline cursor-pointer">
                    停用
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <SearchSettings />

        <section className="border-t border-[var(--border)] pt-4">
          <Button variant="ghost" icon={<LogOut className="h-4 w-4" />} onClick={logout}>
            退出登录
          </Button>
        </section>
      </div>
    </Modal>
  );
}
