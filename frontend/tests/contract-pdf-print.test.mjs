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

const DECLARATIONS = [
  "escapeHtml",
  "isWordDocumentFile",
  "isContractDocument",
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

function load({ fetchObjectUrl, openViaTicket }) {
  const timers = [];
  const revoked = [];
  const toasts = [];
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
    `const API_BASE_URL = "https://site/api/v1";
const PDF_PRINT_WINDOW_URL_TTL_MS = 1800000;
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
  );
  return { api, timers, revoked, toasts };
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
    `${["isWordDocumentFile", "isContractDocument", "shouldPrintDocumentAsPdf", "escapeHtml"].map(extractDeclaration).join("\n")}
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
