import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const testDir = dirname(fileURLToPath(import.meta.url));
const modalSource = readFileSync(resolve(testDir, "../public/demo/doctor-exam-modal.js"), "utf8");
const indexSource = readFileSync(resolve(testDir, "../public/demo/index.html"), "utf8");

function psyTabHandler() {
  const start = modalSource.indexOf('modal.querySelectorAll("[data-psy-tab]").forEach');
  assert.ok(start > 0, "обработчик вкладок психиатра не найден");
  const end = modalSource.indexOf("setTimeout(", start);
  return modalSource.slice(start, end);
}

test("вкладки психиатра переключаются на месте, без сохранения и перерисовки", () => {
  // Раньше клик по вкладке сохранял осмотр на сервер (и отмечал его
  // выполненным), а потом открывал карточку заново. Пока шло сохранение или
  // если оно не удавалось, вкладка не переключалась.
  const handler = psyTabHandler();
  assert.doesNotMatch(handler, /saveDoctorExam|openDoctorExamCard|async/);
  assert.match(handler, /\[data-psy-panel\]/);
  assert.match(handler, /classList\.toggle\("hidden"/);
  assert.match(handler, /classList\.toggle\("psy-tab--active"/);
  assert.match(handler, /hiddenTabInput\.value = tabName/);
});

test("index.html грузит doctor-exam-modal.js не со старым токеном кэша", () => {
  assert.match(indexSource, /doctor-exam-modal\.js\?v=[^"]+/);
  assert.doesNotMatch(indexSource, /doctor-exam-modal\.js\?v=20261207-prof-chairman-labs-v1/);
});
