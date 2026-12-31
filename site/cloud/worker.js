// Only expose named files in a published index. The bucket and the packs stay private.
let cached;
async function indexFor(bucket, version) {
  if (cached?.version === version && cached.bucket === bucket) return cached.index;
  const object = await bucket.get("releases/" + version + ".json");
  if (!object) return;
  const index = await object.json();
  cached = {bucket, version, index};
  return index;
}

export default {
  async fetch(request, env) {
    const headers = {
      "Access-Control-Allow-Origin": "*",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store"
    };
    const error = status => new Response(null, {status, headers});
    const head = request.method === "HEAD";
    if (!head && request.method !== "GET") return error(405);
    const {pathname} = new URL(request.url);
    if (pathname === "/v1/current") {
      if (!/^[a-f0-9]{32}$/.test(env.RELEASE)) return error(503);
      return new Response(head ? null : env.RELEASE, {headers});
    }
    const match = /^\/v1\/([a-f0-9]{32})\/([A-Za-z0-9.-]+\.(?:json|bin))$/.exec(pathname);
    if (!match) return error(404);
    const [,version,name] = match;
    const index = await indexFor(env.DATA, version);
    const entry = index?.files[name];
    if (!entry) return error(404);
    const [part,offset,length] = entry;
    const object = await env.DATA.get("packs/" + index.packs[part], {range:{offset,length}});
    if (!object || object.range?.length !== length) return error(502);
    headers["Cache-Control"] = "public, max-age=31536000, immutable, no-transform";
    headers["Content-Type"] = name.endsWith(".json") ? "application/json" : "application/octet-stream";
    headers["Content-Length"] = String(length);
    if (head) await object.body.cancel();
    return new Response(head ? null : object.body, {headers});
  }
};
