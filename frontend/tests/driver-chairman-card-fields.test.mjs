import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

// Карточка председателя водительской комиссии без галочек «очки» и «слух
// аппарат» под пунктами вредности, «без найма» и «на год» в показаниях и без
// колонки «Ограничения». Ограничения AM, BBE и CCE отмечает оператор в карточке
// клиента, и председатель берёт их оттуда как есть.

const testDir = dirname(fileURLToPath(import.meta.url));
const modalSource = readFileSync(resolve(testDir, "../public/demo/doctor-exam-modal.js"), "utf8");
const templatesSource = readFileSync(resolve(testDir, "../public/demo/doctor-templates.js"), "utf8");
const appSource = readFileSync(resolve(testDir, "../public/demo/app.js"), "utf8");

function sourceBetween(startMarker, endMarker) {
  const start = appSource.indexOf(startMarker);
  const end = appSource.indexOf(endMarker, start);
  assert.notEqual(start, -1, `Missing source marker: ${startMarker}`);
  assert.notEqual(end, -1, `Missing source marker: ${endMarker}`);
  return appSource.slice(start, end);
}

const templatesWindow = {};
vm.runInContext(templatesSource, vm.createContext({ window: templatesWindow }));
const chairmanTemplate = templatesWindow.doctorTemplates.find((template) => template.id === "chairman");

// Общая карточка председателя («default») печатается тем же водительским сценарием.
const FORMS = {
  driver: { type: "driver", printMode: "driver-flow" },
  default: { type: "default", printMode: "driver-flow" },
  gims: { type: "gims", printMode: "document" },
  tractor: { type: "tractor", printMode: "document" },
};

const REMOVED_FROM_DRIVER_CARD = [
  "hasGlasses",
  "hasHearingAid",
  "indicationNoHiring",
  "indicationOneYear",
  "restrictionAM",
  "restrictionBBE",
  "restrictionCCE",
  "restrictionNoHands",
  "restrictionNoLegs",
];
const RESTRICTIONS = ["restrictionAM", "restrictionBBE", "restrictionCCE", "restrictionNoHands", "restrictionNoLegs"];

// Окно врача, загруженное настоящим кодом: всё нужное оно берёт у window.
function loadModal(formKey, fields, document) {
  const savedDrafts = [];
  const window = {
    appState: { doctorExamModal: { isOpen: true, clientId: 7, visitId: "visit-1", doctorRoleId: "chairman" } },
    getDoctorTemplate: () => chairmanTemplate,
    getDoctorExam: () => ({ id: "exam-1", clientId: 7, visitId: "visit-1", doctorName: "Врач", fields }),
    getClientPool: () => [{ id: 7, fullName: "Иванов Иван Иванович", birthDate: "28.01.1990" }],
    getChairmanFormInfo: () => ({ ...FORMS[formKey], label: "Председатель", templateName: "Справка" }),
    saveDoctorExamDraft: (examId, values) => savedDrafts.push(values) > 0,
  };
  vm.runInContext(modalSource, vm.createContext({ window, document, setTimeout: () => 0 }));
  return { window, savedDrafts };
}

const emptyDocument = { addEventListener() {}, querySelector: () => null, querySelectorAll: () => [] };

function renderChairmanCard(formKey, fields = {}) {
  return loadModal(formKey, fields, emptyDocument).window.renderDoctorExamModal();
}

const hasInput = (html, name) => new RegExp(`<input[^>]*\\sname="${name}"`).test(html);

// Форма из отрисованной карточки: те же поля и отметки, что увидит браузер.
function formFromHtml(html, checkedOverrides = {}) {
  const controls = [];
  for (const [tag] of html.matchAll(/<input\b[^>]*>/g)) {
    const name = tag.match(/\sname="([^"]*)"/)?.[1];
    if (!name) continue;
    controls.push({
      tagName: "INPUT",
      name,
      type: tag.match(/\stype="([^"]*)"/)?.[1] || "text",
      value: tag.match(/\svalue="([^"]*)"/)?.[1] ?? "",
      checked: Object.hasOwn(checkedOverrides, name) ? checkedOverrides[name] : /\schecked[\s/>]/.test(tag),
    });
  }
  for (const [, tagName, name] of html.matchAll(/<(textarea|select)\b[^>]*\sname="([^"]*)"/g)) {
    controls.push({ tagName: tagName.toUpperCase(), name, type: tagName, value: "" });
  }
  const elements = {};
  for (const control of controls) {
    const existing = elements[control.name];
    elements[control.name] = existing ? [...(Array.isArray(existing) ? existing : [existing]), control] : control;
  }
  return {
    dataset: { examId: "exam-1", doctorRoleId: "chairman", chairmanFormType: "" },
    elements,
    querySelector: (selector) => {
      const name = selector.match(/name="([^"]*)"/)?.[1];
      return controls.find((control) => control.name === name && control.checked) || null;
    },
    querySelectorAll: () => controls,
  };
}

function captureDraft(formKey, fields, checkedOverrides = {}) {
  const form = formFromHtml(renderChairmanCard(formKey, fields), checkedOverrides);
  const { window, savedDrafts } = loadModal(formKey, fields, { ...emptyDocument, querySelector: () => form });
  assert.equal(window.captureDoctorExamDraftFromDom(), true);
  return savedDrafts[0];
}

test("водительская комиссия: нет «очки», «слух аппарат», «без найма», «на год» и колонки «Ограничения»", () => {
  const everythingMarked = Object.fromEntries(REMOVED_FROM_DRIVER_CARD.map((name) => [name, true]));
  for (const formKey of ["driver", "default"]) {
    const html = renderChairmanCard(formKey, everythingMarked);
    for (const name of REMOVED_FROM_DRIVER_CARD) {
      assert.ok(!hasInput(html, name), `${formKey}: лишняя галочка ${name}`);
    }
    assert.ok(!html.includes("Ограничения:"), `${formKey}: осталась колонка «Ограничения»`);
    for (const name of [
      "medicalRequirements",
      "indicationManual",
      "indicationAutomatic",
      "indicationAcoustic",
      "indicationGlasses",
      "indicationHearingAid",
      "categoryB",
      "licenseRevoked",
    ]) {
      assert.ok(html.includes(`name="${name}"`), `${formKey}: нет поля ${name}`);
    }
  }
});

test("у других справок председателя галочки остаются: ГИМС с ограничениями, 071у без них", () => {
  const gims = renderChairmanCard("gims");
  for (const name of REMOVED_FROM_DRIVER_CARD) {
    assert.ok(hasInput(gims, name), `ГИМС: нет галочки ${name}`);
  }
  assert.ok(gims.includes("Ограничения:"));

  const tractor = renderChairmanCard("tractor");
  for (const name of ["hasGlasses", "hasHearingAid", "indicationNoHiring", "indicationOneYear"]) {
    assert.ok(hasInput(tractor, name), `071у: нет галочки ${name}`);
  }
  for (const name of RESTRICTIONS) {
    assert.ok(!hasInput(tractor, name), `071у: лишняя галочка ${name}`);
  }
  assert.ok(!tractor.includes("Ограничения:"));
});

test("снятые «очки/линзы» снимают и отметку «очки» на главной, а скрытые поля сохранение не трогает", () => {
  const fields = {
    hasGlasses: true,
    indicationGlasses: true,
    hasHearingAid: false,
    indicationHearingAid: false,
    restrictionAM: true,
    indicationNoHiring: true,
  };
  const values = captureDraft("driver", fields, { indicationGlasses: false, indicationHearingAid: true });

  assert.equal(values.indicationGlasses, false);
  assert.equal(values.hasGlasses, false);
  assert.equal(values.indicationHearingAid, true);
  assert.equal(values.hasHearingAid, true);
  for (const name of ["restrictionAM", "indicationNoHiring", "indicationOneYear"]) {
    assert.ok(!Object.hasOwn(values, name), `${name} не должно сохраняться из водительской карточки`);
  }
});

test("где галочка «очки» есть, она сохраняется сама по себе", () => {
  const values = captureDraft("gims", { hasGlasses: true, indicationGlasses: false });

  assert.equal(values.hasGlasses, true);
  assert.equal(values.indicationGlasses, false);
});

const limitationsContext = vm.createContext({});
vm.runInContext(
  [
    sourceBetween("const DRIVER_LIMITATION_FIELD_TO_LABEL", "const DRIVER_LIMITATION_LABEL_TO_FIELD"),
    sourceBetween("const DRIVER_LIMITATION_FIELD_ALIASES", "function collectChairmanDriverCategories"),
    sourceBetween("const DRIVER_CLIENT_CARD_LIMITATION_FIELDS", "function applyDriverSelectionsToChairmanFields"),
    "this.carry = carryDriverLimitationsFromDetail;",
  ].join("\n"),
  limitationsContext,
);

test("ограничения AM, BBE и CCE берутся из карточки клиента как есть", () => {
  const fields = limitationsContext.carry(
    { restrictionAM: true, restrictionBBE: false, restrictionNoHands: true, indicationManual: true },
    { limitations: ["Категории B, BE, B1"] },
  );

  assert.equal(fields.restrictionAM, false);
  assert.equal(fields.restrictionBBE, true);
  assert.equal(fields.restrictionCCE, false);
  assert.equal(fields.restrictionNoHands, true, "«Без руки» в карточке клиента нет — старую отметку не трогаем");
  assert.equal(fields.indicationManual, true);
});

test("ограничения председателя остаются, пока карточка клиента их не задавала", () => {
  const fields = { restrictionAM: true };
  assert.equal(limitationsContext.carry(fields, {}), fields);
  assert.equal(limitationsContext.carry(fields, { indications: [] }), fields);

  const alreadyCarried = { restrictionAM: false, restrictionBBE: true, restrictionCCE: false };
  assert.equal(limitationsContext.carry(alreadyCarried, { limitations: ["B BE"] }), alreadyCarried);
});

function openChairmanCard({ fields, printMode, detail }) {
  const exam = { id: "exam-1", clientId: 7, visitId: "visit-1", doctorRoleId: "chairman", fields };
  const visit = { id: "visit-1", clientId: 7 };
  const context = vm.createContext({
    data: { visits: [visit], doctorExams: [exam] },
    ensureVisitsStore: () => {},
    restoreDoctorRoleForVisit: () => {},
    getDoctorExam: () => exam,
    applyCertificateDefaultsToChairmanFields: (value) => value,
    carryLicenseRevocationFromVisit: (value) => value,
    getChairmanFormConfigForVisit: () => ({ printMode }),
    getDriverDetailFromVisit: () => detail,
    persistDemoState: () => {},
  });
  vm.runInContext(
    [
      sourceBetween("const DRIVER_LIMITATION_FIELD_TO_LABEL", "const DRIVER_LIMITATION_LABEL_TO_FIELD"),
      sourceBetween("const DRIVER_LIMITATION_FIELD_ALIASES", "function collectChairmanDriverCategories"),
      sourceBetween("const DRIVER_CLIENT_CARD_LIMITATION_FIELDS", "function applyDriverSelectionsToChairmanFields"),
      sourceBetween("function getOrCreateDoctorExam", "async function ensureRequiredDoctorExamsForVisit"),
      "this.open = getOrCreateDoctorExam;",
    ].join("\n"),
    context,
  );
  return context.open(7, "visit-1", "chairman");
}

test("открытая водительская карточка председателя берёт ограничения из карточки клиента", () => {
  const exam = openChairmanCard({
    fields: { restrictionAM: true, restrictionCCE: false },
    printMode: "driver-flow",
    detail: { limitations: ["Категории C, CE, D, DE, Tm, Tb, C1, D1, C1E, D1E"] },
  });

  assert.equal(exam.fields.restrictionAM, false);
  assert.equal(exam.fields.restrictionCCE, true);
});

test("у других справок председатель открывает свои ограничения", () => {
  const exam = openChairmanCard({
    fields: { restrictionAM: true },
    printMode: "document",
    detail: { limitations: [] },
  });

  assert.equal(exam.fields.restrictionAM, true);
});
