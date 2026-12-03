import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// «Удалить всех клиентов» стирает клиентов всех медцентров без возврата, поэтому
// кнопка есть только у председателя и срабатывает только после ввода УДАЛИТЬ ВСЕХ.

const appSource = readFileSync(new URL("../public/demo/app.js", import.meta.url), "utf8");

function extractFunction(name, prefix = "function") {
  const start = appSource.indexOf(`${prefix} ${name}(`);
  assert.ok(start >= 0, `Не найдена функция ${name}`);
  let depth = 0;
  for (let index = appSource.indexOf("{", start); index < appSource.length; index += 1) {
    if (appSource[index] === "{") depth += 1;
    if (appSource[index] === "}") {
      depth -= 1;
      if (depth === 0) return appSource.slice(start, index + 1);
    }
  }
  assert.fail(`Не удалось вырезать функцию ${name}`);
}

function renderImportPage(roleCode) {
  return new Function(
    "appState",
    "data",
    "escapeHtml",
    `${extractFunction("canPurgeAllClients")}\n${extractFunction("renderClientImportPage")}\nreturn renderClientImportPage();`,
  )({ auth: { roleCode } }, { importPreview: null }, (value) => String(value ?? ""));
}

function purgeHarness({ answer = "УДАЛИТЬ ВСЕХ", failPost = false } = {}) {
  const calls = [];
  const toasts = [];
  const prompts = [];
  const alerts = [];
  const removed = [];
  let reloads = 0;
  const data = {};
  const window = {
    prompt: (text) => {
      prompts.push(text);
      return answer;
    },
    alert: (text) => alerts.push(text),
    location: { reload: () => { reloads += 1; } },
    localStorage: { removeItem: (key) => removed.push(key) },
  };
  const apiRequest = async (path, options) => {
    calls.push({ path, method: options?.method || "GET" });
    if (path === "/clients/purge-all/preview") return { clients: 120, encounters: 340, documents: 560 };
    if (failPost) throw new Error("403");
    return { clients_deleted: 120, encounters_deleted: 340, documents_deleted: 560, blanks_detached: 7, files_deleted: 500 };
  };
  const run = new Function(
    "window",
    "data",
    "apiRequest",
    "showToast",
    "humanizeApiError",
    "renderApp",
    `const SELECTION_STORAGE_KEY = "vova-medcenter-selection-v1";\n` +
      `const CLIENTS_PURGE_CONFIRM_WORDS = "УДАЛИТЬ ВСЕХ";\n` +
      `${extractFunction("purgeAllClients", "async function")}\nreturn purgeAllClients();`,
  );
  return {
    run: () => run(window, data, apiRequest, (text) => toasts.push(text), (_error, fallback) => fallback, () => {}),
    calls,
    toasts,
    prompts,
    alerts,
    removed,
    data,
    reloads: () => reloads,
  };
}

test("only the chairman sees «Удалить всех клиентов» on the client import page", () => {
  assert.match(renderImportPage("chairman"), /id="purgeAllClientsButton"[^>]*>Удалить всех клиентов</);
  for (const roleCode of ["admin", "operator", "doctor"]) {
    assert.doesNotMatch(renderImportPage(roleCode), /purgeAllClientsButton/, roleCode);
  }
});

test("the prompt names every medical center and the counts, then one POST deletes and the page reloads", async () => {
  const h = purgeHarness({ answer: "  удалить   всех " });
  await h.run();

  assert.match(h.prompts[0], /ВСЕХ клиентов всех медцентров/);
  assert.match(h.prompts[0], /клиенты \(120\), визиты \(340\)/);
  assert.match(h.prompts[0], /документы \(560\)/);
  assert.deepEqual(h.calls, [
    { path: "/clients/purge-all/preview", method: "GET" },
    { path: "/clients/purge-all", method: "POST" },
  ]);
  assert.deepEqual(h.removed, ["vova-medcenter-selection-v1"]);
  assert.match(h.alerts[0], /Клиенты удалены: 120, визитов 340, документов 560/);
  assert.equal(h.reloads(), 1);
});

test("without УДАЛИТЬ ВСЕХ nothing is deleted", async () => {
  for (const answer of [null, "", "ОЧИСТИТЬ", "удалить"]) {
    const h = purgeHarness({ answer });
    await h.run();
    assert.deepEqual(h.calls.map((call) => call.method), ["GET"], String(answer));
    assert.equal(h.reloads(), 0);
  }
});

test("a refused request keeps the page and shows the error", async () => {
  const h = purgeHarness({ failPost: true });
  await h.run();

  assert.equal(h.toasts.at(-1), "Не удалось удалить клиентов");
  assert.equal(h.data.clientsPurging, false);
  assert.equal(h.reloads(), 0);
});
