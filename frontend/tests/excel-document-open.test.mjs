import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const testDir = dirname(fileURLToPath(import.meta.url));
const appSource = readFileSync(resolve(testDir, "../public/demo/app.js"), "utf8");

const OPENERS = { "(": ")", "[": "]", "{": "}" };
const CLOSERS = new Set([")", "]", "}"]);

// Вырезает функцию верхнего уровня целиком, считая скобки.
function extractDeclaration(name) {
  const start = appSource.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `Не найдено объявление ${name}`);

  let depth = 0;
  for (let index = start; index < appSource.length; index += 1) {
    const char = appSource[index];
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
  "isExcelDocumentFile",
  "buildWordProtocolUrl",
  "buildExcelProtocolUrl",
  "getOfficeDocumentTarget",
  "renderDocumentTargetWindow",
  "scheduleDocumentTargetWindowClose",
  "openDocumentFileUrl",
];

// page — заглушка окна вкладки: туда уходит ссылка, когда отдельного окна документа нет.
function loadDocumentFunctions(page) {
  return new Function(
    "window",
    `const OFFICE_DOCUMENT_TAB_CLOSE_SECONDS = 8;
${DECLARATIONS.map(extractDeclaration).join("\n\n")}
return {
  escapeHtml,
  isWordDocumentFile,
  isExcelDocumentFile,
  buildWordProtocolUrl,
  buildExcelProtocolUrl,
  getOfficeDocumentTarget,
  renderDocumentTargetWindow,
  scheduleDocumentTargetWindowClose,
  openDocumentFileUrl,
};`,
  )(page);
}

// Таймеры не идут сами: тест запускает их вызовом page.runTimers().
function makePage() {
  const timers = new Map();
  let nextId = 1;
  const page = {
    closed: false,
    focused: false,
    location: { href: "" },
    timers,
    setTimeout(callback, delay) {
      const id = nextId++;
      timers.set(id, { callback, delay });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    focus() {
      page.focused = true;
    },
    runTimers() {
      for (const [id, timer] of [...timers]) {
        timers.delete(id);
        timer.callback();
      }
    },
  };
  return page;
}

// Окно документа: сохраняем HTML, который в него записан, чтобы проверить кнопки и текст.
function makeTargetWindow() {
  const target = {
    closed: false,
    html: "",
    location: { href: "" },
    close() {
      target.closed = true;
    },
  };
  target.document = {
    open() {},
    write(html) {
      target.html = html;
    },
    close() {},
  };
  return target;
}

const EXCEL_URL = "https://vova-medcenter.ravil.space/api/v1/documents/print-ticket/abc123/Бланк ВУ.xls";
const WORD_URL = "https://vova-medcenter.ravil.space/api/v1/documents/print-ticket/abc123/Справка.docx";
const PDF_URL = "https://vova-medcenter.ravil.space/api/v1/documents/print-ticket/abc123/Выписка.pdf";

test("xls и xlsx распознаются как файлы Excel, остальные нет", () => {
  const { isExcelDocumentFile } = loadDocumentFunctions(makePage());
  assert.equal(isExcelDocumentFile("Бланк ВУ.xls"), true);
  assert.equal(isExcelDocumentFile("ЛМК.XLSX"), true);
  assert.equal(isExcelDocumentFile("Справка.docx"), false);
  assert.equal(isExcelDocumentFile("Выписка.pdf"), false);
  assert.equal(isExcelDocumentFile(""), false);
  assert.equal(isExcelDocumentFile(undefined), false);
});

test("ссылка для Excel открывает файл по протоколу ms-excel в режиме просмотра", () => {
  const { buildExcelProtocolUrl } = loadDocumentFunctions(makePage());
  assert.equal(buildExcelProtocolUrl(EXCEL_URL), `ms-excel:ofv|u|${encodeURI(EXCEL_URL)}`);
});

test("без окна документа бланк xls уходит в Excel, а не в загрузку файла", () => {
  const page = makePage();
  const { openDocumentFileUrl } = loadDocumentFunctions(page);
  openDocumentFileUrl(EXCEL_URL, { fileName: "Бланк ВУ.xls" });
  assert.equal(page.location.href, `ms-excel:ofv|u|${encodeURI(EXCEL_URL)}`);
});

test("Word по-прежнему открывается в Word", () => {
  const page = makePage();
  const { openDocumentFileUrl } = loadDocumentFunctions(page);
  openDocumentFileUrl(WORD_URL, { file_name: "Справка.docx" });
  assert.equal(page.location.href, `ms-word:ofv|u|${encodeURI(WORD_URL)}`);
});

test("прочие файлы открываются по обычной ссылке", () => {
  const page = makePage();
  const { openDocumentFileUrl } = loadDocumentFunctions(page);
  openDocumentFileUrl(PDF_URL, { fileName: "Выписка.pdf" });
  assert.equal(page.location.href, PDF_URL);
});

test("окно документа для Excel ведёт в Excel и даёт ссылку на скачивание", () => {
  const { openDocumentFileUrl } = loadDocumentFunctions(makePage());
  const target = makeTargetWindow();
  openDocumentFileUrl(EXCEL_URL, { fileName: "Бланк ВУ.xls" }, target);

  const excelUrl = `ms-excel:ofv|u|${encodeURI(EXCEL_URL)}`;
  assert.equal(target.location.href, excelUrl);
  assert.match(target.html, /Открываем документ в Microsoft Excel\./);
  assert.ok(target.html.includes(`href="${excelUrl}"`));
  assert.match(target.html, />Открыть в Microsoft Excel</);
  assert.ok(target.html.includes(`href="${EXCEL_URL}"`));
  assert.match(target.html, />Скачать документ</);
  assert.match(target.html, /Если Excel не открылся автоматически/);
  assert.doesNotMatch(target.html, /Word/);
});

test("окно документа для Word показывает прежний текст и кнопку Word", () => {
  const { openDocumentFileUrl } = loadDocumentFunctions(makePage());
  const target = makeTargetWindow();
  openDocumentFileUrl(WORD_URL, { fileName: "Справка.docx" }, target);

  assert.equal(target.location.href, `ms-word:ofv|u|${encodeURI(WORD_URL)}`);
  assert.match(target.html, /Открываем справку в Microsoft Word\./);
  assert.match(target.html, />Открыть в Microsoft Word</);
  assert.match(target.html, /Если Word не открылся автоматически/);
  assert.doesNotMatch(target.html, /Excel/);
});

test("окно ошибки выводится без кнопок открытия", () => {
  const { renderDocumentTargetWindow } = loadDocumentFunctions(makePage());
  const target = makeTargetWindow();
  renderDocumentTargetWindow(target, {
    title: "Не удалось открыть документ",
    message: "Повторите печать.",
    error: true,
  });

  assert.match(target.html, /Повторите печать\./);
  assert.doesNotMatch(target.html, /class="actions"/);
});

test("вкладка Word закрывается сама и возвращает на рабочую вкладку", () => {
  const page = makePage();
  const { openDocumentFileUrl } = loadDocumentFunctions(page);
  const target = makeTargetWindow();
  openDocumentFileUrl(WORD_URL, { fileName: "Справка.docx" }, target);

  assert.match(target.html, /Эта вкладка закроется сама через 8 с\./);
  assert.match(target.html, />Оставить открытой</);
  assert.equal(page.timers.size, 1);
  assert.equal([...page.timers.values()][0].delay, 8000);
  assert.equal(target.closed, false);

  page.runTimers();
  assert.equal(target.closed, true);
  assert.equal(page.focused, true);
});

test("вкладка Excel тоже закрывается сама", () => {
  const page = makePage();
  const { openDocumentFileUrl } = loadDocumentFunctions(page);
  const target = makeTargetWindow();
  openDocumentFileUrl(EXCEL_URL, { fileName: "Бланк ВУ.xls" }, target);
  page.runTimers();
  assert.equal(target.closed, true);
});

test("кнопка «Оставить открытой» отменяет закрытие", () => {
  const page = makePage();
  const { scheduleDocumentTargetWindowClose } = loadDocumentFunctions(page);
  const target = makeTargetWindow();
  const elements = {
    "document-tab-keep-open": {
      listeners: {},
      addEventListener(type, listener) {
        this.listeners[type] = listener;
      },
    },
    "document-tab-autoclose": { textContent: "" },
  };
  target.document.getElementById = (id) => elements[id] || null;

  scheduleDocumentTargetWindowClose(target);
  elements["document-tab-keep-open"].listeners.click();
  page.runTimers();

  assert.equal(target.closed, false);
  assert.equal(elements["document-tab-autoclose"].textContent, "Вкладка останется открытой.");
});

test("PDF остаётся во вкладке: его печатают оттуда", () => {
  const page = makePage();
  const { openDocumentFileUrl } = loadDocumentFunctions(page);
  const target = makeTargetWindow();
  openDocumentFileUrl(PDF_URL, { fileName: "Выписка.pdf" }, target);
  assert.equal(target.location.href, PDF_URL);
  assert.equal(page.timers.size, 0);
});
