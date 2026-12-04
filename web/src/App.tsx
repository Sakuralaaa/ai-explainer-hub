import { useCallback, useEffect, useState } from "react";
import {
  BookOpen,
  CheckCircle2,
  Clock,
  Database,
  Eye,
  EyeOff,
  Film,
  FolderKanban,
  KeyRound,
  Layers,
  Lock,
  LogOut,
  Moon,
  Play,
  Plus,
  Save,
  Sparkles,
  Sun,
  Upload,
  X,
} from "lucide-react";
import { api, formatBytes, formatTime } from "./api";
import { AssetGrid, CollapsibleSection } from "./components/AssetGrid";
import { BrandMark } from "./components/BrandMark";
import { DropUploadModal } from "./components/DropUploadModal";
import { EpisodeView } from "./components/EpisodeView";
import { SettingsModal } from "./components/SettingsModal";
import { ToastStack } from "./components/Toast";
import type { Asset, CheckpointStatus, Episode, HubStats, Series, StageMeta, ToastItem } from "./types";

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
  working: { label: "制作中", cls: "bg-slate-500/15 text-slate-600 dark:text-slate-300" },
  waiting_review: { label: "待你确认", cls: "bg-amber-500/20 text-amber-700 dark:text-amber-300" },
  approved: { label: "已批准", cls: "bg-emerald-500/20 text-emerald-700 dark:text-emerald-300" },
  changes_requested: { label: "需修改", cls: "bg-rose-500/20 text-rose-700 dark:text-rose-300" },
  published: { label: "已发布", cls: "bg-indigo-500/20 text-indigo-700 dark:text-indigo-300" },
};

export function App() {
  // Theme (Light Studio / Dark Screening Room)
  const [dark, setDark] = useState<boolean>(() => {
    const saved = localStorage.getItem("hub_theme");
    if (saved) return saved === "dark";
    return window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
  });

  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
    localStorage.setItem("hub_theme", dark ? "dark" : "light");
  }, [dark]);

  // Toast notifications
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const pushToast = useCallback((kind: ToastItem["kind"], message: string) => {
    const id = Math.random().toString(36).slice(2);
    setToasts((prev) => [...prev.slice(-3), { id, kind, message }]);
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 2800);
  }, []);

  // Auth
  const [authChecked, setAuthChecked] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [stages, setStages] = useState<StageMeta[]>([]);
  const [password, setPassword] = useState("");
  const [showPwd, setShowPwd] = useState(false);
  const [loginError, setLoginError] = useState("");
  const [loggingIn, setLoggingIn] = useState(false);

  // Studio Data
  const [stats, setStats] = useState<HubStats | null>(null);
  const [seriesList, setSeriesList] = useState<Series[]>([]);
  const [selectedSeriesId, setSelectedSeriesId] = useState<string | null>(null);
  const [activeSeries, setActiveSeries] = useState<Series | null>(null);
  const [episodes, setEpisodes] = useState<Episode[]>([]);
  const [selectedEpisodeId, setSelectedEpisodeId] = useState<string | null>(null);
  const [seriesTab, setSeriesTab] = useState<"episodes" | "assets" | "config">("episodes");

  // Series config editor
  const [cfgJsonText, setCfgJsonText] = useState("{}");
  const [userStyleText, setUserStyleText] = useState("");

  // Modals
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [seriesUploadOpen, setSeriesUploadOpen] = useState(false);
  const [newSeriesOpen, setNewSeriesOpen] = useState(false);
  const [nsId, setNsId] = useState("");
  const [nsName, setNsName] = useState("");
  const [nsDesc, setNsDesc] = useState("");

  const [newEpOpen, setNewEpOpen] = useState(false);
  const [neSlug, setNeSlug] = useState("");
  const [neTitle, setNeTitle] = useState("");
  const [neTopic, setNeTopic] = useState("");
  const [neNo, setNeNo] = useState("");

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
    const [res, st] = await Promise.all([api.listSeries(), api.stats()]);
    setSeriesList(res.series);
    setStats(st);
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
    if (authenticated) loadAll();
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
    try {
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
      pushToast("success", `已创建系列「${created.name}」`);
    } catch (err) {
      pushToast("error", (err as Error).message);
    }
  }

  async function handleCreateEpisode(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedSeriesId || !neSlug.trim() || !neTitle.trim()) return;
    try {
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
      pushToast("success", `已新建分集「${created.title}」`);
    } catch (err) {
      pushToast("error", (err as Error).message);
    }
  }

  async function handleSaveSeriesConfig() {
    if (!activeSeries) return;
    try {
      const parsed = JSON.parse(cfgJsonText);
      await api.patchSeries(activeSeries.id, {
        config: parsed,
        user_style_md: userStyleText,
      });
      await loadSeriesDetail(activeSeries.id);
      pushToast("success", "已保存 series.json 与 USER_STYLE.md");
    } catch (err) {
      pushToast("error", `保存失败：${(err as Error).message}`);
    }
  }

  if (!authChecked) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="flex items-center gap-3 text-sm text-[var(--text-muted)]">
          <BrandMark size={28} />
          <span>正在连接 Explainer Studio...</span>
        </div>
      </div>
    );
  }

  if (!authenticated) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center p-4 relative overflow-hidden">
        {/* Subtle ambient gradient */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-40 left-1/2 -translate-x-1/2 h-96 w-[640px] rounded-full opacity-20 blur-3xl"
          style={{ background: "radial-gradient(circle, #FF6B35 0%, #5B5CE6 65%, transparent 100%)" }}
        />

        <button
          onClick={() => setDark((d) => !d)}
          className="fixed top-5 right-5 rounded-xl studio-surface p-2.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          title="切换深/浅色模式"
        >
          {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </button>

        <form
          onSubmit={handleLogin}
          className="relative studio-elevated rounded-2xl max-w-sm w-full p-7 space-y-6"
        >
          <div className="flex flex-col items-center text-center gap-3">
            <BrandMark size={48} />
            <div>
              <h1 className="font-bold text-lg tracking-tight">Explainer Studio</h1>
              <p className="text-xs text-[var(--text-muted)] mt-0.5">
                AI 科普视频永久资产库 · 多 Agent 接力审片中台
              </p>
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-[var(--text-secondary)]">访问密码</label>
            <div className="relative">
              <input
                type={showPwd ? "text" : "password"}
                required
                autoFocus
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="输入 HUB_PASSWORD"
                className="studio-input w-full rounded-xl pl-3.5 pr-10 py-2.5 text-sm"
              />
              <button
                type="button"
                onClick={() => setShowPwd((v) => !v)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                {showPwd ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          {loginError && (
            <div className="rounded-xl bg-rose-500/10 border border-rose-500/25 px-3 py-2 text-xs text-rose-500">
              {loginError}
            </div>
          )}

          <button
            type="submit"
            disabled={loggingIn}
            className="w-full rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] py-2.5 text-sm font-semibold text-white transition disabled:opacity-50 cursor-pointer shadow-sm"
          >
            {loggingIn ? "验证中..." : "进入工作台"}
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col">
      {/* Glassmorphic Studio Navbar */}
      <header className="sticky top-0 z-30 border-b border-[var(--border)] bg-[var(--bg-surface)]/85 backdrop-blur-md">
        <div className="max-w-[1400px] mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              onClick={() => setSelectedEpisodeId(null)}
              className="flex items-center gap-2.5 cursor-pointer group"
            >
              <BrandMark size={30} />
              <div className="text-left">
                <div className="font-bold text-sm tracking-tight leading-none group-hover:text-[var(--accent)] transition">
                  Explainer Studio
                </div>
                <div className="text-[10px] text-[var(--text-muted)] leading-none mt-1 hidden sm:block">
                  Asset Vault & Multi-Agent Hub
                </div>
              </div>
            </button>
            {activeSeries && (
              <div className="hidden md:flex items-center gap-2 ml-2 pl-3 border-l border-[var(--border)] text-xs text-[var(--text-muted)]">
                <button
                  onClick={() => setSelectedEpisodeId(null)}
                  className="hover:text-[var(--text-primary)] font-medium cursor-pointer"
                >
                  {activeSeries.name}
                </button>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => setDark((d) => !d)}
              className="rounded-lg studio-subtle p-2 text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition cursor-pointer"
              title={dark ? "切换到浅色工作台" : "切换到深色放映室模式"}
            >
              {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
            <button
              onClick={() => setSettingsOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg studio-surface hover:border-[var(--border-strong)] px-3 py-1.5 text-xs font-semibold transition cursor-pointer"
            >
              <KeyRound className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span className="hidden sm:inline">Agent 接入</span>
            </button>
            <button
              onClick={handleLogout}
              className="rounded-lg studio-subtle p-2 text-[var(--text-muted)] hover:text-rose-500 transition cursor-pointer"
              title="退出登录"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </header>

      <div className="max-w-[1400px] w-full mx-auto px-4 sm:px-6 py-5 flex-1 grid gap-6 lg:grid-cols-[248px_1fr]">
        {/* Left Studio Rail */}
        <aside className="space-y-4">
          <div className="space-y-2">
            <div className="flex items-center justify-between px-1">
              <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                视频系列 ({seriesList.length})
              </span>
              <button
                onClick={() => setNewSeriesOpen(true)}
                className="inline-flex items-center gap-0.5 rounded-lg bg-[var(--text-primary)] text-[var(--bg-surface)] px-2 py-1 text-[11px] font-semibold hover:opacity-90 transition cursor-pointer"
              >
                <Plus className="h-3 w-3" />
                新建
              </button>
            </div>

            <div className="space-y-1.5">
              {seriesList.length === 0 ? (
                <div className="studio-surface rounded-xl p-4 text-xs text-[var(--text-muted)]">
                  还没有系列，点击右上角「新建」或由 Agent 同步创建。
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
                      className={`w-full text-left rounded-xl p-3 transition cursor-pointer ${
                        active
                          ? "studio-elevated ring-1 ring-[var(--accent)]/50"
                          : "studio-surface opacity-85 hover:opacity-100"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-sm truncate">{s.name}</span>
                        {(s.waiting_review_count || 0) > 0 && (
                          <span className="shrink-0 rounded-full bg-[var(--accent)] px-1.5 py-0.5 text-[10px] font-bold text-white tabular-nums">
                            {s.waiting_review_count} 待审
                          </span>
                        )}
                      </div>
                      <div className="mt-1 flex items-center gap-2 text-[11px] text-[var(--text-muted)]">
                        <span>{s.episode_count ?? 0} 期</span>
                        <span>·</span>
                        <span>{s.series_asset_count ?? 0} 共享图</span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* Storage & Dedup Telemetry Card */}
          {stats && (
            <div className="studio-surface rounded-xl p-3.5 space-y-2.5 text-xs">
              <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                <Database className="h-3.5 w-3.5 text-[var(--accent)]" />
                存储概览
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-lg studio-subtle p-2">
                  <div className="text-[10px] text-[var(--text-muted)]">永久资产</div>
                  <div className="font-bold text-sm tabular-nums mt-0.5">{stats.active_assets}</div>
                </div>
                <div className="rounded-lg studio-subtle p-2">
                  <div className="text-[10px] text-[var(--text-muted)]">历史版本</div>
                  <div className="font-bold text-sm tabular-nums mt-0.5">{stats.total_versions}</div>
                </div>
              </div>
              <div className="text-[11px] text-[var(--text-secondary)] flex items-center justify-between">
                <span>实际磁盘占用</span>
                <span className="font-mono font-semibold tabular-nums">
                  {formatBytes(stats.unique_bytes)}
                </span>
              </div>
              {stats.saved_bytes > 0 && (
                <div className="text-[10px] text-emerald-600 dark:text-emerald-400">
                  SHA-256 去重已节省 {formatBytes(stats.saved_bytes)}
                </div>
              )}
            </div>
          )}
        </aside>

        {/* Main Workspace */}
        <main className="min-w-0">
          {selectedEpisodeId ? (
            <EpisodeView
              episodeId={selectedEpisodeId}
              stages={stages}
              onToast={pushToast}
              onBack={() => {
                setSelectedEpisodeId(null);
                if (selectedSeriesId) loadAll(selectedSeriesId);
              }}
              onListRefresh={() => {
                if (selectedSeriesId) loadAll(selectedSeriesId);
              }}
            />
          ) : !activeSeries ? (
            <div className="studio-elevated rounded-2xl p-12 text-center space-y-4">
              <div className="mx-auto w-fit">
                <BrandMark size={52} />
              </div>
              <div className="space-y-1.5">
                <h2 className="text-lg font-bold">欢迎使用 Explainer Studio</h2>
                <p className="text-xs text-[var(--text-secondary)] max-w-md mx-auto leading-relaxed">
                  永久沉淀系列风格锚点、角色三视图与透明底姿势库，集中管理每期成片、封面、镜头审片与多 Agent 接力状态。
                </p>
              </div>
              <button
                onClick={() => setNewSeriesOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] px-4 py-2.5 text-xs font-semibold text-white transition cursor-pointer"
              >
                <Plus className="h-4 w-4" />
                创建第一个系列
              </button>
            </div>
          ) : (
            <div className="space-y-5">
              {/* Series Hero Header + KPI Strip */}
              <div className="studio-surface rounded-2xl p-5 flex flex-wrap items-center justify-between gap-4">
                <div className="space-y-1">
                  <div className="flex items-center gap-2.5">
                    <h1 className="text-xl font-bold tracking-tight">{activeSeries.name}</h1>
                    <code className="rounded-md studio-subtle px-2 py-0.5 text-[11px] font-mono text-[var(--text-muted)]">
                      {activeSeries.id}
                    </code>
                  </div>
                  {activeSeries.description && (
                    <p className="text-xs text-[var(--text-secondary)] max-w-2xl">
                      {activeSeries.description}
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setSeriesUploadOpen(true)}
                    className="inline-flex items-center gap-1.5 rounded-xl studio-surface hover:border-[var(--border-strong)] px-3.5 py-2 text-xs font-semibold transition cursor-pointer"
                  >
                    <Upload className="h-3.5 w-3.5 text-[var(--accent)]" />
                    上传系列资产
                  </button>
                  <button
                    onClick={() => setNewEpOpen(true)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] px-3.5 py-2 text-xs font-semibold text-white transition cursor-pointer"
                  >
                    <Plus className="h-4 w-4" />
                    新建分集
                  </button>
                </div>
              </div>

              {/* Clean Studio Tabs */}
              <div className="flex flex-wrap items-center gap-1 border-b border-[var(--border)]">
                {[
                  { id: "episodes", label: `分集工作台 (${episodes.length})`, icon: Film },
                  {
                    id: "assets",
                    label: `系列永久资产库 (${(activeSeries.assets || []).filter((a) => a.is_active).length})`,
                    icon: Layers,
                  },
                  { id: "config", label: "series.json & 风格规矩", icon: BookOpen },
                ].map((item) => {
                  const Icon = item.icon;
                  const active = seriesTab === item.id;
                  return (
                    <button
                      key={item.id}
                      onClick={() => setSeriesTab(item.id as typeof seriesTab)}
                      className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-semibold border-b-2 transition cursor-pointer ${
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

              {/* TAB: Visual Episode Cards with Cover Thumbnails */}
              {seriesTab === "episodes" && (
                <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                  {episodes.length === 0 ? (
                    <div className="sm:col-span-2 xl:col-span-3 studio-surface rounded-2xl p-12 text-center text-xs text-[var(--text-muted)]">
                      该系列还没有分集。点击右上角「新建分集」开始制作第一期。
                    </div>
                  ) : (
                    episodes.map((ep) => {
                      const badge = STATUS_BADGE[ep.checkpoint_status] || STATUS_BADGE.working;
                      const stageName = stages.find((s) => s.stage === ep.stage)?.name || `阶段 ${ep.stage}`;
                      const pct = Math.round(((ep.stage + 1) / 10) * 100);
                      return (
                        <button
                          key={ep.id}
                          onClick={() => setSelectedEpisodeId(ep.id)}
                          className="studio-surface rounded-2xl overflow-hidden text-left hover:shadow-md hover:border-[var(--border-strong)] transition group flex flex-col cursor-pointer"
                        >
                          {/* 16:9 Cover Thumbnail */}
                          <div className="relative aspect-video bg-[var(--bg-subtle)] overflow-hidden border-b border-[var(--border)]">
                            {ep.cover_url ? (
                              <img
                                src={ep.cover_url}
                                alt={ep.title}
                                className="w-full h-full object-cover transition duration-300 group-hover:scale-[1.03]"
                              />
                            ) : (
                              <div className="w-full h-full flex flex-col items-center justify-center text-[var(--text-muted)] gap-1.5">
                                <Sparkles className="h-7 w-7 opacity-30" />
                                <span className="text-[11px]">待生成封面</span>
                              </div>
                            )}

                            <div className="absolute top-2.5 left-2.5 flex items-center gap-1.5">
                              <span className="rounded-md bg-slate-950/80 backdrop-blur-xs px-2 py-0.5 text-[11px] font-mono font-bold text-white">
                                EP{String(ep.episode_no).padStart(2, "0")}
                              </span>
                              {ep.has_final_video && (
                                <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/90 px-2 py-0.5 text-[10px] font-semibold text-white">
                                  <Play className="h-2.5 w-2.5 fill-current" />
                                  成片可播
                                </span>
                              )}
                            </div>

                            <div className="absolute top-2.5 right-2.5">
                              <span className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold backdrop-blur-sm ${badge.cls}`}>
                                {badge.label}
                              </span>
                            </div>
                          </div>

                          {/* Card Body */}
                          <div className="p-4 flex-1 flex flex-col gap-2.5">
                            <div>
                              <h3 className="font-bold text-sm leading-snug line-clamp-1 group-hover:text-[var(--accent)] transition">
                                {ep.title}
                              </h3>
                              <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)] mt-1">
                                <FolderKanban className="h-3.5 w-3.5 text-[var(--accent)]" />
                                <span className="truncate">
                                  阶段 {ep.stage}/9 · {stageName}
                                </span>
                              </div>
                            </div>

                            <div className="w-full h-1.5 rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                              <div
                                className="h-full rounded-full transition-all"
                                style={{
                                  width: `${pct}%`,
                                  background: "linear-gradient(90deg, #FF6B35, #5B5CE6)",
                                }}
                              />
                            </div>

                            <div className="mt-auto pt-1 flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                              <div className="flex items-center gap-2">
                                <span>{ep.asset_count ?? 0} 资产</span>
                                {(ep.rejected_asset_count || 0) > 0 && (
                                  <span className="text-rose-500 font-semibold">
                                    {ep.rejected_asset_count} 打回
                                  </span>
                                )}
                                {ep.locked_by && (
                                  <span className="inline-flex items-center gap-0.5 text-amber-500">
                                    <Lock className="h-3 w-3" />
                                    {ep.locked_by}
                                  </span>
                                )}
                              </div>
                              <span className="inline-flex items-center gap-1">
                                <Clock className="h-3 w-3" />
                                {formatTime(ep.updated_at)}
                              </span>
                            </div>
                          </div>
                        </button>
                      );
                    })
                  )}
                </div>
              )}

              {/* TAB: Categorized Series Vault */}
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
                    <div className="studio-subtle rounded-xl px-4 py-3 text-xs text-[var(--text-secondary)] flex flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-2">
                        <CheckCircle2 className="h-4 w-4 text-emerald-500 shrink-0" />
                        跨期永久复用的系列资产库：新开第 2、3… 期时，任意 Agent 拉取即自动复用以下画风与角色。
                      </span>
                    </div>

                    <CollapsibleSection title="风格锚点（全系列画风基准）" count={uniqCount(anchors)} defaultOpen={true}>
                      <AssetGrid
                        assets={anchors}
                        emptyText="暂未上传风格锚点。"
                        onToast={pushToast}
                        onChanged={() => loadAll(activeSeries.id)}
                      />
                    </CollapsibleSection>

                    <CollapsibleSection title="角色设定图（三视图与表情基准）" count={uniqCount(sheets)} defaultOpen={true}>
                      <AssetGrid
                        assets={sheets}
                        emptyText="暂未上传角色设定图。"
                        onToast={pushToast}
                        onChanged={() => loadAll(activeSeries.id)}
                      />
                    </CollapsibleSection>

                    <CollapsibleSection
                      title="透明底角色姿势库（动画直接叠加）"
                      count={uniqCount(poses)}
                      badge="透明 PNG"
                      defaultOpen={true}
                    >
                      <AssetGrid
                        assets={poses}
                        emptyText="暂未上传角色姿势图。"
                        onToast={pushToast}
                        onChanged={() => loadAll(activeSeries.id)}
                      />
                    </CollapsibleSection>

                    {others.length > 0 && (
                      <CollapsibleSection title="BGM / 其他共享素材" count={uniqCount(others)} defaultOpen={false}>
                        <AssetGrid
                          assets={others}
                          onToast={pushToast}
                          onChanged={() => loadAll(activeSeries.id)}
                        />
                      </CollapsibleSection>
                    )}
                  </div>
                );
              })()}

              {/* TAB: Series Config & USER_STYLE */}
              {seriesTab === "config" && (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs text-[var(--text-secondary)]">
                      所有接力 Agent 拉取分集时都会自动同步这两份系列配置
                    </div>
                    <button
                      onClick={handleSaveSeriesConfig}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] px-3.5 py-1.5 text-xs font-semibold text-white cursor-pointer"
                    >
                      <Save className="h-3.5 w-3.5" />
                      保存配置
                    </button>
                  </div>
                  <div className="grid gap-4 lg:grid-cols-2">
                    <div className="studio-surface rounded-2xl p-4 space-y-2">
                      <div className="font-mono text-xs font-bold">series.json</div>
                      <textarea
                        rows={22}
                        value={cfgJsonText}
                        onChange={(e) => setCfgJsonText(e.target.value)}
                        className="studio-input w-full rounded-xl p-3 font-mono text-xs leading-relaxed"
                      />
                    </div>
                    <div className="studio-surface rounded-2xl p-4 space-y-2">
                      <div className="font-mono text-xs font-bold">conventions/USER_STYLE.md</div>
                      <textarea
                        rows={22}
                        value={userStyleText}
                        onChange={(e) => setUserStyleText(e.target.value)}
                        placeholder="# 我的规矩（USER_STYLE）..."
                        className="studio-input w-full rounded-xl p-3 font-mono text-xs leading-relaxed"
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </main>
      </div>

      {/* Modals & Toasts */}
      <SettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} />

      {activeSeries && (
        <DropUploadModal
          open={seriesUploadOpen}
          onClose={() => setSeriesUploadOpen(false)}
          scope="series"
          seriesId={activeSeries.id}
          defaultPrefix="public/assets/series/characters/"
          onUploaded={async () => {
            await loadAll(activeSeries.id);
            pushToast("success", "系列资产上传完成");
          }}
        />
      )}

      {newSeriesOpen && (
        <div
          onClick={() => setNewSeriesOpen(false)}
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleCreateSeries}
            className="studio-elevated rounded-2xl max-w-md w-full p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-sm">新建视频系列</h3>
              <button type="button" onClick={() => setNewSeriesOpen(false)}>
                <X className="h-4 w-4 text-[var(--text-muted)]" />
              </button>
            </div>
            <div className="space-y-3 text-xs">
              <div>
                <label className="block font-medium text-[var(--text-secondary)] mb-1">系列 ID（slug）</label>
                <input
                  required
                  value={nsId}
                  onChange={(e) => setNsId(e.target.value)}
                  placeholder="ai-dabaihua"
                  className="studio-input w-full rounded-lg px-3 py-2 font-mono"
                />
              </div>
              <div>
                <label className="block font-medium text-[var(--text-secondary)] mb-1">系列名称</label>
                <input
                  required
                  value={nsName}
                  onChange={(e) => setNsName(e.target.value)}
                  placeholder="AI 大白话"
                  className="studio-input w-full rounded-lg px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-medium text-[var(--text-secondary)] mb-1">简介（可选）</label>
                <input
                  value={nsDesc}
                  onChange={(e) => setNsDesc(e.target.value)}
                  placeholder="面向普通人的 3–5 分钟 B 站中文 AI 科普"
                  className="studio-input w-full rounded-lg px-3 py-2"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setNewSeriesOpen(false)}
                className="rounded-lg studio-surface px-3.5 py-1.5 text-xs"
              >
                取消
              </button>
              <button
                type="submit"
                className="rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] px-4 py-1.5 text-xs font-semibold text-white cursor-pointer"
              >
                创建
              </button>
            </div>
          </form>
        </div>
      )}

      {newEpOpen && (
        <div
          onClick={() => setNewEpOpen(false)}
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleCreateEpisode}
            className="studio-elevated rounded-2xl max-w-md w-full p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-sm">新建分集</h3>
              <button type="button" onClick={() => setNewEpOpen(false)}>
                <X className="h-4 w-4 text-[var(--text-muted)]" />
              </button>
            </div>
            <div className="space-y-3 text-xs">
              <div className="grid grid-cols-3 gap-2">
                <div className="col-span-2">
                  <label className="block font-medium text-[var(--text-secondary)] mb-1">分集 Slug</label>
                  <input
                    required
                    value={neSlug}
                    onChange={(e) => setNeSlug(e.target.value)}
                    placeholder="ep02-rag"
                    className="studio-input w-full rounded-lg px-3 py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium text-[var(--text-secondary)] mb-1">期数</label>
                  <input
                    type="number"
                    min={1}
                    value={neNo}
                    onChange={(e) => setNeNo(e.target.value)}
                    placeholder="自动"
                    className="studio-input w-full rounded-lg px-3 py-2 font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="block font-medium text-[var(--text-secondary)] mb-1">标题</label>
                <input
                  required
                  value={neTitle}
                  onChange={(e) => setNeTitle(e.target.value)}
                  placeholder="RAG 到底是什么？"
                  className="studio-input w-full rounded-lg px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-medium text-[var(--text-secondary)] mb-1">顶部标题条短主题（≤10 字）</label>
                <input
                  value={neTopic}
                  onChange={(e) => setNeTopic(e.target.value)}
                  placeholder="RAG 原理"
                  className="studio-input w-full rounded-lg px-3 py-2"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setNewEpOpen(false)}
                className="rounded-lg studio-surface px-3.5 py-1.5 text-xs"
              >
                取消
              </button>
              <button
                type="submit"
                className="rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] px-4 py-1.5 text-xs font-semibold text-white cursor-pointer"
              >
                创建并打开
              </button>
            </div>
          </form>
        </div>
      )}

      <ToastStack items={toasts} onDismiss={(id) => setToasts((p) => p.filter((t) => t.id !== id))} />
    </div>
  );
}
