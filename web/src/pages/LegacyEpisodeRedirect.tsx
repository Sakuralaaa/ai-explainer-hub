import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { navigate, paths } from "../lib/router";
import { Empty, Skeleton } from "../ui/Card";

/** Old links (#/ep/<id>) → #/s/<seriesId>/e/<slug>, keeping tab / time / version. */
export default function LegacyEpisodeRedirect({ id, query }: { id: string; query: URLSearchParams }) {
  const [missing, setMissing] = useState(false);
  const qs = query.toString();
  useEffect(() => {
    let alive = true;
    api
      .getEpisode(id)
      .then((ep) => {
        if (alive) navigate(paths.episode(ep, Object.fromEntries(new URLSearchParams(qs))), true);
      })
      .catch(() => alive && setMissing(true));
    return () => {
      alive = false;
    };
  }, [id, qs]);
  if (missing)
    return (
      <Empty action={<a href={paths.home()} className="text-sm text-[var(--accent)] hover:underline">回到项目列表</a>}>
        找不到这一期，可能已经被删除了
      </Empty>
    );
  return <Skeleton className="h-[60vh]" />;
}
