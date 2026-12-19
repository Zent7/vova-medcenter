import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const testDir = dirname(fileURLToPath(import.meta.url));
const modalSource = readFileSync(resolve(testDir, "../public/demo/doctor-exam-modal.js"), "utf8");
const templatesSource = readFileSync(resolve(testDir, "../public/demo/doctor-templates.js"), "utf8");

function renderCard({ fields = {}, client = {} } = {}) {
  const window = {
    appState: { doctorExamModal: { isOpen: true, clientId: 7, visitId: "visit-1", doctorRoleId: "chairman" } },
    getDoctorTemplate: () => ({ id: "chairman", name: "Председатель", layout: "chairmanClassic", fields: [] }),
    getDoctorExam: () => ({ id: "exam-1", fields }),
    getClientPool: () => [{ id: 7, fullName: "Иванова Анна Петровна", birthDate: "28.01.1990", ...client }],
    getChairmanFormInfo: () => ({ type: "certificate082", label: "Председатель: справка 082у", templateName: "082у" }),
    getClientSexKey: (item) => (item.sex === "Женский" ? "female" : item.sex === "Мужской" ? "male" : ""),
  };
  const context = vm.createContext({
    window,
    document: { addEventListener() {}, querySelector: () => null, querySelectorAll: () => [] },
    setTimeout: () => 0,
  });
  vm.runInContext(modalSource, context);
  return window.renderDoctorExamModal();
}

test("карточка 082: сверху ФИО, дата рождения и пол", () => {
  const html = renderCard({ client: { sex: "Женский" } });

  assert.ok(html.includes('value="Иванова Анна Петровна"'));
  assert.match(html, /Дата рождения<\/span>\s*<span[^>]*>28\.01\.1990<\/span>/);
  assert.match(html, /Пол<\/span>\s*<span[^>]*>Женский<\/span>/);
});

test("карточка 082: «При осмотре установлено» уже заполнено, срок — 1 год, страна пустая", () => {
  const html = renderCard();

  assert.ok(html.includes("При осмотре установлено:"));
  assert.match(
    html,
    /<textarea[^>]*name="certificate082Findings"[^>]*>клинически здоров, инфекционными заболеваниями не болеет\. Не страдает заболеваниями, способными нанести вред здоровью людей, оговоренными в Международном Положении о медико-санитарных правилах от 2005г\.<\/textarea>/,
  );
  assert.match(html, /<input[^>]*name="country"[^>]*value=""/);
  assert.match(html, /<input[^>]*name="certificate082Term"[^>]*value="1 год"/);
});

test("карточка 082: сохранённые значения врача не подменяются текстом по умолчанию", () => {
  const html = renderCard({ fields: { certificate082Findings: "практически здоров", country: "Турция", certificate082Term: "" } });

  assert.match(html, /name="certificate082Findings"[^>]*>практически здоров<\/textarea>/);
  assert.match(html, /name="country"[^>]*value="Турция"/);
  assert.match(html, /name="certificate082Term"[^>]*value=""/);
});

test("карточка 082: старых строк исследований, вредности и состояния здоровья нет", () => {
  const html = renderCard();

  for (const name of ["fluorography", "ekgConclusion", "hivResult", "hepatitisResult", "medicalRequirements", "healthStatus", "hasGlasses"]) {
    assert.doesNotMatch(html, new RegExp(`name="${name}"`), `лишнее поле ${name}`);
  }
});

test("поля карточки 082 описаны в шаблоне председателя со значениями по умолчанию", () => {
  assert.match(templatesSource, /key: "certificate082Findings"[^}]*defaultValue: "клинически здоров,/);
  assert.match(templatesSource, /key: "certificate082Term"[^}]*defaultValue: "1 год"/);
});
