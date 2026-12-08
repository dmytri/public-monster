/// <reference types="bun-types" />
/* global Bun, process */

declare global {
  var TEST: Readonly<Record<string, string | number | boolean>> | undefined
}

type UserInfo = { userid: string; username: string };

const USERNAME_RE = /^[a-zA-Z0-9_-]+$/;

// null = no valid session. `username` is '' for accounts that have not picked a handle yet.
export async function getUserInfo(req: Bun.BunRequest, HANKO_API_URL: string): Promise<UserInfo | null> {
  if (typeof globalThis.TEST !== 'undefined' && typeof globalThis.TEST.username == 'string')
    return { userid: 'TEST_USERID', username: globalThis.TEST.username };

  const token: string | null = req.cookies.get('hanko');

  if (!token)
    return null;

  const meRes = await fetch(`${HANKO_API_URL}/me`, {
    headers: { Authorization: `Bearer ${token}` }
  });

  if (meRes.status === 401 || meRes.status === 403) return null;
  if (!meRes.ok) throw new Error('Failed to fetch user');
  const me = await meRes.json();
  const id = me?.user_id ?? me?.id;
  const username = me?.username?.username;

  if (typeof id !== 'string' || !id)
    throw new Error('Invalid user ID');

  return Object.freeze({
    userid: id,
    username: typeof username === 'string' && USERNAME_RE.test(username) ? username : ''
  });
}

type AuthedHandler = (
  req: Bun.BunRequest,
  user: UserInfo,
) => Promise<Response> | Response;

export function requireAuth(handler: AuthedHandler, HANKO_API_URL: string) {
  return async (req: Bun.BunRequest): Promise<Response> => {
    const user = await getUserInfo(req, HANKO_API_URL);
    if (!user) return new Response("Unauthorized", { status: 401 });
    if (!user.username) return new Response("Username not set", { status: 403 });
    return handler(req, user);
  };
}