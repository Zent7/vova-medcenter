import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

// В подсказках города стоял десяток одинаковых на вид «Санкт-Петербургов»:
// адреса из базы пишут город по-разному (неразрывный дефис, «г.», латинская
// «a»), а подсказки сравнивали текст буква в букву (декабрь 2026).

const testDir = dirname(fileURLToPath(import.meta.url));
const modalSource = readFileSync(resolve(testDir, "../public/demo/client-modal.js"), "utf8");

function createContext(addresses = [], storage = {}) {
  const store = new Map(Object.entries(storage).map(([key, value]) => [key, JSON.stringify(value)]));
  const context = vm.createContext({
    console,
    window: {
      localStorage: {
        getItem: (key) => (store.has(key) ? store.get(key) : null),
        setItem: (key, value) => store.set(key, String(value)),
      },
    },
    data: { backendClients: addresses.map((registration) => ({ registration })), clients: [] },
    escapeHtml: (value) => String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;"),
  });
  vm.runInContext(modalSource, context);
  return context;
}

const spbVariants = [
  "Россия, Санкт-Петербург, ул. Ленина, д. 1",
  "Россия, г. Санкт-Петербург, ул. Ленина, д. 1",
  "Россия, Санкт‑Петербург, ул. Ленина, д. 1",
  "Россия, Санкт–Петербург, ул. Ленина, д. 1",
  "Россия, Санкт - Петербург, ул. Ленина, д. 1",
  "Россия, Санкт-Петербург г., ул. Ленина, д. 1",
  "Россия, Caнкт-Пeтербург, ул. Ленина, д. 1",
  "Россия, Санкт­-Петербург, ул. Ленина, д. 1",
  "Россия, Санкт-Петербург , ул. Ленина, д. 1",
  "Россия, САНКТ-ПЕТЕРБУРГ, ул. Ленина, д. 1",
];

test("один Санкт-Петербург в подсказках города, как бы он ни был записан", () => {
  const context = createContext(spbVariants, {
    "vova-medcenter-address-suggestions-v1": [{ city: "г. Санкт‑Петербург", subject: "Санкт-Петербург" }],
  });
  const cities = context.getClientAddressOptions().map((item) => item.city);
  const spb = cities.filter((city) => context.normalizeClientPlaceName(city) === "санкт-петербург");
  assert.deepEqual([...spb], ["Санкт-Петербург"]);
  assert.equal(new Set(cities.map((city) => context.normalizeClientPlaceName(city))).size, cities.length);
});

test("в списке городов нет повторов", () => {
  const context = createContext(spbVariants);
  const html = context.renderClientAddressDatalists();
  const cityList = html.match(/<datalist id="clientCitySuggestions">([\s\S]*?)<\/datalist>/)[1];
  const values = [...cityList.matchAll(/value="([^"]*)"/g)].map((match) => match[1]);
  assert.equal(values.filter((value) => value === "Санкт-Петербург").length, 1);
  assert.equal(new Set(values).size, values.length);
});

test("город не из готового списка пишется без «г.» и невидимых знаков", () => {
  const context = createContext(["Россия, Ленинградская область, г. Гатчина, ул. Ленина, д. 1", "Россия, Ленинградская область, Гатчина​, ул. Ленина, д. 2"]);
  const cities = context.getClientAddressOptions().map((item) => item.city);
  assert.deepEqual([...cities.filter((city) => /гатчина/i.test(city))], ["Гатчина"]);
  const subjects = context.getClientAddressFieldOptions("subject");
  assert.equal(subjects.filter((value) => /ленинградская/i.test(value)).length, 1);
});

test("разные города не склеиваются", () => {
  const context = createContext(["Россия, Ленинградская область, Всеволожский район, Кудрово, ул. Ленина, д. 1"]);
  const cities = context.getClientAddressOptions().map((item) => item.city);
  ["Санкт-Петербург", "Кудрово", "Мурино", "Пушкин", "Колпино"].forEach((city) => assert.ok(cities.includes(city), city));
});

test("поле «Город» не подмешивает историю браузера к подсказкам", () => {
  assert.match(modalSource, /name="city"[^>]*list="clientCitySuggestions"[^>]*autocomplete="off"/);
});
