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
  "renderPdfPrintWindow",
  "openGeneratedDocumentPdfForPrint",
  "openGeneratedDocumentDirectly",
];

function makeElement() {
  const listeners = {};
  return {
    listeners,
    contentWindow: { printed: 0, focus() {}, print() { this.printed += 1; } },
    addEventListener(type, callback) {
      listeners[type] = callback;
    },
  };
}

function makePrintWindow() {
  const frame = makeElement();
  const button = makeElement();
  return {
    closed: false,
    html: "",
    frame,
    button,
    focus() {},
    print() {},
    document: {
      open() {},
      write(html) {
        this.owner.html += html;
      },
      close() {},
      getElementById(id) {
        return { "pdf-print-frame": frame, "pdf-print-button": button }[id] || null;
      },
    },
  };
}

function load({ fetchObjectUrl, openViaTicket, printSettings = { pdf_gims: false, pdf_driver: false } }) {
  const timers = [];
  const revoked = [];
  const toasts = [];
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
    `const API_BASE_URL = "https://site/api/v1";
const PDF_PRINT_WINDOW_URL_TTL_MS = 1800000;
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
  );
  return { api, timers, revoked, toasts, data, settingsRequests };
}

const contract = { title: "Договор на оказание платных медицинских услуг", fileName: "Договор_шаблон_2_7.docx" };

test("договор Word печатается через PDF, справка и Excel — нет", () => {
  const { api } = load({ fetchObjectUrl: async () => "", openViaTicket: () => true });
  assert.equal(api.shouldPrintDocumentAsPdf(contract), true);
  assert.equal(api.shouldPrintDocumentAsPdf({ title: "Справка 086", fileName: "086у_1.docx" }), false);
  assert.equal(api.shouldPrintDocumentAsPdf({ title: "Профосмотр", fileName: "проф_1.xls" }), false);
  assert.equal(
    api.buildGeneratedDocumentPdfUrl("Договор 1.docx"),
    "https://site/api/v1/documents/generated/%D0%94%D0%BE%D0%B3%D0%BE%D0%B2%D0%BE%D1%80%201.docx/pdf",
  );
});

test("PDF договора открывается в окне документа и сразу уходит в печать", async () => {
  const fetched = [];
  let wordOpened = false;
  const { api, timers } = load({
    fetchObjectUrl: async (url) => {
      fetched.push(url);
      return "blob:https://site/pdf-1";
    },
    openViaTicket: () => {
      wordOpened = true;
      return true;
    },
  });
  const printWindow = makePrintWindow();
  printWindow.document.owner = printWindow;

  assert.equal(await api.openGeneratedDocumentDirectly(contract, { targetWindow: printWindow }), true);
  assert.equal(wordOpened, false, "договор не уходит в Word и в «Загрузки»");
  assert.match(fetched[0], /\/documents\/generated\/.+\/pdf$/);
  assert.match(printWindow.html, /<iframe id="pdf-print-frame"[^>]+src="blob:https:\/\/site\/pdf-1"/);
  assert.match(printWindow.html, /Печать/);

  printWindow.frame.listeners.load();
  timers.find((timer) => timer.delay === 300).callback();
  assert.equal(printWindow.frame.contentWindow.printed, 1);

  printWindow.button.listeners.click();
  assert.equal(printWindow.frame.contentWindow.printed, 2, "кнопка «Печать» печатает еще раз");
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
  const printWindow = makePrintWindow();
  printWindow.document.owner = printWindow;
  assert.equal(await api.openGeneratedDocumentDirectly(contract, { targetWindow: printWindow }), true);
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
function loadOpenDemoDocument(documentItem) {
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
    { documents: [], generatedDocuments: [] },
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

test("справка с forceGenerate по-прежнему скачивается", async () => {
  const { openDemoDocument, calls } = loadOpenDemoDocument({
    title: "Медицинская справка",
    fileName: "086у_1.docx",
    downloadUrl: "https://site/x",
  });
  await openDemoDocument("medical", { forceGenerate: true });
  assert.deepEqual(calls.filter((call) => !call.startsWith("toast:")), ["download"]);
});

test("без окна документа PDF показывается поверх программы, а не в новом окне", () => {
  const source = extractDeclaration("openGeneratedDocumentPdfForPrint");
  assert.match(source, /openPdfPrintOverlay\(/);
  assert.doesNotMatch(source, /window\.open\(/);
});

// Справки ГИМС и водительская печатаются через PDF на пробу, по переключателю админа.
const gims = { title: "гимс", fileName: "ГИМС (судна)_3_20261213_121641_556566.xls" };
const driverFront = { title: "ВУ (водительская) лицевая", fileName: "водительская лицевая_3_20261213_121641_556566.xls" };
const driverBack = { title: "ВУ (водительская) оборотная", fileName: "водительская обратн ст_3_20261213_121641_869956.xls" };
const tractor = { title: "071у лицевая", fileName: "трактор лиц ст_3_20261213_121641_1.xls" };

test("ГИМС и водительская идут через PDF только по своему переключателю", () => {
  const { api, data } = load({ fetchObjectUrl: async () => "", openViaTicket: () => true });
  for (const item of [gims, driverFront, driverBack, tractor]) {
    assert.equal(api.shouldPrintDocumentAsPdf(item), false, `${item.fileName}: настройки не загружены — как раньше`);
  }
  data.printSettings = { pdf_gims: true, pdf_driver: false };
  assert.equal(api.shouldPrintDocumentAsPdf(gims), true);
  assert.equal(api.shouldPrintDocumentAsPdf(driverFront), false);
  data.printSettings = { pdf_gims: false, pdf_driver: true };
  assert.equal(api.shouldPrintDocumentAsPdf(gims), false);
  assert.equal(api.shouldPrintDocumentAsPdf(driverFront), true);
  assert.equal(api.shouldPrintDocumentAsPdf(driverBack), true);
  assert.equal(api.shouldPrintDocumentAsPdf(tractor), false, "тракторная справка не в пробе");
  assert.equal(api.shouldPrintDocumentAsPdf({ title: "ГИМС XML", fileName: "ГИМС (судна)_1.xml" }), false);
});

test("перед печатью справки берутся свежие настройки, и PDF печатается с подсказкой про масштаб", async () => {
  const fetched = [];
  let excelOpened = false;
  const { api, timers, settingsRequests } = load({
    fetchObjectUrl: async (url) => {
      fetched.push(url);
      return "blob:https://site/pdf-2";
    },
    openViaTicket: () => {
      excelOpened = true;
      return true;
    },
    printSettings: { pdf_gims: true, pdf_driver: false },
  });
  const printWindow = makePrintWindow();
  printWindow.document.owner = printWindow;
  assert.equal(await api.openGeneratedDocumentDirectly(gims, { targetWindow: printWindow }), true);
  assert.deepEqual(settingsRequests, ["/print-settings"]);
  assert.equal(excelOpened, false);
  assert.match(fetched[0], /\/documents\/generated\/.+\.xls\/pdf$/);
  assert.match(printWindow.html, /По умолчанию/);
  printWindow.frame.listeners.load();
  timers.find((timer) => timer.delay === 300).callback();
  assert.equal(printWindow.frame.contentWindow.printed, 1);
});

test("выключенная справка печатается, как раньше", async () => {
  let excelOpened = false;
  const { api, settingsRequests } = load({
    fetchObjectUrl: async () => assert.fail("PDF не нужен"),
    openViaTicket: () => {
      excelOpened = true;
      return true;
    },
    printSettings: { pdf_gims: false, pdf_driver: false },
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
  assert.match(appSource, /\$\{renderNotificationSettingsCard\(\)\}\n\s*\$\{renderPrintSettingsCard\(\)\}/);
  assert.match(extractDeclaration("loadBackendWorkspaceData"), /loadPrintSettings\(\)/);
  assert.ok(Number(indexSource.match(/app\.js\?v=(\d{8})-/)[1]) >= 20261213, "токен app.js поднят");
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
