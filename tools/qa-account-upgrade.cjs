const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os"),
  crypto = require("node:crypto");
const ss = path.resolve(__dirname, ".."),
  projects = process.env.QA_PROJECTS || path.dirname(ss);
assert(process.platform === "darwin");
const riverBin = process.env.QA_RIVER_BIN,
  chessBin = process.env.QA_CHESS_BIN;
assert(
  riverBin && chessBin && fs.existsSync(riverBin) && fs.existsSync(chessBin),
);
const relayFile =
  process.env.QA_RELAY_FILE || projects + "/river/server/relay.mjs";
const { _electron } = require(projects + "/river/node_modules/playwright");
const base = fs.mkdtempSync("/private/tmp/seven-qa-"),
  user = base + "/launcher",
  old = os.homedir() + "/Library/Application Support/Sevensave";
const catalog = require(ss + "/catalog/catalog.json"),
  orig = require(old + "/installed.json"),
  copy = structuredClone(orig);
const json = (p, v) => fs.writeFileSync(p, JSON.stringify(v));
const mkdir = (p) => fs.mkdirSync(p, { recursive: true });
const electron =
  ss + "/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron";
const bin = (dir, app) =>
  dir + "/" + app + "/Contents/MacOS/" + app.slice(0, -4);
const legacy = Object.keys(copy.games);
const expected = {
  river: "1.8.3",
  alias: "0.1.0",
  zavodskie: "1.0.3",
  zaderzhka: "2.0.0",
  "blind-zone": "0.7.0",
};
for (const id of legacy)
  assert(
    expected[id] && copy.games[id].version === expected[id],
    "Use the tested 0.1.2 library fixture",
  );
function quoted(value) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}
function fixture(id, version, actual, profile, riverCode) {
  const e = catalog.games.find((g) => g.id === id).executable.mac;
  const local = base + "/library/" + id,
    exe = bin(local, e);
  mkdir(path.dirname(exe));
  fs.writeFileSync(
    exe,
    `#!/bin/zsh
set -eu
[[ ${profile ? " -n " : " -z "}"${"\${SEVENSAVE_PROFILE:-}"}" ]] || exit 32
[[ ${riverCode ? " -n " : " -z "}"${"\${SEVENSAVE_RIVER_CODE:-}"}" ]] || exit 33
[[ -z "${"\${SEVENSAVE_KEY:-}"}" ]] || exit 34
echo $$ > "${base}/${id}.pid"
exec ${quoted(actual)} "--user-data-dir=${base}/userdata-${id}" "--host-resolver-rules=MAP * ~NOTFOUND" --disable-background-networking
`,
    { mode: 0o755 },
  );
  copy.games[id] = {
    installedAt: new Date().toISOString(),
    ...copy.games[id],
    dir: local,
    version,
  };
}
for (const id of legacy) {
  const e = catalog.games.find((g) => g.id === id).executable.mac;
  fixture(id, copy.games[id].version, bin(orig.games[id].dir, e), false, false);
}
mkdir(user + "/catalog");
json(user + "/installed.json", copy);
json(user + "/settings.json", {
  minimizeOnLaunch: false,
  libraryDir: base + "/library",
});
json(user + "/catalog/catalog.json", {
  schema: 1,
  games: catalog.games.filter((g) => g.id !== "chess"),
});
const secret = "ABCDEFGHJKMNPQRSTVWX",
  pass = "dummy-qa-password";
let app, w, relay, server, url, child;
const close = async () => {
  if (app) {
    await app.close();
    app = null;
  }
};
const start = async (oldApp = false) => {
  app = await _electron.launch({
    executablePath: oldApp
      ? "/Applications/Sevensave.app/Contents/MacOS/Sevensave"
      : process.argv[2] || electron,
    args: [
      ...(!oldApp && !process.argv[2] ? [ss] : []),
      "--user-data-dir=" + user,
      "--host-resolver-rules=MAP * ~NOTFOUND",
    ],
    env: {
      ...process.env,
      SEVENSAVE_ACCOUNTS_URL: url,
      SEVENSAVE_KEY: "test-only",
    },
  });
  w = await app.firstWindow();
  w.setDefaultTimeout(75000);
  await w.locator(".rail").waitFor();
  await w.waitForFunction(async () => !(await window.sevensave.state()).restoring);
  const state = await w.evaluate(() => window.sevensave.state());
  assert.deepEqual(state.installed, copy.games);
  assert.deepEqual(state.play, copy.play);
  assert.equal(state.settings.libraryDir, base + "/library");
  console.log("library OK", state.version, Object.keys(state.installed).length);
  return state;
};
const click = (t) => w.getByText(t, { exact: true }).first().click();
const state = () => w.evaluate(() => window.sevensave.state());
const openGame = async (id) => {
  const title = catalog.games.find((g) => g.id === id).title;
  await w.locator(".rail").getByText(title, { exact: true }).click();
  await click("Играть");
  await w.locator(".slab--running").waitFor();
  await w.waitForTimeout(1500);
  const file = base + "/" + id + ".pid";
  for (let i=0; i<100 && !fs.existsSync(file); i++) await w.waitForTimeout(100);
  const pid = Number(fs.readFileSync(file, "utf8"));
  assert(Number.isSafeInteger(pid) && pid > 1);
  child = pid;
  process.kill(child, 0);
  console.log("started", id, copy.games[id].version);
  process.kill(child, "SIGTERM");
  child = null;
  await w.locator(".slab--running").waitFor({ state: "hidden" });
  copy.play = (await state()).play;
};
(async () => {
  const { createRelay } = await import(relayFile);
  const { accountsServer } = await import(ss + "/server/accounts.mjs");
  relay = await createRelay({ port: 0, host: "127.0.0.1" });
  const endpoint = "http://127.0.0.1:" + relay.port + "/api/me";
  const checkRiver = async (existing) =>
    (
      await fetch(endpoint, {
        method: "POST",
        body: JSON.stringify({
          secret,
          existing,
          legacy: { rating: 1532, games: 41 },
        }),
      })
    ).json();
  const before = await checkRiver(false);
  assert.equal(before.rating, 1532);
  server = accountsServer({
    file: base + "/ss.sqlite",
    key: crypto.randomBytes(32).toString("hex"),
    river: endpoint,
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = "http://127.0.0.1:" + server.address().port + "/";
  await start(true);
  await close();
  const a = await start();
  assert.equal(a.profile, null);
  await click("Войти в Seven Save");
  await click("Создать аккаунт");
  await w.locator("input[autocomplete=username]").fill("tester_qa");
  await w.locator("input[type=password]").fill(pass);
  await click("Создать аккаунт");
  await w.locator(".account-code code").waitFor();
  const recovery = await w.locator(".account-code code").innerText();
  await w.locator(".rail").getByText("Ривер", { exact: true }).click();
  await w.locator(".rail").getByText("tester_qa").click();
  assert.equal(await w.locator(".account-code code").innerText(), recovery);
  await click("Я сохранил код");
  await w.getByLabel("Имя в играх").fill("Миграция");
  await click("Сохранить профиль");
  await w.getByText(/Профиль сохранён/).waitFor();
  await w.getByLabel("Код Ривера").fill(secret);
  await click("Привязать этот аккаунт");
  await w.getByText("Привязан к Seven Save").waitFor();
  const p = (await state()).profile;
  assert.equal(p.linkedRiver, true);
  assert(!JSON.stringify(p).includes(secret));
  assert.deepEqual(await checkRiver(true), before);
  console.log("binding OK, same rating and games, temporary", p.temporary);
  assert(!p.temporary);
  await close();
  assert(!fs.readFileSync(user + "/account.bin").includes(secret));
  assert.equal((await start()).profile.name, "Миграция");
  for (const id of legacy) await openGame(id);
  await close();
  fixture("river", "1.8.5", riverBin, true, true);
  fixture("chess", "0.1.0", chessBin, true, false);
  json(user + "/installed.json", copy);
  await start();
  await openGame("river");
  await openGame("chess");
  await close();
  await new Promise((resolve) => server.close(resolve));
  const offline = await start();
  assert(offline.profile.linkedRiver);
  await w.locator(".rail").getByText("Миграция").click();
  await click("Выйти");
  await w.locator("input[autocomplete=username]").waitFor();
  assert.equal((await state()).profile, null);
  assert(!fs.existsSync(user + "/account.bin"));
  await close();
  await start(true);
  console.log("offline logout + rollback OK");
})()
  .catch(async (e) => {
    console.error(e.message.slice(0, 320), e.stack?.split("\n").slice(-2));
    process.exitCode = 1;
  })
  .finally(async () => {
    if (child)
      try {
        process.kill(child, "SIGTERM");
      } catch {}
    await close();
    if (server?.listening) server.close();
    await relay?.close();
    fs.rmSync(base, { recursive: true, force: true });
  });
