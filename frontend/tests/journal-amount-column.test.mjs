// Столбец «Сумма» в конце журнала: сумма, которую оператор указал в обращении.
// Красным — когда она не совпадает с ценой услуг по прайсу («Услуги»): водительская
// стоит 4000 ₽, а оператор поставил 2000 ₽.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const testDir = dirname(fileURLToPath(import.meta.url));
const appSource = readFileSync(resolve(testDir, "../public/demo/app.js"), "utf8");
const stylesSource = readFileSync(resolve(testDir, "../public/demo/styles.css"), "utf8");

function sourceBetween(startMarker, endMarker) {
  const start = appSource.indexOf(startMarker);
  const end = appSource.indexOf(endMarker, start);
  assert.notEqual(start, -1, `Missing source marker: ${startMarker}`);
  assert.notEqual(end, -1, `Missing source marker: ${endMarker}`);
  return appSource.slice(start, end);
}

const DRIVER = { backendId: 1, name: "Водительская справка", price: 3500, legacySourceId: 8 };
const LMK = { backendId: 2, name: "ЛМК", price: 1200, legacySourceId: 50 };
const REVOKED = { backendId: 3, name: "Водительская после лишения", price: 1500 };

function loadAmountHelpers({ serverServices = [DRIVER, LMK, REVOKED], serverServicesLoaded = true } = {}) {
  const context = vm.createContext({
    data: { serverServices, serverServicesLoaded },
    escapeHtml: (value) => String(value ?? ""),
    LICENSE_REVOCATION_SERVICE_NAMES: ["водительская после лишения", "ву после лишения"],
    getLicenseRevocationPrice: () => 1500,
    // Категории: B — 3500 ₽, с C/D — 4000 ₽, как getDriverCategoryPrice.
    normalizeDriverCategories: (value) => (Array.isArray(value) ? value : []),
    getDriverCategoryPrice: (categories) =>
      categories.length ? (categories.some((item) => ["C", "D"].includes(item)) ? 4000 : 3500) : 0,
  });
  vm.runInContext(
    [
      "const DRIVER_SERVICE_LEGACY_IDS = new Set([8, 29]);",
      sourceBetween("function getServiceById(", "function getSortedServiceGroups"),
      sourceBetween("// Цена услуги по «Услугам»", "function getVisitPaymentTotals"),
      sourceBetween("function isDriverService(", "\n}\n") + "\n}\n",
      sourceBetween("// Сумма строки журнала.", "function renderDoctorButton"),
      "this.getDashboardRowAmountMark = getDashboardRowAmountMark;",
      "this.renderDashboardAmountCell = renderDashboardAmountCell;",
    ].join("\n"),
    context,
  );
  return context;
}

function serverRow(totalAmount, encounterId = 10) {
  return { id: 5, encounterId, rawApiClient: { total_amount: totalAmount } };
}

function statusVisit(serviceIds, serviceDetails = {}) {
  return { backendId: 10, serviceIds, serviceDetails };
}

test("столбец «Сумма» стоит последним в журнале и в сетке таблицы", () => {
  const keys = sourceBetween("const columnKeys = [", "];");
  assert.match(keys, /"agent",\s*"amount",\s*$/);
  const columns = sourceBetween("  const excelColumns = [", "];");
  assert.match(columns, /"Агент",\s*"Сумма",\s*$/);
  assert.match(stylesSource, /var\(--excel-col-agent\)\s*var\(--excel-col-amount\);/);
  assert.match(stylesSource, /--excel-col-amount:/);
  const rowTemplate = sourceBetween("<span>${escapeHtml(row.agent)}</span>", "</button>");
  assert.match(rowTemplate, /renderDashboardAmountCell\(row\.amount\)/);
});

test("водительская 4000 ₽ по прайсу, а оператор поставил 2000 ₽ — сумма красная", () => {
  const app = loadAmountHelpers();
  const mark = app.getDashboardRowAmountMark(
    serverRow("2000.00"),
    null,
    statusVisit(["1"], { 1: { categories: ["B", "C"], unitPrice: 2000 } }),
  );
  assert.equal(mark.value, 2000);
  assert.equal(mark.catalogAmount, 4000);
  assert.equal(mark.mismatch, true);
  const html = app.renderDashboardAmountCell(mark);
  assert.match(html, /dashboard-amount--mismatch/);
  assert.match(html, /по прайсу 4/);
});

test("сумма по прайсу не подсвечивается", () => {
  const app = loadAmountHelpers();
  const mark = app.getDashboardRowAmountMark(
    serverRow("3500.00"),
    null,
    statusVisit(["1"], { 1: { categories: ["B"], unitPrice: 3500 } }),
  );
  assert.equal(mark.mismatch, false);
  assert.doesNotMatch(app.renderDashboardAmountCell(mark), /dashboard-amount--mismatch/);
});

test("несколько услуг в обращении сравниваются по сумме их цен", () => {
  const app = loadAmountHelpers();
  const visit = statusVisit(["1", "2"], { 1: { categories: ["B"] }, 2: {} });
  assert.equal(app.getDashboardRowAmountMark(serverRow(4700), null, visit).mismatch, false);
  assert.equal(app.getDashboardRowAmountMark(serverRow(4000), null, visit).mismatch, true);
});

test("при лишении прав по прайсу считается цена «Водительской после лишения»", () => {
  const app = loadAmountHelpers();
  const visit = statusVisit(["1"], { 1: { categories: ["B", "C"], licenseRevoked: true } });
  const mark = app.getDashboardRowAmountMark(serverRow(1500), null, visit);
  assert.equal(mark.catalogAmount, 1500);
  assert.equal(mark.mismatch, false);
});

test("сумма своего обращения в памяти свежее строки с сервера", () => {
  const app = loadAmountHelpers();
  const localVisit = { id: "v1", amount: 1200, serviceIds: ["2"], serviceDetails: {} };
  const mark = app.getDashboardRowAmountMark(serverRow("900.00"), localVisit, localVisit);
  assert.equal(mark.value, 1200);
  assert.equal(mark.mismatch, false);
});

test("без цены по прайсу сумма показывается, но не подсвечивается", () => {
  // Услуги ещё не загрузились.
  let app = loadAmountHelpers({ serverServicesLoaded: false });
  let mark = app.getDashboardRowAmountMark(serverRow(2000), null, statusVisit(["1"], { 1: { categories: ["B"] } }));
  assert.equal(mark.value, 2000);
  assert.equal(mark.mismatch, false);

  // Отметки врачей (услуги обращения) ещё не пришли: запасной набор без обращения.
  app = loadAmountHelpers();
  mark = app.getDashboardRowAmountMark(serverRow(2000), null, { serviceIds: ["1"], serviceDetails: {} });
  assert.equal(mark.mismatch, false);

  // Услуги нет в справочнике.
  mark = app.getDashboardRowAmountMark(serverRow(2000), null, statusVisit(["99"]));
  assert.equal(mark.mismatch, false);
});

test("у строки клиента без обращения сумма пустая", () => {
  const app = loadAmountHelpers();
  assert.equal(app.getDashboardRowAmountMark({ id: 5, encounterId: null, rawApiClient: {} }, null, null), null);
  assert.equal(app.renderDashboardAmountCell(null), '<span class="dashboard-amount"></span>');
});
