import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../public/demo/blanks-page.js", import.meta.url), "utf8");

// Строка поиска, как её видит модуль: renderApp() каждый раз создаёт новое поле.
function searchField(selector, { value = "", selectionStart = value.length, selectionEnd = selectionStart } = {}) {
  return {
    value,
    selectionStart,
    selectionEnd,
    selectionDirection: "none",
    focused: false,
    selections: [],
    handlers: {},
    matches: (item) => item === selector,
    focus() { this.focused = true; },
    setSelectionRange(start, end, direction) { this.selections.push([start, end, direction]); },
    addEventListener(event, handler) { this.handlers[event] = handler; },
  };
}

function harness({ tab = "forms", search = "" } = {}) {
  const body = { tagName: "BODY", matches: () => false };
  const fields = new Map();
  const document = {
    body,
    documentElement: { tagName: "HTML" },
    activeElement: body,
    querySelector: (selector) => fields.get(selector) || null,
    querySelectorAll: () => [],
    getElementById: () => null,
  };
  const requests = [];
  const timers = [];
  const window = {
    appState: { page: "blanks", blanksTab: tab, blanksSearch: search, blanksHistorySearch: search, auth: { roleCode: "chairman" } },
    data: {
      blanksLoaded: true,
      blanksCenterId: 1,
      blanksTypes: [{ code: "driver_medical_certificate", name: "Водительская" }],
      blanksStats: [],
      blanksBatches: [],
      blanksForms: [],
      blanksHistoryForms: [],
    },
    escapeHtml: (value) => String(value ?? ""),
    getWorkspaceCenterName: () => "Медцентр 1",
    resolveWorkspaceCenterId: async () => 1,
    // Ответ отдаёт тест, когда захочет: так проверяется порядок прихода ответов.
    apiRequest: (url) => new Promise((resolve) => requests.push({ url, resolve })),
    setTimeout: (callback) => timers.push(callback),
    clearTimeout: () => {},
    renderApp: () => {},
  };
  vm.runInNewContext(source, { window, document, URLSearchParams, Date });

  // То же, что делает renderApp(): строит разметку, пока на экране прежнее поле, потом
  // подменяет страницу новой и привязывает обработчики.
  const rerender = (newFields = {}) => {
    window.renderBlanksPage();
    fields.clear();
    Object.entries(newFields).forEach(([selector, field]) => fields.set(selector, field));
    document.activeElement = body;
    window.bindBlanksHandlers();
  };
  window.renderApp = () => {
    const selector = window.appState.blanksTab === "history" ? "[data-blanks-history-search]" : "[data-blanks-search]";
    const value = window.appState.blanksTab === "history" ? window.appState.blanksHistorySearch : window.appState.blanksSearch;
    rerender({ [selector]: searchField(selector, { value, selectionStart: 0 }) });
  };
  const flushTimers = () => timers.splice(0).forEach((callback) => callback());
  const settle = () => new Promise((done) => setTimeout(done, 0));
  const respond = async (urlStart, body) => {
    const index = requests.findIndex((request) => request.url.startsWith(urlStart));
    assert.notEqual(index, -1, `нет запроса ${urlStart}: ${requests.map((request) => request.url).join(", ")}`);
    const [request] = requests.splice(index, 1);
    request.resolve(body);
    await settle();
    return request.url;
  };
  return { window, document, fields, requests, rerender, flushTimers, settle, respond };
}

const formsPage = (...numbers) => ({
  items: numbers.map((full_number, index) => ({ id: index + 1, full_number, status: "free", blank_type: "driver_medical_certificate" })),
  total: numbers.length,
  limit: 50,
  offset: 0,
});

test("the blank-number search keeps focus and caret when the page re-renders", () => {
  const h = harness({ search: "000123" });
  const before = searchField("[data-blanks-search]", { value: "000123", selectionStart: 3 });
  h.document.activeElement = before;

  const after = searchField("[data-blanks-search]", { value: "000123", selectionStart: 0 });
  h.rerender({ "[data-blanks-search]": after });

  assert.equal(after.focused, true, "курсор должен остаться в строке поиска");
  assert.deepEqual(after.selections, [[3, 3, "none"]]);
});

test("a digit typed in the middle of the issued history search keeps the caret there", () => {
  const h = harness({ tab: "history", search: "00123" });
  const field = searchField("[data-blanks-history-search]", { value: "00123" });
  h.rerender({ "[data-blanks-history-search]": field });

  // Оператор вписал «0» между «00» и «123»: курсор стоит на третьей позиции.
  field.value = "000123";
  field.selectionStart = field.selectionEnd = 3;
  h.document.activeElement = field;
  field.handlers.input({ target: field });

  const redrawn = h.fields.get("[data-blanks-history-search]");
  assert.notEqual(redrawn, field, "поле создаётся заново");
  assert.equal(redrawn.value, "000123");
  assert.equal(redrawn.focused, true);
  assert.deepEqual(redrawn.selections, [[3, 3, "none"]], "курсор не должен прыгать в конец номера");
});

test("focus is not pulled back into the search after the operator left it", () => {
  const h = harness({ search: "12" });
  const elsewhere = { tagName: "SELECT", matches: () => false };
  h.document.activeElement = elsewhere;
  const after = searchField("[data-blanks-search]", { value: "12" });
  h.rerender({ "[data-blanks-search]": after });
  assert.equal(after.focused, false);

  // Поле было в фокусе, но за время перерисовки фокус взяло другое поле.
  h.document.activeElement = searchField("[data-blanks-search]", { value: "12" });
  h.window.renderBlanksPage();
  const next = searchField("[data-blanks-search]", { value: "12" });
  h.fields.set("[data-blanks-search]", next);
  h.document.activeElement = elsewhere;
  h.window.bindBlanksHandlers();
  assert.equal(next.focused, false);
});

test("typing a blank number reloads only the number list and shows the reply to the last query", async () => {
  const h = harness();
  h.rerender({ "[data-blanks-search]": searchField("[data-blanks-search]") });

  h.fields.get("[data-blanks-search]").handlers.input({ target: { value: "00" } });
  h.flushTimers();
  await h.settle();
  h.fields.get("[data-blanks-search]").handlers.input({ target: { value: "000123" } });
  h.flushTimers();
  await h.settle();

  assert.deepEqual(
    h.requests.map((request) => request.url),
    [
      "/blanks/forms/page?center_id=1&limit=50&offset=0&search=00",
      "/blanks/forms/page?center_id=1&limit=50&offset=0&search=000123",
    ],
    "поиск не должен перечитывать остатки, партии и историю выдачи",
  );

  await h.respond("/blanks/forms/page?center_id=1&limit=50&offset=0&search=000123", formsPage("АА000123"));
  await h.respond("/blanks/forms/page?center_id=1&limit=50&offset=0&search=00", formsPage("АА000100", "АА000123"));

  assert.deepEqual(h.window.data.blanksForms.map((item) => item.full_number), ["АА000123"]);
  assert.equal(h.window.data.blanksFormsTotal, 1);
});

test("a full reload that ends after a newer search does not bring back the old number list", async () => {
  const h = harness();
  h.rerender({ "[data-blanks-search]": searchField("[data-blanks-search]") });

  const fullLoad = h.window.loadBlanksData({ force: true });
  await h.settle();
  assert.equal(h.requests.length, 6);

  h.fields.get("[data-blanks-search]").handlers.input({ target: { value: "000123" } });
  h.flushTimers();
  await h.settle();
  await h.respond("/blanks/forms/page?center_id=1&limit=50&offset=0&search=000123", formsPage("АА000123"));

  await h.respond("/blanks/types", [{ code: "driver_medical_certificate", name: "Водительская" }]);
  await h.respond("/blanks/stats", { items: [{ blank_type: "driver_medical_certificate", total: 3, free: 2 }] });
  await h.respond("/blanks/batches", []);
  await h.respond("/blanks/forms/page", formsPage("АА000100", "АА000101", "АА000123"));
  await h.respond("/blanks/forms?", []);
  await h.respond("/centers/1/numbering", {});
  await fullLoad;

  assert.deepEqual(h.window.data.blanksForms.map((item) => item.full_number), ["АА000123"]);
  assert.equal(h.window.data.blanksStats.length, 1, "остальные данные раздела полная загрузка обновляет");
  assert.equal(h.window.data.blanksLoading, false);
});
