import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const testDir = dirname(fileURLToPath(import.meta.url));
const modalSource = readFileSync(resolve(testDir, "../public/demo/doctor-exam-modal.js"), "utf8");
const stylesSource = readFileSync(resolve(testDir, "../public/demo/styles.css"), "utf8");
const indexSource = readFileSync(resolve(testDir, "../public/demo/index.html"), "utf8");

const CLIENT = {
  id: 7,
  fullName: "Иванов Иван Иванович",
  birthDate: "15.05.1988",
  sex: "муж",
  workPlace: "ООО «Предприятие»",
  profession: "Водитель",
  referenceNumber: "128",
  encounterDate: "2026-12-19",
  rawApiClient: { indications: "П. 1. Деятельность, связанная с управлением транспортными средствами" },
};

function renderCard({ fields = {}, psychiatristFields = null } = {}) {
  const window = {
    appState: { doctorExamModal: { isOpen: true, clientId: 7, visitId: "visit-1", doctorRoleId: "chairman" } },
    getDoctorTemplate: () => ({ id: "chairman", name: "Председатель", layout: "chairmanClassic", fields: [] }),
    getDoctorExam: (clientId, visitId, role) => {
      if (role === "psychiatrist") return psychiatristFields ? { id: "psy", fields: psychiatristFields } : null;
      return { id: "exam-1", clientId: 7, visitId: "visit-1", fields };
    },
    getClientPool: () => [CLIENT],
    getChairmanFormInfo: () => ({ type: "psych342", label: "Председатель: справка 342н", templateName: "Справка 342н" }),
    formatApiDate: (value) => (value === "2026-12-19" ? "19.12.2026" : ""),
  };
  const context = vm.createContext({
    window,
    document: { addEventListener() {}, querySelector: () => null, querySelectorAll: () => [] },
    setTimeout: () => 0,
  });
  vm.runInContext(modalSource, context);
  return window.renderDoctorExamModal();
}

function control(html, name) {
  const match = html.match(new RegExp(`<(input|textarea|select)[^>]*name="${name}"[^>]*>([\\s\\S]*?</(textarea|select)>)?`));
  return match?.[0] || "";
}

test("карточка 342н: свой вид, данные клиента подтянуты в поля", () => {
  const html = renderCard();
  assert.ok(html.includes("Заключение психиатрической комиссии"));
  assert.ok(html.includes('data-chairman-form-type="psych342"'));
  assert.match(control(html, "psych342PatientName"), /value="Иванов Иван Иванович"/);
  assert.match(control(html, "psych342BirthDate"), /value="15\.05\.1988"/);
  assert.match(control(html, "psych342Sex"), /<option value="Мужской" selected>/);
  assert.match(control(html, "psych342Organization"), /value="ООО «Предприятие»"/);
  assert.match(control(html, "psych342Position"), /value="Водитель"/);
  assert.match(control(html, "psych342Referral"), /value="Направление № 128 от 19\.12\.2026"/);
  assert.match(control(html, "psych342ActivityType"), /управлением транспортными средствами<\/textarea>/);
});

test("карточка 342н: все поля правятся, ни одно не только для чтения", () => {
  const html = renderCard();
  const form = html.slice(html.indexOf("<form"), html.indexOf("</form>"));
  assert.doesNotMatch(form, /\sreadonly/);
  assert.doesNotMatch(form, /\sdisabled/);
  for (const name of [
    "psych342PatientName", "psych342BirthDate", "psych342Sex", "psych342Organization",
    "psych342Department", "psych342Position", "psych342Okved", "psych342EmployerPhone",
    "psych342EmployerEmail", "psych342Referral", "psych342ActivityType", "psych342WorkFactors",
    "psych342Complaints", "psych342Anamnesis", "psych342MentalStatus", "psych342ExamResults",
    "psych342Justification",
  ]) {
    assert.ok(control(html, name), `нет поля ${name}`);
  }
  assert.equal((html.match(/name="psych342Decision"/g) || []).length, 2);
});

test("перечень работ и вредных факторов по умолчанию «не имеет»", () => {
  const html = renderCard();
  assert.ok(html.includes("Перечень выполняемых работ и вредных и (или) опасных производственных факторов"));
  assert.match(control(html, "psych342WorkFactors"), /value="не имеет"/);
  assert.match(control(renderCard({ fields: { psych342WorkFactors: "работа на высоте" } }), "psych342WorkFactors"), /value="работа на высоте"/);
});

test("сохранённые значения важнее данных клиента, даже пустые", () => {
  const html = renderCard({ fields: { psych342PatientName: "Петров П.П.", psych342Position: "", psych342Decision: "Непригоден" } });
  assert.match(control(html, "psych342PatientName"), /value="Петров П\.П\."/);
  assert.match(control(html, "psych342Position"), /value=""/);
  assert.match(html, /value="Непригоден" checked/);
  assert.doesNotMatch(html, /value="Пригоден" checked/);
});

test("медицинские данные берутся из осмотра психиатра", () => {
  const html = renderCard({
    psychiatristFields: {
      complaints: "в момент осмотра жалоб нет",
      anamnesisHeredity: "не отягощена",
      anamnesisDiseases: "отрицает",
      mentalOrientation: "полная",
      mentalMood: "ровное",
    },
  });
  assert.match(control(html, "psych342Complaints"), /В момент осмотра жалоб нет<\/textarea>/);
  assert.match(control(html, "psych342Anamnesis"), /Наследственность не отягощена, перенесенные травмы, заболевания: отрицает<\/textarea>/);
  assert.match(control(html, "psych342MentalStatus"), /Ориентировка полная, настроение ровное<\/textarea>/);
});

test("окно 342н без прокрутки, есть блок кнопок для «Печать»", () => {
  const html = renderCard();
  assert.ok(html.includes('class="chairman-actions psych342-actions"'));
  assert.ok(html.includes("Черновик"));
  const windowRule = stylesSource.match(/\.psych342-chairman-window \{[^}]*\}/)?.[0] || "";
  assert.match(windowRule, /overflow: hidden/);
  assert.match(windowRule, /max-height: calc\(100vh - 24px\)/);
  assert.match(indexSource, /doctor-exam-modal\.js\?v=20261219-chairman-082-card-v1/);
});
