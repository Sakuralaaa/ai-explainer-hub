import { useEffect, useState } from "react";
import { Check, Copy, KeyRound, Plus, ShieldCheck, Terminal, Trash2, Webhook, X } from "lucide-react";
import { api, formatTime } from "../api";
import type { ApiToken } from "../types";

interface Props {
  open: boolean;
  onClose: () => void;
}

export function SettingsModal({ open, onClose }: Props) {
  const [tab, setTab] = useState<"tokens" | "mcp" | "cli">("tokens");
  const [tokens, setTokens] = useState<ApiToken[]>([]);
  const [hasEnvToken, setHasEnvToken] = useState(false);
  const [newName, setNewName] = useState("");
  const [createdToken, setCreatedToken] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState("");
  const [error, setError] = useState("");

  async function load() {
    try {
      const res = await api.listTokens();
      setTokens(res.tokens);
      setHasEnvToken(res.has_env_token);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  useEffect(() => {
    if (open) {
      setCreatedToken(null);
      load();
    }
  }, [open]);

  if (!open) return null;

  const baseUrl = window.location.origin;
  const sampleToken = createdToken || "<你的_HUB_API_TOKEN>";

  const mcpSnippet = JSON.stringify(
    {
      mcpServers: {
        "ai-explainer-hub": {
          url: `${baseUrl}/mcp`,
          headers: {
            Authorization: `Bearer ${sampleToken}`,
            "X-Agent-Name": "claude-code-mac",
          },
        },
      },
    },
    null,
    2
  );

  const cliSnippet = `export EXPLAINER_HUB_URL="${baseUrl}"
export EXPLAINER_HUB_TOKEN="${sampleToken}"
export EXPLAINER_HUB_AGENT="my-agent"

# 下载单文件同步 CLI（零第三方依赖，仅需 Python 3.10+）
curl -fsSL -H "Authorization: Bearer $EXPLAINER_HUB_TOKEN" \\
  "$EXPLAINER_HUB_URL/cli/explainer_hub.py" -o explainer_hub.py
chmod +x explainer_hub.py

# 拉取系列共享资产 + 分集素材并认领锁
python3 explainer_hub.py pull --series <series_id> --episode <slug> --dir ./work --claim`;

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!newName.trim()) return;
    setError("");
    try {
      const res = await api.createToken(newName.trim());
      setCreatedToken(res.token);
      setNewName("");
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function handleRevoke(id: string) {
    setError("");
    try {
      await api.revokeToken(id);
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  function copy(key: string, text: string) {
    navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(""), 1800);
  }

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="studio-elevated rounded-2xl max-w-2xl w-full max-h-[86vh] flex flex-col overflow-hidden"
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--border)]">
          <div className="flex items-center gap-2.5">
            <div className="h-8 w-8 rounded-lg bg-[var(--accent-soft)] flex items-center justify-center text-[var(--accent)]">
              <KeyRound className="h-4 w-4" />
            </div>
            <div>
              <h2 className="font-bold text-sm">多 Agent 接入中心</h2>
              <p className="text-[11px] text-[var(--text-muted)]">管理访问令牌、MCP 协议与零依赖同步 CLI</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Modal tabs */}
        <div className="px-5 pt-3 flex gap-1 border-b border-[var(--border)]">
          {[
            { id: "tokens", label: "API 令牌", icon: ShieldCheck },
            { id: "mcp", label: "MCP 接入", icon: Webhook },
            { id: "cli", label: "同步 CLI", icon: Terminal },
          ].map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setTab(item.id as "tokens" | "mcp" | "cli")}
                className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold border-b-2 transition cursor-pointer ${
                  active
                    ? "border-[var(--accent)] text-[var(--text-primary)]"
                    : "border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {item.label}
              </button>
            );
          })}
        </div>

        <div className="p-5 overflow-y-auto space-y-4 text-xs">
          {error && (
            <div className="rounded-lg bg-rose-500/10 border border-rose-500/30 px-3 py-2 text-rose-500">
              {error}
            </div>
          )}

          {tab === "tokens" && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-[var(--text-secondary)]">
                  为每台设备 / Agent 创建独立 Token，方便追踪流水和随时吊销
                </span>
                {hasEnvToken && (
                  <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[10px] font-semibold text-emerald-500">
                    环境变量 Token 已启用
                  </span>
                )}
              </div>

              <form onSubmit={handleCreate} className="flex gap-2">
                <input
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="输入 Agent 名称，如 vps-antigravity / mac-claude"
                  className="studio-input flex-1 rounded-lg px-3 py-2 text-xs"
                />
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] px-3.5 py-2 text-xs font-semibold text-white cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                  生成 Token
                </button>
              </form>

              {createdToken && (
                <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-3.5 space-y-2">
                  <div className="font-semibold text-emerald-600 dark:text-emerald-400">
                    新令牌已生成（仅显示这一次，请立即复制保存）：
                  </div>
                  <div className="flex items-center gap-2">
                    <code className="flex-1 rounded-lg bg-[var(--bg-surface)] border border-[var(--border)] px-3 py-2 font-mono text-[11px] break-all">
                      {createdToken}
                    </code>
                    <button
                      onClick={() => copy("token", createdToken)}
                      className="rounded-lg bg-[var(--text-primary)] text-[var(--bg-surface)] px-3 py-2 font-semibold inline-flex items-center gap-1 cursor-pointer"
                    >
                      {copiedKey === "token" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                      复制
                    </button>
                  </div>
                </div>
              )}

              <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] overflow-hidden">
                {tokens.length === 0 ? (
                  <div className="p-6 text-center text-[var(--text-muted)]">暂未创建数据库令牌。</div>
                ) : (
                  tokens.map((t) => (
                    <div
                      key={t.id}
                      className="flex items-center justify-between px-3.5 py-2.5 bg-[var(--bg-surface)]"
                    >
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-semibold">{t.name}</span>
                          <code className="text-[11px] text-[var(--text-muted)] font-mono">
                            {t.token_prefix}…
                          </code>
                          {t.revoked_at && (
                            <span className="rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-[10px] text-[var(--text-muted)]">
                              已吊销
                            </span>
                          )}
                        </div>
                        <div className="text-[10px] text-[var(--text-muted)] mt-0.5">
                          创建 {formatTime(t.created_at)} · 最近使用 {formatTime(t.last_used_at)}
                        </div>
                      </div>
                      {!t.revoked_at && (
                        <button
                          onClick={() => handleRevoke(t.id)}
                          className="rounded-lg p-1.5 text-[var(--text-muted)] hover:text-rose-500 hover:bg-rose-500/10"
                          title="吊销令牌"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {tab === "mcp" && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-[var(--text-secondary)]">
                  Streamable HTTP MCP（适用于 Claude Code / Codex / Antigravity / Cursor）
                </span>
                <button
                  onClick={() => copy("mcp", mcpSnippet)}
                  className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 studio-surface font-semibold text-[var(--accent)] cursor-pointer"
                >
                  {copiedKey === "mcp" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  复制 JSON
                </button>
              </div>
              <pre className="rounded-xl bg-[#0d1117] text-slate-100 p-4 text-[11px] font-mono overflow-x-auto leading-relaxed">
                {mcpSnippet}
              </pre>
            </div>
          )}

          {tab === "cli" && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-[var(--text-secondary)]">
                  纯标准库 Python 单文件同步客户端（支持增量拉取、自动认领锁、Prompt 提取）
                </span>
                <button
                  onClick={() => copy("cli", cliSnippet)}
                  className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 studio-surface font-semibold text-[var(--accent)] cursor-pointer"
                >
                  {copiedKey === "cli" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  复制命令
                </button>
              </div>
              <pre className="rounded-xl bg-[#0d1117] text-slate-100 p-4 text-[11px] font-mono overflow-x-auto leading-relaxed">
                {cliSnippet}
              </pre>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
