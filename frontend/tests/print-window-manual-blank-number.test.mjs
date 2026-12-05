import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../public/demo/app.js", import.meta.url), "utf8");
const between = (start, end) => {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `Нет фрагмента ${start} … ${end}`);
  return source.slice(from, to);
};
const normalize = (value) => String(value || "").trim();
const SERIES = "41";

// Окно «Печать результатов» водительской справки: строгая серия, пачка оператора выбрана.
function driverWindow() {
  const calls = [], messages = [], nodes = new Map();
  let html = "";
  const forms = new Map();
  const form = (id, number) => {
    const item = { id, series: SERIES, full_number: `${SERIES}${number}`, status: "free" };
    forms.set(id, item);
    return item;
  };
  const batch = { id: 7, series: SERIES, number_width: 6, parts: [
    { id: 12, part_no: 1, number_from: 501, number_to: 1000, free_count: 499, issued_count: 1 },
  ] };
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
    getStoredDriverPrintSeries: () => SERIES, setStoredDriverPrintSeries() {},
    isCertificatePrintSeries: () => false, isNumberedCertificatePrintType: () => false,
    isPreenteredBlankSeries: () => false, isPreenteredBlankFlow: () => false,
    canAutoCreateChairmanBlankSeries: () => false,
    resolveNumberedCertificateLookupSeries: normalize,
    getNumberedCertificateDisplaySeries: normalize,
    getCertificatePrintTypeLabel: (type) => `Справка ${type}`,
    escapeHtml: (v) => String(v ?? ""),
    renderPrintCenterContext: (name) => `<strong>${name}</strong>`,
    humanizeApiError: (error) => error.message,
    showToast: (message) => messages.push(message),
    apiRequest: async (path) => {
      calls.push(path);
      const url = new URL(path, "http://test");
      if (url.pathname === "/blanks/series") return [{ series: SERIES, free_count: 499 }];
      if (url.pathname === "/blanks/batches") return [batch];
      if (url.pathname === "/blanks/forms/next") return form(501, "000501");
      if (url.pathname === "/blanks/forms/exact") {
        const number = url.searchParams.get("number");
        if (number === "000999") throw new Error("Бланк с указанными серией и номером не найден");
        return form(Number(number), number);
      }
      const pick = url.pathname.match(/^\/blanks\/forms\/(\d+)\/manual-pick$/);
      if (pick) return forms.get(Number(pick[1]));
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

  const number = () => nodes.get("driverBlankNumber").value;
  const type = (value) => {
    const input = nodes.get("driverBlankNumber");
    input.value = value;
    input.handlers.input({ target: input });
  };
  const click = (id) => nodes.get(id).handlers.click();
  const requests = (pathname) => calls.filter((path) => new URL(path, "http://test").pathname === pathname);
  return { context, calls, messages, html: () => html, number, type, click, requests };
}

test("в окне печати нет полей «Серия, номер, дата первоначального бланка»", async () => {
  for (const options of [{}, { preselectedSeries: SERIES, selectedCertificateType: "095", legacyCertificateFlow: true }]) {
    const w = driverWindow();
    await w.context.openDriverPrintFlow(options);
    assert.doesNotMatch(w.html(), /первоначального/);
    assert.doesNotMatch(w.html(), /driver-print-classic__primary/);
  }
});

test("в окне печати остаётся кнопка «Печать дубликата»", async () => {
  // Кнопка пока без действия, но клиника попросила оставить её на месте (декабрь 2026).
  const w = driverWindow();
  await w.context.openDriverPrintFlow();
  assert.match(
    w.html(),
    /<button type="button" class="driver-print-classic__button driver-print-classic__button--duplicate" disabled>Печать дубликата<\/button>/,
  );
});

test("«Найти номер» проверяет вписанный вручную номер и не заменяет его первым свободным", async () => {
  const w = driverWindow();
  await w.context.openDriverPrintFlow();
  assert.equal(w.number(), "");
  w.type("000700");
  await w.click("driverFindBlank");
  assert.equal(w.requests("/blanks/forms/next").length, 0);
  const exact = new URL(w.requests("/blanks/forms/exact")[0], "http://test");
  assert.equal(exact.searchParams.get("number"), "000700");
  assert.equal(exact.searchParams.get("batch_part_id"), "12");
  assert.deepEqual(w.requests("/blanks/forms/700/manual-pick"), ["/blanks/forms/700/manual-pick"]);
  assert.equal(w.number(), "000700");
  assert.match(w.html(), /data-driver-print-variant="driver_front" >/);
  assert.deepEqual(w.messages, ["Выбран бланк 41000700, номер записан в историю"]);
});

test("без вписанного номера «Найти номер» подбирает первый свободный из пачки", async () => {
  for (const typed of [null, "000700"]) {
    const w = driverWindow();
    await w.context.openDriverPrintFlow();
    if (typed) {
      w.type(typed);
      w.type("  ");
    }
    await w.click("driverFindBlank");
    assert.equal(w.requests("/blanks/forms/exact").length, 0);
    assert.equal(new URL(w.requests("/blanks/forms/next")[0], "http://test").searchParams.get("batch_part_id"), "12");
    assert.equal(w.number(), "000501");
  }
});

test("номер, которого нет в пачке, остаётся в поле с ошибкой после «Найти» и «Проверить»", async () => {
  for (const button of ["driverFindBlank", "driverPickManualNumber"]) {
    const w = driverWindow();
    await w.context.openDriverPrintFlow();
    w.type("000999");
    await w.click(button);
    assert.equal(w.requests("/blanks/forms/next").length, 0);
    assert.equal(w.number(), "000999");
    assert.match(w.html(), /driver-print-classic__error">Бланк с указанными серией и номером не найден/);
  }
});

test("после «Проверить номер» в поле остаётся номер, который в нём был", async () => {
  const w = driverWindow();
  await w.context.openDriverPrintFlow();
  // Номер в поле без события ввода: проверка всё равно берёт и показывает его.
  w.context.document.getElementById("driverBlankNumber").value = "000999";
  await w.click("driverPickManualNumber");
  assert.equal(w.number(), "000999");
  assert.equal(w.requests("/blanks/forms/next").length, 0);
});

test("«Проверить номер» без правки номера оставляет выбранный бланк в окне", async () => {
  const w = driverWindow();
  await w.context.openDriverPrintFlow();
  await w.click("driverFindBlank");
  assert.equal(w.number(), "000501");
  const before = w.calls.length;
  await w.click("driverPickManualNumber");
  assert.equal(w.calls.length, before);
  assert.equal(w.number(), "000501");
  assert.match(w.html(), /data-driver-print-variant="driver_front" >/);
  assert.equal(w.messages.at(-1), "Бланк 41000501 уже выбран");
});

// Окно печати справок председателя: те же кнопки «Найти номер» и «Проверить номер».
function chairmanCertificateWindow({ value = "", readOnly = false, drafts = [], selected = null } = {}) {
  const input = { value, readOnly };
  const selectedPrintBlanks = new Map(selected ? [[SERIES, selected]] : []);
  const chairmanManualDrafts = new Set(drafts);
  const picks = [], finds = [], messages = [], handlers = {};
  const context = vm.createContext({
    certificateTemplateMenu: true,
    chairmanPrintBlankState: { blanks: selectedPrintBlanks, selectedSeries: SERIES, blankPicking: false },
    chairmanNumberInput: input,
    selectedPrintBlanks,
    chairmanManualDrafts,
    normalizeBlankSeries: normalize,
    getChairmanBatchState: async () => ({ selectedSeries: SERIES, batchParts: [{ id: 12 }], batchPartId: 12 }),
    getDriverFlowBatchPartId: (state) => state.batchPartId,
    async pickManualDriverBlank(_state, number) {
      picks.push(number);
      return { id: 900, series: SERIES, full_number: `${SERIES}${number}`, status: "free" };
    },
    setChairmanBlankBusy() {},
    showToast: (message) => messages.push(message),
    humanizeApiError: (error) => error.message,
    findChairmanBlank: async (series) => { finds.push(series); return null; },
    getSelectedCertificateSeries: () => SERIES,
    pickChairmanManualBlank: async () => { throw new Error("ветка ЛМК здесь не нужна"); },
    actionModalContent: {
      querySelector: (selector) => ({ addEventListener: (_event, handler) => { handlers[selector] = handler; } }),
    },
  });
  vm.runInContext(between("function getDriverPrintBlankParts(", "function normalizeDriverPrintBlank("), context);
  vm.runInContext([
    between("const pickManualChairmanBlank = async", 'actionModalContent?.querySelector("[data-chairman-manual-blank]")'),
    between(
      'actionModalContent?.querySelector("[data-chairman-certificate-find-blank]")',
      'actionModalContent?.querySelector("[data-chairman-print-current-certificate]")',
    ),
    "this.pickManual = pickManualChairmanBlank;",
  ].join("\n"), context);
  const findClick = () => handlers['[data-chairman-certificate-find-blank]']({ currentTarget: {} });
  return { context, input, selectedPrintBlanks, chairmanManualDrafts, picks, finds, messages, findClick };
}

test("председатель: «Найти номер» проверяет вписанный вручную номер справки", async () => {
  const w = chairmanCertificateWindow({ value: "000700", drafts: [SERIES] });
  await w.findClick();
  assert.deepEqual(w.finds, []);
  assert.deepEqual(w.picks, ["000700"]);
  assert.equal(w.input.value, "000700");
  assert.equal(w.selectedPrintBlanks.get(SERIES).id, 900);
  assert.equal(w.chairmanManualDrafts.has(SERIES), false);
});

test("председатель: без вписанного номера или без ручного ввода «Найти номер» подбирает свободный", async () => {
  for (const setup of [{ value: "000501" }, { value: "", drafts: [SERIES] }, { value: "000700", drafts: [SERIES], readOnly: true }]) {
    const w = chairmanCertificateWindow(setup);
    await w.findClick();
    assert.deepEqual(w.picks, []);
    assert.deepEqual(w.finds, [SERIES]);
  }
});

test("председатель: «Проверить номер» без правки номера оставляет выбранный бланк", async () => {
  const selected = { id: 55, series: SERIES, full_number: `${SERIES}000501`, status: "issued" };
  const unchanged = chairmanCertificateWindow({ value: "000501", selected });
  await unchanged.context.pickManual();
  assert.deepEqual(unchanged.picks, []);
  assert.equal(unchanged.selectedPrintBlanks.get(SERIES), selected);
  assert.deepEqual(unchanged.messages, ["Бланк 41000501 уже выбран"]);

  const edited = chairmanCertificateWindow({ value: "000502", selected, drafts: [SERIES] });
  await edited.context.pickManual();
  assert.deepEqual(edited.picks, ["000502"]);
  assert.equal(edited.selectedPrintBlanks.get(SERIES).id, 900);
});
