import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const testDir = dirname(fileURLToPath(import.meta.url));
const appSource = readFileSync(resolve(testDir, "../public/demo/app.js"), "utf8");
const indexSource = readFileSync(resolve(testDir, "../public/demo/index.html"), "utf8");

const OPENERS = { "(": ")", "[": "]", "{": "}" };
const CLOSERS = new Set([")", "]", "}"]);

// Вырезает объявление функции верхнего уровня целиком, считая скобки.
function extractFunction(name) {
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

function createContext({ page = "dashboard" } = {}) {
  const actionModalClasses = new Set(["modal", "hidden"]);
  const scrollCalls = [];
  const context = vm.createContext({
    appState: { page, doctorExamModal: { isOpen: false } },
    data: {},
    actionModal: { classList: { contains: (name) => actionModalClasses.has(name) } },
    window: { scrollTo: (options) => scrollCalls.push(options) },
  });
  vm.runInContext(
    [
      "var dashboardOverlayWasOpen = false;",
      extractFunction("isDashboardOverlayOpen"),
      extractFunction("scrollDashboardToTopAfterOverlayClosed"),
    ].join("\n"),
    context,
  );
  return {
    context,
    scrollCalls,
    showActionModal: () => actionModalClasses.delete("hidden"),
    hideActionModal: () => actionModalClasses.add("hidden"),
    check: () => context.scrollDashboardToTopAfterOverlayClosed(),
  };
}

test("закрытая карточка врача возвращает Главную наверх", () => {
  const page = createContext();
  page.context.appState.doctorExamModal.isOpen = true;
  page.check();
  assert.equal(page.scrollCalls.length, 0, "открытие карточки страницу не двигает");

  page.context.appState.doctorExamModal.isOpen = false;
  page.check();
  assert.equal(page.scrollCalls.length, 1);
  assert.equal(page.scrollCalls[0].top, 0);
});

test("закрытое окно клиента возвращает Главную наверх", () => {
  const page = createContext();
  page.showActionModal();
  page.check();
  page.hideActionModal();
  page.check();
  assert.equal(page.scrollCalls.length, 1);
  assert.equal(page.scrollCalls[0].top, 0);
});

test("спортивная карточка и заглушка услуги тоже считаются окнами", () => {
  const page = createContext();
  page.context.data.sportCard = { isOpen: true };
  page.check();
  page.context.data.sportCard.isOpen = false;
  page.check();
  page.context.data.servicePlaceholder = { isOpen: true };
  page.check();
  page.context.data.servicePlaceholder.isOpen = false;
  page.check();
  assert.equal(page.scrollCalls.length, 2);
});

test("окно печати поверх карточки председателя не поднимает страницу, пока карточка открыта", () => {
  const page = createContext();
  page.context.appState.doctorExamModal.isOpen = true;
  page.check();
  page.showActionModal();
  page.check();
  page.hideActionModal();
  page.check();
  assert.equal(page.scrollCalls.length, 0, "карточка председателя еще открыта");

  page.context.appState.doctorExamModal.isOpen = false;
  page.check();
  assert.equal(page.scrollCalls.length, 1);
});

test("перерисовка без окон (выбор строки) страницу не двигает", () => {
  const page = createContext();
  page.check();
  page.check();
  assert.equal(page.scrollCalls.length, 0);
});

test("окна других разделов не двигают их страницу", () => {
  const page = createContext({ page: "blanks" });
  page.showActionModal();
  page.check();
  page.hideActionModal();
  page.check();
  assert.equal(page.scrollCalls.length, 0);
});

test("renderApp проверяет закрытие окон после перерисовки", () => {
  const renderApp = extractFunction("renderApp");
  const contentRender = renderApp.indexOf("contentRoot.innerHTML");
  const check = renderApp.indexOf("scrollDashboardToTopAfterOverlayClosed()");
  assert.ok(contentRender >= 0 && check > contentRender, "проверка после перерисовки содержимого");
});

test("окно действий проверяется и без перерисовки: за его классом следит MutationObserver", () => {
  assert.match(
    appSource,
    /new MutationObserver\(scrollDashboardToTopAfterOverlayClosed\)\.observe\(actionModal, \{\s*attributes: true,\s*attributeFilter: \["class"\],\s*\}\)/,
  );
});

test("состояние окон объявлено до первой перерисовки при загрузке", () => {
  const declaration = appSource.indexOf("let dashboardOverlayWasOpen = false;");
  const firstRender = appSource.indexOf("\nrenderApp();");
  assert.ok(declaration >= 0 && firstRender > declaration);
});

test("новая страница таблицы клиентов открывается с первой строки", () => {
  const handlerStart = appSource.indexOf('contentRoot.querySelectorAll("[data-dashboard-page]")');
  assert.ok(handlerStart >= 0);
  const handler = appSource.slice(handlerStart, appSource.indexOf("});\n  });", handlerStart));
  const load = handler.indexOf("loadDashboardDoctorStatuses(getVisibleDashboardClients())");
  const scroll = handler.indexOf('window.scrollTo({ top: 0, behavior: "auto" })');
  assert.ok(load >= 0 && scroll > load, "наверх после того, как новая страница нарисована");
});

test("index.html грузит app.js с токеном кэша", () => {
  assert.match(indexSource, /<script src="\.\/app\.js\?v=[\w-]+"><\/script>/);
});
