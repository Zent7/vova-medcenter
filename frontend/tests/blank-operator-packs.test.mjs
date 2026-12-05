import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

const source = readFileSync(resolve(import.meta.dirname, "../public/demo/app.js"), "utf8");
const helperSource = source.slice(source.indexOf("function getBlankBatchPartStorageKey("), source.indexOf("async function openDriverPrintFlow("));
const DRIVER = "driver_medical_certificate";
const LMK = "lmk_medical_certificate";
const normalize = (value) => String(value || "").trim();

function harness(request = async () => []) {
  const appState = { auth: { userId: 10 } };
  const storage = new Map();
  const window = { localStorage: { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value), removeItem: (key) => storage.delete(key) } };
  const helpers = new Function("appState", "window", "apiRequest", "resolveNumberedCertificateLookupSeries", "getBlankSeriesMatchKey", "normalizeBlankSeries", "normalizeDriverPrintBlank", "isStrictDriverBlankSeries", "escapeHtml", "BLANK_TYPE_LMK_MEDICAL_CERTIFICATE", `${helperSource}\nreturn { getBlankBatchPartStorageKey, storeBlankBatchPart, getDriverFlowBatchPartId, applyDriverFlowBatchPart, loadDriverFlowBatchParts, pickManualDriverBlank, renderDriverFlowBatchControls, needsDriverFlowBatchPartChoice, isBlankPickedFromPack };`)(
    appState, window, request, (series) => normalize(series), (series) => normalize(series).toLowerCase(), normalize, (form) => form, () => false, (value) => value, LMK,
  );
  return { ...helpers, appState, storage };
}

function state(extra = {}) {
  return { selectedSeries: "41", selectedCertificateType: "", seriesOptions: [], centerId: 1, blankType: DRIVER, batchParts: [], batchPartId: null, ...extra };
}

function batches() {
  return [{ id: 1, series: "41", parts: [
    { id: 11, part_no: 1, number_from: 1, number_to: 500, free_count: 0 },
    { id: 12, part_no: 2, number_from: 501, number_to: 1000, free_count: 499 },
  ] }];
}

test("пачка запоминается отдельно для сотрудника, центра, типа и серии", () => {
  const h = harness();
  const original = state({ batchPartId: 11 });
  h.storeBlankBatchPart(original);
  const key = h.getBlankBatchPartStorageKey(original);
  assert.equal(h.storage.get(key), "11");
  for (const changed of [state({ centerId: 2 }), state({ blankType: LMK }), state({ selectedSeries: "77" })]) {
    assert.notEqual(h.getBlankBatchPartStorageKey(changed), key);
    assert.equal(h.storage.get(h.getBlankBatchPartStorageKey(changed)), undefined);
  }
  h.appState.auth.userId = 20;
  assert.notEqual(h.getBlankBatchPartStorageKey(original), key);
});

test("исчерпанная пачка остаётся выбранной после повторного открытия", async () => {
  const h = harness(async () => batches());
  h.storeBlankBatchPart(state({ batchPartId: 11 }));
  const reopened = state();
  await h.loadDriverFlowBatchParts(reopened);
  assert.equal(h.getDriverFlowBatchPartId(reopened), 11);
  const query = new URLSearchParams({ auto_create: "true" });
  h.applyDriverFlowBatchPart(query, reopened);
  assert.equal(query.get("batch_part_id"), "11");
  assert.equal(query.has("auto_create"), false);
});

test("без выбора и после удаления старой пачки нельзя перейти в чужую автоматически", async () => {
  const h = harness(async () => batches());
  for (const previousPart of [null, 99]) {
    h.storeBlankBatchPart(state({ batchPartId: previousPart }));
    const reopened = state();
    await h.loadDriverFlowBatchParts(reopened);
    assert.equal(h.getDriverFlowBatchPartId(reopened), null);
    assert.throws(() => h.applyDriverFlowBatchPart(new URLSearchParams(), reopened), /Выберите свою пачку/);
  }
});

test("для ЛМК доступны пачки партий без серии и с произвольной серией", async () => {
  const h = harness(async () => [
    { id: 1, series: null, parts: [{ id: 11 }] },
    { id: 2, series: "77", parts: [{ id: 22 }] },
  ]);
  const lmk = state({ selectedSeries: "ЛМК", blankType: LMK });
  await h.loadDriverFlowBatchParts(lmk);
  assert.deepEqual(lmk.batchParts.map((part) => part.id), [11, 22]);
});

test("ошибка загрузки пачек блокирует подбор номера без ограничения диапазона", async () => {
  const h = harness(async () => { throw new Error("network unavailable"); });
  const flow = state();
  await h.loadDriverFlowBatchParts(flow);
  assert.throws(() => h.applyDriverFlowBatchPart(new URLSearchParams(), flow), /Не удалось загрузить пачки/);
  assert.throws(() => h.applyDriverFlowBatchPart(new URLSearchParams(), state({ batchPartsLoading: true })), /Дождитесь/);
});

test("ответ старого запроса серий не заменяет пачки новой выбранной серии", async () => {
  let completeOld;
  let calls = 0;
  const h = harness(async () => ++calls === 1 ? new Promise((resolve) => { completeOld = resolve; }) : [{ id: 2, series: "77", parts: [{ id: 22 }] }]);
  const flow = state();
  const oldLoad = h.loadDriverFlowBatchParts(flow);
  flow.selectedSeries = "77";
  await h.loadDriverFlowBatchParts(flow);
  completeOld(batches());
  await oldLoad;
  assert.deepEqual(flow.batchParts.map((part) => part.id), [22]);
  assert.equal(flow.batchPartsLoading, false);
});

// Оператор вписывает номер с бланка, который у него в руках: пачку для этого выбирать не нужно
// (просьба клиники, декабрь 2026). Ни своя, ни чужая, ни «Без пачки» в поиск номера не попадает.
test("ручной номер проверяется без пачки: выбранная пачка в запрос не попадает", async () => {
  const parts = [...batches()[0].parts, { id: "outside", free_count: 4 }];
  for (const extra of [{ batchPartId: null }, { batchPartId: 11 }, { batchPartId: "outside" }, { batchPartsError: "Не удалось загрузить пачки бланков" }]) {
    const calls = [];
    const h = harness(async (url, options) => {
      calls.push({ url, options });
      return { id: 42, full_number: "41000502", batch_part_id: 12, status: "free" };
    });
    const blank = await h.pickManualDriverBlank(state({ batchParts: parts, ...extra }), "000502");
    const exact = new URL(calls[0].url, "http://test");
    assert.equal(exact.pathname, "/blanks/forms/exact");
    assert.equal(exact.searchParams.get("number"), "000502");
    assert.equal(exact.searchParams.has("batch_part_id"), false);
    assert.equal(exact.searchParams.has("outside_parts"), false);
    assert.equal(calls[1].url, "/blanks/forms/42/manual-pick");
    assert.equal(calls[1].options.method, "POST");
    assert.equal(blank.batch_part_id, 12);
    assert.equal(blank.pickedByHand, true);
  }
});

test("при неверном номере история успешного ручного выбора не записывается", async () => {
  const calls = [];
  const h = harness(async (url) => { calls.push(url); throw new Error("Бланк с указанными серией и номером не найден"); });
  await assert.rejects(h.pickManualDriverBlank(state({ batchParts: batches()[0].parts, batchPartId: 12 }), "999999"), /не найден/);
  assert.equal(calls.length, 1);
});

test("смена пачки сбрасывает только свободный номер, подобранный из пачки", () => {
  const h = harness();
  assert.equal(h.isBlankPickedFromPack({ id: 1, status: "free" }), true);
  assert.equal(h.isBlankPickedFromPack({ id: 1, status: "free", pickedByHand: true }), false);
  assert.equal(h.isBlankPickedFromPack({ id: 1, status: "issued" }), false);
  assert.equal(h.isBlankPickedFromPack(null), false);
});

test("пачку нужно выбрать только для подбора следующего номера", () => {
  const h = harness();
  const parts = batches()[0].parts;
  assert.equal(h.needsDriverFlowBatchPartChoice(state({ batchParts: parts })), true);
  assert.equal(h.needsDriverFlowBatchPartChoice(state({ batchParts: parts, batchPartId: 12 })), false);
  assert.equal(h.needsDriverFlowBatchPartChoice(state()), false);
  const html = h.renderDriverFlowBatchControls(state({ batchParts: parts }));
  assert.match(html, /Пачка нужна, чтобы «Найти номер» взял следующий номер из её диапазона\. Номер, вписанный вручную, проверяется без пачки\./);
});

test("пачки без серии загружаются для выбранного центра и не смешиваются с другими сериями", async () => {
  const requests = [];
  const h = harness(async (url) => {
    requests.push(url);
    return [{ id: 74, series: null, parts: [{ id: 2, part_no: 2, number_from: 6, number_to: 10, free_count: 5 }] }, ...batches()];
  });
  const flow = state({ centerId: 3, selectedSeries: "" });
  await h.loadDriverFlowBatchParts(flow);
  assert.equal(new URL(requests[0], "http://test").searchParams.get("center_id"), "3");
  assert.deepEqual(flow.batchParts.map((part) => part.id), [2]);
  flow.batchPartId = 2;
  h.storeBlankBatchPart(flow);
  const reopened = state({ centerId: 3, selectedSeries: "" });
  await h.loadDriverFlowBatchParts(reopened);
  assert.equal(h.getDriverFlowBatchPartId(reopened), 2);
  const html = h.renderDriverFlowBatchControls(reopened);
  assert.match(html, /Пачка оператора/);
  assert.match(html, /без серии/);
  assert.match(html, /000006–000010/);
  assert.match(html, /Свободно: 5/);
});

test("пустой список пачек виден с пояснением, а не исчезает из окна печати", () => {
  const html = harness().renderDriverFlowBatchControls(state());
  assert.match(html, /aria-label="Пачка оператора"[^>]*disabled/);
  assert.match(html, /Пачек для этой серии нет/);
  assert.match(html, /Бланки.*Пачки/);
});

function batchesWithFreeNumbers(unassignedFree = 4) {
  return [
    { id: 1, series: "41", unassigned_free_count: unassignedFree, parts: [
      { id: 11, part_no: 1, number_from: 2, number_to: 4, free_count: 3 },
      { id: 12, part_no: 2, number_from: 6, number_to: 8, free_count: 3 },
    ] },
    { id: 2, series: "41", parts: [], unassigned_free_count: 5 },
    { id: 3, series: "41", parts: [], unassigned_free_count: 9, comment: "Автонумерация по сокращению услуги" },
    { id: 4, series: "77", parts: [], unassigned_free_count: 50 },
  ];
}

test("номера вне пачек предлагаются пунктом «Без пачки» и подбираются только среди них", async () => {
  const h = harness(async () => batchesWithFreeNumbers());
  const flow = state();
  await h.loadDriverFlowBatchParts(flow);
  assert.deepEqual(flow.batchParts.map((part) => part.id), [11, 12, "outside"]);
  assert.equal(flow.batchParts[2].free_count, 9);
  assert.throws(() => h.applyDriverFlowBatchPart(new URLSearchParams(), flow), /Выберите свою пачку бланков или «Без пачки»/);
  assert.match(h.renderDriverFlowBatchControls(flow), /<option value="outside" >Без пачки: номера, не вошедшие в пачки · свободно 9<\/option>/);

  flow.batchPartId = "outside";
  h.storeBlankBatchPart(flow);
  const reopened = state();
  await h.loadDriverFlowBatchParts(reopened);
  assert.equal(h.getDriverFlowBatchPartId(reopened), "outside");
  const html = h.renderDriverFlowBatchControls(reopened);
  assert.match(html, /value="outside" selected/);
  assert.match(html, /Без пачки: номера, которые не вошли ни в одну пачку\. Свободно: 9\./);
  const query = new URLSearchParams({ auto_create: "true" });
  h.applyDriverFlowBatchPart(query, reopened);
  assert.equal(query.get("outside_parts"), "true");
  assert.equal(query.has("batch_part_id"), false);
  assert.equal(query.has("auto_create"), false);
});

test("когда свободных номеров вне пачек нет, пункта «Без пачки» нет и выбор сбрасывается", async () => {
  const h = harness(async () => batchesWithFreeNumbers(0).filter((batch) => batch.id === 1));
  h.storeBlankBatchPart(state({ batchPartId: "outside" }));
  const flow = state();
  await h.loadDriverFlowBatchParts(flow);
  assert.deepEqual(flow.batchParts.map((part) => part.id), [11, 12]);
  assert.equal(h.getDriverFlowBatchPartId(flow), null);
  assert.throws(() => h.applyDriverFlowBatchPart(new URLSearchParams(), flow), /^Error: Выберите свою пачку бланков либо впишите номер бланка вручную$/);
});

test("серия без пачек не получает пункта «Без пачки»: номер подбирается как раньше", async () => {
  const h = harness(async () => [{ id: 2, series: "41", parts: [], unassigned_free_count: 5 }]);
  const flow = state();
  await h.loadDriverFlowBatchParts(flow);
  assert.deepEqual(flow.batchParts, []);
  const query = new URLSearchParams();
  h.applyDriverFlowBatchPart(query, flow);
  assert.equal(query.toString(), "");
});

test("подсказка «Найти номер» без пачки напоминает, что номер можно вписать вручную", async () => {
  const h = harness(async () => batchesWithFreeNumbers());
  const flow = state();
  await h.loadDriverFlowBatchParts(flow);
  assert.throws(
    () => h.applyDriverFlowBatchPart(new URLSearchParams(), flow),
    /^Error: Выберите свою пачку бланков или «Без пачки» либо впишите номер бланка вручную$/,
  );
});
