import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

// Пачку можно удалить на вкладке «Пачки»: её свободные номера возвращаются в «Без пачки».
// Окно печати, в котором была выбрана удалённая пачка, перечитывает пачки и просит выбрать заново.

const pageSource = readFileSync(new URL("../public/demo/blanks-page.js", import.meta.url), "utf8");
const appSource = readFileSync(new URL("../public/demo/app.js", import.meta.url), "utf8");
const between = (start, end) => {
  const from = appSource.indexOf(start);
  const to = appSource.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `Нет фрагмента ${start} … ${end}`);
  return appSource.slice(from, to);
};
const escapeHtml = (value) => String(value ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const normalize = (value) => String(value || "").trim();
const DELETED = "Этой пачки больше нет: её удалили. Выберите свою пачку или «Без пачки» заново";
const deletedPackError = () => Object.assign(new Error(DELETED), { status: 409 });

function packedBatch() {
  return {
    id: 7, blank_type: "driver", series: "41", number_from: 1, number_to: 30, number_width: 6, quantity: 30,
    parts: [
      { id: 71, part_no: 1, name: "Иванова", number_from: 1, number_to: 10, free_count: 0, issued_count: 10 },
      { id: 72, part_no: 2, name: null, number_from: 11, number_to: 20, free_count: 9, issued_count: 1 },
    ],
    unassigned_ranges: [{ number_from: 21, number_to: 30, free_count: 10 }],
    next_part_no: 3,
  };
}

function element(value = "") {
  return {
    value, disabled: false, hidden: true, textContent: "", innerHTML: "", handlers: {}, dataset: {},
    addEventListener(event, handler) { this.handlers[event] = handler; },
    focus() {}, select() {}, replaceChildren() { this.textContent = ""; },
  };
}

function page({ batches = [packedBatch()], request = async () => [] } = {}) {
  const elements = new Map();
  const error = element(), cancel = element(), submit = element();
  const form = element();
  form.querySelector = (selector) => ({ "[data-pack-delete-error]": error, "[data-pack-delete-cancel]": cancel })[selector];
  form.querySelectorAll = () => [cancel, submit];
  const deleteButtons = batches.flatMap((batch) => (batch.parts || []).map((part) => {
    const button = element();
    button.dataset = { blankPackDelete: String(part.id), blankPackBatch: String(batch.id) };
    return button;
  }));
  const document = {
    getElementById: (id) => elements.get(id),
    querySelector: () => null,
    querySelectorAll: (selector) => ({ "[data-blank-pack-delete]": deleteButtons })[selector] || [],
  };
  const calls = [], messages = [], modals = [];
  let closes = 0;
  const window = {
    appState: { page: "blanks", blanksTab: "packs" },
    data: { blanksLoaded: true, blanksBatches: batches, blanksTypes: [{ code: "driver", name: "Водительская" }] },
    escapeHtml,
    apiRequest: async (url, options) => { calls.push({ url, options }); return request(url, options); },
    openActionModal: (title, html) => {
      modals.push({ title, html });
      if (html.includes('id="blankPackDeleteForm"')) elements.set("blankPackDeleteForm", form);
    },
    closeActionModal: () => { closes++; elements.clear(); },
    showToast: (text) => messages.push(text),
  };
  vm.runInNewContext(pageSource, { window, document, URLSearchParams, Date });
  window.bindBlanksHandlers();
  return {
    window, calls, messages, modals, deleteButtons, error, cancel, submit, closes: () => closes,
    confirm: () => form.handlers.submit({ preventDefault() {} }),
  };
}

test("у каждой пачки на вкладке «Пачки» есть кнопка «Удалить пачку», у «Без пачки» её нет", () => {
  const html = page().window.renderBlanksPage();
  assert.match(html, /data-blank-pack-delete="71" data-blank-pack-batch="7">Удалить пачку</);
  assert.match(html, /data-blank-pack-delete="72" data-blank-pack-batch="7">Удалить пачку</);
  assert.equal(html.match(/data-blank-pack-delete=/g).length, 2);
  assert.match(html, /Ненужную пачку можно удалить: её свободные номера вернутся в «Без пачки»/);
});

test("удаление спрашивает подтверждение и объясняет, куда денутся номера", () => {
  const h = page();
  h.deleteButtons[1].handlers.click();
  assert.equal(h.calls.length, 0, "без подтверждения ничего не удаляется");
  assert.equal(h.modals[0].title, "Удалить пачку");
  assert.match(h.modals[0].html, /<strong>Пачка 2<\/strong> · Водительская · 41000011–41000020/);
  assert.match(h.modals[0].html, /Свободно: <strong>9<\/strong> · Выдано: 1/);
  assert.match(h.modals[0].html, /Свободные номера пачки \(9\) вернутся в «Без пачки»/);
  assert.match(h.modals[0].html, /история выдачи и документы не изменятся/);
  h.cancel.handlers.click();
  assert.equal(h.closes(), 1);
  assert.equal(h.calls.length, 0);
});

test("подтверждённое удаление уходит одним запросом, окно закрывается и пачки перечитываются", async () => {
  let finish;
  const h = page({ request: (url, options) => options?.method === "DELETE" ? new Promise((resolve) => { finish = resolve; }) : [] });
  h.deleteButtons[1].handlers.click();
  const pending = h.confirm();
  await h.confirm();
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].url, "/blanks/batches/7/parts/72");
  assert.equal(h.calls[0].options.method, "DELETE");
  assert.equal(h.submit.disabled, true);

  finish({ id: 72, batch_id: 7, part_no: 2, name: null, free_count: 9, issued_count: 1 });
  await pending;
  assert.equal(h.closes(), 1);
  assert.equal(h.messages.at(-1), "Пачка 2 удалена: свободные номера (9) вернулись в «Без пачки»");
  assert.ok(h.calls.some((call) => call.url.startsWith("/blanks/batches?")), "пачки загружены заново");
});

test("закончившуюся пачку удаляют без возврата номеров", async () => {
  const h = page({ request: async (url, options) => options?.method === "DELETE"
    ? { id: 71, batch_id: 7, part_no: 1, name: "Иванова", free_count: 0, issued_count: 10 }
    : [] });
  h.deleteButtons[0].handlers.click();
  assert.match(h.modals[0].html, /Пачка 1 «Иванова»/);
  assert.match(h.modals[0].html, /Свободных номеров в пачке нет/);
  await h.confirm();
  assert.equal(h.messages.at(-1), "Пачка 1 «Иванова» удалена");
});

test("ошибка сервера остаётся в окне удаления, и удалить можно ещё раз", async () => {
  const h = page({ request: async (url, options) => {
    if (options?.method === "DELETE") throw Object.assign(new Error("Пачка не найдена. Обновите страницу"), { status: 404 });
    return [];
  } });
  h.deleteButtons[1].handlers.click();
  await h.confirm();
  assert.equal(h.closes(), 0);
  assert.equal(h.error.hidden, false);
  assert.equal(h.error.textContent, "Пачка не найдена. Обновите страницу");
  assert.equal(h.submit.disabled, false);
});

test("новая пачка подписана номером, который даст сервер: номер удалённой не переиспользуется", () => {
  const batch = packedBatch();
  batch.parts = [batch.parts[0]];
  batch.unassigned_ranges = [{ number_from: 11, number_to: 30, free_count: 19 }];
  const elements = new Map();
  const select = element("7"), count = element("1"), rangesHost = element(), preview = element(), splitError = element(), cancel = element();
  const form = element();
  form.elements = { batch_id: select, pack_count: count };
  form.querySelector = (selector) => ({ "[data-split-ranges]": rangesHost, "[data-split-preview]": preview, "[data-split-error]": splitError, "[data-split-cancel]": cancel })[selector];
  form.querySelectorAll = () => [select, count, cancel];
  const launch = element();
  launch.dataset = { blankSplit: "7" };
  const window = {
    appState: { page: "blanks", blanksTab: "batches" },
    data: { blanksLoaded: true, blanksBatches: [batch], blanksTypes: [{ code: "driver", name: "Водительская" }] },
    escapeHtml,
    apiRequest: async () => [],
    openActionModal: () => { elements.set("blankBatchSplitForm", form); },
    closeActionModal() {},
    showToast() {},
  };
  const document = {
    getElementById: (id) => elements.get(id),
    querySelector: () => null,
    querySelectorAll: (selector) => selector === "[data-blank-split]" ? [launch] : [],
  };
  vm.runInNewContext(pageSource, { window, document, URLSearchParams, Date });
  window.bindBlanksHandlers();
  launch.handlers.click();
  assert.match(rangesHost.innerHTML, /<legend>Пачка 3<\/legend>/);
  assert.match(preview.textContent, /^Количество пачек: 1\nПачка 3: 41000011–41000030$/);

  // Старый сервер без next_part_no: номер после последней пачки, как раньше.
  delete batch.next_part_no;
  launch.handlers.click();
  assert.match(rangesHost.innerHTML, /<legend>Пачка 2<\/legend>/);
});

// Окно печати водительской справки: выбрана пачка 12, её удаляют, пока окно открыто.
function driverWindow({ remainingParts }) {
  const calls = [], messages = [], nodes = new Map();
  let html = "";
  let deleted = false;
  const parts = [
    { id: 12, part_no: 1, number_from: 501, number_to: 1000, free_count: 499, issued_count: 1 },
    { id: 13, part_no: 2, number_from: 1001, number_to: 1500, free_count: 500, issued_count: 0 },
  ];
  const batch = () => ({
    id: 7, series: "41", number_width: 6,
    parts: deleted ? parts.filter((part) => remainingParts.includes(part.id)) : parts,
    unassigned_free_count: deleted ? 499 : 0,
  });
  const context = vm.createContext({
    URLSearchParams, console,
    window: { localStorage: { getItem: () => "12", setItem() {}, removeItem() {} } },
    document: { getElementById: (id) => nodes.get(id), querySelectorAll: () => [] },
    appState: { auth: { userId: 5 } },
    data: { documentTemplatesLoaded: true },
    BLANK_TYPE_DRIVER_MEDICAL_CERTIFICATE: "driver_medical_certificate",
    BLANK_TYPE_LMK_MEDICAL_CERTIFICATE: "lmk_medical_certificate",
    BLANK_TYPE_GIMS_MEDICAL_CERTIFICATE: "gims_medical_certificate",
    CERTIFICATE_PRINT_SERIES_OPTIONS: [], CERTIFICATE_PRINT_SERIES_OPTION_SET: new Set(),
    ensureVisitsStore() {}, syncVisitToBackend: async () => {},
    getSelectedClient: () => ({ id: 10, fullName: "Тестовый пациент" }),
    getSelectedJournalVisitForClient: () => ({ backendId: 100, centerId: 3 }),
    normalizeBlankSeries: normalize, getBlankSeriesMatchKey: (v) => normalize(v).toLowerCase(),
    getDriverPrintCertificateType: () => "", pickDocumentTemplate: () => ({ id: 1 }),
    resolveCenterIdForVisit: async () => 3, getCenterNameForContext: () => "Мед-Авто",
    resolveDriverPrintBlankType: () => "driver_medical_certificate",
    getStoredDriverPrintSeries: () => "41", setStoredDriverPrintSeries() {},
    isCertificatePrintSeries: () => false, isNumberedCertificatePrintType: () => false,
    isPreenteredBlankSeries: () => false, isPreenteredBlankFlow: () => false,
    canAutoCreateChairmanBlankSeries: () => false,
    resolveNumberedCertificateLookupSeries: normalize,
    getNumberedCertificateDisplaySeries: normalize,
    getCertificatePrintTypeLabel: (type) => `Справка ${type}`,
    escapeHtml,
    renderPrintCenterContext: (name) => `<strong>${name}</strong>`,
    humanizeApiError: (error) => error.message,
    showToast: (message) => messages.push(message),
    apiRequest: async (path) => {
      calls.push(path);
      const url = new URL(path, "http://test");
      if (url.pathname === "/blanks/series") return [{ series: "41", free_count: 999 }];
      if (url.pathname === "/blanks/batches") return [batch()];
      if (["/blanks/forms/next", "/blanks/forms/exact"].includes(url.pathname)) {
        if (deleted && url.searchParams.get("batch_part_id") === "12") throw deletedPackError();
        const number = url.searchParams.get("number") || "000501";
        return { id: Number(number), series: "41", full_number: `41${number}`, status: "free" };
      }
      const pick = url.pathname.match(/^\/blanks\/forms\/(\d+)\/manual-pick$/);
      if (pick) return { id: Number(pick[1]), series: "41", full_number: `41${pick[1].padStart(6, "0")}`, status: "free" };
      // В обращении справка ещё не выдана: дубликат печатать не с чего.
      if (url.pathname === "/blanks/forms/duplicate-original") throw Object.assign(new Error("Не найдено"), { status: 404 });
      throw new Error(`Unexpected request ${path}`);
    },
    openActionModal(_title, content) {
      html = content;
      nodes.clear();
      for (const [, attrs] of content.matchAll(/<(?:input|button|select)\b([^>]*)>/g)) {
        const id = attrs.match(/\bid="([^"]+)"/)?.[1];
        if (!id) continue;
        nodes.set(id, {
          value: attrs.match(/\bvalue="([^"]*)"/)?.[1] ?? "",
          disabled: /\bdisabled\b/.test(attrs),
          handlers: {},
          addEventListener(event, handler) { this.handlers[event] = handler; },
        });
      }
    },
  });
  vm.runInContext([
    between("function isStrictDriverBlankSeries(", "function buildServiceSeriesAbbreviation("),
    between("function getDriverPrintSeriesPickerOptions(", "function closeDriverPrintSeriesPicker("),
    between("function getDriverPrintBlankParts(", "function renderDriverPrintResultPrompt("),
    between("function getBlankBatchPartStorageKey(", "function renderDocumentHistory("),
  ].join("\n"), context);
  const click = (id) => nodes.get(id).handlers.click();
  const type = (value) => {
    const input = nodes.get("driverBlankNumber");
    input.value = value;
    input.handlers.input({ target: input });
  };
  const requests = (pathname) => calls.filter((path) => new URL(path, "http://test").pathname === pathname);
  return { context, messages, html: () => html, click, type, requests, deletePack: () => { deleted = true; } };
}

test("окно печати: удалённую пачку перечитывают и просят выбрать пачку или «Без пачки» заново", async () => {
  const w = driverWindow({ remainingParts: [13] });
  await w.context.openDriverPrintFlow();
  assert.match(w.html(), /<option value="12" selected>/);
  w.deletePack();
  const batchLoads = w.requests("/blanks/batches").length;
  await w.click("driverFindBlank");
  assert.equal(w.requests("/blanks/batches").length, batchLoads + 1, "пачки перечитаны");
  assert.match(w.html(), /driver-print-classic__error">Выбранную пачку удалили в разделе «Бланки»\. Выберите свою пачку или «Без пачки» заново\./);
  assert.doesNotMatch(w.html(), /<option value="12"/);
  assert.match(w.html(), /<option value="" selected>Выберите свою пачку<\/option>/);
  assert.match(w.html(), /<option value="13" >Пачка 2: 001001–001500/);
  assert.match(w.html(), /<option value="outside" >Без пачки: номера, не вошедшие в пачки · свободно 499/);
});

// Вписанный вручную номер пачку не передаёт, поэтому удалённая пачка, ещё выбранная в окне, ему не мешает.
test("окно печати: вписанный вручную номер принимается и после удаления выбранной пачки", async () => {
  const w = driverWindow({ remainingParts: [13] });
  await w.context.openDriverPrintFlow();
  w.deletePack();
  w.type("000700");
  const batchLoads = w.requests("/blanks/batches").length;
  await w.click("driverPickManualNumber");
  assert.equal(w.requests("/blanks/batches").length, batchLoads, "ручному номеру пачки не нужны");
  assert.equal(new URL(w.requests("/blanks/forms/exact")[0], "http://test").searchParams.has("batch_part_id"), false);
  assert.deepEqual(w.requests("/blanks/forms/700/manual-pick"), ["/blanks/forms/700/manual-pick"]);
  assert.doesNotMatch(w.html(), /driver-print-classic__error/);
  assert.match(w.html(), /id="driverBlankNumber"[^>]*value="000700"/);
  assert.match(w.html(), /data-driver-print-variant="driver_front" >/);
});

test("окно печати: после удаления единственной пачки номер подбирается без пачки", async () => {
  const w = driverWindow({ remainingParts: [] });
  await w.context.openDriverPrintFlow();
  w.deletePack();
  await w.click("driverFindBlank");
  assert.match(w.html(), /Выбранную пачку удалили в разделе «Бланки»\. Других пачек у этой серии нет: подберите номер ещё раз\./);
  assert.match(w.html(), /Пачек для этой серии нет/);

  await w.click("driverFindBlank");
  const retry = new URL(w.requests("/blanks/forms/next").at(-1), "http://test");
  assert.equal(retry.searchParams.has("batch_part_id"), false);
  assert.doesNotMatch(w.html(), /driver-print-classic__error/);
});

test("ответ 409 по другой причине не считается удалённой пачкой", () => {
  const { isDeletedBlankPartError } = new Function(
    `${between("function isDeletedBlankPartError(", "async function reloadDriverFlowBatchPartsAfterDelete(")}\nreturn { isDeletedBlankPartError };`,
  )();
  assert.equal(isDeletedBlankPartError(deletedPackError()), true);
  assert.equal(isDeletedBlankPartError(Object.assign(new Error("Похожая запись уже есть"), { status: 409 })), false);
  assert.equal(isDeletedBlankPartError(Object.assign(new Error(DELETED), { status: 404 })), false);
  assert.equal(isDeletedBlankPartError(null), false);
});

// Сервер ответил бы 409, если бы ручной номер искали в удалённой пачке 12: его ищут без пачки.
function manualLookupApi(calls, series) {
  return async (path) => {
    calls.push(path);
    const url = new URL(path, "http://test");
    if (url.searchParams.get("batch_part_id") === "12") throw deletedPackError();
    if (url.pathname === "/blanks/forms/exact") {
      return { id: 700, series, full_number: `${series}${url.searchParams.get("number")}`, status: "free" };
    }
    if (url.pathname === "/blanks/forms/700/manual-pick") return { id: 700, series, full_number: `${series}000700`, status: "free" };
    throw new Error(`Unexpected request ${path}`);
  };
}

function manualLookupContext(series, blankType, extra) {
  return {
    URLSearchParams,
    normalizeBlankSeries: normalize,
    resolveNumberedCertificateLookupSeries: normalize,
    isStrictDriverBlankSeries: () => false,
    normalizeDriverPrintBlank: (blank) => blank,
    getChairmanBatchState: async () => ({
      selectedSeries: series, selectedCertificateType: "", seriesOptions: [], centerId: 3, blankType,
      batchParts: [{ id: 12 }], batchPartId: 12,
    }),
    getDriverFlowBatchPartId: (state) => state.batchPartId,
    setChairmanBlankBusy() {},
    ...extra,
  };
}

test("окно председателя: вписанный номер проверяется и при удалённой выбранной пачке", async () => {
  const selectedPrintBlanks = new Map([["41", { id: 55, series: "41", full_number: "41000501", status: "free" }]]);
  const calls = [], messages = [];
  const context = vm.createContext(manualLookupContext("41", "driver_medical_certificate", {
    certificateTemplateMenu: true,
    chairmanPrintBlankState: { blanks: selectedPrintBlanks, selectedSeries: "41", blankPicking: false },
    chairmanNumberInput: { value: "000700", readOnly: false },
    selectedPrintBlanks,
    chairmanManualDrafts: new Set(["41"]),
    apiRequest: manualLookupApi(calls, "41"),
    showToast: (message) => messages.push(message),
    humanizeApiError: (error) => error.message,
    actionModalContent: { querySelector: () => null },
  }));
  vm.runInContext([
    between("function getDriverPrintBlankParts(", "function normalizeDriverPrintBlank("),
    between("async function pickManualDriverBlank(", "async function openDriverPrintFlow("),
    between("const pickManualChairmanBlank = async", 'actionModalContent?.querySelector("[data-chairman-manual-blank]")'),
    "this.pickManual = pickManualChairmanBlank;",
  ].join("\n"), context);
  await context.pickManual();
  assert.equal(calls.some((path) => path.includes("batch_part_id")), false);
  assert.deepEqual(messages, ["Бланк 41000700 проверен, выбор записан в историю"]);
  assert.equal(selectedPrintBlanks.get("41").id, 700);
  assert.equal(selectedPrintBlanks.get("41").pickedByHand, true);
});

test("окно председателя (ЛМК): вписанный номер выбирается и при удалённой выбранной пачке", async () => {
  const input = { value: "66483001" };
  const selectedPrintBlanks = new Map();
  const calls = [];
  const context = vm.createContext(manualLookupContext("ЛМК", "lmk_medical_certificate", {
    document: { getElementById: () => input },
    client: { id: 7 },
    visit: { id: "encounter-8", backendId: 8 },
    selectedPrintBlanks,
    chairmanPrintBlankState: { blanks: selectedPrintBlanks, selectedSeries: "ЛМК" },
    chairmanBlankNumberEdited: true,
    chairmanManualDrafts: new Set(),
    formatApiDate: (value) => value,
    apiRequest: manualLookupApi(calls, "ЛМК"),
  }));
  vm.runInContext([
    between("function getDriverPrintBlankParts(", "function normalizeDriverPrintBlank("),
    between("async function pickManualDriverBlank(", "async function openDriverPrintFlow("),
    between("const resolveChairmanPrintBlank = async", "chairmanPrintBlankState.resolveBlank = resolveChairmanPrintBlank"),
    "this.resolveBlank = resolveChairmanPrintBlank;",
  ].join("\n"), context);
  const blank = await context.resolveBlank("ЛМК");
  assert.equal(blank.id, 700);
  assert.equal(calls.some((path) => path.includes("batch_part_id")), false);
  assert.equal(selectedPrintBlanks.get("ЛМК"), blank);
});
