/** One request of the scanner's to ODIN, about one project (ODIN-1139): signed in as the hooks are, in the conversation's session, with a time limit. */
import { sessionHeader } from "../hooks/session.mjs";
import { token } from "../hooks/stream.mjs";

export const AWAY = "the ODIN server could not be reached";
export const paused = (env = process.env) => env.VILIHA_RECORD === "off" || env.VILIHA_MAP === "off";

/** What a job of the project's own pipeline proves itself with (ODIN-1141): the ID token its code host signed, never a stored secret. */
export function jobOf(env = process.env) {
  const [id_token, company, repository] = [env.ODIN_ID_TOKEN, env.ODIN_COMPANY, env.ODIN_REPOSITORY];
  return id_token && company && repository ? { id_token, company, repository } : null;
}

/** `send(method, path, body)` gives { status, body }, status 0 when the server could not be reached. */
export function sender(project, session, { env = process.env, fetchImpl = fetch, auth = token(env) } = {}) {
  const api = (env.VILIHA_API ?? "https://api.viliha.com").replace(/\/+$/, "");
  const job = jobOf(env);
  return async (method, path, body) => {
    // A pipeline has one address for both questions, and names the project beside its token.
    const [at, headers, sent] = job && path.startsWith("/map/tests")
      ? ["/v1/map/tests/ci", {}, { ...job, project, [path.endsWith("/run") ? "ran" : "change"]: body }]
      : [`/v1/projects/${encodeURIComponent(project)}${path}`, { authorization: `Bearer ${auth}`, ...sessionHeader(session) }, body];
    try {
      const res = await fetchImpl(`${api}${at}`, { method, headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(sent), signal: AbortSignal.timeout(60000) });
      return { status: res.status, ok: res.status >= 200 && res.status < 300, body: await res.json().catch(() => ({})) };
    } catch {
      return { status: 0, ok: false, body: {} };
    }
  };
}
