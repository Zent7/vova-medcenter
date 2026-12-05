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

// Окно «Печать результатов» водительской справки: строгая серия, две пачки; по умолчанию
// оператор раньше выбрал пачку 12, storedPart: null — пачка ещё не выбрана.
// original — первоначальный бланк обращения для «Печать дубликата»; без него сервер отвечает 404.
function driverWindow({ storedPart = "12", preentered = false, original = null } = {}) {
  const calls = [], posts = [], messages = [], warnings = [], nodes = new Map();
  let html = "";
  const forms = new Map();
  const form = (id, number) => {
    const item = { id, series: SERIES, full_number: `${SERIES}${number}`, status: "free" };
    forms.set(id, item);
    return item;
  };
  const batch = { id: 7, series: SERIES, number_width: 6, parts: [
    { id: 12, part_no: 1, number_from: 501, number_to: 1000, free_count: 499, issued_count: 1 },
    { id: 13, part_no: 2, number_from: 1001, number_to: 1500, free_count: 500, issued_count: 0 },
  ] };
  // Кнопки сторон без id лежат под ключом «variant:driver_front».
  const select = (selector) => {
    if (selector.startsWith("#")) return nodes.has(selector.slice(1)) ? [nodes.get(selector.slice(1))] : [];
    if (selector === "[data-driver-print-variant]") return [...nodes.values()].filter((node) => node.dataset.driverPrintVariant);
    return [];
  };
  const context = vm.createContext({
    URLSearchParams,
    console: { log: console.log, error: console.error, warn: (...args) => warnings.push(args) },
    window: { localStorage: { getItem: () => storedPart, setItem() {}, removeItem() {} } },
    document: {
      getElementById: (id) => nodes.get(id),
      querySelectorAll: (selector) => selector.split(",").flatMap((part) => select(part.trim())),
    },
    appState: { auth: { userId: 5 } },
    data: {
      documentTemplatesLoaded: true,
      documentTemplates: [
        { id: 21, file_name: "водительская лицевая.xls" },
        { id: 22, file_name: "водительская обратн ст.xls" },
      ],
    },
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
    isPreenteredBlankSeries: () => false, isPreenteredBlankFlow: () => preentered,
    canAutoCreateChairmanBlankSeries: () => false,
    resolveNumberedCertificateLookupSeries: normalize,
    getNumberedCertificateDisplaySeries: normalize,
    getCertificatePrintTypeLabel: (type) => `Справка ${type}`,
    escapeHtml: (v) => String(v ?? ""),
    renderPrintCenterContext: (name) => `<strong>${name}</strong>`,
    humanizeApiError: (error) => error.message,
    showToast: (message) => messages.push(message),
    // Печать стороны бланка: документ формирует сервер, лист печатает агент ПК.
    prepareVisitDoctorExamsForDocuments: async () => {},
    registerGeneratedDocument: (result) => ({ id: result.generated_document_id, title: "Водительская справка" }),
    printGeneratedDocumentDirectly: async () => "printed",
    refreshDocumentWorkflowState: async () => {},
    openDocumentTargetWindow: () => null,
    actionModal: { classList: { add() {} } },
    apiRequest: async (path, options = {}) => {
      calls.push(path);
      const url = new URL(path, "http://test");
      if (url.pathname === "/blanks/series") return [{ series: SERIES, free_count: 499 }];
      if (url.pathname === "/blanks/batches") return [batch];
      if (url.pathname === "/blanks/forms/next") {
        return url.searchParams.get("batch_part_id") === "13" ? form(1001, "001001") : form(501, "000501");
      }
      if (url.pathname === "/blanks/forms/exact") {
        const number = url.searchParams.get("number");
        if (number === "000999") throw new Error("Бланк с указанными серией и номером не найден");
        return form(Number(number), number);
      }
      const pick = url.pathname.match(/^\/blanks\/forms\/(\d+)\/manual-pick$/);
      if (pick) return forms.get(Number(pick[1]));
      const spoil = url.pathname.match(/^\/blanks\/forms\/(\d+)\/spoil$/);
      if (spoil) return { ...forms.get(Number(spoil[1])), status: "spoiled" };
      if (url.pathname === "/blanks/forms/duplicate-original") {
        if (original) return original;
        throw Object.assign(new Error("В этом обращении справка ещё не выдана"), { status: 404 });
      }
      if (url.pathname === "/documents/print") {
        posts.push(JSON.parse(options.body));
        return { generated_document_id: 900 + posts.length, message: "Отправлено на печать" };
      }
      if (url.pathname === "/documents/print-result") return {};
      throw new Error(`Unexpected request ${path}`);
    },
    openActionModal(_title, content) {
      html = content;
      nodes.clear();
      for (const [, attrs] of content.matchAll(/<(?:input|button|select)\b([^>]*)>/g)) {
        const id = attrs.match(/\bid="([^"]+)"/)?.[1];
        const variant = attrs.match(/\bdata-driver-print-variant="([^"]+)"/)?.[1];
        if (!id && !variant) continue;
        nodes.set(id || `variant:${variant}`, {
          value: attrs.match(/\bvalue="([^"]*)"/)?.[1] ?? "",
          title: attrs.match(/\btitle="([^"]*)"/)?.[1] ?? "",
          disabled: /\bdisabled\b/.test(attrs),
          dataset: variant ? { driverPrintVariant: variant } : {},
          handlers: {},
          addEventListener(event, handler) { this.handlers[event] = handler; },
        });
      }
    },
  });
  vm.runInContext([
    between("const RU_DATE_FORMAT_OPTIONS = {", "function formatDateTime("),
    between("function formatApiDate(", "function joinClientName("),
    between("const DRIVER_PRINT_VARIANTS = [", "const PREENTERED_BLANK_SERIES = ["),
    between("function isStrictDriverBlankSeries(", "function buildServiceSeriesAbbreviation("),
    between("function getDriverPrintSeriesPickerOptions(", "function closeDriverPrintSeriesPicker("),
    between("function getDriverPrintBlankParts(", "function renderDocumentHistory("),
  ].join("\n"), context);

  const number = () => nodes.get("driverBlankNumber").value;
  const type = (value) => {
    const input = nodes.get("driverBlankNumber");
    input.value = value;
    input.handlers.input({ target: input });
  };
  const click = (id) => nodes.get(id).handlers.click();
  const choosePack = (value) => nodes.get("driverBatchPart").handlers.change({ target: { value } });
  const node = (id) => nodes.get(id);
  const requests = (pathname) => calls.filter((path) => new URL(path, "http://test").pathname === pathname);
  return { context, calls, posts, messages, warnings, html: () => html, number, type, click, choosePack, node, requests };
}

// Справка ВУ, выданная этому обращению: серия 41, номер 000123. Сервер отдаёт время в UTC:
// 20.11 в 21:30 UTC — это уже 21.11 по Москве.
const ORIGINAL = {
  id: 123,
  series: SERIES,
  full_number: `${SERIES}000123`,
  status: "issued",
  issued_at: "2026-11-20T21:30:00Z",
};

test("в окне печати нет полей «Серия, номер, дата первоначального бланка»", async () => {
  for (const options of [{}, { preselectedSeries: SERIES, selectedCertificateType: "095", legacyCertificateFlow: true }]) {
    const w = driverWindow();
    await w.context.openDriverPrintFlow(options);
    assert.doesNotMatch(w.html(), /первоначального/);
    assert.doesNotMatch(w.html(), /driver-print-classic__primary/);
  }
});

test("«Печать дубликата» неактивна, пока в обращении не выдана справка", async () => {
  const w = driverWindow();
  await w.context.openDriverPrintFlow();
  const [lookup] = w.requests("/blanks/forms/duplicate-original");
  assert.deepEqual(Object.fromEntries(new URL(lookup, "http://test").searchParams), {
    blank_type: "driver_medical_certificate",
    encounter_id: "100",
    center_id: "3",
  });
  await w.click("driverFindBlank");
  assert.equal(w.number(), "000501");
  assert.equal(w.node("driverPrintDuplicate").disabled, true);
  assert.equal(w.node("driverPrintDuplicate").title, "Дубликат печатают в обращении, где справка уже выдана");
  assert.doesNotMatch(w.html(), /Первоначальный бланк/);
  assert.deepEqual(w.warnings, [], "ответ 404 — обычный случай, консоль молчит");
});

test("«Печать дубликата» включается на новом свободном номере и называет первоначальный бланк", async () => {
  const w = driverWindow({ original: ORIGINAL });
  await w.context.openDriverPrintFlow();
  assert.match(w.html(), /Первоначальный бланк: 41 000123 от 21\.11\.2026/);
  assert.equal(w.node("driverPrintDuplicate").disabled, true, "пока номер не выбран, печатать не на чем");
  assert.equal(w.node("driverPrintDuplicate").title, "Дубликат печатается на новом бланке: нажмите «Найти номер»");

  await w.click("driverFindBlank");
  assert.equal(w.node("driverPrintDuplicate").disabled, false);
  assert.equal(w.node("driverPrintDuplicate").title, "Напечатать дубликат утраченной справки на выбранном новом бланке");

  w.type("000700");
  assert.equal(w.node("driverPrintDuplicate").disabled, true, "правленый номер сначала проверяют");
});

test("на самом первоначальном бланке «Печать дубликата» не включается", async () => {
  const w = driverWindow({ original: ORIGINAL });
  await w.context.openDriverPrintFlow();
  w.type("000123");
  await w.click("driverPickManualNumber");
  assert.equal(w.number(), "000123");
  assert.equal(w.node("driverPrintDuplicate").disabled, true);
});

test("дубликат: лицевая сторона нового бланка со ссылкой на первоначальный, затем оборот того же номера", async () => {
  const w = driverWindow({ original: ORIGINAL });
  await w.context.openDriverPrintFlow();
  await w.click("driverFindBlank");
  await w.click("driverPrintDuplicate");
  assert.deepEqual(w.posts, [{
    template_id: 21,
    client_id: 10,
    encounter_id: 100,
    blank_form_id: 501,
    print_variant: "driver_front",
    duplicate_of_blank_form_id: 123,
  }]);

  // Лист проверяют, как у обычной справки, и печатают оборот.
  assert.match(w.html(), /id="driverFrontCheckYes"/);
  await w.click("driverFrontCheckYes");
  assert.equal(w.requests("/documents/print-result").length, 1);
  assert.equal(w.messages.at(-1), "Лицевая сторона подтверждена. Для второй стороны нажмите «Печатать оборот».");
  assert.equal(w.number(), "000501");
  assert.equal(w.node("variant:driver_back").disabled, false);
  await w.click("variant:driver_back");
  assert.deepEqual(w.posts[1], {
    template_id: 22,
    client_id: 10,
    encounter_id: 100,
    blank_form_id: 501,
    print_variant: "driver_back",
  });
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
  assert.equal(exact.searchParams.has("batch_part_id"), false, "вписанный номер ищется без пачки");
  assert.deepEqual(w.requests("/blanks/forms/700/manual-pick"), ["/blanks/forms/700/manual-pick"]);
  assert.equal(w.number(), "000700");
  assert.match(w.html(), /data-driver-print-variant="driver_front" >/);
  assert.deepEqual(w.messages, ["Выбран бланк 41000700, номер записан в историю"]);
});

// Клиника, декабрь 2026: пачка не выбрана, оператор вписал номер со своего бланка и получил
// «Выберите свою пачку бланков или «Без пачки»», а выбор не той пачки стирал номер.
test("вписанный вручную номер проверяется без выбора пачки", async () => {
  for (const button of ["driverPickManualNumber", "driverFindBlank"]) {
    const w = driverWindow({ storedPart: null });
    await w.context.openDriverPrintFlow();
    assert.match(w.html(), /<option value="" selected>Выберите свою пачку<\/option>/);
    assert.match(w.html(), /Номер, вписанный вручную, проверяется без пачки\./);
    w.type("000700");
    await w.click(button);
    const exact = new URL(w.requests("/blanks/forms/exact")[0], "http://test");
    assert.equal(exact.searchParams.get("number"), "000700");
    assert.equal(exact.searchParams.has("batch_part_id"), false);
    assert.equal(exact.searchParams.has("outside_parts"), false);
    assert.deepEqual(w.requests("/blanks/forms/700/manual-pick"), ["/blanks/forms/700/manual-pick"]);
    assert.equal(w.requests("/blanks/forms/next").length, 0);
    assert.equal(w.number(), "000700");
    assert.doesNotMatch(w.html(), /driver-print-classic__error/);
    assert.match(w.html(), /data-driver-print-variant="driver_front" >/);
    assert.deepEqual(w.messages, ["Выбран бланк 41000700, номер записан в историю"]);
  }
});

test("смена пачки не стирает вписанный вручную номер ни до проверки, ни после", async () => {
  const w = driverWindow({ storedPart: null });
  await w.context.openDriverPrintFlow();
  w.type("000700");
  w.choosePack("13");
  assert.equal(w.number(), "000700");
  w.choosePack("12");
  assert.equal(w.number(), "000700");
  await w.click("driverPickManualNumber");
  assert.equal(w.number(), "000700");
  w.choosePack("13");
  assert.equal(w.number(), "000700");
  assert.match(w.html(), /data-driver-print-variant="driver_front" >/);
  assert.equal(w.requests("/blanks/forms/next").length, 0);
});

test("смена пачки сбрасывает номер, который «Найти номер» взял из прежней пачки", async () => {
  const w = driverWindow();
  await w.context.openDriverPrintFlow();
  await w.click("driverFindBlank");
  assert.equal(w.number(), "000501");
  w.choosePack("13");
  assert.equal(w.number(), "");
  assert.match(w.html(), /data-driver-print-variant="driver_front" disabled>/);
  await w.click("driverFindBlank");
  assert.equal(new URL(w.requests("/blanks/forms/next").at(-1), "http://test").searchParams.get("batch_part_id"), "13");
  assert.equal(w.number(), "001001");
});

test("«Найти номер» без пачки и без номера просит выбрать пачку или вписать номер", async () => {
  const w = driverWindow({ storedPart: null });
  await w.context.openDriverPrintFlow();
  await w.click("driverFindBlank");
  assert.equal(w.requests("/blanks/forms/next").length, 0);
  assert.match(w.html(), /driver-print-classic__error">Выберите свою пачку бланков либо впишите номер бланка вручную</);
});

test("окно, которое подбирает номер при открытии, без выбранной пачки открывается без ошибки", async () => {
  const w = driverWindow({ storedPart: null, preentered: true });
  await w.context.openDriverPrintFlow();
  assert.equal(w.requests("/blanks/forms/next").length, 0);
  assert.equal(w.number(), "");
  assert.doesNotMatch(w.html(), /driver-print-classic__error/);

  const chosen = driverWindow({ preentered: true });
  await chosen.context.openDriverPrintFlow();
  assert.equal(new URL(chosen.requests("/blanks/forms/next")[0], "http://test").searchParams.get("batch_part_id"), "12");
  assert.equal(chosen.number(), "000501");
});

test("бракованный бланк: без пачки следующий номер вписывают, с пачкой он подбирается из неё", async () => {
  const w = driverWindow({ storedPart: null });
  await w.context.openDriverPrintFlow();
  w.type("000700");
  await w.click("driverPickManualNumber");
  await w.click("driverReplaceSpoiledBlank");
  assert.deepEqual(w.requests("/blanks/forms/700/spoil"), ["/blanks/forms/700/spoil"]);
  assert.equal(w.requests("/blanks/forms/next").length, 0);
  assert.equal(w.number(), "");
  assert.match(
    w.html(),
    /driver-print-classic__error">Бланк 41000700 списан\. Впишите номер следующего бланка или выберите свою пачку и нажмите «Найти номер»\.</,
  );

  const packed = driverWindow();
  await packed.context.openDriverPrintFlow();
  packed.type("000700");
  await packed.click("driverPickManualNumber");
  await packed.click("driverReplaceSpoiledBlank");
  assert.deepEqual(packed.requests("/blanks/forms/700/spoil"), ["/blanks/forms/700/spoil"]);
  assert.equal(new URL(packed.requests("/blanks/forms/next")[0], "http://test").searchParams.get("batch_part_id"), "12");
  assert.equal(packed.number(), "000501");
  assert.doesNotMatch(packed.html(), /driver-print-classic__error/);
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

test("ненайденный номер остаётся в поле с ошибкой после «Найти» и «Проверить»", async () => {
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
