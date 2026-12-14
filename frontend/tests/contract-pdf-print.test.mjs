import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const testDir = dirname(fileURLToPath(import.meta.url));
const appSource = readFileSync(resolve(testDir, "../public/demo/app.js"), "utf8");
const indexSource = readFileSync(resolve(testDir, "../public/demo/index.html"), "utf8");

const OPENERS = { "(": ")", "[": "]", "{": "}" };
const CLOSERS = new Set([")", "]", "}"]);

function extractDeclaration(name) {
  const marker = appSource.indexOf(`function ${name}(`);
  assert.ok(marker >= 0, `Не найдено объявление ${name}`);
  const start = appSource.startsWith("async ", marker - 6) ? marker - 6 : marker;
  let depth = 0;
  let inTemplate = false;
  for (let index = marker; index < appSource.length; index += 1) {
    const char = appSource[index];
    if (char === "`") inTemplate = !inTemplate;
    if (inTemplate) continue;
    if (OPENERS[char]) depth += 1;
    else if (CLOSERS.has(char)) {
      depth -= 1;
      if (depth === 0 && char === "}") return appSource.slice(start, index + 1);
    }
  }
  assert.fail(`Не удалось вырезать объявление ${name}`);
}

// Константа app.js целиком, как она объявлена: const NAME = ...;
function extractConst(name) {
  const start = appSource.indexOf(`const ${name} = `);
  assert.ok(start >= 0, `Не найдена константа ${name}`);
  const end = appSource.indexOf(";\n", start);
  return appSource.slice(start, end + 1);
}

const PDF_HELPERS = [
  "isExcelDocumentFile",
  "isPdfConvertibleDocumentFile",
  "getPdfCertificateSettingKey",
  "isPdfCertificateDocument",
  "getPdfPrintHint",
  "describePdfFallback",
  "loadPrintSettings",
  "refreshPrintSettingsForDocument",
];
const PDF_CONSTS = ["PDF_CERTIFICATE_FILE_PREFIXES", "PDF_BLANK_PRINT_HINT"].map(extractConst).join("\n");

const DECLARATIONS = [
  "escapeHtml",
  "isWordDocumentFile",
  "isContractDocument",
  ...PDF_HELPERS,
  "buildGeneratedDocumentPdfUrl",
  "shouldPrintDocumentAsPdf",
  "openGeneratedDocumentPdfForPrint",
  "openGeneratedDocumentDirectly",
];

// Вкладка «Документ формируется», которую программа открыла до сборки документа.
function makeTargetWindow() {
  return {
    closed: false,
    close() {
      this.closed = true;
    },
  };
}

function load({ fetchObjectUrl, openViaTicket, printSettings = { pdf_gims: false, pdf_driver: false, pdf_other: false } }) {
  const timers = [];
  const revoked = [];
  const toasts = [];
  const overlays = [];
  const settingsRequests = [];
  const data = { printSettings: null };
  const fakeWindow = {
    setTimeout(callback, delay) {
      timers.push({ callback, delay });
      return timers.length;
    },
    open() {
      return null;
    },
  };
  const api = new Function(
    "window",
    "URL",
    "fetchAuthorizedFileObjectUrl",
    "requestGeneratedDocumentPrintTicket",
    "openDocumentFileUrl",
    "showToast",
    "humanizeApiError",
    "data",
    "apiRequest",
    "openPdfPrintOverlay",
    `const API_BASE_URL = "https://site/api/v1";
${PDF_CONSTS}
${DECLARATIONS.map(extractDeclaration).join("\n\n")}
return { shouldPrintDocumentAsPdf, openGeneratedDocumentDirectly, buildGeneratedDocumentPdfUrl };`,
  )(
    fakeWindow,
    { revokeObjectURL: (url) => revoked.push(url) },
    fetchObjectUrl,
    async () => ({ file_url: "https://site/print-ticket/t/contract.docx" }),
    openViaTicket,
    (message) => toasts.push(message),
    (error, fallback) => error?.message || fallback,
    data,
    async (path) => {
      settingsRequests.push(path);
      return { ...printSettings };
    },
    (title, objectUrl, hint) => {
      overlays.push({ title, objectUrl, hint });
      return true;
    },
  );
  return { api, timers, revoked, toasts, data, settingsRequests, overlays };
}

const contract = { title: "Договор на оказание платных медицинских услуг", fileName: "Договор_шаблон_2_7.docx" };

test("договор Word печатается через PDF, остальные документы — по переключателю «Остальные документы»", () => {
  const { api, data } = load({ fetchObjectUrl: async () => "", openViaTicket: () => true });
  const medical = { title: "Справка 086", fileName: "086у_1.docx" };
  const prof = { title: "Профосмотр", fileName: "проф_1.xls" };
  assert.equal(api.shouldPrintDocumentAsPdf(contract), true);
  // Настройки еще не загружены: остальные документы по умолчанию идут через PDF.
  assert.equal(api.shouldPrintDocumentAsPdf(medical), true);
  assert.equal(api.shouldPrintDocumentAsPdf(prof), true);
  data.printSettings = { pdf_gims: true, pdf_driver: false, pdf_other: false };
  assert.equal(api.shouldPrintDocumentAsPdf(medical), false, "админ выключил — как раньше");
  assert.equal(api.shouldPrintDocumentAsPdf(prof), false);
  assert.equal(api.shouldPrintDocumentAsPdf(contract), true, "договор через PDF всегда");
  data.printSettings = { pdf_gims: false, pdf_driver: false, pdf_other: true };
  assert.equal(api.shouldPrintDocumentAsPdf(medical), true);
  assert.equal(api.shouldPrintDocumentAsPdf({ title: "XML", fileName: "семд_1.xml" }), false, "XML в PDF не переводится");
  assert.equal(
    api.buildGeneratedDocumentPdfUrl("Договор 1.docx"),
    "https://site/api/v1/documents/generated/%D0%94%D0%BE%D0%B3%D0%BE%D0%B2%D0%BE%D1%80%201.docx/pdf",
  );
});

test("PDF договора открывается поверх программы, а вкладка документа закрывается", async () => {
  const fetched = [];
  let wordOpened = false;
  const { api, overlays } = load({
    fetchObjectUrl: async (url) => {
      fetched.push(url);
      return "blob:https://site/pdf-1";
    },
    openViaTicket: () => {
      wordOpened = true;
      return true;
    },
  });
  const targetWindow = makeTargetWindow();

  assert.equal(await api.openGeneratedDocumentDirectly(contract, { targetWindow }), true);
  assert.equal(wordOpened, false, "договор не уходит в Word и в «Загрузки»");
  assert.match(fetched[0], /\/documents\/generated\/.+\/pdf$/);
  assert.deepEqual(overlays, [{ title: contract.title, objectUrl: "blob:https://site/pdf-1", hint: "" }]);
  assert.equal(targetWindow.closed, true, "вкладка «Документ формируется» не остается висеть");
});

test("остальной документ открывается PDF-ом поверх программы, как договор", async () => {
  let wordOpened = false;
  const { api, overlays, settingsRequests } = load({
    fetchObjectUrl: async () => "blob:https://site/pdf-3",
    openViaTicket: () => {
      wordOpened = true;
      return true;
    },
    printSettings: { pdf_gims: false, pdf_driver: false, pdf_other: true },
  });
  const targetWindow = makeTargetWindow();
  const medical = { title: "Справка 086", fileName: "086у_1.docx" };
  assert.equal(await api.openGeneratedDocumentDirectly(medical, { targetWindow }), true);
  assert.deepEqual(settingsRequests, ["/print-settings"], "свежие настройки перед печатью");
  assert.equal(wordOpened, false);
  assert.equal(targetWindow.closed, true);
  assert.equal(overlays[0].title, "Справка 086");
  assert.equal(overlays[0].hint, "", "у документа Word подсказки про бланк нет");

  const prof = { title: "Выписка", fileName: "Выписка из Амб карты (профа)_1.xls" };
  await api.openGeneratedDocumentDirectly(prof, {});
  assert.match(overlays[1].hint, /По умолчанию/, "у Excel — подсказка про масштаб");
});

test("выключенные остальные документы открываются, как раньше, в автозакрывающейся вкладке", async () => {
  let opened = null;
  const { api, overlays } = load({
    fetchObjectUrl: async () => assert.fail("PDF не нужен"),
    openViaTicket: (url, item, targetWindow) => {
      opened = { url, targetWindow };
      return true;
    },
    printSettings: { pdf_gims: true, pdf_driver: true, pdf_other: false },
  });
  const targetWindow = makeTargetWindow();
  assert.equal(await api.openGeneratedDocumentDirectly({ title: "086", fileName: "086у_1.docx" }, { targetWindow }), true);
  assert.equal(overlays.length, 0);
  assert.equal(opened.targetWindow, targetWindow);
  // Вкладку Word/Excel закрывает openDocumentFileUrl.
  assert.match(extractDeclaration("openDocumentFileUrl"), /scheduleDocumentTargetWindowClose\(targetWindow\)/);
});

test("если PDF документа не собрался, он открывается, как раньше, с причиной", async () => {
  let opened = false;
  const { api, toasts } = load({
    fetchObjectUrl: async () => {
      throw new Error("LibreOffice не успел собрать PDF");
    },
    openViaTicket: () => {
      opened = true;
      return true;
    },
    printSettings: { pdf_gims: false, pdf_driver: false, pdf_other: true },
  });
  const targetWindow = makeTargetWindow();
  assert.equal(await api.openGeneratedDocumentDirectly({ title: "086", fileName: "086у_1.docx" }, { targetWindow }), true);
  assert.equal(opened, true);
  assert.equal(targetWindow.closed, false, "вкладка нужна для Word");
  assert.match(toasts[0], /PDF документа не открылся: LibreOffice не успел собрать PDF\. Открываем документ, как раньше\./);
});

test("если PDF не собрался, договор открывается в Word, как раньше", async () => {
  let wordOpened = false;
  const { api, toasts } = load({
    fetchObjectUrl: async () => {
      throw new Error("На сервере не установлен LibreOffice");
    },
    openViaTicket: () => {
      wordOpened = true;
      return true;
    },
  });
  assert.equal(await api.openGeneratedDocumentDirectly(contract, { targetWindow: makeTargetWindow() }), true);
  assert.equal(wordOpened, true);
  assert.match(toasts[0], /PDF договора не открылся: На сервере не установлен LibreOffice/, "сотрудник видит причину");
});

test("кэш app.js поднят под печать договора в PDF", () => {
  // Токен не ниже поднятого под печать договора: следующие правки app.js поднимают его дальше.
  const token = indexSource.match(/app\.js\?v=(\d{8})-/)?.[1];
  assert.ok(token && token >= "20261209", `токен кэша app.js: ${token}`);
});

// «ОК + договор» (autoOpenFile) и кнопка «Договор» на странице документов (forceGenerate)
// раньше скачивали .docx мимо PDF.
function loadOpenDemoDocument(documentItem, printSettings = null) {
  const calls = [];
  const openDemoDocument = new Function(
    "data",
    "createDemoDocument",
    "showToast",
    "humanizeApiError",
    "downloadGeneratedDocument",
    "openGeneratedDocumentInBrowser",
    "openActionModal",
    "document",
    `${PDF_CONSTS}
${["isWordDocumentFile", "isContractDocument", "shouldPrintDocumentAsPdf", "escapeHtml", ...PDF_HELPERS].map(extractDeclaration).join("\n")}
${extractDeclaration("openDemoDocument")}
return openDemoDocument;`,
  )(
    { documents: [], generatedDocuments: [], printSettings },
    async () => documentItem,
    (message) => calls.push(`toast:${message}`),
    (error, fallback) => fallback,
    async () => calls.push("download"),
    async () => {
      calls.push("pdf");
      return true;
    },
    () => calls.push("modal"),
    { getElementById: () => null },
  );
  return { openDemoDocument, calls };
}

for (const option of ["autoOpenFile", "forceGenerate"]) {
  test(`договор с ${option} открывается PDF-ом, а не скачивается`, async () => {
    const { openDemoDocument, calls } = loadOpenDemoDocument({ ...contract, downloadUrl: "https://site/x" });
    await openDemoDocument("contract", { [option]: true });
    assert.ok(calls.includes("pdf"), calls.join());
    assert.ok(!calls.includes("download"), calls.join());
  });
}

test("справка с forceGenerate открывается PDF-ом, а не скачивается", async () => {
  const medical = { title: "Медицинская справка", fileName: "086у_1.docx", downloadUrl: "https://site/x" };
  const { openDemoDocument, calls } = loadOpenDemoDocument(medical);
  await openDemoDocument("medical", { forceGenerate: true });
  assert.deepEqual(calls.filter((call) => !call.startsWith("toast:")), ["pdf"]);
});

test("справка с forceGenerate скачивается, если админ выключил PDF остальных документов", async () => {
  const medical = { title: "Медицинская справка", fileName: "086у_1.docx", downloadUrl: "https://site/x" };
  const { openDemoDocument, calls } = loadOpenDemoDocument(medical, { pdf_gims: true, pdf_driver: false, pdf_other: false });
  await openDemoDocument("medical", { forceGenerate: true });
  assert.deepEqual(calls.filter((call) => !call.startsWith("toast:")), ["download"]);
});

test("PDF всегда показывается поверх программы, а не в новом окне", () => {
  const source = extractDeclaration("openGeneratedDocumentPdfForPrint");
  assert.match(source, /openPdfPrintOverlay\(/);
  assert.doesNotMatch(source, /window\.open\(/);
  assert.doesNotMatch(appSource, /function renderPdfPrintWindow\(/);
});

// Справки ГИМС и водительская печатаются через PDF на пробу, по переключателю админа.
const gims = { title: "гимс", fileName: "ГИМС (судна)_3_20261213_121641_556566.xls" };
const driverFront = { title: "ВУ (водительская) лицевая", fileName: "водительская лицевая_3_20261213_121641_556566.xls" };
const driverBack = { title: "ВУ (водительская) оборотная", fileName: "водительская обратн ст_3_20261213_121641_869956.xls" };
const tractor = { title: "071у лицевая", fileName: "трактор лиц ст_3_20261213_121641_1.xls" };

test("ГИМС и водительская идут через PDF только по своему переключателю", () => {
  const { api, data } = load({ fetchObjectUrl: async () => "", openViaTicket: () => true });
  for (const item of [gims, driverFront, driverBack]) {
    assert.equal(api.shouldPrintDocumentAsPdf(item), false, `${item.fileName}: настройки не загружены — как раньше`);
  }
  data.printSettings = { pdf_gims: true, pdf_driver: false, pdf_other: false };
  assert.equal(api.shouldPrintDocumentAsPdf(gims), true);
  assert.equal(api.shouldPrintDocumentAsPdf(driverFront), false);
  data.printSettings = { pdf_gims: false, pdf_driver: true, pdf_other: false };
  assert.equal(api.shouldPrintDocumentAsPdf(gims), false);
  assert.equal(api.shouldPrintDocumentAsPdf(driverFront), true);
  assert.equal(api.shouldPrintDocumentAsPdf(driverBack), true);
  assert.equal(api.shouldPrintDocumentAsPdf(tractor), false, "тракторная справка — в «остальных документах»");
  data.printSettings = { pdf_gims: false, pdf_driver: false, pdf_other: true };
  assert.equal(api.shouldPrintDocumentAsPdf(tractor), true);
  assert.equal(api.shouldPrintDocumentAsPdf(gims), false, "у ГИМС свой переключатель");
  assert.equal(api.shouldPrintDocumentAsPdf(driverFront), false, "у водительской свой переключатель");
  assert.equal(api.shouldPrintDocumentAsPdf({ title: "ГИМС XML", fileName: "ГИМС (судна)_1.xml" }), false);
});

test("перед печатью справки берутся свежие настройки, и PDF показывается с подсказкой про масштаб", async () => {
  const fetched = [];
  let excelOpened = false;
  const { api, settingsRequests, overlays } = load({
    fetchObjectUrl: async (url) => {
      fetched.push(url);
      return "blob:https://site/pdf-2";
    },
    openViaTicket: () => {
      excelOpened = true;
      return true;
    },
    printSettings: { pdf_gims: true, pdf_driver: false, pdf_other: false },
  });
  assert.equal(await api.openGeneratedDocumentDirectly(gims, { targetWindow: makeTargetWindow() }), true);
  assert.deepEqual(settingsRequests, ["/print-settings"]);
  assert.equal(excelOpened, false);
  assert.match(fetched[0], /\/documents\/generated\/.+\.xls\/pdf$/);
  assert.match(overlays[0].hint, /По умолчанию/);
});

test("выключенная справка печатается, как раньше", async () => {
  let excelOpened = false;
  const { api, settingsRequests } = load({
    fetchObjectUrl: async () => assert.fail("PDF не нужен"),
    openViaTicket: () => {
      excelOpened = true;
      return true;
    },
    printSettings: { pdf_gims: false, pdf_driver: false, pdf_other: true },
  });
  assert.equal(await api.openGeneratedDocumentDirectly(driverFront, {}), true);
  assert.equal(excelOpened, true);
  assert.deepEqual(settingsRequests, ["/print-settings"]);
});

test("если PDF справки не собрался, справка открывается, как раньше, с причиной", async () => {
  let excelOpened = false;
  const { api, toasts } = load({
    fetchObjectUrl: async () => {
      throw new Error("LibreOffice не успел собрать PDF");
    },
    openViaTicket: () => {
      excelOpened = true;
      return true;
    },
    printSettings: { pdf_gims: true, pdf_driver: true },
  });
  assert.equal(await api.openGeneratedDocumentDirectly(gims, {}), true);
  assert.equal(excelOpened, true);
  assert.match(toasts[0], /PDF справки не открылся: LibreOffice не успел собрать PDF\. Открываем справку, как раньше\./);
});

test("админ включает и выключает печать справок через PDF в «Сотрудниках»", () => {
  const card = extractDeclaration("renderPrintSettingsCard");
  assert.match(card, /name="pdf_gims" type="checkbox"/);
  assert.match(card, /name="pdf_driver" type="checkbox"/);
  assert.match(card, /name="pdf_other" type="checkbox"/);
  assert.match(appSource, /pdf_other: formData\.get\("pdf_other"\) === "on"/);
  assert.match(appSource, /\$\{renderNotificationSettingsCard\(\)\}\n\s*\$\{renderPrintSettingsCard\(\)\}/);
  assert.match(extractDeclaration("loadBackendWorkspaceData"), /loadPrintSettings\(\)/);
  assert.ok(Number(indexSource.match(/app\.js\?v=(\d{8})-/)[1]) >= 20261214, "токен app.js поднят");
});

test("договор печатается, не сохраняя обращение второй раз и не дожидаясь обновления журнала", () => {
  const clientModalSource = readFileSync(resolve(testDir, "../public/demo/client-modal.js"), "utf8");
  // «ОК + договор»: окно клиента уже сохранило обращение.
  assert.match(clientModalSource, /openDemoDocument\?\.\("contract", \{[\s\S]{0,200}visitSynced: true/);
  assert.match(appSource, /prepareVisitDoctorExamsForDocuments\(client, visit, \{ visitSynced = false \} = \{\}\)/);
  assert.match(appSource, /if \(!visitSynced\) \{/);
  // Журнал и бланки обновляются рядом с печатью.
  assert.match(appSource, /if \(options\.deferRefresh\) \{[\s\S]{0,200}documentItem\.workflowRefresh = refresh\.catch/);
  const openDemo = appSource.slice(appSource.indexOf("async function openDemoDocument("), appSource.indexOf("async function openDemoDocument(") + 1200);
  assert.match(openDemo, /deferRefresh: true/);
  assert.match(openDemo, /options\.visitSynced \? \{ visitSynced: true \}/);
  assert.ok(Number(indexSource.match(/client-modal\.js\?v=(\d{8})-/)[1]) >= 20261213, "токен client-modal.js поднят");
});
