import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { ApiError, getSession, login } from "../data/api";
import { Icon } from "./Icon";

/**
 * Shows a login form when Summit is opened through a remote host name
 * (Tailscale) without a valid session; on this computer nothing changes. An
 * expired session mid-use (any 401) brings the form back.
 */
export function LoginGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<"checking" | "login" | "ok">("checking");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    getSession()
      .then((s) => !cancelled && setState(s.loginRequired && !s.authenticated ? "login" : "ok"))
      // No server (static preview, demo): show the app; it falls back to demo data.
      .catch(() => !cancelled && setState("ok"));
    const expired = () => setState("login");
    window.addEventListener("summit:login-required", expired);
    return () => {
      cancelled = true;
      window.removeEventListener("summit:login-required", expired);
    };
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await login(password);
      // Reload so every data request starts with the new session.
      window.location.reload();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not reach Summit.");
      setBusy(false);
    }
  };

  if (state === "ok") return <>{children}</>;
  if (state === "checking") return null;
  return (
    <main className="login">
      <form className="sec card-glow login-card" onSubmit={(e) => void submit(e)}>
        <div className="logo"><span className="logo-mark"><Icon name="peak" /></span>Summit</div>
        <p className="muted small">Your training data is protected. Enter the password set on the Summit computer.</p>
        <label className="field-label">Password
          <input type="password" autoComplete="current-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className="btn btn-grad" disabled={busy || !password}>{busy ? "Checking…" : "Log in"}</button>
      </form>
    </main>
  );
}
