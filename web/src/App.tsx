import { useEffect, useState } from "react";
import {
  BookOpen,
  Film,
  FolderKanban,
  KeyRound,
  Layers,
  Lock,
  LogOut,
  Plus,
  Save,
  Sparkles,
  X,
} from "lucide-react";
import { api, formatTime } from "./api";
import { AssetGrid, AssetUploadForm, CollapsibleSection } from "./components/AssetGrid";
import { EpisodeView } from "./components/EpisodeView";
import { SettingsModal } from "./components/SettingsModal";
import type { Asset, CheckpointStatus, Episode, Series, StageMeta } from "./types";

const DEFAULT_SERIES_JSON = {
  name: "AI 大白话",
  shortName: "AI大白话",
  episodeLabel: "第{no}期",
  badgeLabel: "EP{no2}",
  colors: {
    bg: "#FFF8EC",
    bgDark: "#1F2430",
    ink: "#1F2430",
    inkSoft: "#5B6475",
    accent: "#FF6B35",
    accent2: "#2EC4B6",
    accent3: "#FFBF3C",
    paper: "#FFFDF7",
  },
};

const STATUS_BADGE: Record<CheckpointStatus, { label: string; cls: string }> = {
  working: { label: "制作中", cls: "bg-slate-100 text-slate-700" },
  waiting_review: { label: "待你确认", cls: "bg-[#FFBF3C]/40 text-[#7A5200]" },
  approved: { label: "已批准", cls: "bg-[#2EC4B6]/20 text-[#126E65]" },
  changes_requested: { label: "需修改", cls: "bg-red-100 text-red-700" },
  published: { label: "已发布", cls: "bg-emerald-100 text-emerald-800" },
};

export function App() {
  const [authChecked, setAuthChecked] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [stages, setStages] = useState<StageMeta[]>([]);
  const [password, setPassword] = useState("");
  const [loginError, setLoginError] = useState("");
  const [loggingIn, setLoggingIn] = useState(false);

  const [seriesList, setSeriesList] = useState<Series[]>([]);
  const [selectedSeriesId, setSelectedSeriesId] = useState<string | null>(null);
  const [activeSeries, setActiveSeries] = useState<Series | null>(null);
  const [episodes, setEpisodes] = useState<Episode[]>([]);
  const [selectedEpisodeId, setSelectedEpisodeId] = useState<string | null>(null);
  const [seriesTab, setSeriesTab] = useState<"episodes" | "assets" | "config">("episodes");

  // Series config editor
  const [cfgJsonText, setCfgJsonText] = useState("{}");
  const [userStyleText, setUserStyleText] = useState("");
  const [cfgMsg, setCfgMsg] = useState("");

  // Modals
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [newSeriesOpen, setNewSeriesOpen] = useState(false);
  const [nsId, setNsId] = useState("");
  const [nsName, setNsName] = useState("");
  const [nsDesc, setNsDesc] = useState("");

  const [newEpOpen, setNewEpOpen] = useState(false);
  const [neSlug, setNeSlug] = useState("");
  const [neTitle, setNeTitle] = useState("");
  const [neTopic, setNeTopic] = useState("");
  const [neNo, setNeNo] = useState("");
  const [seriesUploadOpen, setSeriesUploadOpen] = useState(false);

  async function checkAuth() {
    try {
      const st = await api.authStatus();
      setAuthenticated(st.authenticated);
      setStages(st.stages || []);
    } finally {
      setAuthChecked(true);
    }
  }

  async function loadAll(preferSeriesId?: string | null) {
    const res = await api.listSeries();
    setSeriesList(res.series);
    const targetId =
      preferSeriesId && res.series.some((s) => s.id === preferSeriesId)
        ? preferSeriesId
        : selectedSeriesId && res.series.some((s) => s.id === selectedSeriesId)
        ? selectedSeriesId
        : res.series[0]?.id || null;
    setSelectedSeriesId(targetId);
    if (targetId) {
      await loadSeriesDetail(targetId);
    } else {
      setActiveSeries(null);
      setEpisodes([]);
    }
  }

  async function loadSeriesDetail(sid: string) {
    const [ser, eps] = await Promise.all([api.getSeries(sid), api.listEpisodes(sid)]);
    setActiveSeries(ser);
    setEpisodes(eps.episodes);
    setCfgJsonText(JSON.stringify(ser.config || {}, null, 2));
    setUserStyleText(ser.user_style_md || "");
  }

  useEffect(() => {
    checkAuth();
  }, []);

  useEffect(() => {
    if (authenticated) {
      loadAll();
    }
  }, [authenticated]);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setLoggingIn(true);
    setLoginError("");
    try {
      await api.login(password);
      setPassword("");
      setAuthenticated(true);
    } catch (err) {
      setLoginError((err as Error).message);
    } finally {
      setLoggingIn(false);
    }
  }

  async function handleLogout() {
    await api.logout();
    setAuthenticated(false);
    setSeriesList([]);
    setActiveSeries(null);
    setSelectedEpisodeId(null);
  }

  async function handleCreateSeries(e: React.FormEvent) {
    e.preventDefault();
    if (!nsId.trim() || !nsName.trim()) return;
    const created = await api.upsertSeries({
      id: nsId.trim().toLowerCase(),
      name: nsName.trim(),
      short_name: nsName.trim(),
      description: nsDesc.trim(),
      config: { ...DEFAULT_SERIES_JSON, name: nsName.trim(), shortName: nsName.trim() },
    });
    setNewSeriesOpen(false);
    setNsId("");
    setNsName("");
    setNsDesc("");
    setSelectedEpisodeId(null);
    await loadAll(created.id);
  }

  async function handleCreateEpisode(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedSeriesId || !neSlug.trim() || !neTitle.trim()) return;
    const created = await api.createEpisode({
      series_id: selectedSeriesId,
      slug: neSlug.trim().toLowerCase(),
      title: neTitle.trim(),
      topic: neTopic.trim(),
      episode_no: neNo ? Number(neNo) : undefined,
    });
    setNewEpOpen(false);
    setNeSlug("");
    setNeTitle("");
    setNeTopic("");
    setNeNo("");
    await loadAll(selectedSeriesId);
    setSelectedEpisodeId(created.id);
  }

  async function handleSaveSeriesConfig() {
    if (!activeSeries) return;
    setCfgMsg("");
    try {
      const parsed = JSON.parse(cfgJsonText);
      await api.patchSeries(activeSeries.id, {
        config: parsed,
        user_style_md: userStyleText,
      });
      await loadSeriesDetail(activeSeries.id);
      setCfgMsg("已保存 series.json 与 USER_STYLE.md");
      setTimeout(() => setCfgMsg(""), 2400);
    } catch (err) {
      setCfgMsg(`保存失败：${(err as Error).message}`);
    }
  }

  if (!authChecked) {
    return (
      <div className="min-h-screen flex items-center justify-center text-sm text-[#5B6475]">
        正在连接 AI Explainer Hub...
      </div>
    );
  }

  if (!authenticated) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4">
        <form
          onSubmit={handleLogin}
          className="card-editorial rounded-2xl max-w-sm w-full p-6 space-y-5"
        >
          <div className="flex items-center gap-3">
            <div className="h-11 w-11 rounded-xl bg-[#FF6B35] border-2 border-[#1F2430] flex items-center justify-center text-white font-black text-lg">
              白
            </div>
            <div>
              <h1 className="font-bold text-lg leading-tight">AI Explainer Hub</h1>
              <p className="text-xs text-[#5B6475]">系列资产库 & 多 Agent 接力工作台</p>
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-[#5B6475]">访问密码</label>
            <input
              type="password"
              required
              autoFocus
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="输入部署时设置的 HUB_PASSWORD"
              className="w-full rounded-xl border border-[#1F2430] bg-white px-3.5 py-2.5 text-sm outline-none focus:ring-2 focus:ring-[#FF6B35]"
            />
          </div>

          {loginError && (
            <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700">
              {loginError}
            </div>
          )}

          <button
            type="submit"
            disabled={loggingIn}
            className="w-full rounded-xl bg-[#1F2430] py-2.5 text-sm font-semibold text-white hover:bg-[#32394A] disabled:opacity-50 cursor-pointer"
          >
            {loggingIn ? "验证中..." : "进入工作台"}
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col">
      {/* Top navbar */}
      <header className="sticky top-0 z-30 bg-[#FFFDF7]/95 backdrop-blur border-b border-[#E6DCC8]">
        <div className="max-w-7xl mx-auto px-4 h-14 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="h-8 w-8 rounded-lg bg-[#FF6B35] border-[1.5px] border-[#1F2430] flex items-center justify-center text-white font-black text-sm">
              白
            </div>
            <button
              onClick={() => setSelectedEpisodeId(null)}
              className="font-bold text-sm sm:text-base tracking-tight hover:text-[#FF6B35]"
            >
              AI Explainer Hub
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => setSettingsOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#1F2430] bg-white px-3 py-1.5 text-xs font-semibold hover:bg-[#FFF8EC]"
            >
              <KeyRound className="h-3.5 w-3.5 text-[#FF6B35]" />
              <span className="hidden sm:inline">Agent 接入 / Token</span>
              <span className="sm:hidden">接入</span>
            </button>
            <button
              onClick={handleLogout}
              className="rounded-lg border border-[#E6DCC8] bg-white p-1.5 text-[#5B6475] hover:text-red-600"
              title="退出登录"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </header>

      <div className="max-w-7xl w-full mx-auto px-4 py-5 flex-1 grid gap-5 lg:grid-cols-[240px_1fr]">
        {/* Sidebar: Series Switcher */}
        <aside className="space-y-3">
          <div className="flex items-center justify-between px-1">
            <span className="text-xs font-bold uppercase tracking-wider text-[#5B6475]">
              视频系列 ({seriesList.length})
            </span>
            <button
              onClick={() => setNewSeriesOpen(true)}
              className="inline-flex items-center gap-0.5 rounded-md bg-[#1F2430] px-2 py-1 text-[11px] font-semibold text-white hover:bg-[#32394A]"
            >
              <Plus className="h-3 w-3" />
              新建
            </button>
          </div>

          <div className="space-y-1.5">
            {seriesList.length === 0 ? (
              <div className="card-soft rounded-xl p-4 text-xs text-[#5B6475] space-y-2">
                <p>还没有系列，点上方「新建」创建你的第一个科普系列，或由 Agent 通过 MCP/CLI 同步。</p>
              </div>
            ) : (
              seriesList.map((s) => {
                const active = s.id === selectedSeriesId;
                return (
                  <button
                    key={s.id}
                    onClick={() => {
                      setSelectedSeriesId(s.id);
                      setSelectedEpisodeId(null);
                      loadSeriesDetail(s.id);
                    }}
                    className={`w-full text-left rounded-xl p-3 transition border ${
                      active
                        ? "card-editorial"
                        : "bg-white/70 border-[#E6DCC8] hover:bg-white"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-sm truncate">{s.name}</span>
                      {(s.waiting_review_count || 0) > 0 && (
                        <span className="rounded-full bg-[#FF6B35] px-1.5 py-0.5 text-[10px] font-bold text-white">
                          {s.waiting_review_count} 待审
                        </span>
                      )}
                    </div>
                    <div className="mt-1 flex items-center gap-2 text-[11px] text-[#5B6475]">
                      <span>{s.episode_count ?? 0} 期</span>
                      <span>·</span>
                      <span>{s.series_asset_count ?? 0} 共享图</span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* Main Workspace */}
        <main className="min-w-0">
          {selectedEpisodeId ? (
            <EpisodeView
              episodeId={selectedEpisodeId}
              stages={stages}
              onBack={() => {
                setSelectedEpisodeId(null);
                if (selectedSeriesId) loadAll(selectedSeriesId);
              }}
              onListRefresh={() => {
                if (selectedSeriesId) loadAll(selectedSeriesId);
              }}
            />
          ) : !activeSeries ? (
            <div className="card-editorial rounded-2xl p-10 text-center space-y-4">
              <Sparkles className="h-10 w-10 text-[#FF6B35] mx-auto" />
              <div className="space-y-1">
                <h2 className="text-lg font-bold">欢迎来到 AI Explainer Hub</h2>
                <p className="text-sm text-[#5B6475] max-w-md mx-auto">
                  永久保存系列风格锚、角色设定图与姿势库，把每一期的文稿、镜头图、样片和交接状态留在云端，随时让不同 Agent 接力续做。
                </p>
              </div>
              <button
                onClick={() => setNewSeriesOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#FF6B35] px-4 py-2 text-sm font-semibold text-white hover:bg-[#e55a27]"
              >
                <Plus className="h-4 w-4" />
                创建第一个系列
              </button>
            </div>
          ) : (
            <div className="space-y-5">
              {/* Series banner */}
              <div className="card-editorial rounded-2xl p-5 flex flex-wrap items-center justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-xl font-bold">{activeSeries.name}</h2>
                    <code className="rounded bg-[#FFF8EC] border border-[#E6DCC8] px-2 py-0.5 text-xs text-[#5B6475]">
                      {activeSeries.id}
                    </code>
                  </div>
                  {activeSeries.description && (
                    <p className="mt-1 text-xs text-[#5B6475]">{activeSeries.description}</p>
                  )}
                </div>
                <button
                  onClick={() => setNewEpOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#FF6B35] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#e55a27]"
                >
                  <Plus className="h-4 w-4" />
                  新建分集
                </button>
              </div>

              {/* Series Tabs */}
              <div className="flex flex-wrap items-center gap-2 border-b border-[#E6DCC8] pb-2">
                <button
                  onClick={() => setSeriesTab("episodes")}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
                    seriesTab === "episodes" ? "bg-[#1F2430] text-white" : "text-[#5B6475] hover:bg-white"
                  }`}
                >
                  <Film className="h-4 w-4" />
                  分集进度 ({episodes.length})
                </button>
                <button
                  onClick={() => setSeriesTab("assets")}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
                    seriesTab === "assets" ? "bg-[#1F2430] text-white" : "text-[#5B6475] hover:bg-white"
                  }`}
                >
                  <Layers className="h-4 w-4" />
                  系列永久资产库 ({(activeSeries.assets || []).filter((a) => a.is_active).length})
                </button>
                <button
                  onClick={() => setSeriesTab("config")}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
                    seriesTab === "config" ? "bg-[#1F2430] text-white" : "text-[#5B6475] hover:bg-white"
                  }`}
                >
                  <BookOpen className="h-4 w-4" />
                  series.json & USER_STYLE
                </button>
              </div>

              {/* Tab: Episodes */}
              {seriesTab === "episodes" && (
                <div className="grid gap-3 sm:grid-cols-2">
                  {episodes.length === 0 ? (
                    <div className="sm:col-span-2 card-soft rounded-xl p-10 text-center text-sm text-[#5B6475]">
                      该系列还没有分集。点击右上角「新建分集」或让 Agent 创建。
                    </div>
                  ) : (
                    episodes.map((ep) => {
                      const badge = STATUS_BADGE[ep.checkpoint_status] || STATUS_BADGE.working;
                      const stageName = stages.find((s) => s.stage === ep.stage)?.name || `阶段 ${ep.stage}`;
                      return (
                        <button
                          key={ep.id}
                          onClick={() => setSelectedEpisodeId(ep.id)}
                          className="card-soft rounded-xl p-4 text-left hover:border-[#1F2430] transition space-y-2.5 flex flex-col"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="shrink-0 rounded bg-[#FFBF3C] px-1.5 py-0.5 text-[11px] font-mono font-bold">
                                EP{String(ep.episode_no).padStart(2, "0")}
                              </span>
                              <span className="font-bold text-sm truncate">{ep.title}</span>
                            </div>
                            <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ${badge.cls}`}>
                              {badge.label}
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center gap-2 text-xs text-[#5B6475]">
                            <FolderKanban className="h-3.5 w-3.5 text-[#FF6B35]" />
                            <span>
                              阶段 {ep.stage}/9 · {stageName}
                            </span>
                          </div>

                          <div className="w-full h-1.5 rounded-full bg-[#EFE6D5] overflow-hidden">
                            <div
                              className="h-full bg-[#2EC4B6] rounded-full transition-all"
                              style={{ width: `${Math.round(((ep.stage + 1) / 10) * 100)}%` }}
                            />
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#5B6475] pt-1">
                            <div className="flex items-center gap-2">
                              <span>{ep.asset_count ?? 0} 资产</span>
                              {(ep.rejected_asset_count || 0) > 0 && (
                                <span className="text-red-600 font-semibold">
                                  {ep.rejected_asset_count} 打回
                                </span>
                              )}
                              {ep.locked_by && (
                                <span className="inline-flex items-center gap-0.5 text-[#FF6B35]">
                                  <Lock className="h-3 w-3" />
                                  {ep.locked_by}
                                </span>
                              )}
                            </div>
                            <span>{formatTime(ep.updated_at)}</span>
                          </div>
                        </button>
                      );
                    })
                  )}
                </div>
              )}

              {/* Tab: Series Permanent Assets (Categorized Vault) */}
              {seriesTab === "assets" && (() => {
                const allSeriesAssets: Asset[] = activeSeries.assets || [];
                const anchors = allSeriesAssets.filter((a) => a.category === "style_anchor");
                const sheets = allSeriesAssets.filter((a) => a.category === "character_sheet");
                const poses = allSeriesAssets.filter((a) => a.category === "character_pose");
                const others = allSeriesAssets.filter(
                  (a) => !["style_anchor", "character_sheet", "character_pose"].includes(a.category)
                );
                const uniqCount = (list: Asset[]) => new Set(list.map((a) => a.logical_path)).size;

                return (
                  <div className="space-y-4">
                    <div className="rounded-xl bg-[#2EC4B6]/10 border border-[#2EC4B6]/30 px-4 py-2.5 text-xs text-[#126E65] flex flex-wrap items-center justify-between gap-2">
                      <span>
                        跨期永久复用的系列资产库：任意 Agent 拉取本系列新的一期时，会自动同步到本地{" "}
                        <code className="font-mono">public/assets/series/</code> 保持画风与角色完全一致。
                      </span>
                      <button
                        onClick={() => setSeriesUploadOpen((v) => !v)}
                        className="shrink-0 rounded-lg bg-[#FF6B35] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#e55a27]"
                      >
                        + 上传系列资产
                      </button>
                    </div>

                    {seriesUploadOpen && (
                      <AssetUploadForm
                        scope="series"
                        seriesId={activeSeries.id}
                        defaultUploadPrefix="public/assets/series/characters/"
                        onUploaded={() => loadAll(activeSeries.id)}
                        onClose={() => setSeriesUploadOpen(false)}
                      />
                    )}

                    <CollapsibleSection title="风格锚点（全系列画风基准）" count={uniqCount(anchors)} defaultOpen={true}>
                      <AssetGrid
                        assets={anchors}
                        scope="series"
                        seriesId={activeSeries.id}
                        defaultUploadPrefix="public/assets/series/style/"
                        emptyText="暂未上传风格锚点。"
                        onChanged={() => loadAll(activeSeries.id)}
                      />
                    </CollapsibleSection>

                    <CollapsibleSection title="角色设定图（三视图与表情基准）" count={uniqCount(sheets)} defaultOpen={true}>
                      <AssetGrid
                        assets={sheets}
                        scope="series"
                        seriesId={activeSeries.id}
                        defaultUploadPrefix="public/assets/series/characters/"
                        emptyText="暂未上传角色设定图。"
                        onChanged={() => loadAll(activeSeries.id)}
                      />
                    </CollapsibleSection>

                    <CollapsibleSection
                      title="透明底角色姿势库（各期直接叠加动画）"
                      count={uniqCount(poses)}
                      badge="透明 PNG"
                      defaultOpen={true}
                    >
                      <AssetGrid
                        assets={poses}
                        scope="series"
                        seriesId={activeSeries.id}
                        defaultUploadPrefix="public/assets/series/characters/"
                        emptyText="暂未上传角色姿势图。"
                        onChanged={() => loadAll(activeSeries.id)}
                      />
                    </CollapsibleSection>

                    {others.length > 0 && (
                      <CollapsibleSection title="BGM / 其他共享素材" count={uniqCount(others)} defaultOpen={false}>
                        <AssetGrid
                          assets={others}
                          scope="series"
                          seriesId={activeSeries.id}
                          defaultUploadPrefix="public/assets/series/"
                          onChanged={() => loadAll(activeSeries.id)}
                        />
                      </CollapsibleSection>
                    )}
                  </div>
                );
              })()}

              {/* Tab: Series Config & USER_STYLE */}
              {seriesTab === "config" && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <div className="text-xs text-[#5B6475]">
                      改这里会自动同步给所有接力 Agent（拉取时落盘为 series.json 与 USER_STYLE.md）
                    </div>
                    <button
                      onClick={handleSaveSeriesConfig}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#1F2430] px-3.5 py-1.5 text-xs font-semibold text-white"
                    >
                      <Save className="h-3.5 w-3.5" />
                      保存配置
                    </button>
                  </div>
                  {cfgMsg && (
                    <div className="rounded-lg bg-[#FFFDF7] border border-[#E6DCC8] px-3 py-2 text-xs">
                      {cfgMsg}
                    </div>
                  )}
                  <div className="grid gap-4 lg:grid-cols-2">
                    <div className="card-soft rounded-xl p-4 space-y-2">
                      <div className="font-mono text-xs font-bold">series.json</div>
                      <textarea
                        rows={20}
                        value={cfgJsonText}
                        onChange={(e) => setCfgJsonText(e.target.value)}
                        className="w-full rounded-lg border border-[#E6DCC8] bg-white p-3 font-mono text-xs"
                      />
                    </div>
                    <div className="card-soft rounded-xl p-4 space-y-2">
                      <div className="font-mono text-xs font-bold">conventions/USER_STYLE.md</div>
                      <textarea
                        rows={20}
                        value={userStyleText}
                        onChange={(e) => setUserStyleText(e.target.value)}
                        placeholder="# 我的规矩（USER_STYLE）..."
                        className="w-full rounded-lg border border-[#E6DCC8] bg-white p-3 font-mono text-xs"
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </main>
      </div>

      {/* Settings Modal */}
      <SettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} />

      {/* New Series Modal */}
      {newSeriesOpen && (
        <div
          onClick={() => setNewSeriesOpen(false)}
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleCreateSeries}
            className="card-editorial rounded-2xl max-w-md w-full p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-bold">新建视频系列</h3>
              <button type="button" onClick={() => setNewSeriesOpen(false)}>
                <X className="h-4 w-4 text-[#5B6475]" />
              </button>
            </div>
            <div className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold mb-1">系列 ID（slug，小写字母/数字/连字符）</label>
                <input
                  required
                  value={nsId}
                  onChange={(e) => setNsId(e.target.value)}
                  placeholder="ai-dabaihua"
                  className="w-full rounded-lg border border-[#E6DCC8] bg-white px-3 py-2 font-mono"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">系列名称</label>
                <input
                  required
                  value={nsName}
                  onChange={(e) => setNsName(e.target.value)}
                  placeholder="AI 大白话"
                  className="w-full rounded-lg border border-[#E6DCC8] bg-white px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">简介（可选）</label>
                <input
                  value={nsDesc}
                  onChange={(e) => setNsDesc(e.target.value)}
                  placeholder="面向普通人的 3–5 分钟 B 站中文 AI 科普"
                  className="w-full rounded-lg border border-[#E6DCC8] bg-white px-3 py-2"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setNewSeriesOpen(false)}
                className="rounded-lg border border-[#E6DCC8] px-3 py-1.5 text-xs"
              >
                取消
              </button>
              <button
                type="submit"
                className="rounded-lg bg-[#1F2430] px-4 py-1.5 text-xs font-semibold text-white"
              >
                创建
              </button>
            </div>
          </form>
        </div>
      )}

      {/* New Episode Modal */}
      {newEpOpen && (
        <div
          onClick={() => setNewEpOpen(false)}
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleCreateEpisode}
            className="card-editorial rounded-2xl max-w-md w-full p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-bold">新建分集</h3>
              <button type="button" onClick={() => setNewEpOpen(false)}>
                <X className="h-4 w-4 text-[#5B6475]" />
              </button>
            </div>
            <div className="space-y-3 text-xs">
              <div className="grid grid-cols-3 gap-2">
                <div className="col-span-2">
                  <label className="block font-semibold mb-1">分集 Slug</label>
                  <input
                    required
                    value={neSlug}
                    onChange={(e) => setNeSlug(e.target.value)}
                    placeholder="ep01-llm-vs-agent"
                    className="w-full rounded-lg border border-[#E6DCC8] bg-white px-3 py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">期数（留空自动）</label>
                  <input
                    type="number"
                    min={1}
                    value={neNo}
                    onChange={(e) => setNeNo(e.target.value)}
                    placeholder="1"
                    className="w-full rounded-lg border border-[#E6DCC8] bg-white px-3 py-2 font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="block font-semibold mb-1">标题</label>
                <input
                  required
                  value={neTitle}
                  onChange={(e) => setNeTitle(e.target.value)}
                  placeholder="大模型和 Agent 到底差在哪"
                  className="w-full rounded-lg border border-[#E6DCC8] bg-white px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">顶部标题条短主题（≤10 字，可选）</label>
                <input
                  value={neTopic}
                  onChange={(e) => setNeTopic(e.target.value)}
                  placeholder="大模型 vs Agent"
                  className="w-full rounded-lg border border-[#E6DCC8] bg-white px-3 py-2"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setNewEpOpen(false)}
                className="rounded-lg border border-[#E6DCC8] px-3 py-1.5 text-xs"
              >
                取消
              </button>
              <button
                type="submit"
                className="rounded-lg bg-[#FF6B35] px-4 py-1.5 text-xs font-semibold text-white"
              >
                创建并打开
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
