import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../public/demo/blanks-page.js", import.meta.url), "utf8");

const DRIVER = "driver_medical_certificate";
const flush = () => new Promise((resolve) => setImmediate(resolve));

// Окно очистки: страница, кнопки шапки и форма в общем модальном окне app.js.
function harness({ roleCode = "admin", respond = () => [] } = {}) {
  const element = (value = "") => ({
    value,
    disabled: false,
    hidden: false,
    textContent: "",
    innerHTML: "",
    handlers: {},
    focused: 0,
    addEventListener(event, handler) { this.handlers[event] = handler; },
    focus() { this.focused += 1; },
  });

  const buttons = new Map();
  const fields = {
    scope: element("number"),
    blank_type: element(""),
    series: element(""),
    number_from: element(""),
    number_to: element(""),
    confirm_word: element(""),
  };
  const parts = {
    "[data-clear-fields]": element(),
    "[data-clear-fields-hint]": element(),
    "[data-clear-to-field]": element(),
    "[data-clear-from-label]": element(),
    "[data-clear-series-options]": element(),
    "[data-clear-preview]": element(),
    "[data-clear-error]": element(),
    "[data-clear-cancel]": element(),
  };
  const submitButton = element();
  const form = element();
  form.elements = fields;
  form.querySelector = (selector) => parts[selector];
  form.querySelectorAll = () => [...Object.values(fields), parts["[data-clear-cancel]"], submitButton];

  let modal = null;
  let closes = 0;
  const document = {
    querySelector: (selector) => {
      if (!buttons.has(selector)) buttons.set(selector, element());
      return buttons.get(selector);
    },
    querySelectorAll: () => [],
    getElementById: (id) => (id === "blanksClearForm" && modal ? form : null),
  };

  const calls = [];
  const messages = [];
  const window = {
    appState: { page: "blanks", blanksTab: "forms", blanksFilterType: "all", auth: { roleCode } },
    data: {
      blanksLoaded: true,
      blanksTypes: [
        { code: DRIVER, name: "Водительская" },
        { code: "lmk_medical_certificate", name: "ЛМК" },
      ],
      blanksBatches: [
        { id: 1, blank_type: DRIVER, series: "40", is_paper_certificate: false },
        { id: 2, blank_type: DRIVER, series: null, is_paper_certificate: false },
        { id: 3, blank_type: DRIVER, series: "40", is_paper_certificate: false },
        { id: 4, blank_type: DRIVER, series: "086У", is_paper_certificate: true },
        { id: 5, blank_type: "lmk_medical_certificate", series: "ЛМ", is_paper_certificate: false },
      ],
      blanksStats: [],
    },
    escapeHtml: (value) => String(value ?? ""),
    getWorkspaceCenterName: () => "Медцентр 1",
    resolveWorkspaceCenterId: async () => 4,
    apiRequest: async (url, options) => {
      const body = options?.body ? JSON.parse(options.body) : null;
      calls.push({ url, options, body });
      return respond(url, body);
    },
    openActionModal: (title, html, className) => { modal = { title, html, className }; },
    closeActionModal: () => { closes += 1; modal = null; },
    showToast: (text) => messages.push(text),
    renderApp: () => {},
    persistDemoState: () => {},
    setTimeout: (callback) => { callback(); return 1; },
    clearTimeout: () => {},
  };
  vm.runInNewContext(source, { window, document, URLSearchParams, Date });
  window.bindBlanksHandlers();

  const type = (name, value) => {
    fields[name].value = value;
    form.handlers.input({ target: { name } });
  };
  const choose = (name, value) => {
    fields[name].value = value;
    form.handlers.change({ target: { name } });
  };
  const submit = () => form.handlers.submit({ preventDefault() {} });
  const clearCalls = () =>
    calls.filter((call) => ["/blanks/clear", "/blanks/clear-free", "/blanks/clear-range"].includes(call.url));
  const previewCalls = () => calls.filter((call) => call.url === "/blanks/clear/preview");
  return {
    window, fields, parts, calls, messages, type, choose, submit, clearCalls, previewCalls,
    modal: () => modal,
    closes: () => closes,
    open: (selector) => buttons.get(selector).handlers.click(),
  };
}

test("the admin sees «Очистить свободные» next to «Очистить бланки», other roles see neither", () => {
  const admin = harness().window.renderBlanksPage();
  assert.match(admin, /data-blanks-clear-free[^>]*>Очистить свободные</);
  assert.match(admin, /data-blanks-clear [^>]*>Очистить бланки</);

  for (const roleCode of ["chairman", "operator", "doctor"]) {
    const html = harness({ roleCode }).window.renderBlanksPage();
    assert.doesNotMatch(html, /data-blanks-clear/, roleCode);
  }
});

test("both buttons open a dialog: one number, a range or the whole center; nothing is deleted on open", () => {
  for (const [selector, title] of [
    ["[data-blanks-clear-free]", "Очистить свободные — Медцентр 1"],
    ["[data-blanks-clear]", "Очистить бланки — Медцентр 1"],
  ]) {
    const h = harness();
    h.open(selector);
    const modal = h.modal();
    assert.equal(modal.title, title);
    assert.match(modal.html, /value="number" checked \/> Один номер/);
    assert.match(modal.html, /value="range" +\/> Диапазон номеров/);
    assert.match(modal.html, /value="center" +\/> Все номера медцентра/);
    assert.match(modal.html, /<option value="driver_medical_certificate" selected>Водительская<\/option>/);
    assert.match(modal.html, /<option value="paper_certificates" >Справки на бумаге<\/option>/);
    assert.match(modal.html, /введите слово ОЧИСТИТЬ/);
    // Один номер: поле «по» скрыто, поле «Номер» в фокусе.
    assert.equal(h.parts["[data-clear-to-field]"].hidden, true);
    assert.equal(h.parts["[data-clear-from-label]"].textContent, "Номер");
    assert.equal(h.fields.number_from.focused, 1);
    assert.equal(h.clearCalls().length, 0);
    assert.equal(h.previewCalls().length, 0);
  }
});

test("the type filter of the «Номера бланков» tab is preselected in the dialog", () => {
  const h = harness();
  h.window.appState.blanksFilterType = "lmk_medical_certificate";
  h.open("[data-blanks-clear]");
  assert.match(h.modal().html, /<option value="lmk_medical_certificate" selected>ЛМК<\/option>/);
});

test("series suggestions come from the parties of the chosen blank type", () => {
  const h = harness();
  h.open("[data-blanks-clear]");
  h.choose("blank_type", DRIVER);
  assert.equal(h.parts["[data-clear-series-options]"].innerHTML, '<option value="40"></option>');
  h.choose("blank_type", "paper_certificates");
  assert.equal(h.parts["[data-clear-series-options]"].innerHTML, '<option value="086У"></option>');
});

test("one free number: the preview shows what goes, the word is required, then only that number is posted", async () => {
  const h = harness({
    respond: (url) => {
      if (url === "/blanks/clear/preview") {
        return { total: 1, free: 1, issued: 0, spoiled: 0, cancelled: 0, first_number: "005231", last_number: "005231", series: [null] };
      }
      if (url === "/blanks/clear-range") return { center_id: 4, batches_deleted: 0, forms_deleted: 1, documents_detached: 0, forms_kept: 0 };
      return [];
    },
  });
  h.open("[data-blanks-clear-free]");
  h.fields.blank_type.value = DRIVER;
  h.type("number_from", "005231");
  await flush();

  const expected = { center_id: 4, blank_type: DRIVER, series: null, number_from: "005231", number_to: "005231" };
  assert.deepEqual(h.previewCalls().at(-1).body, expected);
  const preview = h.parts["[data-clear-preview]"].textContent;
  assert.match(preview, /Номер 005231/);
  assert.match(preview, /Будет удалено свободных номеров: 1\./);

  await h.submit();
  assert.equal(h.clearCalls().length, 0);
  assert.equal(h.parts["[data-clear-error]"].hidden, false);
  assert.match(h.parts["[data-clear-error]"].textContent, /введите слово ОЧИСТИТЬ/);

  h.type("confirm_word", "очистить");
  assert.equal(h.parts["[data-clear-error]"].hidden, true);
  await h.submit();
  // Номер уходит отдельным запросом, а не в /blanks/clear-free: старый сервер
  // ответил бы на /blanks/clear-free очисткой всего медцентра.
  assert.deepEqual(
    h.clearCalls().map((call) => [call.url, call.options.method, call.body]),
    [["/blanks/clear-range", "POST", { ...expected, only_free: true }]],
  );
  assert.equal(h.closes(), 1);
  assert.equal(h.messages.at(-1), "Удалено свободных номеров: 1");
  assert.equal(h.window.data.blanksClearing, false);
  // После очистки раздел перечитывается.
  assert.ok(h.calls.some((call) => call.url === "/blanks/types"));
});

test("a range from «Очистить бланки» is posted with the series, both numbers and only_free: false", async () => {
  const h = harness({
    respond: (url) => {
      if (url === "/blanks/clear/preview") {
        return { total: 70, free: 68, issued: 1, spoiled: 1, cancelled: 0, first_number: "40005231", last_number: "40005300", series: ["40"] };
      }
      if (url === "/blanks/clear-range") return { center_id: 4, batches_deleted: 1, forms_deleted: 70, documents_detached: 2, forms_kept: 0 };
      return [];
    },
  });
  h.open("[data-blanks-clear]");
  h.choose("scope", "range");
  assert.equal(h.parts["[data-clear-to-field]"].hidden, false);
  assert.equal(h.parts["[data-clear-from-label]"].textContent, "Номер с");
  h.fields.blank_type.value = DRIVER;
  h.type("series", "40");
  h.type("number_from", "5231");
  assert.equal(h.parts["[data-clear-preview]"].textContent, "");
  h.type("number_to", "5300");
  await flush();

  const preview = h.parts["[data-clear-preview]"].textContent;
  assert.match(preview, /Номера с 40005231 по 40005300/);
  assert.match(preview, /Найдено номеров: 70 — свободных 68, выданных 1, испорченных 1\./);
  assert.match(preview, /Будет удалено номеров: 70\./);
  assert.match(preview, /История выдачи этих номеров тоже удалится, напечатанные документы останутся\./);

  h.type("confirm_word", "ОЧИСТИТЬ");
  await h.submit();
  assert.deepEqual(h.clearCalls().map((call) => [call.url, call.body]), [
    [
      "/blanks/clear-range",
      { center_id: 4, blank_type: DRIVER, series: "40", number_from: "5231", number_to: "5300", only_free: false },
    ],
  ]);
  assert.equal(h.messages.at(-1), "Удалено номеров: 70, пустых партий: 1");
});

test("several series under one number are named in the preview", async () => {
  const h = harness({
    respond: () => ({ total: 2, free: 2, issued: 0, spoiled: 0, cancelled: 0, first_number: "40000001", last_number: "АА000001", series: [null, "40", "АА"] }),
  });
  h.open("[data-blanks-clear]");
  h.fields.blank_type.value = DRIVER;
  h.type("number_from", "1");
  await flush();
  assert.match(h.parts["[data-clear-preview]"].textContent, /Серии: без серии, 40, АА\. Чтобы удалить номера одной серии, впишите её в поле «Серия»\./);
});

test("a reversed range, letters in the number or an empty number are not sent", async () => {
  for (const [from, to, message] of [
    ["5300", "5231", /меньше первого/],
    ["АА5231", "5300", /только цифрами/],
    ["5231", "", /последний номер/],
    ["", "5300", /первый номер/],
  ]) {
    const h = harness();
    h.open("[data-blanks-clear]");
    h.choose("scope", "range");
    h.fields.blank_type.value = DRIVER;
    h.type("number_from", from);
    h.type("number_to", to);
    h.type("confirm_word", "ОЧИСТИТЬ");
    await h.submit();
    assert.equal(h.clearCalls().length, 0, `${from}–${to}`);
    assert.equal(h.previewCalls().length, 0, `${from}–${to}`);
    assert.match(h.parts["[data-clear-error]"].textContent, message);
  }
});

test("«Все номера медцентра» clears the whole center as before", async () => {
  const h = harness({
    respond: (url) => {
      if (url === "/blanks/clear/preview") return { total: 30, free: 27, issued: 3, spoiled: 0, cancelled: 0, series: [] };
      if (url === "/blanks/clear-free") return { center_id: 4, batches_deleted: 1, forms_deleted: 27, documents_detached: 0, forms_kept: 0 };
      return [];
    },
  });
  h.open("[data-blanks-clear-free]");
  h.fields.blank_type.value = DRIVER;
  h.type("number_from", "5231");
  h.choose("scope", "center");
  await flush();

  assert.equal(h.parts["[data-clear-fields]"].hidden, true);
  assert.deepEqual(h.previewCalls().at(-1).body, { center_id: 4 });
  assert.match(h.parts["[data-clear-preview]"].textContent, /Будет удалено свободных номеров: 27\./);
  assert.match(h.parts["[data-clear-preview]"].textContent, /Останутся с историей выдачи: 3\./);

  h.type("confirm_word", "ОЧИСТИТЬ");
  await h.submit();
  // Номер, набранный до выбора «Все номера медцентра», не уходит на сервер.
  assert.deepEqual(h.clearCalls().map((call) => [call.url, call.body]), [["/blanks/clear-free", { center_id: 4 }]]);
  assert.equal(h.messages.at(-1), "Свободные бланки удалены: номеров 27, пустых партий 1");

  const all = harness({
    respond: (url) => {
      if (url === "/blanks/clear/preview") return { total: 30, free: 27, issued: 3, spoiled: 0, cancelled: 0, series: [] };
      if (url === "/blanks/clear") return { center_id: 4, batches_deleted: 2, forms_deleted: 30, documents_detached: 3, forms_kept: 0 };
      return [];
    },
  });
  all.open("[data-blanks-clear]");
  all.choose("scope", "center");
  all.type("confirm_word", "ОЧИСТИТЬ");
  await all.submit();
  assert.deepEqual(all.clearCalls().map((call) => [call.url, call.body]), [["/blanks/clear", { center_id: 4 }]]);
  assert.equal(all.messages.at(-1), "Бланки очищены: удалено партий 2, номеров 30");
});

test("a number that is not free stays with «Очистить свободные», and the preview says so", async () => {
  const h = harness({
    respond: (url) => {
      if (url === "/blanks/clear/preview") {
        return { total: 1, free: 0, issued: 1, spoiled: 0, cancelled: 0, first_number: "40000003", last_number: "40000003", series: ["40"] };
      }
      if (url === "/blanks/clear-range") return { center_id: 4, batches_deleted: 0, forms_deleted: 0, documents_detached: 0, forms_kept: 1 };
      return [];
    },
  });
  h.open("[data-blanks-clear-free]");
  h.fields.blank_type.value = DRIVER;
  h.type("number_from", "3");
  await flush();
  assert.match(h.parts["[data-clear-preview]"].textContent, /Свободных среди них нет — удалять нечего\./);
  assert.match(h.parts["[data-clear-preview]"].textContent, /Их удаляет кнопка «Очистить бланки»\./);

  h.type("confirm_word", "ОЧИСТИТЬ");
  await h.submit();
  assert.equal(h.messages.at(-1), "Ничего не удалено: свободных номеров нет, выданные и испорченные остались (1)");
});

test("an API error stays in the dialog and the form can be sent again", async () => {
  const h = harness({
    respond: (url) => {
      if (url === "/blanks/clear-range") throw new Error("Неизвестный тип бланка: x");
      return { total: 1, free: 1, issued: 0, spoiled: 0, cancelled: 0, series: [] };
    },
  });
  h.open("[data-blanks-clear]");
  h.fields.blank_type.value = DRIVER;
  h.type("number_from", "7");
  h.type("confirm_word", "ОЧИСТИТЬ");
  await h.submit();

  assert.equal(h.closes(), 0);
  assert.equal(h.parts["[data-clear-error]"].hidden, false);
  assert.match(h.parts["[data-clear-error]"].textContent, /Неизвестный тип бланка/);
  assert.equal(h.fields.number_from.disabled, false);
  assert.equal(h.window.data.blanksClearing, false);
  assert.equal(h.clearCalls().length, 1);
});

test("if the server does not know /blanks/clear-range, the dialog does not fall back to clearing the whole center", async () => {
  for (const selector of ["[data-blanks-clear-free]", "[data-blanks-clear]"]) {
    const h = harness({
      respond: (url) => {
        if (url === "/blanks/clear-range" || url === "/blanks/clear/preview") throw new Error("Not Found");
        return { center_id: 4, batches_deleted: 9, forms_deleted: 999, documents_detached: 0, forms_kept: 0 };
      },
    });
    h.open(selector);
    h.fields.blank_type.value = DRIVER;
    h.type("number_from", "7");
    h.type("confirm_word", "ОЧИСТИТЬ");
    await h.submit();

    assert.deepEqual(h.clearCalls().map((call) => call.url), ["/blanks/clear-range"], selector);
    assert.equal(h.closes(), 0, selector);
    assert.equal(h.messages.length, 0, selector);
    assert.equal(h.parts["[data-clear-error]"].hidden, false, selector);
  }
});
