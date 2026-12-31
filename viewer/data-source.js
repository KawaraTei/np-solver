// The hosted build supplies this URL to the browser and the chat Worker together.
const origin = typeof NP_DATA_ORIGIN === "undefined" ? "" : NP_DATA_ORIGIN;
const version = /^[a-f0-9]{32}$/;

export function validRelease(id) {
  return typeof id === "string" && version.test(id);
}

export async function currentRelease() {
  if (!origin) return null;
  const response = await fetch(origin + "/v1/current", {cache:"no-store", credentials:"omit"});
  const id = await response.text();
  if (!response.ok || !validRelease(id)) throw Error("計算データの版を確認できませんでした");
  return id;
}

// Pin one release per open page. Chat requests carry the same ID.
let pending;
export function pageRelease() {
  return pending ??= currentRelease().catch(error => { pending = undefined; throw error; });
}

export function remoteFile(id, name) {
  if (!origin || !validRelease(id) || !/^[a-zA-Z0-9.-]+\.(bin|json)$/.test(name))
    throw Error("Invalid data URL");
  return fetch(origin + "/v1/" + id + "/" + name, {credentials:"omit", redirect:"error"});
}

export async function fetchData(path) {
  if (!origin) return fetch(path);
  if (!path.startsWith("./data/")) throw Error("Invalid data path");
  return remoteFile(await pageRelease(), path.slice(7));
}
