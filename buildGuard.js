// Build-time guard for the API URL, kept separate from vite.config.js so it can
// be unit-tested. Without VITE_API_URL the app falls back to
// http://localhost:3001/api, which on a deployed site means every visitor's
// browser calls *their own* localhost and the dashboard shows a connection error.
//
// Only a real production deployment fails the build. Preview deployments and
// local/CI builds just get a warning, so a Vercel env var scoped to Production
// (a common setup) never breaks previews.
export function checkApiUrl({ mode, apiUrl, vercelEnv }) {
  if (mode !== 'production' || apiUrl) return { ok: true };

  if (vercelEnv === 'production') {
    return {
      ok: false,
      message: 'VITE_API_URL is not set for this production deployment. Set it in Vercel (Project Settings > Environment Variables) to https://<your-backend>/api, otherwise the live site will call localhost.'
    };
  }
  return {
    ok: true,
    warning: 'VITE_API_URL is not set; this build will call http://localhost:3001/api. Fine for local/CI builds, not for a deployed site.'
  };
}
