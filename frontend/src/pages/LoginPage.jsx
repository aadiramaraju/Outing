import { useState } from "react";
import { Navigate, useLocation, useNavigate } from "react-router";
import { useAuth } from "../auth/AuthContext.jsx";

export default function LoginPage() {
  const { isAuthenticated, signIn } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [identifier, setIdentifier] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  if (isAuthenticated) return <Navigate to="/" replace />;

  async function handleSubmit(event) {
    event.preventDefault();
    setError("");
    setSubmitting(true);
    try {
      await signIn(identifier.trim());
      navigate(location.state?.from?.pathname || "/", { replace: true });
    } catch (requestError) {
      setError(requestError.message || "We couldn't sign you in. Check your details and try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="login-shell">
      <section className="login-story" aria-label="About OutingMate">
        <a className="brand brand-light" href="/" aria-label="OutingMate home">
          <span className="brand-mark">O</span><span>outingmate</span>
        </a>
        <div className="story-content">
          <span className="eyebrow eyebrow-light">THE DAY OUT, ALL TOGETHER</span>
          <h1>Every outing<br />starts with a<br /><em>good plan.</em></h1>
          <p>One clear place for your trip, your pickup, and the people you’re travelling with.</p>
          <div className="route-art" aria-hidden="true">
            <span className="route-dot dot-start" /><span className="route-line" />
            <span className="route-pin"><span>⌖</span></span>
            <span className="route-label label-start">OFFICE</span><span className="route-label label-end">DAY OUT</span>
          </div>
        </div>
        <span className="story-foot">A smoother way to get there.</span>
      </section>

      <section className="login-panel">
        <div className="login-card">
          <div className="mobile-brand brand"><span className="brand-mark">O</span><span>outingmate</span></div>
          <span className="eyebrow">WELCOME BACK</span>
          <h2>Sign in to your trip</h2>
          <p className="form-intro">Sign in with your company email or employee ID.</p>
          <form onSubmit={handleSubmit} className="login-form">
            <label htmlFor="identifier">Company email or employee ID</label>
            <input
              id="identifier" name="identifier" autoComplete="username" required
              value={identifier} onChange={(event) => setIdentifier(event.target.value)}
              placeholder="you@company.com or EMP-001"
            />

            {error && <div className="form-error" role="alert">{error}</div>}
            <button className="primary-button" type="submit" disabled={submitting}>
              {submitting ? <><span className="spinner" /> Signing in…</> : <>Sign in <span aria-hidden="true">→</span></>}
            </button>
          </form>
          <div className="secure-note"><span aria-hidden="true">▣</span> Enter your registered email or employee ID to sign in.</div>
        </div>
        <footer className="login-footer">© {new Date().getFullYear()} OutingMate <span>•</span> Company outing portal</footer>
      </section>
    </main>
  );
}

