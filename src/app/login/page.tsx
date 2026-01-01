// Household login screen (docs/DESIGN.md §12 Auth). A single shared
// household password gates the whole app (src/middleware.ts) — there is no
// per-user account here, matching CLAUDE.md's "no per-person attribution"
// rule. Excluded from the auth gate itself (see src/middleware.ts's matcher)
// so it's always reachable.
import { loginAction } from "./actions";

// This reads searchParams (client-supplied query state, e.g. ?error=1) on
// every request, so it must never be statically prerendered/cached.
export const dynamic = "force-dynamic";

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const params = await searchParams;
  const hasError = params.error === "1";
  const from = typeof params.from === "string" ? params.from : undefined;

  return (
    <div className="flex flex-1 items-center justify-center bg-surface px-4 py-10">
      <div className="card w-full max-w-sm p-6">
        <h1 className="font-display text-xl font-semibold tracking-tight text-ink">
          Sign In
        </h1>

        <form action={loginAction} className="mt-6 flex flex-col gap-3">
          {from && <input type="hidden" name="from" value={from} />}

          <label className="flex flex-col gap-1 text-sm text-ink">
            Password
            <input
              type="password"
              name="password"
              required
              autoFocus
              className="input"
            />
          </label>

          {hasError && (
            <p
              className="rounded-xl bg-danger-soft px-3 py-2 text-sm font-medium text-danger"
              role="alert"
            >
              Incorrect password
            </p>
          )}

          <button
            type="submit"
            className="mt-2 btn btn-primary"
          >
            Log in
          </button>
        </form>
      </div>
    </div>
  );
}
