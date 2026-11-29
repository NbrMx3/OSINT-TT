import { useState, type FormEvent, type ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { ArrowRight, Building2, LoaderCircle } from "lucide-react";
import { AuthShell } from "../../components/auth/AuthShell";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { useAuth } from "../../context/useAuth";
import { getEnterpriseLoginProviders, getEnterpriseLoginUrl, type LoginProvider } from "../../services/authService";
import { getApiErrorMessage } from "../../utils/errors";

function LoginPage() {
  const { login, verifyMfa, verifySsoMfa } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const ssoMfa = new URLSearchParams(location.search).get("ssoMfa") === "1";
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [challengeToken, setChallengeToken] = useState("");
  const [tenantSlug, setTenantSlug] = useState("");
  const [providers, setProviders] = useState<LoginProvider[]>([]);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    setPending(true);
    try {
      if (ssoMfa) {
        await verifySsoMfa(code);
      } else if (challengeToken) {
        await verifyMfa(challengeToken, code);
      } else {
        const result = await login({ email, password });
        if ("mfaRequired" in result) {
          setChallengeToken(result.challengeToken);
          return;
        }
      }
      const state = location.state as { from?: string } | null;
      navigate(state?.from ?? "/dashboard", { replace: true });
    } catch (reason) {
      setError(getApiErrorMessage(reason, ssoMfa || challengeToken ? "Unable to verify authenticator code." : "Unable to sign in."));
    } finally {
      setPending(false);
    }
  }

  async function findEnterpriseProviders() {
    setError("");
    setProviders([]);
    setPending(true);
    try {
      const result = await getEnterpriseLoginProviders(tenantSlug.trim());
      setProviders(result);
      if (!result.length) setError("No enterprise sign-in providers are configured for that workspace.");
    } catch (reason) {
      setError(getApiErrorMessage(reason, "Unable to find enterprise sign-in providers."));
    } finally {
      setPending(false);
    }
  }

  const isMfa = ssoMfa || Boolean(challengeToken);
  return (
    <AuthShell
      eyebrow="Secure access"
      title={isMfa ? "Verify your identity." : "Welcome back, analyst."}
      description={isMfa ? "Enter the six-digit code from your authenticator app, or use a recovery code." : "Sign in to continue to your intelligence workspace."}
    >
      <form className="space-y-4" onSubmit={submit}>
        {isMfa ? (
          <Field label="Authenticator or recovery code">
            <Input autoFocus autoComplete="one-time-code" inputMode="numeric" placeholder="123456" required value={code} onChange={(event) => setCode(event.target.value)} />
          </Field>
        ) : (
          <>
            <Field label="Work email">
              <Input autoComplete="email" placeholder="analyst@organization.com" required type="email" value={email} onChange={(event) => setEmail(event.target.value)} />
            </Field>
            <Field label="Password">
              <Input autoComplete="current-password" placeholder="Enter your password" required type="password" value={password} onChange={(event) => setPassword(event.target.value)} />
            </Field>
            <div className="flex justify-end">
              <Link className="text-[10px] font-medium text-cyan-300 hover:text-cyan-200" to="/forgot-password">Forgot password?</Link>
            </div>
          </>
        )}
        {error && <p aria-live="polite" className="rounded-md border border-rose-400/20 bg-rose-400/[0.08] px-3 py-2.5 text-xs text-rose-200">{error}</p>}
        <Button className="w-full" disabled={pending} type="submit">
          {pending ? <LoaderCircle className="animate-spin" size={15} /> : <ArrowRight size={15} />}
          {pending ? "Verifying..." : isMfa ? "Verify and continue" : "Sign in"}
        </Button>
        {challengeToken && <button className="w-full text-center text-[10px] text-slate-500 hover:text-cyan-300" type="button" onClick={() => { setChallengeToken(""); setCode(""); setError(""); }}>Use a different account</button>}
      </form>

      {!isMfa && (
        <>
          <div className="my-5 flex items-center gap-3 text-[10px] uppercase tracking-widest text-slate-600">
            <span className="h-px flex-1 bg-white/[0.08]" />
            Enterprise SSO
            <span className="h-px flex-1 bg-white/[0.08]" />
          </div>
          <div className="space-y-3">
            <Field label="Workspace slug">
              <Input autoComplete="organization" placeholder="your-workspace" value={tenantSlug} onChange={(event) => setTenantSlug(event.target.value)} />
            </Field>
            <Button className="w-full" disabled={pending || !tenantSlug.trim()} type="button" variant="outline" onClick={findEnterpriseProviders}>
              {pending ? <LoaderCircle className="animate-spin" size={15} /> : <Building2 size={15} />}
              Find sign-in providers
            </Button>
            {providers.map((provider) => (
              <Button key={provider.providerKey} className="w-full" type="button" variant="outline" onClick={() => window.location.assign(getEnterpriseLoginUrl(tenantSlug.trim(), provider.providerKey))}>
                Continue with {provider.label}
              </Button>
            ))}
          </div>
        </>
      )}

      {!isMfa && <p className="pt-4 text-center text-xs text-slate-600">New to OSINT-X? <Link className="font-medium text-cyan-300 hover:text-cyan-200" to="/register">Create an account</Link></p>}
      <p className="pt-2 text-center text-[10px] text-slate-600"><Link className="text-cyan-300 hover:underline" to="/admin/login">Administrator sign in</Link></p>
    </AuthShell>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="block space-y-2"><span className="text-[10px] font-medium uppercase tracking-wider text-slate-500">{label}</span>{children}</label>;
}

export default LoginPage;
