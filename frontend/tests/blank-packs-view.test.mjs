import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../public/demo/blanks-page.js", import.meta.url), "utf8");
function render(batches) {
  const window = {
    appState: { page: "blanks", blanksTab: "packs" },
    data: { blanksLoaded: true, blanksBatches: batches, blanksTypes: [{ code: "driver", name: "Водительская" }] },
    getWorkspaceCenterName: () => "ПЕРВАЯ ЗДРАВНИЦА",
    escapeHtml: (value) => String(value ?? "").replaceAll("<", "&lt;"),
  };
  vm.runInNewContext(source, { window, URLSearchParams, Date });
  return window.renderBlanksPage();
}
test("отдельная вкладка показывает пачки без серии, диапазоны и исчерпанные остатки", () => {
  const html = render([{ id: 74, blank_type: "driver", series: null, number_width: 6, comment: "<test>", parts: [
    { part_no: 1, number_from: 1, number_to: 5, free_count: 0, issued_count: 5 },
    { part_no: 2, number_from: 6, number_to: 10, free_count: 5, issued_count: 0 },
  ] }]);
  assert.match(html, /data-blanks-tab="packs">Пачки/);
  assert.match(html, /000001–000005/);
  assert.match(html, /000006–000010/);
  assert.match(html, /Свободно: <strong>0/);
  assert.match(html, /без серии/);
  assert.match(html, /&lt;test>/);
});
test("пустая вкладка объясняет, как создать пачки", () => {
  const html = render([]);
  assert.match(html, /В этом медцентре пачек пока нет/);
  assert.match(html, /Разбить на пачки/);
});
test("номера без пачки видны отдельной карточкой и в таблице партий, из них можно сделать пачку", () => {
  const batch = { id: 77, blank_type: "driver", series: "АА", number_from: 1, number_to: 10, number_width: 4, parts: [
    { part_no: 1, number_from: 2, number_to: 4, free_count: 3, issued_count: 0 },
    { part_no: 2, number_from: 6, number_to: 8, free_count: 3, issued_count: 0 },
  ], unassigned_ranges: [
    { number_from: 1, number_to: 1, free_count: 1 },
    { number_from: 5, number_to: 5, free_count: 1 },
    { number_from: 9, number_to: 10, free_count: 2 },
  ] };
  const packs = render([batch]);
  assert.match(packs, /Без пачки · Водительская/);
  assert.match(packs, /АА0001, АА0005, АА0009–АА0010/);
  assert.match(packs, /Свободно: <strong>4/);
  assert.match(packs, /data-blank-split="77">Сделать пачку/);
  const window = {
    appState: { page: "blanks", blanksTab: "batches" },
    data: { blanksLoaded: true, blanksBatches: [batch], blanksTypes: [{ code: "driver", name: "Водительская" }] },
    escapeHtml: (value) => String(value ?? ""),
  };
  vm.runInNewContext(source, { window, URLSearchParams, Date });
  const table = window.renderBlanksPage();
  assert.match(table, /Пачка 1: АА0002–АА0004/);
  assert.match(table, /Без пачки: АА0001, АА0005, АА0009–АА0010 · своб\. 4/);
  assert.match(table, /data-blank-split="77">Добавить пачку/);
});
test("пачки без свободных номеров вне пачек не предлагают новую пачку", () => {
  const html = render([{ id: 5, blank_type: "driver", series: null, number_from: 1, number_to: 10, number_width: 6, parts: [
    { part_no: 1, number_from: 1, number_to: 10, free_count: 2, issued_count: 8 },
  ], unassigned_ranges: [] }]);
  assert.doesNotMatch(html, /Без пачки ·/);
  assert.doesNotMatch(html, /data-blank-split/);
});
