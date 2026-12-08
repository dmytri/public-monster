import { test, expect, describe, beforeAll, afterAll } from "bun:test";
import type { Server, Subprocess } from "bun";

// Exercises the real server (child process, no TEST shortcut) against a stub Hanko
// that models the three interesting /me shapes: 401, no username, username set.
//
// Ports are OS-assigned so this file cannot collide with the fixed ports the other
// test files use when the whole suite runs in one process.

let hanko: Server<undefined> | undefined;
let app: Subprocess<"ignore", "pipe", "inherit"> | undefined;
let appUrl = "";

interface ChildBanner {
  port: number;
}

// Resolves with the port the child bound, read from its banner: no fixed sleep.
async function readListeningPort(
  child: Subprocess<"ignore", "pipe", "inherit">,
): Promise<ChildBanner> {
  const reader = child.stdout.getReader();
  const decoder = new TextDecoder();
  let seen = "";
  const deadline = Date.now() + 15_000;
  try {
    while (Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      seen += decoder.decode(value);
      const match = seen.match(/LISTENING=(\d+)/);
      if (match) return { port: Number(match[1]) };
    }
  } finally {
    reader.releaseLock();
  }
  throw new Error(`server did not start: ${seen}`);
}

beforeAll(async () => {
  hanko = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      if (new URL(req.url).pathname !== "/me") return new Response("Not found", { status: 404 });
      const token = (req.headers.get("authorization") ?? "").replace("Bearer ", "");
      if (token === "good")
        return Response.json({ id: "u1", user_id: "u1", username: { username: "dmytri" } });
      if (token === "no-username") return Response.json({ user_id: "u2", username: null });
      return Response.json({ code: 401, message: "Unauthorized" }, { status: 401 });
    },
  });

  app = Bun.spawn(
    [
      "bun",
      "-e",
      `import { startServer } from "./src/app"; const s = startServer(0); console.log("LISTENING=" + s.port);`,
    ],
    {
      cwd: import.meta.dir + "/..",
      env: {
        ...process.env,
        HANKO_API_URL: `http://127.0.0.1:${hanko.port}`,
        BUNNY_STORAGE_URL: "https://storage.invalid/zone",
        BUNNY_API_KEY: "test-key",
      },
      stdout: "pipe",
      stderr: "inherit",
    },
  );

  appUrl = `http://localhost:${(await readListeningPort(app)).port}`;
});

afterAll(() => {
  app?.kill();
  hanko?.stop(true);
});

describe("Auth: session and username mapping", () => {
  test("no cookie -> 401, not 500", async () => {
    const res = await fetch(`${appUrl}/api/whoami`);
    expect(res.status).toBe(401);
  });

  test("invalid token -> 401", async () => {
    const res = await fetch(`${appUrl}/api/whoami`, {
      headers: { Cookie: "hanko=bogus" },
    });
    expect(res.status).toBe(401);
  });

  test("valid session without a username -> 403", async () => {
    const res = await fetch(`${appUrl}/api/whoami`, {
      headers: { Cookie: "hanko=no-username" },
    });
    expect(res.status).toBe(403);
    expect(await res.text()).toBe("Username not set");
  });

  test("valid session with a username -> 200 with user info", async () => {
    const res = await fetch(`${appUrl}/api/whoami`, {
      headers: { Cookie: "hanko=good" },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ userid: "u1", username: "dmytri" });
  });

  test("protected file routes use the same mapping", async () => {
    expect((await fetch(`${appUrl}/api/files`)).status).toBe(401);
    expect(
      (await fetch(`${appUrl}/api/files`, { headers: { Cookie: "hanko=no-username" } })).status,
    ).toBe(403);
  });
});
