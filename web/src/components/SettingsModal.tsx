import { useEffect, useState } from "react";
import { Check, Copy, KeyRound, Plus, Trash2, X } from "lucide-react";
import { api, formatTime } from "../api";
import type { ApiToken } from "../types";

interface Props {
  open: boolean;
  onClose: () => void;
}

export function SettingsModal({ open, onClose }: Props) {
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

# 拉取某期全部系列资产 + 分集素材到本地目录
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
      className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="card-editorial rounded-2xl max-w-2xl w-full max-h-[88vh] flex flex-col overflow-hidden"
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-[#E6DCC8]">
          <div className="flex items-center gap-2">
            <KeyRound className="h-5 w-5 text-[#FF6B35]" />
            <h2 className="font-bold text-base">多 Agent 接入（Token / MCP / CLI）</h2>
          </div>
          <button onClick={onClose} className="text-[#5B6475] hover:text-black">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-5 text-sm">
          {error && (
            <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700">
              {error}
            </div>
          )}

          {/* Create token */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold">1. 创建 Agent 访问令牌</h3>
              {hasEnvToken && (
                <span className="rounded-full bg-[#2EC4B6]/15 px-2.5 py-0.5 text-[11px] font-medium text-[#178379]">
                  已启用环境变量 HUB_API_TOKEN
                </span>
              )}
            </div>
            <form onSubmit={handleCreate} className="flex gap-2">
              <input
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="给 Agent 起个名字，如 vps-antigravity / mac-claude"
                className="flex-1 rounded-lg border border-[#E6DCC8] bg-white px-3 py-1.5 text-xs"
              />
              <button
                type="submit"
                className="inline-flex items-center gap-1 rounded-lg bg-[#1F2430] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#32394A]"
              >
                <Plus className="h-3.5 w-3.5" />
                生成 Token
              </button>
            </form>

            {createdToken && (
              <div className="rounded-xl border border-[#2EC4B6] bg-[#2EC4B6]/10 p-3 space-y-1.5">
                <div className="text-xs font-semibold text-[#178379]">
                  新令牌已生成（仅显示这一次，请立即复制保存）：
                </div>
                <div className="flex items-center gap-2">
                  <code className="flex-1 rounded bg-white px-2.5 py-1.5 text-xs font-mono break-all border border-[#E6DCC8]">
                    {createdToken}
                  </code>
                  <button
                    onClick={() => copy("token", createdToken)}
                    className="rounded-lg bg-[#1F2430] px-2.5 py-1.5 text-xs text-white inline-flex items-center gap-1"
                  >
                    {copiedKey === "token" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                    复制
                  </button>
                </div>
              </div>
            )}

            <div className="divide-y divide-[#F0E8D8] rounded-xl border border-[#E6DCC8] bg-white">
              {tokens.length === 0 ? (
                <div className="p-3 text-xs text-[#5B6475]">暂未创建数据库令牌。</div>
              ) : (
                tokens.map((t) => (
                  <div key={t.id} className="flex items-center justify-between px-3 py-2 text-xs">
                    <div>
                      <span className="font-semibold">{t.name}</span>{" "}
                      <code className="text-[11px] text-[#5B6475]">{t.token_prefix}…</code>
                      {t.revoked_at && (
                        <span className="ml-2 rounded bg-gray-100 px-1.5 py-0.5 text-[10px] text-gray-500">
                          已吊销
                        </span>
                      )}
                      <div className="text-[10px] text-[#8B93A3]">
                        创建 {formatTime(t.created_at)} · 最近使用 {formatTime(t.last_used_at)}
                      </div>
                    </div>
                    {!t.revoked_at && (
                      <button
                        onClick={() => handleRevoke(t.id)}
                        className="rounded p-1.5 text-red-500 hover:bg-red-50"
                        title="吊销"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>

          {/* MCP config */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold">2. MCP 接入（Claude Code / Codex / Antigravity）</h3>
              <button
                onClick={() => copy("mcp", mcpSnippet)}
                className="inline-flex items-center gap-1 text-xs text-[#FF6B35] font-medium"
              >
                {copiedKey === "mcp" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                复制 JSON
              </button>
            </div>
            <pre className="rounded-xl bg-[#1F2430] text-[#FFF8EC] p-3 text-[11px] font-mono overflow-x-auto">
              {mcpSnippet}
            </pre>
          </div>

          {/* CLI sync */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold">3. 本地同步 CLI（拉取 / 推送图片与文稿）</h3>
              <button
                onClick={() => copy("cli", cliSnippet)}
                className="inline-flex items-center gap-1 text-xs text-[#FF6B35] font-medium"
              >
                {copiedKey === "cli" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                复制命令
              </button>
            </div>
            <pre className="rounded-xl bg-[#1F2430] text-[#FFF8EC] p-3 text-[11px] font-mono overflow-x-auto">
              {cliSnippet}
            </pre>
          </div>
        </div>
      </div>
    </div>
  );
}
