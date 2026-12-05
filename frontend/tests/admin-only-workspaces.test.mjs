import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// Учетные записи сотрудников и отчеты — только у админа, касса — у админа и сотрудника.
// Председатель заходит в программу постоянно и не должен видеть эти разделы.
// Врач и оператор работают под одной ролью «Сотрудник» (employee) с правами обеих; прежних
// кодов doctor и operator сервер больше не выдает, и открывать они ничего не должны.

const testDir = dirname(fileURLToPath(import.meta.url));
const appSource = readFileSync(resolve(testDir, "../public/demo/app.js"), "utf8");

function extractFunction(name) {
  const start = appSource.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `Не найдена функция ${name}`);
  let depth = 0;
  for (let index = appSource.indexOf("{", start); index < appSource.length; index += 1) {
    if (appSource[index] === "{") depth += 1;
    if (appSource[index] === "}") {
      depth -= 1;
      if (depth === 0) return appSource.slice(start, index + 1);
    }
  }
  assert.fail(`Не удалось вырезать функцию ${name}`);
}

function sourceBetween(startMarker, endMarker, label) {
  const start = appSource.indexOf(startMarker);
  const end = appSource.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `Не найден ${label}`);
  return appSource.slice(start, end);
}

function accessFor(roleCode) {
  return new Function(
    "appState",
    ["canManageEmployeeWorkspace", "canAccessReportsWorkspace", "canAccessCashWorkspace"]
      .map(extractFunction)
      .join("\n") +
      "\nreturn { staff: canManageEmployeeWorkspace(), reports: canAccessReportsWorkspace(), cash: canAccessCashWorkspace() };",
  )({ auth: { roleCode } });
}

function allowedFor(name, roleCode) {
  return new Function("appState", `${extractFunction(name)}\nreturn ${name}();`)({ auth: { roleCode } });
}

test("сотрудники и отчеты доступны только админу, касса — админу и сотруднику", () => {
  assert.deepEqual(accessFor("admin"), { staff: true, reports: true, cash: true });
  assert.deepEqual(accessFor("employee"), { staff: false, reports: false, cash: true });
  for (const roleCode of ["chairman", "doctor", "operator", ""]) {
    assert.deepEqual(accessFor(roleCode), { staff: false, reports: false, cash: false }, roleCode || "без роли");
  }
});

// Учетные записи бывают двух ролей: «Сотрудник» и «Админ». Роли «Председатель» больше нет:
// председатель комиссии — врач в осмотре, а не учетная запись.
test("«Бланки» открыты сотруднику и админу", () => {
  for (const roleCode of ["admin", "employee"]) {
    assert.equal(allowedFor("canAccessBlanksWorkspace", roleCode), true, roleCode);
  }
  for (const roleCode of ["chairman", "doctor", "operator", ""]) {
    assert.equal(allowedFor("canAccessBlanksWorkspace", roleCode), false, roleCode || "без роли");
  }
});

test("«Шаблоны» и «XML» — только у админа", () => {
  assert.equal(allowedFor("canAccessServiceWorkspace", "admin"), true);
  for (const roleCode of ["employee", "chairman", ""]) {
    assert.equal(allowedFor("canAccessServiceWorkspace", roleCode), false, roleCode || "без роли");
  }
  assert.match(appSource, /const SERVICE_WORKSPACE_PAGES = \["templates", "xml"\];/);
});

test("ни один раздел и ни одна кнопка не открываются по роли «Председатель»", () => {
  assert.doesNotMatch(appSource, /roleCode\)?\s*===\s*"chairman"|\[[^\]]*"chairman"[^\]]*\]\.includes\(appState\.auth\.roleCode\)/);
  assert.doesNotMatch(appSource, /role\?\.code !== "chairman"/);
  assert.doesNotMatch(appSource, /chairman123|OFFLINE_CHAIRMAN_SESSION/);
  const renderEmployeePage = extractFunction("renderEmployeePage");
  assert.match(renderEmployeePage, /const canEndAllSessions = appState\.auth\.roleCode === "admin";/);
});

test("сотрудник — врач и оператор в одной учетной записи: бланки, касса и график работы", () => {
  // Бланки были у врача, касса — у оператора, график видели оба.
  for (const name of ["canAccessBlanksWorkspace", "canAccessCashWorkspace", "canViewWorkSchedule"]) {
    assert.equal(allowedFor(name, "employee"), true, name);
  }
  // Разделы админа и служебные разделы закрыты, как были закрыты врачу и оператору.
  for (const name of [
    "canManageEmployeeWorkspace",
    "canAccessReportsWorkspace",
    "canAccessServiceWorkspace",
    "canPurgeAllClients",
  ]) {
    assert.equal(allowedFor(name, "employee"), false, name);
  }
});

test("пункты меню «Касса», «Бланки» и «Отчеты» скрыты у тех, кому они не положены", () => {
  const filter = sourceBetween("const visibleNavItems = navItems.filter(", "navRoot.innerHTML", "фильтр меню");
  assert.match(filter, /item\.id === "reports"\) return canAccessReportsWorkspace\(\)/);
  assert.match(filter, /item\.id === "cash"\) return canAccessCashWorkspace\(\)/);
  assert.match(filter, /item\.id === "blanks"\) return canAccessBlanksWorkspace\(\)/);
  assert.match(filter, /SERVICE_WORKSPACE_PAGES\.includes\(item\.id\)\) return canAccessServiceWorkspace\(\)/);
});

test("открытая или восстановленная страница кассы, отчетов и бланков не показывается без прав", () => {
  const guard = sourceBetween("function renderApp() {", "document.body.dataset.page", "начало renderApp");
  assert.match(guard, /appState\.page === "reports" && !canAccessReportsWorkspace\(\)/);
  assert.match(guard, /appState\.page === "cash" && !canAccessCashWorkspace\(\)/);
  assert.match(guard, /appState\.page === "blanks" && !canAccessBlanksWorkspace\(\)/);
  // Председателю на странице «Сотрудник» больше нечего делать: уводим на главную.
  assert.match(guard, /appState\.auth\.accessToken \? "dashboard" : "start"/);
});

test("данные кассы, отчетов и сотрудников не запрашиваются без прав", () => {
  const loadPage = extractFunction("loadPageData");
  assert.match(loadPage, /page === "employee" && canManageEmployeeWorkspace\(\)/);
  assert.match(loadPage, /page === "reports" && canAccessReportsWorkspace\(\)/);
  assert.match(loadPage, /page === "cash" && canAccessCashWorkspace\(\)/);

  assert.match(extractFunction("loadCashReport"), /if \(!canAccessCashWorkspace\(\)\) \{/);
  assert.match(extractFunction("loadReportsSummary"), /if \(!canAccessReportsWorkspace\(\)\) \{/);
  assert.match(extractFunction("loadStaffWorkspace"), /if \(!canManageEmployeeWorkspace\(\)\) \{/);
});

test("страница «Сотрудник» не показывает на экране логин и пароль", () => {
  const page = extractFunction("renderEmployeePage");
  assert.doesNotMatch(page, /chairman123|admin123|chairman \//);
});

test("после входа на страницу «Сотрудник» попадает только админ", () => {
  const login = sourceBetween('getElementById("performLogin")', 'getElementById("closeLogin")', "обработчик входа");
  assert.match(login, /if \(canManageEmployeeWorkspace\(\)\) \{\s*appState\.page = "employee"/);
  assert.doesNotMatch(login, /"chairman"/);
});
