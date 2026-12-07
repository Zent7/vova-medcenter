import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

// Оператор заводит людей на одном компьютере, а врач на другом не видел их,
// пока не перезагрузит программу. Главная обновляется сама раз в 3 секунды
// и по кнопке «Обновить», не мешая вводу.

const testDir = dirname(fileURLToPath(import.meta.url));
const appSource = readFileSync(resolve(testDir, "../public/demo/app.js"), "utf8");
const indexSource = readFileSync(resolve(testDir, "../public/demo/index.html"), "utf8");

const OPENERS = { "(": ")", "[": "]", "{": "}" };
const CLOSERS = new Set([")", "]", "}"]);

function extractFunction(name) {
  const marker = `function ${name}(`;
  let start = appSource.indexOf(marker);
  assert.ok(start >= 0, `Не найдено объявление ${name}`);
  if (appSource.slice(start - 6, start) === "async ") start -= 6;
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

function createPage({ serverRows = [{ id: 1 }], activeElement = null } = {}) {
  const fetchCalls = [];
  const renders = [];
  const statusLoads = [];
  const body = { tagName: "BODY" };
  const context = vm.createContext({
    console: { warn() {} },
    JSON,
    Date,
    String,
    Array,
    API_BASE_URL: "/api/v1",
    DASHBOARD_AUTO_REFRESH_USER_IDLE_MS: 1500,
    appState: { auth: { accessToken: "t" }, page: "dashboard", clientSearch: "" },
    data: { backendClientsLoaded: true, backendSearchLoading: false, backendClients: [] },
    clientSearchAbortController: null,
    clientSearchRequestId: 1,
    dashboardRowsSnapshot: { url: "", text: "" },
    dashboardAutoRefreshRunning: false,
    dashboardLastUserActionAt: 0,
    document: { visibilityState: "visible", activeElement: activeElement || body, body },
    contentRoot: { contains: (node) => node !== body && node !== null, querySelector: () => null },
    window: { getSelection: () => ({ isCollapsed: true }), setTimeout: () => {}, scrollY: 0, scrollTo() {} },
    isDashboardOverlayOpen: () => false,
    getDemoAuthHeaders: () => ({}),
    handleSessionEndedByServer() {},
    getDashboardEncounterDateRange: () => ({ encounterDateFrom: "", encounterDateTo: "" }),
    buildDashboardEncounterRowsUrl: (search) => `/api/v1/dashboard/encounter-rows?search=${search}`,
    mapApiClient: (row) => ({ ...row, mapped: true }),
    mergeDashboardPinnedClients: (rows) => rows,
    invalidateClientPool() {},
    renderApp: () => renders.push("render"),
    getVisibleDashboardClients: () => [],
    loadDashboardDoctorStatuses: async (_clients, options) => statusLoads.push(options),
    fetch: async (url) => {
      fetchCalls.push(url);
      return { ok: true, status: 200, text: async () => JSON.stringify(page.serverRows) };
    },
  });
  const page = { context, fetchCalls, renders, statusLoads, serverRows };
  vm.runInContext(
    [
      extractFunction("canRefreshDashboardQuietly"),
      extractFunction("renderDashboardKeepingScroll"),
      extractFunction("refreshDashboardQuietly"),
    ].join("\n"),
    context,
  );
  return page;
}

test("Главная сама подтягивает новых клиентов и не перерисовывается без изменений", async () => {
  const page = createPage({ serverRows: [{ id: 1 }] });
  await page.context.refreshDashboardQuietly();
  assert.equal(page.fetchCalls.length, 1);
  assert.equal(page.renders.length, 1, "новый список показан");
  assert.deepEqual(JSON.parse(JSON.stringify(page.context.data.backendClients)), [{ id: 1, mapped: true }]);

  await page.context.refreshDashboardQuietly();
  assert.equal(page.fetchCalls.length, 2);
  assert.equal(page.renders.length, 1, "тот же список не перерисовывает таблицу");
  assert.ok(page.statusLoads.every((options) => options.quiet === true), "отметки врачей обновляются тихо");

  page.serverRows = [{ id: 2 }, { id: 1 }];
  await page.context.refreshDashboardQuietly();
  assert.equal(page.renders.length, 2, "оператор добавил клиента — врач его видит");
  assert.equal(page.context.data.backendClients.length, 2);
});

test("обновление ждет, пока сотрудник работает с Главной", async () => {
  const cases = {
    "не на Главной": (page) => (page.context.appState.page = "blanks"),
    "открыто окно": (page) => (page.context.isDashboardOverlayOpen = () => true),
    "идет поиск": (page) => (page.context.data.backendSearchLoading = true),
    "только что щелкнул": (page) => (page.context.dashboardLastUserActionAt = Date.now()),
    "вкладка скрыта": (page) => (page.context.document.visibilityState = "hidden"),
    "не вошел": (page) => (page.context.appState.auth = {}),
    "прошлый запрос еще идет": (page) => (page.context.dashboardAutoRefreshRunning = true),
    "печатает в поле даты": (page) => (page.context.document.activeElement = { tagName: "INPUT", id: "clientEncounterDateFromInput" }),
    "набирает поиск, запрос еще не ушел": (page) =>
      (page.context.document.activeElement = { tagName: "INPUT", id: "clientSearchInput", value: "Иван" }),
  };
  for (const [name, apply] of Object.entries(cases)) {
    const page = createPage();
    apply(page);
    await page.context.refreshDashboardQuietly();
    assert.equal(page.fetchCalls.length, 0, name);
  }

  const page = createPage({ activeElement: { tagName: "INPUT", id: "clientSearchInput", value: "" } });
  await page.context.refreshDashboardQuietly();
  assert.equal(page.fetchCalls.length, 1, "фокус в пустом поиске обновлению не мешает");
});

test("начатый за время запроса поиск отменяет тихое обновление", async () => {
  const page = createPage();
  const originalFetch = page.context.fetch;
  page.context.fetch = async (url) => {
    page.context.clientSearchRequestId += 1;
    return originalFetch(url);
  };
  await page.context.refreshDashboardQuietly();
  assert.equal(page.renders.length, 0);
  assert.equal(page.context.data.backendClients.length, 0);
});

test("обновление запускается по таймеру, а на Главной есть кнопка «Обновить»", () => {
  assert.match(appSource, /DASHBOARD_AUTO_REFRESH_INTERVAL_MS = 3000/);
  assert.match(appSource, /\nstartDashboardAutoRefresh\(\);\n/);
  assert.match(extractFunction("startDashboardAutoRefresh"), /setInterval\(\(\) => void refreshDashboardQuietly\(\), DASHBOARD_AUTO_REFRESH_INTERVAL_MS\)/);
  assert.match(appSource, /id="refreshDashboardButton"[^>]*>Обновить</);
  assert.match(appSource, /getElementById\("refreshDashboardButton"\)\?\.addEventListener\("click", \(\) => \{\s*void loadClientsFromBackend\(appState\.clientSearch\);/);
  assert.match(extractFunction("loadClientsFromBackend"), /dashboardRowsSnapshot = \{ url, text: responseText \}/);
  assert.match(indexSource, /app\.js\?v=20261207-dashboard-auto-refresh-v1/);
});
