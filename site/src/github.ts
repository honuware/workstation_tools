// Sign-in through GitHub: it says who someone is, and nothing more is asked of it (no scope, so the token it gives
// can read only what's public, and is dropped at once). Whether they get in is the list's to say, not GitHub's.
export interface GitHub { web: string; api: string; client: string; secret: string }

export const GITHUB = { web: 'https://github.com', api: 'https://api.github.com' };

export function signInAddress(github: GitHub, state: string, back: string): string {
  return `${github.web}/login/oauth/authorize?${new URLSearchParams({ client_id: github.client, redirect_uri: back, state, allow_signup: 'false' })}`;
}

/** Who the code GitHub sent back stands for. */
export async function whoIs(github: GitHub, code: string, back: string): Promise<{ id: number; login: string }> {
  const headers = { Accept: 'application/json', 'User-Agent': 'review-site' };
  const ask = async (url: string, init: RequestInit): Promise<Record<string, unknown>> => {
    const r = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(15_000) });
    if (!r.ok) throw new Error(`GitHub answered ${r.status}.`);
    return Object(await r.json());
  };
  const given = await ask(`${github.web}/login/oauth/access_token`, {
    method: 'POST', headers, body: new URLSearchParams({ client_id: github.client, client_secret: github.secret, code, redirect_uri: back }),
  });
  if (typeof given.access_token !== 'string') throw new Error('GitHub took no sign-in from that code.');
  const user = await ask(`${github.api}/user`, { headers: { ...headers, Authorization: `Bearer ${given.access_token}` } });
  if (!Number.isSafeInteger(user.id) || typeof user.login !== 'string') throw new Error("GitHub didn't say who that is.");
  return { id: user.id as number, login: user.login };
}
