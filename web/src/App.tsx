import { Suspense, lazy, useEffect, useState } from "react";
import { Settings } from "lucide-react";
import { api } from "./lib/api";
import { startLive, stopLive } from "./lib/live";
import { paths, useLegacyRedirect, useRoute } from "./lib/router";
import type { StageMeta } from "./lib/types";
import { BrandMark } from "./components/BrandMark";
import { IconButton } from "./ui/Button";
import { Skeleton } from "./ui/Card";
import { LoginPage } from "./pages/LoginPage";
import { HomePage } from "./pages/HomePage";

// Route-level code splitting: the project list loads first, everything else on demand.
const EpisodePage = lazy(() => import("./pages/episode/EpisodePage"));
const SeriesPage = lazy(() => import("./pages/SeriesPage"));
const SettingsModal = lazy(() => import("./pages/SettingsModal"));
const LegacyEpisodeRedirect = lazy(() => import("./pages/LegacyEpisodeRedirect"));

export function App() {
  const [auth, setAuth] = useState<"loading" | "in" | "out">("loading");
  const [stages, setStages] = useState<StageMeta[]>([]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const route = useRoute();
  useLegacyRedirect();

  async function check() {
    try {
      const s = await api.authStatus();
      setStages(s.stages);
      setAuth(s.authenticated ? "in" : "out");
    } catch {
      setAuth("out");
    }
  }

  useEffect(() => {
    check();
  }, []);

  useEffect(() => {
    if (auth !== "in") return;
    startLive();
    return () => stopLive();
  }, [auth]);

  if (auth === "loading") {
    return <div className="min-h-screen" />;
  }
  if (auth === "out") return <LoginPage onDone={check} />;

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-40 border-b border-[var(--border)] bg-[var(--bg-app)]/85 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-3 px-4 sm:px-6">
          <a href={paths.home()} className="flex items-center gap-2.5 font-semibold">
            <BrandMark size={28} />
            <span className="text-[15px]">Explainer Studio</span>
          </a>
          <IconButton label="设置" onClick={() => setSettingsOpen(true)}>
            <Settings className="h-[18px] w-[18px]" />
          </IconButton>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 pb-24 pt-5 sm:px-6 sm:pt-8">
        <Suspense fallback={<Skeleton className="h-[60vh]" />}>
          {route.name === "home" && <HomePage />}
          {route.name === "series" && <SeriesPage key={route.id} seriesId={route.id} />}
          {route.name === "episode" && (
            <EpisodePage key={`${route.seriesId}/${route.slug}`} seriesId={route.seriesId} slug={route.slug} stages={stages} query={route.query} />
          )}
          {route.name === "legacyEpisode" && <LegacyEpisodeRedirect id={route.id} query={route.query} />}
        </Suspense>
      </main>

      {settingsOpen && (
        <Suspense fallback={null}>
          <SettingsModal
            onClose={() => setSettingsOpen(false)}
            onLoggedOut={() => {
              setSettingsOpen(false);
              setAuth("out");
            }}
          />
        </Suspense>
      )}
    </div>
  );
}
