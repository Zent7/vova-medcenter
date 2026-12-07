import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

// Город подставляет только субъект РФ, район подставляет улица, которую уже
// вводили в этом городе (пункт 5 клиники, декабрь 2026).

const testDir = dirname(fileURLToPath(import.meta.url));
const modalSource = readFileSync(resolve(testDir, "../public/demo/client-modal.js"), "utf8");

function createContext(storage = {}, clients = []) {
  const store = new Map(Object.entries(storage).map(([key, value]) => [key, JSON.stringify(value)]));
  const context = vm.createContext({
    console,
    window: {
      localStorage: {
        getItem: (key) => (store.has(key) ? store.get(key) : null),
        setItem: (key, value) => store.set(key, String(value)),
      },
    },
    data: { backendClients: clients, clients: [] },
    escapeHtml: (value) => String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;"),
  });
  vm.runInContext(modalSource, context);
  return { context, store };
}

function createInput(value = "") {
  const listeners = {};
  return {
    value,
    dataset: {},
    addEventListener(type, handler) {
      (listeners[type] ||= []).push(handler);
    },
    type(nextValue) {
      this.value = nextValue;
      (listeners.input || []).forEach((handler) => handler());
      (listeners.change || []).forEach((handler) => handler());
    },
  };
}

function createForm(streetTypes = ["ул.", "пр.", "мкр."]) {
  const elements = {
    country: createInput("Россия"),
    subject: createInput(),
    district: createInput(),
    city: createInput(),
    street: createInput(),
    streetType: { value: "", options: [{ value: "" }, ...streetTypes.map((value) => ({ value }))] },
  };
  const datalist = { innerHTML: "" };
  return {
    elements,
    datalist,
    querySelector: (selector) => (selector === "#clientStreetSuggestions" ? datalist : null),
  };
}

const savedStreets = {
  "vova-medcenter-street-districts-v1": [
    { city: "Санкт-Петербург", streetType: "пр.", street: "Невский", district: "Центральный район" },
    { city: "Санкт-Петербург", streetType: "ул.", street: "Ленина", district: "Петроградский район" },
    { city: "Кудрово", streetType: "ул.", street: "Ленина", district: "Всеволожский район" },
  ],
};

test("город ставит только субъект РФ, район остаётся пустым", () => {
  const { context } = createContext({
    // Старое сохранение «город → район» больше не подставляет район.
    "vova-medcenter-address-suggestions-v1": [
      { city: "Санкт-Петербург", subject: "Санкт-Петербург", district: "Пушкинский район", street: "" },
    ],
  });
  const form = createForm();
  context.bindClientAddressAutocomplete(form);
  form.elements.city.type("Кудрово");
  assert.equal(form.elements.subject.value, "Ленинградская область");
  assert.equal(form.elements.district.value, "");
  form.elements.city.type("Санкт-Петербург");
  assert.equal(form.elements.subject.value, "Санкт-Петербург");
  assert.equal(form.elements.district.value, "");
});

test("подсказка города показывает только субъект, без районов", () => {
  const { context } = createContext();
  const html = context.renderClientAddressDatalists();
  const cityList = html.slice(html.indexOf('id="clientCitySuggestions"'), html.indexOf('id="clientSubjectSuggestions"'));
  assert.match(cityList, /<option value="Кудрово">Ленинградская область<\/option>/);
  assert.doesNotMatch(cityList, /район/);
});

test("знакомая улица ставит сохранённый район и тип улицы", () => {
  const { context } = createContext(savedStreets);
  const form = createForm();
  context.bindClientAddressAutocomplete(form);
  form.elements.city.type("Санкт-Петербург");
  form.elements.street.type("Невский");
  assert.equal(form.elements.district.value, "Центральный район");
  assert.equal(form.elements.streetType.value, "пр.");
  // Другая улица того же города — её район.
  form.elements.street.type("ленина");
  assert.equal(form.elements.district.value, "Петроградский район");
  // Новая улица убирает подставленный район.
  form.elements.street.type("Садовая");
  assert.equal(form.elements.district.value, "");
});

test("одноимённая улица другого города берёт район своего города", () => {
  const { context } = createContext(savedStreets);
  const form = createForm();
  context.bindClientAddressAutocomplete(form);
  form.elements.city.type("Кудрово");
  form.elements.street.type("Ленина");
  assert.equal(form.elements.district.value, "Всеволожский район");
  form.elements.city.type("Санкт-Петербург");
  assert.equal(form.elements.district.value, "Петроградский район");
  form.elements.city.type("Мурино");
  assert.equal(form.elements.district.value, "");
});

test("район, введённый руками, улица не перезаписывает", () => {
  const { context } = createContext(savedStreets);
  const form = createForm();
  context.bindClientAddressAutocomplete(form);
  form.elements.city.type("Санкт-Петербург");
  form.elements.district.type("Адмиралтейский район");
  form.elements.street.type("Невский");
  assert.equal(form.elements.district.value, "Адмиралтейский район");
});

test("подсказки улиц — улицы выбранного города с их районом", () => {
  const { context } = createContext(savedStreets);
  const form = createForm();
  context.bindClientAddressAutocomplete(form);
  form.elements.city.type("Санкт-Петербург");
  assert.match(form.datalist.innerHTML, /<option value="Невский">Центральный район<\/option>/);
  assert.match(form.datalist.innerHTML, /<option value="Ленина">Петроградский район<\/option>/);
  assert.doesNotMatch(form.datalist.innerHTML, /Всеволожский/);
});

test("район улицы берётся и из адресов клиентов в базе", () => {
  const { context } = createContext({}, [
    { registration: "Россия, г. Санкт-Петербург, Пушкинский район, г. Пушкин, ул. Московская, д. 5" },
    { registration: "Россия, Санкт-Петербург, Выборгский район, Санкт-Петербург, пр. Энгельса, д. 10, кв. 4" },
  ]);
  const form = createForm();
  context.bindClientAddressAutocomplete(form);
  form.elements.city.type("Санкт-Петербург");
  form.elements.street.type("Энгельса");
  assert.equal(form.elements.district.value, "Выборгский район");
  assert.equal(form.elements.streetType.value, "пр.");
});

test("сохранение карточки запоминает район улицы в её городе", () => {
  const { context, store } = createContext(savedStreets);
  context.saveClientStreetDistrict({ city: "Санкт-Петербург", streetType: "ул.", street: "Ленина", district: "Выборгский район" });
  context.saveClientStreetDistrict({ city: "Санкт-Петербург", street: "Садовая", district: "" });
  const saved = JSON.parse(store.get("vova-medcenter-street-districts-v1"));
  assert.equal(saved.length, 3);
  assert.deepEqual({ ...saved[0] }, { city: "Санкт-Петербург", streetType: "ул.", street: "Ленина", district: "Выборгский район" });
  assert.equal(context.findClientStreetEntry("г. Санкт-Петербург", "Ленина").district, "Выборгский район");
  assert.equal(context.findClientStreetEntry("Кудрово", "Ленина").district, "Всеволожский район");
  // Без города одноимённые улицы разных районов не угадываются.
  assert.equal(context.findClientStreetEntry("", "Ленина"), null);
  assert.equal(context.findClientStreetEntry("", "Невский").district, "Центральный район");
});
