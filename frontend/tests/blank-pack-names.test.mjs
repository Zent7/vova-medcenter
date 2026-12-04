import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

// Пачке присваивают название (фамилию оператора, кабинет): при разбивке партии или позже
// на вкладке «Пачки». Название видно в разделе «Бланки» и в списке «Пачка оператора» при печати.

const pageSource = readFileSync(new URL("../public/demo/blanks-page.js", import.meta.url), "utf8");
const appSource = readFileSync(new URL("../public/demo/app.js", import.meta.url), "utf8");
const escapeHtml = (value) => String(value ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

function packedBatch() {
  return {
    id: 7, blank_type: "driver", series: "41", number_from: 1, number_to: 20, number_width: 6, quantity: 20,
    parts: [
      { id: 71, part_no: 1, name: "Иванова", number_from: 1, number_to: 10, free_count: 10, issued_count: 0 },
      { id: 72, part_no: 2, name: null, number_from: 11, number_to: 20, free_count: 9, issued_count: 1 },
    ],
  };
}

function freshBatch() {
  return { id: 8, blank_type: "driver", series: "41", number_from: 1, number_to: 30, number_width: 6, parts: [] };
}

function element(value = "") {
  return {
    value, disabled: false, hidden: true, textContent: "", innerHTML: "", handlers: {}, dataset: {},
    addEventListener(event, handler) { this.handlers[event] = handler; },
    focus() { this.focused = true; }, select() {}, replaceChildren() { this.textContent = ""; },
  };
}

function harness({ batches = [packedBatch()], tab = "packs", request = async () => [] } = {}) {
  const elements = new Map();
  const nameInput = element(), nameError = element(), nameCancel = element(), nameSubmit = element();
  const nameForm = element();
  nameForm.elements = { pack_name: nameInput };
  nameForm.querySelector = (selector) => ({ "[data-pack-name-error]": nameError, "[data-pack-name-cancel]": nameCancel })[selector];
  nameForm.querySelectorAll = () => [nameInput, nameCancel, nameSubmit];

  const splitSelect = element("8"), splitCount = element("2"), rangesHost = element(), preview = element(), splitError = element(), splitCancel = element();
  const splitForm = element();
  splitForm.elements = { batch_id: splitSelect, pack_count: splitCount };
  splitForm.querySelector = (selector) => ({ "[data-split-ranges]": rangesHost, "[data-split-preview]": preview, "[data-split-error]": splitError, "[data-split-cancel]": splitCancel })[selector];
  splitForm.querySelectorAll = () => [splitSelect, splitCount, splitCancel];

  const nameButtons = batches.flatMap((batch) => (batch.parts || []).map((part) => {
    const button = element();
    button.dataset = { blankPackName: String(part.id), blankPackBatch: String(batch.id) };
    return button;
  }));
  const splitButton = element();
  splitButton.dataset = { blankSplit: "8" };
  const document = {
    getElementById: (id) => elements.get(id),
    querySelector: () => null,
    querySelectorAll: (selector) => ({ "[data-blank-pack-name]": nameButtons, "[data-blank-split]": [splitButton] })[selector] || [],
  };
  const calls = [], messages = [], modals = [];
  let closes = 0;
  const window = {
    appState: { page: "blanks", blanksTab: tab },
    data: { blanksLoaded: true, blanksBatches: batches, blanksTypes: [{ code: "driver", name: "Водительская" }] },
    escapeHtml,
    apiRequest: async (url, options) => { calls.push({ url, options }); return request(url, options); },
    openActionModal: (title, html) => {
      modals.push({ title, html });
      if (html.includes('id="blankPackNameForm"')) {
        nameInput.value = /name="pack_name"[^>]*value="([^"]*)"/.exec(html)?.[1] || "";
        elements.set("blankPackNameForm", nameForm);
      }
      if (html.includes('id="blankBatchSplitForm"')) elements.set("blankBatchSplitForm", splitForm);
    },
    closeActionModal: () => { closes++; elements.clear(); },
    showToast: (text) => messages.push(text),
  };
  vm.runInNewContext(pageSource, { window, document, URLSearchParams, Date });
  window.bindBlanksHandlers();
  return {
    window, calls, messages, modals, nameButtons, splitButton, closes: () => closes,
    name: { form: nameForm, input: nameInput, error: nameError, cancel: nameCancel },
    split: { form: splitForm, count: splitCount, rangesHost, preview, error: splitError },
    submit: (form) => form.handlers.submit({ preventDefault() {} }),
  };
}

test("вкладка «Пачки» показывает название пачки и кнопку, чтобы его присвоить или изменить", () => {
  const html = harness().window.renderBlanksPage();
  assert.match(html, /Пачка 1 «Иванова» · Водительская/);
  assert.match(html, /Пачка 2 · Водительская/);
  assert.match(html, /data-blank-pack-name="71" data-blank-pack-batch="7">Изменить название</);
  assert.match(html, /data-blank-pack-name="72" data-blank-pack-batch="7">Присвоить название</);
});

test("в таблице партий у пачки видно её название", () => {
  const html = harness({ tab: "batches" }).window.renderBlanksPage();
  assert.match(html, /Пачка 1 «Иванова»: 41000001–41000010/);
  assert.match(html, /Пачка 2: 41000011–41000020/);
});

test("название пачки экранируется на вкладках «Пачки» и «Партии»", () => {
  for (const tab of ["packs", "batches"]) {
    const batch = packedBatch();
    batch.parts[0].name = '<img src=x onerror="alert(1)">';
    const html = harness({ batches: [batch], tab }).window.renderBlanksPage();
    assert.doesNotMatch(html, /<img/);
    assert.match(html, /Пачка 1 «&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;»/);
  }
});

test("присвоенное название уходит одним запросом, окно закрывается и пачки перечитываются", async () => {
  let finish;
  const h = harness({ request: (url, options) => options?.method === "PATCH" ? new Promise((resolve) => { finish = resolve; }) : [] });
  h.nameButtons[1].handlers.click();
  assert.equal(h.modals[0].title, "Присвоить название пачке");
  assert.match(h.modals[0].html, /Пачка 2<\/strong> · Водительская · 41000011–41000020/);
  assert.equal(h.name.input.value, "");
  assert.equal(h.name.input.focused, true);

  h.name.input.value = "  Петрова  ";
  const pending = h.submit(h.name.form);
  await h.submit(h.name.form);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].url, "/blanks/batches/7/parts/72");
  assert.equal(h.calls[0].options.method, "PATCH");
  assert.deepEqual(JSON.parse(h.calls[0].options.body), { name: "Петрова" });
  assert.equal(h.name.input.disabled, true);

  finish({ id: 72, part_no: 2, name: "Петрова" });
  await pending;
  assert.equal(h.closes(), 1);
  assert.equal(h.messages.at(-1), "Пачка 2: название «Петрова» сохранено");
  assert.ok(h.calls.some((call) => call.url.startsWith("/blanks/batches?")), "пачки загружены заново");
  assert.equal(h.name.input.disabled, false);
});

test("пустое поле убирает название пачки", async () => {
  const h = harness({ request: async (url, options) => options?.method === "PATCH" ? { id: 71, part_no: 1, name: null } : [] });
  h.nameButtons[0].handlers.click();
  assert.equal(h.modals[0].title, "Изменить название пачки");
  assert.equal(h.name.input.value, "Иванова");

  h.name.input.value = "   ";
  await h.submit(h.name.form);

  assert.deepEqual(JSON.parse(h.calls[0].options.body), { name: null });
  assert.equal(h.messages.at(-1), "Пачка 1: название убрано");
});

test("ошибка сервера остаётся в окне названия, и сохранить можно ещё раз", async () => {
  const h = harness({ request: async (url, options) => {
    if (options?.method === "PATCH") throw new Error("Название пачки длиннее 120 символов. Сократите его");
    return [];
  } });
  h.nameButtons[0].handlers.click();
  await h.submit(h.name.form);
  assert.equal(h.closes(), 0);
  assert.equal(h.name.error.hidden, false);
  assert.match(h.name.error.textContent, /длиннее 120/);
  assert.equal(h.name.input.disabled, false);
  h.name.cancel.handlers.click();
  assert.equal(h.closes(), 1);
});

test("при разбивке партии пачкам можно сразу присвоить названия, и они не стираются при пересчёте", async () => {
  const h = harness({ batches: [freshBatch()], tab: "batches" });
  h.splitButton.handlers.click();
  assert.match(h.split.rangesHost.innerHTML, /Название \(необязательно\)/);
  assert.match(h.split.rangesHost.innerHTML, /data-split-name maxlength="120"/);

  const typeName = (index, value) =>
    h.split.rangesHost.handlers.input({ target: { dataset: { splitIndex: String(index), splitName: "" }, value } });
  typeName(0, "Иванова");
  assert.equal(h.split.preview.textContent, "Количество пачек: 2\nПачка 1 «Иванова»: 41000001–41000015\nПачка 2: 41000016–41000030");

  h.split.count.value = "3";
  h.split.count.handlers.input();
  assert.match(h.split.rangesHost.innerHTML, /value="Иванова" data-split-index="0" data-split-name/);
  typeName(2, "  Кабинет 2 ");

  await h.submit(h.split.form);
  assert.equal(h.calls[0].url, "/blanks/batches/8/parts");
  assert.deepEqual(JSON.parse(h.calls[0].options.body), { parts: [
    { number_from: 1, number_to: 10, name: "Иванова" },
    { number_from: 11, number_to: 20 },
    { number_from: 21, number_to: 30, name: "Кабинет 2" },
  ] });
});

// Окно печати: те же помощники, что проверяет blank-operator-packs.test.mjs.
const helperSource = appSource.slice(
  appSource.indexOf("function getBlankBatchPartStorageKey("),
  appSource.indexOf("async function openDriverPrintFlow("),
);
function printControls(flowState) {
  const { renderDriverFlowBatchControls } = new Function(
    "appState", "window", "apiRequest", "resolveNumberedCertificateLookupSeries", "getBlankSeriesMatchKey",
    "normalizeBlankSeries", "normalizeDriverPrintBlank", "isStrictDriverBlankSeries", "escapeHtml",
    "BLANK_TYPE_LMK_MEDICAL_CERTIFICATE",
    `${helperSource}\nreturn { renderDriverFlowBatchControls };`,
  )({ auth: { userId: 1 } }, {}, async () => [], (value) => value, (value) => value, (value) => value, (value) => value, () => false, escapeHtml, "lmk");
  return renderDriverFlowBatchControls(flowState);
}

test("в списке «Пачка оператора» у пачки видно её название, а у выбранной — и в подсказке", () => {
  const parts = packedBatch().parts.map((part) => ({ ...part, batchId: 7, series: "41", width: 6 }));
  parts[1].name = "Каб. <2>";
  const html = printControls({ batchParts: parts, batchPartId: 71 });
  assert.match(html, /<option value="71" selected>Пачка 1 «Иванова»: 000001–000010 · 41 · свободно 10 · партия 7<\/option>/);
  assert.match(html, /<option value="72" >Пачка 2 «Каб\. &lt;2&gt;»: 000011–000020/);
  assert.match(html, /<p class="muted" aria-live="polite">Пачка 1 «Иванова»: 000001–000010\. Свободно: 10, выдано: 0\.<\/p>/);
});

test("пачка без названия в окне печати выглядит как раньше", () => {
  const parts = [{ id: 72, part_no: 2, name: null, number_from: 11, number_to: 20, free_count: 9, issued_count: 1, batchId: 7, series: "41", width: 6 }];
  const html = printControls({ batchParts: parts, batchPartId: 72 });
  assert.match(html, /Пачка 2: 000011–000020 · 41 · свободно 9 · партия 7/);
  assert.match(html, /Пачка 2: 000011–000020\. Свободно: 9, выдано: 1\./);
  assert.doesNotMatch(html, /«/);
});
