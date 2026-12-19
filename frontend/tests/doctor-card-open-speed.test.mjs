import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const testDir = dirname(fileURLToPath(import.meta.url));
const appSource = readFileSync(resolve(testDir, "../public/demo/app.js"), "utf8");
const indexSource = readFileSync(resolve(testDir, "../public/demo/index.html"), "utf8");

function functionBody(name) {
  const start = appSource.search(new RegExp(`(?:async )?function ${name}\\(`));
  assert.ok(start >= 0, `нет функции ${name}`);
  const next = appSource.slice(start + 10).search(/\n(?:async )?function \w+\(/);
  return appSource.slice(start, next < 0 ? undefined : start + 10 + next);
}

test("услуги обращений клиента грузятся разом, а не по очереди", () => {
  // Цепочка /encounter-services по одному обращению держала открытие карточки
  // врача по 3–4 секунды у клиента с длинной историей.
  const body = functionBody("loadEncountersForClient");
  assert.match(body, /Promise\.all\(\s*encounterList\.map\(\(encounter\) => loadVisitServicesFromBackend\(encounter\.id\)\)/);
  assert.doesNotMatch(body, /await loadVisitServicesFromBackend\(/);
});

test("карточка врача из строки журнала не ждёт журналы и карту пациента", () => {
  const workspace = functionBody("loadClientWorkspace");
  assert.match(workspace, /deferWorkflowData = false/);
  assert.match(workspace, /startWorkflowData: \(\) => loadWorkflowData\(\{ \.\.\.workflowOptions, quietStart: true \}\)/);

  const rowClick = appSource.slice(appSource.indexOf("const isPrintClick = doctorRoleId === \"print\";"));
  const handler = rowClick.slice(0, rowClick.indexOf("button.addEventListener(\"dblclick\""));
  assert.match(handler, /deferWorkflowData: Boolean\(selectedClient && doctorRoleId && !isPrintClick\)/);
  // Догрузка разделов запускается после открытия карточки.
  assert.ok(handler.indexOf("openDoctorExamCard(") < handler.indexOf("workspace.startWorkflowData()"));
  // Осмотры того же обращения второй раз не запрашиваются.
  assert.match(handler, /if \(!workspace \|\| String\(workspace\.visit\?\.id \|\| ""\) !== String\(activeVisit\.id\)\)/);
});

test("тихая догрузка разделов не перерисовывает страницу на старте", () => {
  assert.match(functionBody("loadWorkflowData"), /if \(!options\.quietStart\) setTimeout\(renderApp, 0\);/);
});

test("токен кэша app.js поднят", () => {
  // Не ниже токена этого изменения: следующие правки app.js поднимают его дальше.
  const token = indexSource.match(/app\.js\?v=(\d{8})-/);
  assert.ok(token && token[1] >= "20261219", "токен app.js не поднят");
});
