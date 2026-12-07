import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const testDir = dirname(fileURLToPath(import.meta.url));
const modalSource = readFileSync(resolve(testDir, "../public/demo/doctor-exam-modal.js"), "utf8");
const appSource = readFileSync(resolve(testDir, "../public/demo/app.js"), "utf8");
const indexSource = readFileSync(resolve(testDir, "../public/demo/index.html"), "utf8");

// Карточка председателя профосмотра отрисовывается настоящим кодом окна.
function renderProfCard(fields = {}) {
  const window = {
    appState: { doctorExamModal: { isOpen: true, clientId: 7, visitId: "visit-1", doctorRoleId: "chairman" } },
    getDoctorTemplate: () => ({
      id: "chairman",
      name: "Председатель",
      layout: "chairmanClassic",
      fields: [
        { key: "validity", options: ["6 мес", "1 год"] },
        { key: "organ", options: ["По возрасту"] },
        { key: "bloodGroup", options: ["0 (I)", "A (II)"] },
        { key: "rhesusFactor", options: ["Rh(+)", "Rh(-)"] },
      ],
    }),
    getDoctorExam: () => ({ id: "exam-1", fields }),
    getClientPool: () => [{ id: 7, fullName: "Иванов Иван Иванович", birthDate: "28.01.1990" }],
    getChairmanFormInfo: () => ({ type: "prof", label: "Председатель: профосмотр 29Н", templateName: "ПРОФОСМОТР 29Н" }),
  };
  const context = vm.createContext({
    window,
    document: { addEventListener() {}, querySelector: () => null, querySelectorAll: () => [] },
    setTimeout: () => 0,
  });
  vm.runInContext(modalSource, context);
  return window.renderDoctorExamModal();
}

const fieldTag = (html, name) =>
  html.match(new RegExp(`<(?:input|textarea|select)[^>]*name="${name}"[^>]*>`))?.[0] || "";
const PROF_LAB_ROWS = JSON.parse(modalSource.match(/const PROF_LAB_ROWS = (\[[\s\S]*?\]);/)[1]);

test("карточка профосмотра: 23 строки исследований с датой и результатом", () => {
  const html = renderProfCard();
  assert.equal(PROF_LAB_ROWS.length, 23);
  for (const { key, hint } of PROF_LAB_ROWS) {
    assert.ok(fieldTag(html, `${key}Date`), `нет даты ${key}`);
    const result = fieldTag(html, `${key}Result`);
    assert.ok(result, `нет результата ${key}`);
    // Несохранённая строка показывает заготовку бланка.
    assert.match(result, new RegExp(`value="${hint.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`));
  }
  assert.match(html, /<tbody>[\s\S]*ОАМ[\s\S]*Прочие[\s\S]*<\/tbody>/);
});

test("сохранённые значения, в том числе пустые, не заменяются заготовкой", () => {
  const html = renderProfCard({ labOamResult: "УВ - 1015", labRwResult: "", labOamDate: "01.12.2026" });
  assert.match(fieldTag(html, "labOamResult"), /value="УВ - 1015"/);
  assert.match(fieldTag(html, "labRwResult"), /value=""/);
  assert.match(fieldTag(html, "labOamDate"), /value="01\.12\.2026"/);
});

test("цех/участок, группа здоровья и показатели есть, логотипа и комиссии нет", () => {
  const html = renderProfCard({ workshop: "Цех 3", healthGroup: "II группа" });
  assert.match(fieldTag(html, "workshop"), /value="Цех 3"/);
  assert.match(html, /<option value="II группа" selected>/);
  for (const key of ["profIndicatorsYear", "profHeight", "profWeight", "profPulse", "profBloodPressure", "profOtherIndicators"]) {
    assert.ok(fieldTag(html, key), `нет показателя ${key}`);
  }
  for (const key of ["logotypeNumber", "commissionNumber", "categoryA", "indicationManual", "restrictionAM"]) {
    assert.equal(fieldTag(html, key), "", `${key} не нужен профосмотру`);
  }
  for (const key of ["medicalRequirements", "ekg", "ekgConclusion", "fluorography", "mkb10", "diagnosis", "examDate"]) {
    assert.ok(fieldTag(html, key), `пропало поле ${key}`);
  }
  // Кнопку «Печать» app.js добавляет в .chairman-actions формы председателя.
  assert.match(html, /class="chairman-form chairman-form--prof[^"]*"[\s\S]*data-doctor-role-id="chairman"/);
  assert.match(html, /class="chairman-actions/);
});

test("окно печати профосмотра без бланка ЛМК", () => {
  const start = appSource.indexOf("const openChairmanPrintMenu = () =>");
  const menu = appSource.slice(start, appSource.indexOf("const selectCertificateType", start));
  const profStart = menu.indexOf("chairman-print-results--prof");
  const profMarkup = menu.slice(profStart, menu.indexOf("chairman-print-results--lmk", profStart));
  assert.ok(profStart > 0, "нет отдельного окна профосмотра");
  assert.match(menu, /const profOnlyMenu = !certificateTemplateMenu && getChairmanFormConfigForVisit\(visit\)\.type === "prof";/);
  for (const kind of ["prof_conclusion", "prof_ambulatory_extract", "prof_ambulatory"]) {
    assert.ok(profMarkup.includes(`data-chairman-print-menu-kind="${kind}"`), `нет ${kind}`);
  }
  for (const lmkPart of ["lmk_title", "lmk_certificate", "chairmanPrintBlankNumber", "Типографский бланк ЛМК"]) {
    assert.ok(!profMarkup.includes(lmkPart), `в окне профосмотра остался ${lmkPart}`);
  }
});

test("новые файлы карточки доходят до браузера", () => {
  // Токены не старше этого изменения: следующие правки поднимают их дальше.
  for (const file of ["app.js", "doctor-exam-modal.js", "styles.css"]) {
    const token = indexSource.match(new RegExp(`${file.replace(".", "\\.")}\\?v=(\\d{8})`))?.[1] || "";
    assert.ok(token >= "20261207", `${file}: токен ${token}`);
  }
});
