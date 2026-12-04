import { useState, type FormEvent } from "react";
import { api } from "../lib/api";
import { BrandMark } from "../components/BrandMark";
import { Button } from "../ui/Button";
import { Input } from "../ui/Field";

export function LoginPage({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!password) return;
    setBusy(true);
    setError("");
    try {
      await api.login(password);
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center px-4">
      <form onSubmit={submit} className="w-full max-w-sm space-y-6">
        <div className="flex flex-col items-center gap-3 text-center">
          <BrandMark size={52} />
          <div>
            <h1 className="text-xl font-semibold">Explainer Studio</h1>
            <p className="mt-1 text-sm text-[var(--text-muted)]">看成片、审镜头，助手们接着干活</p>
          </div>
        </div>
        <div className="space-y-3">
          <Input
            type="password"
            autoFocus
            autoComplete="current-password"
            placeholder="访问密码"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          {error && <p className="text-sm text-rose-500">{error}</p>}
          <Button type="submit" variant="primary" className="w-full" disabled={busy || !password}>
            {busy ? "正在进入…" : "进入"}
          </Button>
        </div>
      </form>
    </div>
  );
}
