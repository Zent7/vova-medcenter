import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

// Пункт 13: в журнале на Главной можно выбрать услугу (например ЛМК) и
// увидеть только людей, у которых обращение с этой услугой. Отбор делает
// сервер (параметр service_ids), поэтому он работает по всей базе, а не
// только по загруженным 100 строкам.

const testDir = dirname(fileURLToPath(import.meta.url));
const appSource = readFileSync(resolve(testDir, "../public/demo/app.js"), "utf8");
const indexSource = readFileSync(resolve(testDir, "../public/demo/index.html"), "utf8");

const OPENERS = { "(": ")", "[": "]", "{": "}" };
const CLOSERS = new Set([")", "]", "}"]);

function extractFunction(name) {
  const marker = `function ${name}(`;
  const start = appSource.indexOf(marker);
  assert.ok(start >= 0, `Не найдено объявление ${name}`);
  let depth = 0;
  let seenBody = false;
  for (let index = appSource.indexOf("{", appSource.indexOf(")", start + marker.length)); index < appSource.length; index += 1) {
    const char = appSource[index];
    if (OPENERS[char]) {
      depth += 1;
      seenBody = true;
    } else if (CLOSERS.has(char)) {
      depth -= 1;
      if (seenBody && depth === 0 && char === "}") return appSource.slice(start, index + 1);
    }
  }
  assert.fail(`Не удалось вырезать объявление ${name}`);
}

function createContext({ clientServiceFilter = "", serverServices = [] } = {}) {
  const context = vm.createContext({
    URLSearchParams,
    String,
    Array,
    Set,
    API_BASE_URL: "/api/v1",
    DASHBOARD_CLIENT_LOAD_LIMIT: 100,
    appState: { clientServiceFilter },
    data: { serverServices },
    getClientBaseCenterIds: () => [1],
    getServiceToken: (service) => String(service?.backendId || service?.id || ""),
    escapeHtml: (value) => String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;"),
  });
  vm.runInContext(
    [
      extractFunction("getDashboardServiceFilterId"),
      extractFunction("renderDashboardServiceFilterOptions"),
      extractFunction("buildDashboardEncounterRowsUrl"),
    ].join("\n"),
    context,
  );
  return context;
}

test("без выбранной услуги журнал запрашивается без service_ids", () => {
  const context = createContext();
  const url = context.buildDashboardEncounterRowsUrl("", {});
  assert.doesNotMatch(url, /service_ids/);
});

test("выбранная услуга уходит на сервер параметром service_ids", () => {
  const context = createContext({ clientServiceFilter: "42" });
  const url = new URL(context.buildDashboardEncounterRowsUrl("Иванов", { encounterDateFrom: "2026-12-01" }), "http://x");
  assert.deepEqual(url.searchParams.getAll("service_ids"), ["42"]);
  assert.equal(url.searchParams.get("search"), "Иванов");
  assert.equal(url.searchParams.get("encounter_date_from"), "2026-12-01");
});

test("мусор вместо id услуги на сервер не отправляется", () => {
  const context = createContext({ clientServiceFilter: "ЛМК" });
  assert.doesNotMatch(context.buildDashboardEncounterRowsUrl("", {}), /service_ids/);
});

test("в списке все услуги по алфавиту, выбранная отмечена, отключённые подписаны", () => {
  const context = createContext({
    clientServiceFilter: "7",
    serverServices: [
      { backendId: 9, name: "Справка 086", isActive: true },
      { backendId: 7, name: "ЛМК", isActive: true },
      { backendId: 3, name: "Водительская справка", isActive: false },
    ],
  });
  const html = context.renderDashboardServiceFilterOptions();
  const labels = [...html.matchAll(/<option value="(\d*)"[^>]*>([^<]*)<\/option>/g)].map((match) => [match[1], match[2]]);
  assert.deepEqual(labels, [
    ["", "Все услуги"],
    ["3", "Водительская справка (отключена)"],
    ["7", "ЛМК"],
    ["9", "Справка 086"],
  ]);
  assert.match(html, /<option value="7" selected>ЛМК<\/option>/);
});

test("одноимённые услуги подписаны ценой, чтобы их можно было отличить", () => {
  const context = createContext({
    serverServices: [
      { backendId: 8, name: "Медицинская комиссия", price: 4000, isActive: true },
      { backendId: 29, name: "Медицинская комиссия", price: 3500, isActive: true },
      { backendId: 7, name: "071У", price: 4000, isActive: true },
    ],
  });
  const html = context.renderDashboardServiceFilterOptions();
  const labels = [...html.matchAll(/<option value="(\d*)"[^>]*>([^<]*)<\/option>/g)].map((match) => [match[1], match[2]]);
  assert.deepEqual(labels, [
    ["", "Все услуги"],
    ["7", "071У"],
    ["29", "Медицинская комиссия — 3\u00a0500 ₽"],
    ["8", "Медицинская комиссия — 4\u00a0000 ₽"],
  ]);
});

test("выбор сохраняется, даже если каталог услуг ещё не загрузился", () => {
  const context = createContext({ clientServiceFilter: "7" });
  assert.match(context.renderDashboardServiceFilterOptions(), /<option value="7" selected>/);
});

test("список услуг стоит в заголовке столбца категорий, «Сброс» и «Главная» снимают фильтр, выбор запоминается", () => {
  assert.match(extractFunction("renderDashboardServiceFilter"), /id="clientServiceFilterSelect"/);
  assert.match(appSource, /columnKeys\[index\] === "category" \? renderDashboardServiceFilter\(\) : ""/);
  assert.match(appSource, /getElementById\("clientServiceFilterSelect"\)/);
  assert.match(extractFunction("resetDashboardClientSelection"), /appState\.clientServiceFilter = "";/);
  const clearHandler = appSource.slice(appSource.indexOf('getElementById("clearClientPeriodFilterButton")'));
  assert.match(clearHandler.slice(0, 800), /appState\.clientServiceFilter = "";/);
  assert.match(appSource, /clientServiceFilter: appState\.clientServiceFilter,/);
  assert.match(indexSource, /app\.js\?v=\d{8}-[\w-]+/);
});
