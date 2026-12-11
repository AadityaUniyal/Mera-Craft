import { handle, type Env } from "./handler";

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    try {
      return await handle(req, env);
    } catch {
      // Never echo internals; the Cloudflare dashboard keeps the real error.
      return new Response(JSON.stringify({ error: "server error" }), {
        status: 500,
        headers: { "content-type": "application/json", "access-control-allow-origin": env.ALLOWED_ORIGIN },
      });
    }
  },
};
