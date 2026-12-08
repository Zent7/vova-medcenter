let clientModalSelectedServices = new Set();
let clientModalServiceDetails = {};
let clientModalSubmitAction = "save";
// Центр, чей договор печатать после сохранения («ОК + договор Мед-Авто»); пусто — договор рабочего центра.
let clientModalContractCenterName = "";
let clientModalSexKey = "";

const CLIENT_DRIVER_DEFAULT_CATEGORIES = ["B"];
const CLIENT_DRIVER_CATEGORY_ROWS = [
  ["A", "B", "C", "D"],
  ["BE", "CE", "DE"],
  ["Tm", "Tb", "M"],
  ["A1", "B1", "C1", "D1", "C1E", "D1E"],
];
const CLIENT_DRIVER_CATEGORY_OPTIONS = CLIENT_DRIVER_CATEGORY_ROWS.flat();
// Категории тракторной справки 071у, те же, что TRACTOR_CATEGORY_OPTIONS в app.js.
const CLIENT_TRACTOR_CATEGORY_ROWS = [
  ["AI", "AII", "AIII", "AIV"],
  ["B", "C", "D", "E", "F"],
];
const CLIENT_DRIVER_LIMITATIONS = [
  "Категории A, M, A1, B1",
  "Категории B, BE, B1",
  "Категории C, CE, D, DE, Tm, Tb, C1, D1, C1E, D1E",
];
const CLIENT_DRIVER_LIMITATION_ALIASES = {
  "Категории A, M, A1, B1": ["AM"],
  "Категории B, BE, B1": ["B BE", "BBE"],
  "Категории C, CE, D, DE, Tm, Tb, C1, D1, C1E, D1E": ["C CE", "CCE"],
};
const CLIENT_DRIVER_INDICATIONS = [
  "С ручным упр-ем",
  "С автоматич. трансмиссией",
  "Акустич. парковочная система",
  "ТС мед. изд. для коррекции зрения",
  "ТС мед. изд. для компенсации потери слуха",
];
const CLIENT_ADDRESS_STORAGE_KEY = "vova-medcenter-address-suggestions-v1";
// Район принадлежит улице, а не городу: в одном городе улицы разных районов.
const CLIENT_STREET_DISTRICT_STORAGE_KEY = "vova-medcenter-street-districts-v1";
const CLIENT_ISSUED_BY_STORAGE_KEY = "vova-medcenter-issued-by-suggestions-v1";
const CLIENT_RECENT_FIELDS_STORAGE_KEY = "vova-medcenter-client-recent-fields-v1";
const CLIENT_DEFAULT_COUNTRY = "Россия";
const CLIENT_ISSUED_BY_PRESETS = ["УФМС", "ГУ МВД", "МВД", "ОВД"];
const CLIENT_ADDRESS_PRESETS = [
  { city: "Санкт-Петербург", subject: "Санкт-Петербург", district: "" },
  { city: "Кудрово", subject: "Ленинградская область", district: "Всеволожский район" },
  { city: "Мурино", subject: "Ленинградская область", district: "Всеволожский район" },
  { city: "Янино-1", subject: "Ленинградская область", district: "Всеволожский район" },
  { city: "Всеволожск", subject: "Ленинградская область", district: "Всеволожский район" },
  { city: "Шушары", subject: "Санкт-Петербург", district: "Пушкинский район" },
  { city: "Пушкин", subject: "Санкт-Петербург", district: "Пушкинский район" },
  { city: "Колпино", subject: "Санкт-Петербург", district: "Колпинский район" },
  { city: "Петергоф", subject: "Санкт-Петербург", district: "Петродворцовый район" },
];

function resolveClientModalSexKey(value = "") {
  const sex = String(value || "").trim().toLowerCase();
  if (/^(f|female|woman|ж|жен|женский)$/.test(sex) || sex.includes("жен")) return "female";
  if (/^(m|male|man|м|муж|мужской)$/.test(sex) || sex.includes("муж")) return "male";
  return "";
}

function getClientModalSexKey() {
  return resolveClientModalSexKey(actionModalContent?.querySelector('[name="gender"]')?.value) || clientModalSexKey;
}

function formatClientNameInputValue(value = "") {
  return String(value || "").replace(/[^\s-]+/gu, (part) => {
    const [first = "", ...rest] = Array.from(part);
    return first.toLocaleUpperCase("ru-RU") + rest.join("").toLocaleLowerCase("ru-RU");
  });
}

function bindClientNameCapitalization(form) {
  if (!form) return;
  form.querySelectorAll('input[name="lastName"], input[name="firstName"], input[name="middleName"]').forEach((input) => {
    const format = () => {
      const nextValue = formatClientNameInputValue(input.value);
      if (input.value === nextValue) return;
      const selectionStart = input.selectionStart ?? nextValue.length;
      input.value = nextValue;
      input.setSelectionRange(selectionStart, selectionStart);
    };
    input.addEventListener("input", format);
    input.addEventListener("blur", format);
    format();
  });
}

function loadClientAddressSuggestions() {
  try {
    const parsed = JSON.parse(window.localStorage?.getItem(CLIENT_ADDRESS_STORAGE_KEY) || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveClientAddressSuggestion(entry = {}) {
  const city = String(entry.city || "").trim();
  if (!city) return;
  const nextEntry = {
    city,
    subject: String(entry.subject || "").trim(),
    district: String(entry.district || "").trim(),
    street: String(entry.street || "").trim(),
  };
  const existing = loadClientAddressSuggestions().filter((item) => String(item.city || "").toLowerCase() !== city.toLowerCase());
  window.localStorage?.setItem(CLIENT_ADDRESS_STORAGE_KEY, JSON.stringify([nextEntry, ...existing].slice(0, 60)));
}

// Невидимые различия из старой базы и Word: неразрывные пробел и дефис, тире
// вместо дефиса, мягкий перенос, пробелы вокруг дефиса. Без этой чистки в
// подсказках стоял десяток одинаковых на вид «Санкт-Петербургов».
function cleanClientPlaceName(value = "") {
  return String(value || "")
    .replace(/[\u00ad\u200b-\u200d\u2060\ufeff]/g, "")
    .replace(/[\u00a0\u2000-\u200a\u202f\u205f\u3000]/g, " ")
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/\s*-\s*/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

// Латинские буквы, похожие на русские: «Caнкт» с латинской «a».
const CLIENT_LATIN_LOOKALIKES = { a: "а", c: "с", e: "е", o: "о", p: "р", x: "х", y: "у", k: "к", m: "м", t: "т", h: "н", b: "в" };

// Город без «г.» впереди и «г» в конце: «г. Санкт-Петербург», «Санкт-Петербург г.».
function stripClientCityPrefix(value = "") {
  return String(value || "")
    .replace(/^(г\.|гор\.|город\s)\s*/i, "")
    .replace(/\s+г\.?$/i, "")
    .trim();
}

// «г. Санкт-Петербург» и «санкт-петербург», «Ёлочная» и «Елочная» — одно и то же.
function normalizeClientPlaceName(value = "") {
  let text = stripClientCityPrefix(cleanClientPlaceName(value).toLocaleLowerCase("ru-RU")).replace(/ё/g, "е");
  if (/[а-я]/.test(text)) text = text.replace(/[acepoxykmthb]/g, (letter) => CLIENT_LATIN_LOOKALIKES[letter]);
  return text;
}

function loadClientStreetDistricts() {
  try {
    const parsed = JSON.parse(window.localStorage?.getItem(CLIENT_STREET_DISTRICT_STORAGE_KEY) || "[]");
    return Array.isArray(parsed) ? parsed.filter((item) => item && item.street) : [];
  } catch {
    return [];
  }
}

// Запоминает район улицы, когда карточку сохранили с улицей и районом.
function saveClientStreetDistrict(entry = {}) {
  const street = String(entry.street || "").trim();
  const district = String(entry.district || "").trim();
  if (!street || !district) return;
  const nextEntry = {
    city: String(entry.city || "").trim(),
    streetType: String(entry.streetType || "").trim(),
    street,
    district,
  };
  const key = `${normalizeClientPlaceName(nextEntry.city)}|${normalizeClientPlaceName(street)}`;
  const existing = loadClientStreetDistricts().filter(
    (item) => `${normalizeClientPlaceName(item.city)}|${normalizeClientPlaceName(item.street)}` !== key,
  );
  window.localStorage?.setItem(CLIENT_STREET_DISTRICT_STORAGE_KEY, JSON.stringify([nextEntry, ...existing].slice(0, 400)));
}

function loadClientIssuedBySuggestions() {
  try {
    const parsed = JSON.parse(window.localStorage?.getItem(CLIENT_ISSUED_BY_STORAGE_KEY) || "[]");
    return Array.isArray(parsed) ? parsed.map((item) => String(item || "").trim()).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function saveClientIssuedBySuggestion(value = "") {
  const nextValue = String(value || "").trim();
  if (!nextValue) return;
  const existing = loadClientIssuedBySuggestions().filter((item) => item.toLowerCase() !== nextValue.toLowerCase());
  window.localStorage?.setItem(CLIENT_ISSUED_BY_STORAGE_KEY, JSON.stringify([nextValue, ...existing].slice(0, 80)));
}

function getClientIssuedBySuggestionsFromClients() {
  const clients = [...(data?.backendClients || []), ...(data?.clients || [])];
  return clients
    .map((client) => {
      const raw = client?.rawApiClient || client || {};
      return String(
        raw.document_issued_by ||
          raw.legacy_payload_json?.WhoGive ||
          raw.legacy_payload_json?.["qdfMain.WhoGive"] ||
          client?.documentIssuedBy ||
          "",
      ).trim();
    })
    .filter(Boolean);
}

function getClientIssuedByOptions() {
  const byValue = new Map();
  [...loadClientIssuedBySuggestions(), ...getClientIssuedBySuggestionsFromClients(), ...CLIENT_ISSUED_BY_PRESETS].forEach((value) => {
    const normalized = String(value || "").trim();
    if (!normalized) return;
    const key = normalized.toLowerCase();
    if (!byValue.has(key)) byValue.set(key, normalized);
  });
  return [...byValue.values()].slice(0, 120);
}

function loadClientRecentFields() {
  try {
    const parsed = JSON.parse(window.localStorage?.getItem(CLIENT_RECENT_FIELDS_STORAGE_KEY) || "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function getClientRecentField(name) {
  const values = loadClientRecentFields()[name];
  return Array.isArray(values) ? String(values[0] || "").trim() : "";
}

function rememberClientRecentFields(fields = {}) {
  const recent = loadClientRecentFields();
  Object.entries(fields).forEach(([name, value]) => {
    const normalized = String(value || "").trim();
    if (!normalized) return;
    const existing = Array.isArray(recent[name]) ? recent[name] : [];
    recent[name] = [normalized, ...existing.filter((item) => String(item || "").trim().toLowerCase() !== normalized.toLowerCase())].slice(0, 80);
  });
  window.localStorage?.setItem(CLIENT_RECENT_FIELDS_STORAGE_KEY, JSON.stringify(recent));
}

function uniqueClientTextOptions(values = [], toKey = (value) => value.toLowerCase()) {
  const byValue = new Map();
  values.forEach((value) => {
    const normalized = String(value || "").trim();
    if (!normalized) return;
    const key = toKey(normalized);
    if (!byValue.has(key)) byValue.set(key, normalized);
  });
  return [...byValue.values()].slice(0, 120);
}

// Типы улиц — тот же список, что STREET_TYPE_PATTERN в backend/app/services/document_context.py:
// карточка клиента и печать должны разбирать одну и ту же строку одинаково.
const CLIENT_STREET_TYPE_PATTERN =
  "ул\\.|улица|пр\\.|пр-?кт|пр-т|просп\\.?|проспект|пр-д|проезд|пер\\.|переулок|наб\\.|набережная|ш\\.|шоссе|б-р|бул\\.?|бульвар|пл\\.|площадь|аллея|линия|тракт|мкр\\.?|микрорайон";
const CLIENT_ADDRESS_MARKERS = {
  subject: /обл\.?|область|край|респ\.?|республика|автоном|ао(?![\p{L}\d_])|округ|санкт-петербург|спб|москва|севастополь/iu,
  // «микрорайон» — тип улицы, а не район.
  district: /(?<!микро)район|р-н/i,
  city: /(^|\s)(г\.|гор\.|город)\s*|санкт-петербург|спб|москва|севастополь/i,
  street: new RegExp(`(^|\\s)(${CLIENT_STREET_TYPE_PATTERN})\\s*`, "i"),
  house: /(^|\s)(д\.|дом)\s*/i,
  body: /(^|\s)(корпус|корп\.?|к\.)\s*/i,
  apartment: /(^|\s)(кв\.|квартира)\s*/i,
};
const CLIENT_LOCALITY_PREFIX = /(^|\s)(г\.|гор\.|город|гп\.|пгт|пос\.|посёлок|поселок|село|дер\.|деревня)\s*/i;
const CLIENT_FEDERAL_CITY = /санкт-петербург|спб|москва|севастополь/i;
// Номер дома, корпуса или квартиры без приставки: 10, 10А, 5/2, 12-14, 10к2.
const CLIENT_ADDRESS_NUMBER = /^\d+[\p{L}\d_/\-]{0,4}$/u;

// Типы улиц, которые можно выбрать в карточке: значение печатается перед названием.
const CLIENT_STREET_TYPE_OPTIONS = [
  ["ул.", "ул. — улица"],
  ["пр.", "пр. — проспект"],
  ["бул.", "бул. — бульвар"],
  ["пер.", "пер. — переулок"],
  ["проезд", "проезд"],
  ["наб.", "наб."],
  ["ш.", "ш. — шоссе"],
  ["пл.", "пл. — площадь"],
  ["аллея", "аллея"],
  ["мкр.", "мкр. — микрорайон"],
];

// «пр. Невский» → тип «пр.» и название «Невский». Всё, что не начинается с
// одного из типов списка, остаётся названием как есть.
function splitClientStreetType(street = "") {
  const text = String(street || "").trim();
  const match = text.match(/^(ул\.|пр\.|бул\.|пер\.|проезд|наб\.|ш\.|пл\.|аллея|мкр\.)\s+(\S.*)$/i);
  if (match) {
    const type = CLIENT_STREET_TYPE_OPTIONS.map(([value]) => value).find((value) => value.toLowerCase() === match[1].toLowerCase());
    if (type) return { type, name: match[2].trim() };
  }
  return { type: "", name: text };
}

// Тип из списка ставится перед названием, если человек не набрал его сам.
function composeClientStreet(type = "", name = "") {
  const street = String(name || "").trim();
  const prefix = String(type || "").trim();
  if (!street || !prefix) return street;
  return CLIENT_ADDRESS_MARKERS.street.test(street) ? street : `${prefix} ${street}`;
}

// «10» → «д. 10»: по приставкам строку потом разбирают и карточка, и печать,
// поэтому пустой район или корпус больше не сдвигает поля.
function withClientAddressMarker(value, marker, kind) {
  const text = String(value || "").trim();
  if (!text || CLIENT_ADDRESS_MARKERS[kind].test(text)) return text;
  return `${marker} ${text}`;
}

// «Московский» → «Московский район»: в договоре адрес печатается строкой, как его
// сохранила карточка. Округ, поселение и уже названный район не трогаем.
function withClientDistrictWord(value) {
  const text = String(value || "").trim();
  if (!text || /(?<!микро)район|р-н|округ|поселени/i.test(text)) return text;
  return `${text} район`;
}

function stripClientAddressMarker(kind, part) {
  return String(part || "").replace(new RegExp(CLIENT_ADDRESS_MARKERS[kind].source, "gi"), "").trim();
}

function clientAddressPartKind(part) {
  return ["street", "house", "body", "apartment"].find((kind) => CLIENT_ADDRESS_MARKERS[kind].test(part)) || null;
}

// Где после страны начинаются улица и номера. null — опоры нет. Карточка
// склеивает только непустые части, поэтому пустой район или корпус сдвигает всё,
// что правее: улицу и номера ищем по приставкам, а без них — по номерам в конце.
function clientAddressTailStart(rest) {
  for (let index = 0; index < rest.length; index += 1) {
    const kind = clientAddressPartKind(rest[index]);
    if (!kind) continue;
    const previous = index >= 2 ? rest[index - 1] : "";
    if (
      kind !== "street" &&
      previous &&
      !CLIENT_ADDRESS_NUMBER.test(previous) &&
      !Object.values(CLIENT_ADDRESS_MARKERS).some((marker) => marker.test(previous)) &&
      !CLIENT_LOCALITY_PREFIX.test(previous)
    ) {
      // «…, Невский, д. 10»: улица без типа стоит перед первым номером.
      return index - 1;
    }
    return index;
  }
  let numbers = 0;
  while (numbers < 3 && numbers < rest.length && CLIENT_ADDRESS_NUMBER.test(rest[rest.length - 1 - numbers])) numbers += 1;
  if (numbers === 0 || numbers === rest.length) return null;
  return rest.length - numbers - 1;
}

function fillClientAddressLocality(head, result) {
  const others = [...head];
  const take = (test) => {
    const index = others.findIndex(test);
    return index >= 0 ? others.splice(index, 1)[0] : "";
  };
  result.district = take((part) => CLIENT_ADDRESS_MARKERS.district.test(part));
  let city = take((part) => CLIENT_LOCALITY_PREFIX.test(part));
  let subject = take((part) => CLIENT_ADDRESS_MARKERS.subject.test(part));
  if (others.length && !city) city = others.pop();
  if (others.length && !subject) subject = others.shift();
  if (others.length && !result.district) result.district = others.shift();
  // Город федерального значения — и регион, и город.
  if (subject && !city && CLIENT_FEDERAL_CITY.test(subject)) city = subject;
  if (city && !subject && CLIENT_FEDERAL_CITY.test(city)) subject = city;
  result.subject = subject;
  result.city = city;
}

function fillClientAddressTail(tail, result) {
  const numbers = [];
  tail.forEach((part) => {
    const kind = clientAddressPartKind(part);
    if (kind === "street" && !result.street) {
      result.street = part;
    } else if ((kind === "house" || kind === "body" || kind === "apartment") && !result[kind]) {
      result[kind] = stripClientAddressMarker(kind, part);
    } else if (!kind && CLIENT_ADDRESS_NUMBER.test(part)) {
      numbers.push(part);
    } else if (!kind && !result.street) {
      result.street = part;
    }
  });
  const slots = ["house", "body", "apartment"];
  let order;
  if (!slots.some((slot) => result[slot])) {
    order = { 1: ["house"], 2: ["house", "apartment"], 3: slots }[Math.min(numbers.length, 3)] || [];
  } else {
    order = ["house", "apartment", "body"].filter((slot) => !result[slot]);
  }
  order.forEach((slot, index) => {
    if (index < numbers.length) result[slot] = numbers[index];
  });
}

function splitClientCountryAddress(rest) {
  const result = { subject: "", district: "", city: "", street: "", house: "", body: "", apartment: "" };
  if (rest.length < 7) {
    const tailStart = clientAddressTailStart(rest);
    if (tailStart !== null) {
      fillClientAddressLocality(rest.slice(0, tailStart), result);
      fillClientAddressTail(rest.slice(tailStart), result);
      return result;
    }
  }
  // Полная запись «регион, район, город, улица, дом, корпус, квартира» или
  // адрес без улицы и номеров: части стоят на своих местах.
  ["subject", "district", "city", "street", "house", "body", "apartment"].forEach((key, index) => {
    if (index >= rest.length) return;
    result[key] = key === "house" || key === "body" || key === "apartment" ? stripClientAddressMarker(key, rest[index]) : rest[index];
  });
  return result;
}

function parseClientAddressSuggestion(addressText = "") {
  const parts = String(addressText || "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  if (!parts.length) return null;

  const isCountryValue = (value = "") => {
    const normalized = String(value || "")
      .trim()
      .toLowerCase()
      .replace(/\./g, "");
    return ["россия", "рф", "российская федерация"].includes(normalized);
  };
  const hasSubjectMarker = (value = "") => CLIENT_ADDRESS_MARKERS.subject.test(value);
  const hasDistrictMarker = (value = "") => CLIENT_ADDRESS_MARKERS.district.test(value);
  const hasCityMarker = (value = "") => CLIENT_ADDRESS_MARKERS.city.test(value);
  const hasStreetMarker = (value = "") => CLIENT_ADDRESS_MARKERS.street.test(value);
  const hasHouseMarker = (value = "") => CLIENT_ADDRESS_MARKERS.house.test(value);
  const hasBuildingMarker = (value = "") => /корпус|корп\.?|к\.\s*/i.test(value);
  const hasFlatMarker = (value = "") => CLIENT_ADDRESS_MARKERS.apartment.test(value);
  const stripMarker = (value = "", pattern) => String(value || "").replace(pattern, "").trim();

  if (isCountryValue(parts[0])) {
    const parsed = splitClientCountryAddress(parts.slice(1));
    return {
      country: parts[0] || CLIENT_DEFAULT_COUNTRY,
      subject: parsed.subject,
      district: parsed.district,
      city: parsed.city,
      street: parsed.street,
      house: parsed.house,
      building: parsed.body,
      flat: parsed.apartment,
    };
  }

  const subject = parts.find(hasSubjectMarker) || "";
  const district = parts.find(hasDistrictMarker) || "";
  const city = parts.find(hasCityMarker) || parts.find((part) => part && part !== subject && part !== district && !hasStreetMarker(part) && !hasHouseMarker(part)) || "";
  const street = parts.find(hasStreetMarker) || "";
  const house = parts.find(hasHouseMarker) || "";
  const building = parts.find(hasBuildingMarker) || "";
  const flat = parts.find(hasFlatMarker) || "";

  return {
    country: CLIENT_DEFAULT_COUNTRY,
    subject,
    district,
    city,
    street,
    house: stripMarker(house, /(^|\s)(д\.|дом)\s*/i),
    building: stripMarker(building, /(^|\s)(корпус|корп\.?|к\.)\s*/i),
    flat: stripMarker(flat, /(^|\s)(кв\.|квартира)\s*/i),
  };
}

function getClientAddressSuggestionsFromClients() {
  const clients = [...(data?.backendClients || []), ...(data?.clients || [])];
  return clients
    .map((client) => {
      const raw = client?.rawApiClient || {};
      return parseClientAddressSuggestion(client?.registration || raw.registration_text || raw.address_text || "");
    })
    .filter((item) => item?.city);
}

function getClientTextFieldOptions(name, presets = []) {
  const recent = loadClientRecentFields()[name] || [];
  const clients = [...(data?.backendClients || []), ...(data?.clients || [])];
  const values = clients.map((client) => {
    const raw = client?.rawApiClient || client || {};
    if (name === "documentType") return raw.document_type || client?.documentType || "";
    if (name === "agent") return raw.agent || raw.legacy_payload_json?.agent || client?.agent || "";
    if (name === "profession") return raw.profession || raw.legacy_payload_json?.profession || client?.profession || "";
    if (name === "workPlace") return raw.work_place || raw.legacy_payload_json?.work_place || client?.workPlace || "";
    return "";
  });
  return uniqueClientTextOptions([...recent, ...values, ...presets]);
}

function getClientAddressFieldOptions(name) {
  const recent = loadClientRecentFields()[name] || [];
  const saved = loadClientAddressSuggestions();
  const fromClients = getClientAddressSuggestionsFromClients();
  const fromPresets = CLIENT_ADDRESS_PRESETS;
  return uniqueClientTextOptions(
    [...recent, ...saved, ...fromClients, ...fromPresets].map((item) => cleanClientPlaceName(item?.[name])),
    normalizeClientPlaceName,
  );
}

// Один город — одна подсказка. Пишется так, как в списке готовых городов, а
// город не из списка — без «г.» и невидимых знаков.
function getClientAddressOptions() {
  const saved = loadClientAddressSuggestions();
  const presetCity = new Map(CLIENT_ADDRESS_PRESETS.map((item) => [normalizeClientPlaceName(item.city), item.city]));
  const byCity = new Map();
  [...saved, ...getClientAddressSuggestionsFromClients(), ...CLIENT_ADDRESS_PRESETS].forEach((item) => {
    const key = normalizeClientPlaceName(item?.city);
    if (!key || byCity.has(key)) return;
    const city = presetCity.get(key) || stripClientCityPrefix(cleanClientPlaceName(item.city));
    byCity.set(key, { ...item, city, subject: cleanClientPlaceName(item.subject) });
  });
  return Array.from(byCity.values());
}

// Улицы, которые уже вводили: город, улица (без типа), тип и район. Свежие
// сохранения идут первыми, потом адреса клиентов из базы.
function getClientStreetOptions() {
  const seen = new Set();
  const result = [];
  const add = (item) => {
    const parsedStreet = splitClientStreetType(String(item?.street || "").trim());
    const street = parsedStreet.name;
    if (!street) return;
    const city = String(item.city || "").trim();
    const district = String(item.district || "").trim();
    const key = `${normalizeClientPlaceName(city)}|${normalizeClientPlaceName(street)}`;
    if (seen.has(key)) {
      // Тот же адрес без района не прячет район, известный из другой записи.
      const known = result.find((entry) => entry.key === key);
      if (known && !known.district && district) known.district = district;
      return;
    }
    seen.add(key);
    result.push({ key, city, street, streetType: String(item.streetType || "").trim() || parsedStreet.type, district });
  };
  loadClientStreetDistricts().forEach(add);
  loadClientAddressSuggestions().forEach(add);
  getClientAddressSuggestionsFromClients().forEach(add);
  return result;
}

// Район улицы в этом городе. Без города — только если у всех таких улиц
// один и тот же район: улица Ленина есть в каждом городе.
function findClientStreetEntry(city = "", street = "", options = getClientStreetOptions()) {
  const streetKey = normalizeClientPlaceName(splitClientStreetType(street).name);
  if (!streetKey) return null;
  const sameStreet = options.filter((item) => normalizeClientPlaceName(item.street) === streetKey && item.district);
  const cityKey = normalizeClientPlaceName(city);
  if (cityKey) return sameStreet.find((item) => normalizeClientPlaceName(item.city) === cityKey) || null;
  const districts = new Set(sameStreet.map((item) => normalizeClientPlaceName(item.district)));
  return districts.size === 1 ? sameStreet[0] : null;
}

// Подсказки улиц: при выбранном городе — только его улицы, рядом их район.
function renderClientStreetDatalistOptions(city = "", options = getClientStreetOptions()) {
  const cityKey = normalizeClientPlaceName(city);
  const list = cityKey ? options.filter((item) => normalizeClientPlaceName(item.city) === cityKey) : options;
  const values = new Set();
  return list
    .filter((item) => {
      const value = `${normalizeClientPlaceName(item.street)}|${cityKey ? "" : normalizeClientPlaceName(item.district)}`;
      if (values.has(value)) return false;
      values.add(value);
      return true;
    })
    .map((item) => {
      const label = cityKey ? item.district : [item.district, item.city].filter(Boolean).join(", ");
      return `<option value="${escapeHtml(item.street)}">${escapeHtml(label)}</option>`;
    })
    .join("");
}

function renderClientAddressDatalists() {
  const options = getClientAddressOptions();
  const subjectOptions = getClientAddressFieldOptions("subject");
  const districtOptions = getClientAddressFieldOptions("district");
  const issuedByOptions = getClientIssuedByOptions();
  const documentTypeOptions = getClientTextFieldOptions("documentType", ["Паспорт РФ", "Другое"]);
  const agentOptions = getClientTextFieldOptions("agent");
  const professionOptions = getClientTextFieldOptions("profession");
  const workPlaceOptions = getClientTextFieldOptions("workPlace");
  return `
    <datalist id="clientDocumentTypeSuggestions">
      ${documentTypeOptions.map((value) => `<option value="${escapeHtml(value)}"></option>`).join("")}
    </datalist>

    <datalist id="clientCitySuggestions">
      ${options.map((item) => `<option value="${escapeHtml(item.city)}">${escapeHtml(item.subject || "")}</option>`).join("")}
    </datalist>

    <datalist id="clientSubjectSuggestions">
      ${subjectOptions.map((value) => `<option value="${escapeHtml(value)}"></option>`).join("")}
    </datalist>

    <datalist id="clientDistrictSuggestions">
      ${districtOptions.map((value) => `<option value="${escapeHtml(value)}"></option>`).join("")}
    </datalist>

    <datalist id="clientStreetSuggestions">
      ${renderClientStreetDatalistOptions()}
    </datalist>

    <datalist id="clientIssuedBySuggestions">

      ${issuedByOptions.map((value) => `<option value="${escapeHtml(value)}"></option>`).join("")}

    </datalist>

    <datalist id="clientAgentSuggestions">
      ${agentOptions.map((value) => `<option value="${escapeHtml(value)}"></option>`).join("")}
    </datalist>

    <datalist id="clientProfessionSuggestions">
      ${professionOptions.map((value) => `<option value="${escapeHtml(value)}"></option>`).join("")}
    </datalist>

    <datalist id="clientWorkPlaceSuggestions">
      ${workPlaceOptions.map((value) => `<option value="${escapeHtml(value)}"></option>`).join("")}
    </datalist>
  `;
}

function bindClientAddressAutocomplete(form, { defaultCountry = true } = {}) {
  const countryInput = form?.elements.country;
  const cityInput = form?.elements.city;
  const subjectInput = form?.elements.subject;
  const districtInput = form?.elements.district;
  if (!cityInput || !subjectInput || !districtInput) return;

  if (defaultCountry && countryInput && !String(countryInput.value || "").trim()) {
    countryInput.value = CLIENT_DEFAULT_COUNTRY;
  }

  // Регион и район, набранные руками, подсказка не перезаписывает: раньше
  // подсказка для Санкт-Петербурга стирала введённый район.  [subjectInput, districtInput].forEach((input) => {    input.addEventListener("input", () => {      delete input.dataset.autofilled;    });  });  // Город подставляет только субъект РФ. Район зависит от улицы, а не от
  // города: у Санкт-Петербурга их десятки.
  const applyCitySubject = () => {
    const city = normalizeClientPlaceName(cityInput.value);
    const preset = city ? getClientAddressOptions().find((item) => normalizeClientPlaceName(item.city) === city) : null;
    if (!preset?.subject) {
      if (subjectInput.dataset.autofilled === "true") subjectInput.value = "";      delete subjectInput.dataset.autofilled;      return;    }    if (String(subjectInput.value || "").trim() && subjectInput.dataset.autofilled !== "true") return;
    subjectInput.value = preset.subject;
    subjectInput.dataset.autofilled = "true";
  };  // Улица, которую уже вводили в этом городе, ставит свой район (и тип улицы,
  // если он не выбран).
  const streetInput = form.elements.street;
  const streetTypeInput = form.elements.streetType;
  const streetDatalist = form.querySelector("#clientStreetSuggestions");
  const streetOptions = getClientStreetOptions();
  const applyStreetDistrict = () => {
    if (!streetInput) return;
    const entry = findClientStreetEntry(cityInput.value, streetInput.value, streetOptions);
    if (!entry) {
      if (districtInput.dataset.autofilled === "true") districtInput.value = "";
      delete districtInput.dataset.autofilled;
      return;
    }
    if (!String(districtInput.value || "").trim() || districtInput.dataset.autofilled === "true") {
      districtInput.value = entry.district;
      districtInput.dataset.autofilled = "true";
    }
    if (streetTypeInput && !streetTypeInput.value && entry.streetType) {
      const hasOption = Array.from(streetTypeInput.options || []).some((option) => option.value === entry.streetType);
      if (hasOption) streetTypeInput.value = entry.streetType;
    }
  };
  const refreshStreetDatalist = () => {
    if (streetDatalist) streetDatalist.innerHTML = renderClientStreetDatalistOptions(cityInput.value, streetOptions);
  };
  const onCityChange = () => {
    applyCitySubject();
    refreshStreetDatalist();
    applyStreetDistrict();
  };
  cityInput.addEventListener("input", onCityChange);
  cityInput.addEventListener("change", onCityChange);
  cityInput.addEventListener("blur", onCityChange);
  streetInput?.addEventListener("input", applyStreetDistrict);
  streetInput?.addEventListener("change", applyStreetDistrict);
  refreshStreetDatalist();

  const saveCurrentAddress = () => {
    saveClientAddressSuggestion({
      subject: form.elements.subject?.value,
      district: form.elements.district?.value,
      city: form.elements.city?.value,
      street: form.elements.street?.value,
    });
  };
  ["subject", "district", "city", "street"].forEach((name) => {
    const input = form.elements[name];
    input?.addEventListener("change", saveCurrentAddress);
    input?.addEventListener("blur", saveCurrentAddress);
  });
}

function getActiveClientServiceGroups() {
  return serviceGroups
    .filter((group) => group.isActive !== false)
    .slice()
    .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));
}

function getVisibleClientServices(groupId) {
  const visibleServices = structuredServices
    .filter((service) => service.isActive !== false)
    .filter((service) => String(service.groupId) === String(groupId))
    .filter((service) => {
      const normalizedName = String(service.name || "").trim().toLowerCase();
      const hasDetailedEkgService = structuredServices.some(
        (candidate) =>
          candidate.isActive !== false &&
          String(candidate.groupId) === String(groupId) &&
          String(candidate.name || "").trim().toLowerCase() === "экг без расшифровки",
      );
      return normalizedName !== "водительская после лишения" && normalizedName !== "ву после лишения" && !normalizedName.includes("дубл") && !(hasDetailedEkgService && normalizedName === "экг");
    })
    .slice();

  const uniqueVisibleServices = [];
  const seenServiceNames = new Set();

  visibleServices.forEach((service) => {
    const normalizedName = String(service.name || "").trim().toLowerCase();
    if (!normalizedName || seenServiceNames.has(normalizedName)) return;
    seenServiceNames.add(normalizedName);
    uniqueVisibleServices.push(service);
  });

  return uniqueVisibleServices;
}

function getClientModalSelectedServicesFromDom() {
  actionModalContent.querySelectorAll('#serviceSelectorContainer input[name="services"]').forEach((input) => {
    if (input.checked) {
      clientModalSelectedServices.add(input.value);
    } else {
      clientModalSelectedServices.delete(input.value);
    }
  });
  return Array.from(clientModalSelectedServices);
}

// Водительскую и тракторную справку могут взять вместе, у каждой свои
// категории. Водительская идёт первой: ограничения и показания — её.
function getClientSelectedCertificateServices(selectedServices = []) {
  const services = selectedServices
    .map((name) => getServerServiceByName(name) || structuredServices.find((service) => service.name === name))
    .filter((service) => service && (isDriverService(service) || isTractorService(service)));
  return [
    services.find((service) => !isTractorService(service)),
    services.find((service) => isTractorService(service)),
  ].filter(Boolean);
}

function getClientSelectedDriverService(selectedServices = []) {
  return getClientSelectedCertificateServices(selectedServices)[0] || null;
}

// У галочек водительской и тракторной справки разные имена: наборы категорий
// разные, а B, C и D есть в обоих.
function getClientCategoryInputName(service) {
  return isTractorService(service) ? "clientTractorCategory" : "clientDriverCategory";
}

function getClientDriverCategoriesFromForm(inputName = "clientDriverCategory") {
  const categoryInputs = Array.from(actionModalContent.querySelectorAll(`input[name="${inputName}"]`));
  if (!categoryInputs.length) return CLIENT_DRIVER_DEFAULT_CATEGORIES.slice();
  const checked = categoryInputs.filter((input) => input.checked)
    .map((input) => input.value);
  return checked;
}

function getClientDriverCategoryOptions() {
  return typeof DRIVER_CATEGORY_OPTIONS !== "undefined"
    ? DRIVER_CATEGORY_OPTIONS
    : CLIENT_DRIVER_CATEGORY_OPTIONS;
}

function isClientDriverFlagSelected(selectedValues, value) {
  return selectedValues.includes(value) || (CLIENT_DRIVER_LIMITATION_ALIASES[value] || []).some((alias) => selectedValues.includes(alias));
}

function getClientDriverFlagsFromForm(fieldName) {



  return Array.from(actionModalContent.querySelectorAll(`input[name="${fieldName}"]:checked`))



    .map((input) => input.value)



    .filter(Boolean);



}

function isClientDriverPanelRendered() {
  return Boolean(actionModalContent?.querySelector(".client-driver-classic"));
}

// Какие категории показать у справки: отмеченные в её галочках, если они уже
// нарисованы, иначе сохранённые у услуги или её умолчание. При первой
// отрисовке карточки форму не читаем — в ней может быть прошлое окно.
function getClientCertificateCategoriesForPanel(service, detail = {}, readForm = true) {
  const inputName = getClientCategoryInputName(service);
  if (readForm && actionModalContent?.querySelector(`input[name="${inputName}"]`)) {
    return getClientDriverCategoriesFromForm(inputName);
  }
  if (Array.isArray(detail.categories)) return detail.categories;
  return getCertificateDefaultCategories(service);
}

function getStoredClientDriverDetail(selectedServices = []) {
  const selectedDriverService = getClientSelectedDriverService(selectedServices);
  if (!selectedDriverService) return {};
  return clientModalServiceDetails[getClientServiceDetailKey(selectedDriverService)] || {};
}

// Галочки ограничений и показаний до сохранения живут только в самой панели.
// При перерисовке их надо забрать из формы, иначе отмеченное молча слетает.
function getClientDriverDetailFromForm(selectedServices = []) {
  const storedDetail = getStoredClientDriverDetail(selectedServices);
  if (!isClientDriverPanelRendered()) return storedDetail;
  return {
    ...storedDetail,
    indications: getClientDriverFlagsFromForm("clientDriverIndication"),
    limitations: getClientDriverFlagsFromForm("clientDriverLimit"),
    licenseRevoked: Boolean(actionModalContent.querySelector('input[name="clientDriverLicenseRevoked"]')?.checked),
    boatFit: Boolean(actionModalContent.querySelector('input[name="clientDriverBoatFit"]')?.checked),
  };
}

function renderClientClassicCheckbox(name, value, label, checked = false) {
  return `
    <label class="client-classic-checkbox">
      <span>${escapeHtml(label)}</span>
      <input type="checkbox" name="${escapeHtml(name)}" value="${escapeHtml(value)}" ${checked ? "checked" : ""} />
    </label>
  `;
}

function renderClientCertificateCategories(service, categories, withLabel = false) {
  const isTractor = isTractorService(service);
  const inputName = getClientCategoryInputName(service);
  const categoryRows = isTractor ? CLIENT_TRACTOR_CATEGORY_ROWS : CLIENT_DRIVER_CATEGORY_ROWS;
  const normalizedCategories = normalizeCertificateCategories(service, categories);
  return `
        <div class="client-driver-categories" data-client-certificate-kind="${isTractor ? "tractor" : "driver"}">
          ${withLabel ? `<span class="client-driver-categories__label">${isTractor ? "Тракторная" : "Водительская"}</span>` : ""}
          ${categoryRows.map((row, index) => `
            <div class="client-driver-category-row${index === 0 ? " client-driver-category-row--top" : ""}">
              ${row.map((category) => renderClientClassicCheckbox(inputName, category, category, normalizedCategories.includes(category))).join("")}
            </div>
          `).join("")}
        </div>
  `;
}

function renderClientDriverClassicPanel(selectedServices = [], driverDetail = {}, readForm = true) {
  const certificateServices = getClientSelectedCertificateServices(selectedServices);
  const selectedDriverService = certificateServices[0];
  if (!selectedDriverService) return "";

  const isTractor = isTractorService(selectedDriverService);
  const withLabel = certificateServices.length > 1;
  const categoriesHtml = certificateServices.map((service, index) => {
    const detail = index === 0 ? driverDetail : clientModalServiceDetails[getClientServiceDetailKey(service)] || {};
    return renderClientCertificateCategories(service, getClientCertificateCategoriesForPanel(service, detail, readForm), withLabel);
  }).join("");
  const selectedLimitations = Array.isArray(driverDetail.limitations) ? driverDetail.limitations : [];
  const selectedIndications = Array.isArray(driverDetail.indications) ? driverDetail.indications : [];
  const boatFitChecked = Boolean(driverDetail.boatFit);

  return `
    <div class="client-driver-classic">
      <div class="client-driver-tabs">
        <button type="button">Основное</button>
        <button type="button" class="${isTractor ? "" : "active"}">Водительская</button>
        <button type="button" class="${isTractor ? "active" : ""}">Тракторная</button>
      </div>

      <div class="client-driver-layout">
        <div class="client-driver-doctors">
          ${["Терапевт", "Офтальмолог", "Невролог", "Оториноларинголог", "Инструментальное исследование"]
            .map(
              (label) => `
                <label class="client-driver-doctor-field">
                  <span>${label}</span>
                  <select>
                    <option>-</option>
                  </select>
                </label>
              `,
            )
            .join("")}
          <label class="client-driver-doctor-field">
            <span>Лабораторные исследования</span>
            <input value="Не установлено" />
          </label>
        </div>

        ${categoriesHtml}

        <div class="client-driver-box client-driver-box--limits">
          <strong>Мед. ограничения к упр-ию ТС</strong>
          ${CLIENT_DRIVER_LIMITATIONS.map((item) => renderClientClassicCheckbox("clientDriverLimit", item, item, isClientDriverFlagSelected(selectedLimitations, item))).join("")}
          <span class="client-driver-red-dot">•</span>
        </div>

        <div class="client-driver-box client-driver-box--indications">
          <strong>Мед. показания к упр-ию ТС</strong>
          ${CLIENT_DRIVER_INDICATIONS.map((item) => renderClientClassicCheckbox("clientDriverIndication", item, item, selectedIndications.includes(item))).join("")}
        </div>
      </div>

        <label class="client-driver-revocation">
          <span>Лишение прав</span>
          <input type="checkbox" name="clientDriverLicenseRevoked" ${driverDetail.licenseRevoked ? "checked" : ""} />
        </label>
      <div class="client-driver-footer">

        <label class="client-classic-checkbox client-classic-checkbox--inline">
          <span>Годен к упр-ю маломер. судами</span>
          <input type="checkbox" name="clientDriverBoatFit" ${boatFitChecked ? "checked" : ""} />
        </label>
        <label class="client-driver-chief">
          <span>Гл.врач</span>
          <input value="Сибирцев Вячеслав Александрович" />
        </label>
      </div>
    </div>
  `;
}

function refreshClientDriverPanel() {
  const container = document.getElementById("clientDriverPanelContainer");
  if (!container) return;
  const selectedServices = getClientModalSelectedServicesFromDom();
  container.innerHTML = renderClientDriverClassicPanel(selectedServices, getClientDriverDetailFromForm(selectedServices));
  bindClientDriverCategoryCheckboxes();
}

function bindClientDriverCategoryCheckboxes() {
  actionModalContent.querySelectorAll('input[name="clientDriverCategory"], input[name="clientTractorCategory"], input[name="clientDriverLicenseRevoked"]').forEach((checkbox) => {
    checkbox.addEventListener("change", () => {
      refreshClientDriverPanel();
      refreshClientPaymentPanel({ driverCategoriesChanged: true });
    });
  });
}

function getClientServiceItemsByNames(selectedServices = []) {
  return selectedServices
    .map((name) => getServerServiceByName(name) || structuredServices.find((service) => service.name === name))
    .filter(Boolean);
}

function getClientServiceDetailKey(service) {
  return String(getServiceToken(service) || service?.name || "");
}

// Лишение прав: водительская комиссия стоит 1500 ₽ вместо цены категорий. Цену
// берём из услуги «Водительская после лишения» в «Услугах»; без неё — 1500 ₽.
const LICENSE_REVOCATION_PRICE = 1500;
const LICENSE_REVOCATION_SERVICE_NAMES = ["водительская после лишения", "ву после лишения"];

function getLicenseRevocationPrice() {
  const service = (data.serverServices || []).find((item) =>
    LICENSE_REVOCATION_SERVICE_NAMES.includes(String(item.name || "").trim().toLowerCase()),
  );
  const catalogPrice = Number(service?.price);
  return service && Number.isFinite(catalogPrice) ? catalogPrice : LICENSE_REVOCATION_PRICE;
}

function isLicenseRevocationChecked() {
  return Boolean(actionModalContent.querySelector('input[name="clientDriverLicenseRevoked"]')?.checked);
}

function getDefaultServiceUnitPrice(service) {
  if (service && isDriverService(service)) {
    if (isLicenseRevocationChecked()) return getLicenseRevocationPrice();
    return getDriverCategoryPrice(normalizeDriverCategories(getClientDriverCategoriesFromForm()));
  }
  return Number(service?.price || 0);
}

function syncClientPaymentRowsFromDom() {
  actionModalContent.querySelectorAll("[data-client-payment-service]").forEach((row) => {
    const serviceKey = row.dataset.clientPaymentService;
    if (!serviceKey) return;
    const current = clientModalServiceDetails[serviceKey] || {};
    clientModalServiceDetails[serviceKey] = {
      ...current,
      unitPrice: Number(row.querySelector('[name="clientServicePrice"]')?.value || 0),
      paymentType: row.querySelector('[name="clientServicePaymentType"]')?.value || current.paymentType || "cash",
      comment: row.querySelector('[name="clientServiceComment"]')?.value || "",
    };
  });
}

function getClientServiceDraftDetail(service) {
  const key = getClientServiceDetailKey(service);
  const existing = clientModalServiceDetails[key] || {};
  const defaultUnitPrice = getDefaultServiceUnitPrice(service);

  const existingUnitPrice = Number(existing.unitPrice);

  const shouldRefreshSemtPrice = Number(service?.legacySourceId ?? service?.legacy_source_id) === 43
    && existing.unitPrice !== undefined
    && existingUnitPrice === 0
    && defaultUnitPrice > 0;
  return {
    ...existing,
    unitPrice: shouldRefreshSemtPrice
      ? defaultUnitPrice
      : Number(existing.unitPrice ?? defaultUnitPrice ?? 0),
    paymentType: existing.paymentType || "cash",
    comment: existing.comment || "",
  };
}

function getClientPaymentRowsTotal() {
  return Array.from(actionModalContent.querySelectorAll('[name="clientServicePrice"]'))
    .reduce((sum, input) => sum + Number(input.value || 0), 0);
}

function updateClientPaymentTotal() {
  const totalNode = document.getElementById("clientPaymentTotalValue");
  const total = getClientPaymentRowsTotal();
  if (totalNode) totalNode.textContent = Number(total || 0).toLocaleString("ru-RU");
}

function renderClientPaymentRows(selectedServices = []) {
  const serviceItems = getClientServiceItemsByNames(selectedServices);
  if (!serviceItems.length) {
    return "";
  }

  const rows = serviceItems.map((service) => {
    const serviceKey = getClientServiceDetailKey(service);
    const detail = getClientServiceDraftDetail(service);
    return `
      <div class="client-payment-row" data-client-payment-service="${escapeHtml(serviceKey)}">
        <div class="client-payment-row__service">
          <span>${escapeHtml(service.name)}</span>
          <button type="button" class="client-payment-row__remove" data-remove-client-service="${escapeHtml(service.name)}" aria-label="Удалить услугу ${escapeHtml(service.name)}">×</button>
        </div>
        <label class="field">
          <span>Цена</span>
          <input name="clientServicePrice" type="number" min="0" step="0.01" value="${Number(detail.unitPrice || 0)}" />
        </label>
        <label class="field">
          <span>Оплата</span>
          <select name="clientServicePaymentType">
            <option value="cash" ${detail.paymentType === "cash" ? "selected" : ""}>нал</option>
            <option value="invoice" ${detail.paymentType === "invoice" || detail.paymentType === "card" ? "selected" : ""}>безнал</option>
          </select>
        </label>
        <label class="field client-payment-row__comment">
          <span>Комментарий</span>
          <input name="clientServiceComment" value="${escapeHtml(detail.comment || "")}" placeholder="скидка, договоренность" />
        </label>
      </div>
    `;
  }).join("");

  return `
    <div class="client-payment-block">
      <div class="client-payment-block__head">
        <strong>Выбранные услуги</strong>
        <span>Итого: <b id="clientPaymentTotalValue">0</b> ₽</span>
      </div>
      <div class="client-payment-list">${rows}</div>
    </div>
  `;
}

function bindClientPaymentRows() {
  actionModalContent.querySelectorAll("[data-client-payment-service]").forEach((row) => {
    row.querySelectorAll("input, select").forEach((input) => {
      input.addEventListener("input", () => {
        syncClientPaymentRowsFromDom();
        if (input.name === "clientServicePrice") updateClientPaymentTotal();
      });
      input.addEventListener("change", () => {
        syncClientPaymentRowsFromDom();
        if (input.name === "clientServicePrice") updateClientPaymentTotal();
      });
    });
  });

  actionModalContent.querySelectorAll("[data-remove-client-service]").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      removeClientSelectedService(button.dataset.removeClientService || "");
    });
  });

  updateClientPaymentTotal();
}




function removeClientSelectedService(serviceName = "") {
  const normalizedName = String(serviceName || "").trim();
  if (!normalizedName) return;

  syncClientPaymentRowsFromDom();
  clientModalSelectedServices.delete(normalizedName);
  const removedService = getServerServiceByName(normalizedName) || structuredServices.find((service) => service.name === normalizedName);
  delete clientModalServiceDetails[String(removedService ? getClientServiceDetailKey(removedService) : normalizedName)];
  actionModalContent.querySelectorAll('#serviceSelectorContainer input[name="services"]').forEach((input) => {
    if (input.value === normalizedName) input.checked = false;
  });

  const selectedNow = Array.from(clientModalSelectedServices);
  const selector = document.getElementById("serviceSelectorContainer");
  if (selector) {
    selector.outerHTML = `<div id="serviceSelectorContainer">${renderClientServiceSelector(selectedNow)}</div>`;
    bindClientServiceGroupButtons();
  }

  const driverContainer = document.getElementById("clientDriverPanelContainer");
  if (driverContainer) {
    driverContainer.innerHTML = renderClientDriverClassicPanel(selectedNow, getClientDriverDetailFromForm(selectedNow));
    bindClientDriverCategoryCheckboxes();
  }

  const paymentContainer = document.getElementById("clientPaymentContainer");
  if (paymentContainer) {
    paymentContainer.innerHTML = renderClientPaymentRows(selectedNow);
    bindClientPaymentRows();
  }
}

function refreshClientPaymentPanel({ driverCategoriesChanged = false } = {}) {
  syncClientPaymentRowsFromDom();
  const selectedServices = getClientModalSelectedServicesFromDom();
  const selectedDriverService = getClientSelectedDriverService(selectedServices);
  if (driverCategoriesChanged && selectedDriverService && isDriverService(selectedDriverService)) {
    const driverKey = getClientServiceDetailKey(selectedDriverService);
    const current = clientModalServiceDetails[driverKey] || {};
    clientModalServiceDetails[driverKey] = {
      ...current,
      unitPrice: getDefaultServiceUnitPrice(selectedDriverService),
    };
  }
  const container = document.getElementById("clientPaymentContainer");
  if (!container) return;
  container.innerHTML = renderClientPaymentRows(selectedServices);
  bindClientPaymentRows();
}

function buildClientServiceDetails(selectedServices = []) {
  syncClientPaymentRowsFromDom();
  const details = {};
  const serviceItems = getClientServiceItemsByNames(selectedServices);
  serviceItems.forEach((service) => {
    const serviceId = getClientServiceDetailKey(service);
    const draft = getClientServiceDraftDetail(service);
    details[serviceId] = {
      unitPrice: Number(draft.unitPrice || 0),
      paymentType: draft.paymentType || "cash",
      comment: draft.comment || "",
    };
  });

  // Категории, врачи и цена — у каждой справки свои; ограничения и
  // показания есть только у первой, водительской.
  getClientSelectedCertificateServices(selectedServices).forEach((service, index) => {
    const serviceId = getClientServiceDetailKey(service);
    const categories = normalizeCertificateCategories(
      service,
      getClientCertificateCategoriesForPanel(service, clientModalServiceDetails[serviceId] || {}),
    );
    const driverFlags = index === 0
      ? {
          indications: getClientDriverFlagsFromForm("clientDriverIndication"),
          limitations: getClientDriverFlagsFromForm("clientDriverLimit"),
          boatFit: Boolean(actionModalContent.querySelector('input[name="clientDriverBoatFit"]')?.checked),
          licenseRevoked: Boolean(actionModalContent.querySelector('input[name="clientDriverLicenseRevoked"]')?.checked),
        }
      : {};
    details[serviceId] = {
      ...(details[serviceId] || {}),
      categories,
      ...driverFlags,
      unitPrice: Number(details[serviceId]?.unitPrice ?? (isDriverService(service) ? getDriverCategoryPrice(categories) : getDefaultServiceUnitPrice(service))),
      autoDoctorRoles: getCertificateRoleCodes(service, categories),
    };
  });

  return details;
}

function getClientVisitPaymentSummary(selectedServices = [], serviceDetails = {}, baseComment = "") {
  const serviceItems = getClientServiceItemsByNames(selectedServices);
  const firstPaymentType = serviceItems
    .map((service) => serviceDetails[getClientServiceDetailKey(service)]?.paymentType)
    .find(Boolean) || "cash";
  const comments = serviceItems
    .map((service) => {
      const comment = serviceDetails[getClientServiceDetailKey(service)]?.comment;
      return comment ? `${service.name}: ${comment}` : "";
    })
    .filter(Boolean);
  return {
    paymentType: firstPaymentType,
    comment: [String(baseComment || "").trim(), ...comments].filter(Boolean).join("; "),
  };
}

function buildClientServiceDrafts(services = [], serviceDetails = {}, clientSex = "", baseComment = "") {
  return services.map((service) => {
    const serviceId = getClientServiceDetailKey(service);
    const detail = { ...(serviceDetails[serviceId] || {}) };
    const summary = getClientVisitPaymentSummary([service.name], { [serviceId]: detail }, baseComment);
    return {
      serviceId,
      serviceName: service.name,
      detail,
      clientSex,
      amount: Number(detail.unitPrice ?? service.price ?? 0),
      paymentType: summary.paymentType,
      comment: summary.comment,
    };
  });
}

// Сравниваем только то, что редактирует карточка. Пустые оплата и комментарий
// у загруженных из Excel услуг равны значениям карточки по умолчанию.
function isSameClientServiceDetail(stored = {}, next = {}) {
  const keys = Object.keys(next);
  const normalize = (detail) => JSON.stringify(keys.map((key) => {
    const value = detail?.[key];
    if (key === "unitPrice") return Number(value || 0);
    if (key === "paymentType") return value || "cash";
    if (key === "comment") return value || "";
    return value ?? null;
  }));
  return normalize(stored) === normalize(next);
}

// Карточка показывает все услуги дня разом, но у каждой услуги остаётся своё
// обращение: своя строка журнала, свои врачи и свой бланк. Поэтому изменения
// раскладываем по этим обращениям, а не сливаем все услуги в одно текущее.
// Комментарий окна обращения уходит в визит. Тот же текст пишем и в примечание
// карточки: таблица показывает примечание. Пустое поле примечание не стирает.
async function saveClientNoteFromVisitComment(client, comment) {
  const note = String(comment || "").trim();
  const backendId = client?.backendId || client?.id;
  if (!note || !backendId) return;
  try {
    await window.apiRequest?.(`/clients/${backendId}/notes`, {
      method: "PUT",
      body: JSON.stringify({ notes: note }),
    });
  } catch (error) {
    console.warn("Failed to save the client note", error);
    showToast("Обращение сохранено, но примечание карточки не обновилось");
  }
}

async function saveClientServiceGroup(client, serviceGroup, { selectedServiceValues, serviceDetails, clientSex, baseComment }) {
  const selectedServices = getClientServiceItemsByNames(selectedServiceValues);
  const serviceById = new Map(selectedServices.map((service) => [getClientServiceDetailKey(service), service]));
  const closedVisits = serviceGroup.filter((visit) => visit.status === "closed");
  const openVisits = serviceGroup.filter((visit) => visit.status !== "closed");
  const nextIdsByVisit = new Map(
    openVisits.map((visit) => [visit, (visit.serviceIds || []).map(String).filter((id) => serviceById.has(id))]),
  );
  const existingIds = new Set([
    ...closedVisits.flatMap((visit) => (visit.serviceIds || []).map(String)),
    ...Array.from(nextIdsByVisit.values()).flat(),
  ]);
  const addedIds = Array.from(serviceById.keys()).filter((id) => !existingIds.has(id));
  // Строку, с которой сняли все услуги, занимаем добавленной услугой, а не плодим пустые.
  openVisits.forEach((visit) => {
    if (!nextIdsByVisit.get(visit).length && addedIds.length) {
      nextIdsByVisit.set(visit, [addedIds.shift()]);
    }
  });

  const savedVisits = [];
  for (const [visit, nextIds] of nextIdsByVisit) {
    const currentIds = (visit.serviceIds || []).map(String);
    const nextDetails = Object.fromEntries(nextIds.map((id) => [id, serviceDetails[id] || {}]));
    const isUnchanged =
      currentIds.length === nextIds.length &&
      currentIds.every((id, index) => id === nextIds[index]) &&
      nextIds.every((id) => isSameClientServiceDetail(visit.serviceDetails?.[id], nextDetails[id]));
    if (isUnchanged) continue;

    const nextNames = nextIds.map((id) => serviceById.get(id).name);
    const summary = getClientVisitPaymentSummary(nextNames, nextDetails, baseComment);
    Object.assign(visit, {
      serviceNames: nextNames,
      serviceIds: nextIds,
      serviceDetails: nextDetails,
      clientSex,
      amount: window.calculateVisitAmountByIds?.(nextIds, nextDetails) ?? 0,
      paymentType: summary.paymentType,
      comment: summary.comment,
    });
    if (!(await window.syncVisitToBackend?.(visit, client))) {
      throw new Error("Не удалось сохранить услуги обращения");
    }
    savedVisits.push(visit);
  }

  let createdVisits = [];
  if (addedIds.length) {
    const groupVisit = serviceGroup[0];
    createdVisits = await window.createVisitsForClientByServices?.(
      client,
      buildClientServiceDrafts(addedIds.map((id) => serviceById.get(id)), serviceDetails, clientSex, baseComment),
      {
        centerId: groupVisit.centerId,
        encounterDate: window.parseRuDateToIso?.(groupVisit.visitDate, "") || "",
      },
    ) || [];
    if (createdVisits.length !== addedIds.length) {
      throw new Error("Backend не сохранил все выбранные услуги");
    }
  }

  return { savedVisits, createdVisits };
}

function getClientServiceIdsByNames(selectedServices = []) {
  return selectedServices
    .map((name) => getServerServiceByName(name))
    .filter(Boolean)
    .map((service) => getServiceToken(service));
}

function renderClientServiceSelector(selectedServices = []) {
  const selectedSet = new Set(selectedServices);
  const groups = getActiveClientServiceGroups();
  const availableGroupIds = new Set(groups.map((group) => String(group.id)));
  const fallbackGroupId = groups.length ? String(groups[0].id) : "";
  const currentGroup = availableGroupIds.has(String(appState.clientServiceGroupFilter || ""))
    ? String(appState.clientServiceGroupFilter)
    : fallbackGroupId;

  appState.clientServiceGroupFilter = currentGroup;

  const visibleServices = currentGroup ? getVisibleClientServices(currentGroup) : [];

  return `
    <div class="client-services-block">
      <div class="client-services-block__title">Услуги</div>

      <div class="sketch-doctors sketch-doctors--top" style="margin-bottom:12px;">
        ${groups
          .map(
            (group) => `
              <button
                type="button"
                class="doctor-pill ${String(currentGroup) === String(group.id) ? "active" : ""}"
                data-client-service-group="${group.id}"
              >
                ${escapeHtml(group.name)}
              </button>
            `,
          )
          .join("")}
      </div>

      <div class="client-services-list">
        ${
          visibleServices.length
            ? visibleServices
                .map(
                  (service) => {
                    const serviceSeries = typeof buildServiceChipLabel === "function"
                      ? buildServiceChipLabel(service, { sexKey: getClientModalSexKey() })
                      : "";
                    return `
                    <label class="${selectedSet.has(service.name) ? "client-service-chip client-service-chip--active" : "client-service-chip"}">
                      <input
                        type="checkbox"
                        name="services"
                        value="${escapeHtml(service.name)}"
                        ${selectedSet.has(service.name) ? "checked" : ""}
                      />
                      <span class="client-service-chip__text" title="${escapeHtml(service.name)}">
                        <span>${escapeHtml(serviceSeries || service.name)}</span>
                      </span>
                      ${selectedSet.has(service.name) ? '<span class="client-service-chip__check" aria-hidden="true"></span>' : ""}
                    </label>
                  `;
                  },
                )
                .join("")
            : '<div class="muted">В этой группе услуг пока нет</div>'
        }
      </div>
    </div>
  `;
}

function bindClientServiceGroupButtons() {
  actionModalContent.querySelectorAll('#serviceSelectorContainer input[name="services"]').forEach((checkbox) => {
    checkbox.addEventListener("change", () => {
      const selectedNow = getClientModalSelectedServicesFromDom();
      const container = document.getElementById("serviceSelectorContainer");
      if (container) {
        container.outerHTML = `<div id="serviceSelectorContainer">${renderClientServiceSelector(selectedNow)}</div>`;
        bindClientServiceGroupButtons();
      }
      refreshClientDriverPanel();
      refreshClientPaymentPanel();
    });
  });

  actionModalContent.querySelectorAll("[data-client-service-group]").forEach((button) => {
    button.addEventListener("click", () => {
      const selectedNow = getClientModalSelectedServicesFromDom();

      appState.clientServiceGroupFilter = button.dataset.clientServiceGroup;

      const container = document.getElementById("serviceSelectorContainer");
      if (container) {
        container.outerHTML = `<div id="serviceSelectorContainer">${renderClientServiceSelector(selectedNow)}</div>`;
      }

      bindClientServiceGroupButtons();
      refreshClientDriverPanel();
      refreshClientPaymentPanel();
    });
  });
}

// Кнопка «ОК + договор»: одна, как была, или по кнопке на каждый центр сотрудника
// с несколькими центрами: договор у каждого центра свой.
function renderClientContractSubmitButtons(encounterMode = false) {
  const label = encounterMode ? "Сохранить + договор" : "ОК + договор";
  const centerNames = getContractCenterNames();
  if (!centerNames.length) {
    return `<button type="submit" class="ghost-button" name="clientSubmitAction" value="contract">${label}</button>`;
  }
  return centerNames
    .map(
      (centerName) =>
        `<button type="submit" class="ghost-button" name="clientSubmitAction" value="contract" data-contract-center="${escapeHtml(centerName)}">${label} ${escapeHtml(centerName)}</button>`,
    )
    .join("");
}

// Переключатель «Клиент в центрах»: у каждого центра своя клиентская база, а
// сотрудник с несколькими центрами может завести клиента сразу в обе.
function renderClientCenterPicker(centerNames, checkedNames) {
  return `
    <div class="client-center-picker" id="clientCenterPicker">
      <span class="client-center-picker__title">Клиент в центрах:</span>
      ${centerNames
        .map(
          (centerName) => `
        <label class="client-center-picker__item">
          <input type="checkbox" name="clientCenter" value="${escapeHtml(centerName)}" ${checkedNames.includes(centerName) ? "checked" : ""} />
          <span>${escapeHtml(centerName)}</span>
        </label>`,
        )
        .join("")}
    </div>
  `;
}

function openClientModal(clientId = null, options = {}) {
  const encounterMode = options && typeof options === "object" ? options.encounterMode === true : false;
  const providedClient = options && typeof options === "object" ? options.client || null : null;
  const cachedClient = clientId ? data.fullClientsById?.[String(clientId)] || null : null;
  const selectedClient = window.getSelectedClient?.();
  const editingClient = clientId
    ? [providedClient, cachedClient, selectedClient, ...(window.getClientPool?.() || []), ...(data.clients || [])]
        .find((client) => client && String(client.id) === String(clientId)) || null
    : null;
  const raw = editingClient ? editingClient.fullName : appState.clientSearch.trim();
  const parts = raw.split(/\s+/).filter(Boolean);
  const [lastName = "", firstName = "", middleName = ""] = parts;
  const sortedGroups = getActiveClientServiceGroups();
  const initialAddress = parseClientAddressSuggestion(
    editingClient?.registration ||
    editingClient?.rawApiClient?.registration_text ||
    editingClient?.rawApiClient?.address_text ||
    "",
  ) || {};
  const initialStreet = splitClientStreetType(initialAddress.street || "");

  if (!appState.clientServiceGroupFilter || !sortedGroups.some((group) => String(group.id) === String(appState.clientServiceGroupFilter))) {
    appState.clientServiceGroupFilter = sortedGroups.length ? String(sortedGroups[0].id) : "";
  }

  const initialVisit = !encounterMode && editingClient ? window.getCurrentVisitForClient?.(editingClient.id) : null;
  // Карточка, открытая со строки журнала, показывает все услуги клиента за этот
  // день в этом медцентре, хотя у каждой услуги своя строка журнала.
  const serviceGroup = !encounterMode && editingClient && Array.isArray(options?.serviceGroup)
    ? options.serviceGroup
    : null;
  const initialSelectedServices = encounterMode
    ? []
    : serviceGroup?.length
      ? Array.from(new Set(serviceGroup.flatMap((visit) => visit.serviceNames || [])))
      : (editingClient?.services || []);
  clientModalSelectedServices = new Set(initialSelectedServices);
  clientModalServiceDetails = serviceGroup?.length
    ? Object.assign({}, ...serviceGroup.map((visit) => visit.serviceDetails || {}))
    : { ...(initialVisit?.serviceDetails || {}) };
  // Открытая заново карточка показывает ровно те категории, ограничения и
  // показания, которые уже были выбраны для этого обращения.
  const initialDriverDetail = getStoredClientDriverDetail(initialSelectedServices);
  clientModalSubmitAction = "save";
  clientModalContractCenterName = "";
  const modalTitle = encounterMode
    ? "Новое обращение"
    : (editingClient ? "Изменить клиента" : "Новый клиент");
  const heroTitle = encounterMode
    ? "Новое обращение в журнале"
    : (editingClient ? "Обновление данных пациента" : "Новый пациент в журнале");
  const heroBadge = encounterMode
    ? "Обращение"
    : (editingClient ? "Редактирование" : "Создание");
  const primarySubmitLabel = encounterMode ? "Сохранить обращение" : "ОК";
  const defaultGender = editingClient?.gender || editingClient?.sex || editingClient?.rawApiClient?.sex || "";
  clientModalSexKey = resolveClientModalSexKey(defaultGender);
  const rawClientDocument = editingClient?.rawApiClient || {};
  const initialDocumentType =
    rawClientDocument.document_type ||
    String(editingClient?.document || "").split(" ").slice(0, 2).join(" ").trim() ||
    "";
  const resolvedInitialDocumentType = initialDocumentType || (editingClient ? "" : "Паспорт РФ");
  const documentTextMatch = String(editingClient?.document || "").match(/(\d{2}\s?\d{2})\s+(\d{6})/);
  const initialDocumentSeries = rawClientDocument.document_series || documentTextMatch?.[1] || "";
  const initialDocumentNumber = rawClientDocument.document_number || documentTextMatch?.[2] || "";
  const initialDocumentIssuedDate = rawClientDocument.document_issued_date
    ? (typeof formatApiDate === "function" ? formatApiDate(rawClientDocument.document_issued_date) : String(rawClientDocument.document_issued_date))
    : "";
  const initialDocumentIssuedBy =
    rawClientDocument.document_issued_by ||
    rawClientDocument.legacy_payload_json?.WhoGive ||
    rawClientDocument.legacy_payload_json?.["qdfMain.WhoGive"] ||
    editingClient?.documentIssuedBy ||
    "";
  const initialEmail = editingClient?.email || rawClientDocument.email || "";
  // Клиент из результатов поиска приходит без полиса. Пока полная карточка не
  // загружена, пустое поле не значит «полиса нет», и сохранение его не стирает.
  const knowsOmsPolicy = !editingClient || Object.hasOwn(rawClientDocument, "oms_policy");
  const initialOmsPolicy = rawClientDocument.oms_policy || "";
  const initialProfession =
    editingClient?.profession ||
    rawClientDocument.profession ||
    rawClientDocument.legacy_payload_json?.profession ||
    "";
  const initialWorkPlace =
    editingClient?.workPlace ||
    rawClientDocument.work_place ||
    rawClientDocument.legacy_payload_json?.work_place ||
    "";
  // Центры клиента. Если у открытого клиента они не известны, их не показываем и не
  // меняем: сохранение не должно переложить его в другую базу наугад.
  const centerChoiceNames = encounterMode ? [] : getClientCenterChoiceNames();
  // Центры берём из последнего списка с сервера: карточка в кэше могла устареть, если
  // их поменял другой сотрудник или сам сотрудник в этой же вкладке.
  const listedClient = editingClient
    ? (data.backendClients || []).find((client) => String(client.backendId || client.id) === String(editingClient.backendId || editingClient.id))
    : null;
  const knownClientCenterIds = editingClient ? (listedClient?.centerIds ?? editingClient.centerIds) : undefined;
  const showCenterChoice = centerChoiceNames.length > 1 && (!editingClient || Array.isArray(knownClientCenterIds));
  const getCenterIdByName = (centerName) =>
    Number(
      (data.centers || []).find(
        (center) => normalizeCenterLookupValue(center?.name) === normalizeCenterLookupValue(centerName),
      )?.id || 0,
    );
  const initialClientCenterNames = !editingClient
    ? [getWorkspaceCenterName()]
    : centerChoiceNames.filter((centerName) => (knownClientCenterIds || []).includes(getCenterIdByName(centerName)));
  const centerPickerHtml = showCenterChoice ? renderClientCenterPicker(centerChoiceNames, initialClientCenterNames) : "";

  openActionModal(
    modalTitle,
    `
      <form class="client-create-form" id="clientCreateForm">
        <div class="client-create-shell">
        <section class="client-create-section client-create-section--accent">
          <div class="client-create-section__head">
            <div>
              <span class="client-create-section__eyebrow">Карточка клиента</span>
              <strong>${heroTitle}</strong>
            </div>
            <span class="client-create-section__badge">${heroBadge}</span>
          </div>
        ${centerPickerHtml}
        <div class="client-create-grid client-create-grid--names">
          <label class="field">
            <span>Фамилия</span>
            <input name="lastName" value="${escapeHtml(lastName)}" autocapitalize="words" />
          </label>
          <label class="field">
            <span>Имя</span>
            <input name="firstName" value="${escapeHtml(firstName)}" autocapitalize="words" />
          </label>
          <label class="field">
            <span>Отчество</span>
            <input name="middleName" value="${escapeHtml(middleName)}" autocapitalize="words" />
          </label>
          <label class="field">
            <span>Пол</span>
            <select name="gender">
              <option value="" ${defaultGender ? "" : "selected"}></option>
              <option ${defaultGender === "муж" || defaultGender === "M" ? "selected" : ""}>муж</option>
              <option ${defaultGender === "жен" || defaultGender === "F" ? "selected" : ""}>жен</option>
            </select>
          </label>
        </div>

        <div class="client-create-grid client-create-grid--personal">
          <label class="field">
            <span>Дата рождения</span>
            <input name="birthDate" data-date-mask value="${escapeHtml(editingClient?.birthDate || "")}" />
          </label>
          <label class="field">
            <span>Гражданство</span>
            <input name="citizenship" maxlength="255" value="${escapeHtml(editingClient?.rawApiClient?.citizenship || editingClient?.citizenship || "")}" />
          </label>
          <label class="field">
            <span>Из какой страны прибыл</span>
            <input name="arrivalCountry" maxlength="255" value="${escapeHtml(editingClient?.rawApiClient?.arrival_country || editingClient?.arrivalCountry || "")}" />
          </label>
        </div>

        </section>

        <section class="client-create-section">
          <div class="client-create-section__head">
            <div>
              <span class="client-create-section__eyebrow">Документы и адрес</span>
              <strong>Идентификация пациента</strong>
            </div>
          </div>
        <div class="client-create-grid client-create-grid--document">
          <label class="field">
            <span>Документ</span>
            <select name="documentType">
              <option value="" ${resolvedInitialDocumentType ? "" : "selected"}></option>
              <option ${resolvedInitialDocumentType === "Паспорт РФ" ? "selected" : ""}>Паспорт РФ</option>
              <option ${resolvedInitialDocumentType === "Другое" ? "selected" : ""}>Другое</option>
            </select>
          </label>
          <label class="field">
            <span>Серия</span>
            <input name="passportSeries" value="${escapeHtml(initialDocumentSeries)}" />
          </label>
          <label class="field">
            <span>Номер</span>
            <input name="passportNumber" value="${escapeHtml(initialDocumentNumber)}" />
          </label>
          <label class="field">
            <span>Дата выдачи</span>
            <input name="passportDate" data-date-mask value="${escapeHtml(initialDocumentIssuedDate)}" />
          </label>
          <label class="field field--wide">
            <span>Кем выдан</span>
            <input name="issuedBy" value="${escapeHtml(initialDocumentIssuedBy)}" list="clientIssuedBySuggestions" />
          </label>
        </div>

        <div class="client-create-grid client-create-grid--address">
          ${renderClientAddressDatalists()}
          <label class="field">
            <span>Страна</span>
            <input name="country" value="${escapeHtml(initialAddress.country || (!editingClient ? CLIENT_DEFAULT_COUNTRY : ""))}" />
          </label>
          <label class="field">
            <span>Субъект РФ</span>
            <input name="subject" value="${escapeHtml(initialAddress.subject || "")}" list="clientSubjectSuggestions" />
          </label>
          <label class="field">
            <span>Район</span>
            <input name="district" value="${escapeHtml(initialAddress.district || "")}" list="clientDistrictSuggestions" />
          </label>
          <label class="field">
            <span>Город</span>
            <input name="city" value="${escapeHtml(initialAddress.city || "")}" list="clientCitySuggestions" autocomplete="off" />
          </label>
          <label class="field">
            <span>Тип улицы</span>
            <select name="streetType">
              <option value="">—</option>
              ${CLIENT_STREET_TYPE_OPTIONS.map(([value, label]) => `<option value="${escapeHtml(value)}" ${initialStreet.type === value ? "selected" : ""}>${escapeHtml(label)}</option>`).join("")}
            </select>
          </label>
          <label class="field">
            <span>Улица</span>
            <input name="street" value="${escapeHtml(initialStreet.name)}" list="clientStreetSuggestions" />
          </label>
          <label class="field">
            <span>Дом</span>
            <input name="house" value="${escapeHtml(initialAddress.house || "")}" />
          </label>
          <label class="field">
            <span>Корпус</span>
            <input name="building" value="${escapeHtml(initialAddress.building || "")}" />
          </label>
          <label class="field">
            <span>Кв.</span>
            <input name="flat" value="${escapeHtml(initialAddress.flat || "")}" />
          </label>
        </div>

        </section>

        <section class="client-create-section">
          <div class="client-create-section__head">
            <div>
              <span class="client-create-section__eyebrow">Контакты и работа</span>
              <strong>Связь и контекст пациента</strong>
            </div>
          </div>
        <div class="client-create-grid client-create-grid--contacts">
          <label class="field">
            <span>Телефон</span>
            <input name="phone" value="${escapeHtml(editingClient ? editingClient.phone || "" : "+7 ")}" />
          </label>
          <label class="field">
            <span>E-mail</span>
            <input name="email" value="${escapeHtml(initialEmail)}" />
          </label>
          <label class="field">
            <span>СНИЛС</span>
            <input name="snils" value="${escapeHtml(editingClient?.snils || "")}" />
          </label>
          <label class="field">
            <span>Полис ОМС</span>
            <input name="omsPolicy" maxlength="30" value="${escapeHtml(initialOmsPolicy)}" />
          </label>
        </div>

        <div class="client-create-grid client-create-grid--contacts">
          <label class="field">
            <span>Агент</span>
            <input name="agent" value="${escapeHtml(editingClient?.agent || "")}" list="clientAgentSuggestions" />
          </label>
          <label class="field">
            <span>Должность</span>
            <input name="profession" value="${escapeHtml(initialProfession)}" list="clientProfessionSuggestions" />
          </label>
          <label class="field">
            <span>Место работы</span>
            <input name="workPlace" value="${escapeHtml(initialWorkPlace)}" list="clientWorkPlaceSuggestions" />
          </label>
        </div>

        <label class="field">
          <span>Комментарий</span>
          <textarea name="comment" rows="2">${escapeHtml(encounterMode ? "" : (editingClient?.note || ""))}</textarea>
        </label>

        </section>

        <section class="client-create-section">
          <div class="client-create-section__head">
            <div>
              <span class="client-create-section__eyebrow">Услуги и оформление</span>
              <strong>Выбор сценария обслуживания</strong>
            </div>
          </div>
        ${encounterMode ? '<p class="muted">Данные пациента взяты из его карточки и здесь не изменяются. Каждая выбранная услуга будет сохранена отдельной строкой обращения.</p>' : ""}
        <div id="serviceSelectorContainer">
          ${renderClientServiceSelector(initialSelectedServices)}
        </div>
        <div id="clientDriverPanelContainer">
          ${renderClientDriverClassicPanel(initialSelectedServices, initialDriverDetail, false)}
        </div>
        <div id="clientPaymentContainer">
          ${renderClientPaymentRows(initialSelectedServices)}
        </div>

        </section>

        <div class="client-create-actions">
          <button type="button" class="ghost-button" id="cancelClientCreate">Отмена</button>
          ${renderClientContractSubmitButtons(encounterMode)}
          <button type="submit" class="primary-button">${primarySubmitLabel}</button>
        </div>
        </div>
      </form>
    `,
  );

  const form = document.getElementById("clientCreateForm");
  const cancel = document.getElementById("cancelClientCreate");
  const contractSubmitButtons = form?.querySelectorAll('[name="clientSubmitAction"][value="contract"]') || [];
  const defaultSubmitButton = form?.querySelector('.primary-button[type="submit"], .primary-button:not([type])');

  if (form) {
    attachDateMask(form);
    form.querySelectorAll(".field").forEach((field) => {
      if (!field.querySelector("input, select, textarea")) field.remove();
    });
    if (encounterMode) {
      const serviceSection = form.querySelector("#serviceSelectorContainer")?.closest(".client-create-section");
      form.querySelectorAll(".client-create-section").forEach((section) => {
        if (section === serviceSection) return;
        section.querySelectorAll("input, select, textarea").forEach((field) => {
          if (field.name === "comment") return;
          if (field.tagName === "SELECT") {
            field.disabled = true;
          } else {
            field.readOnly = true;
          }
          field.setAttribute("aria-readonly", "true");
          field.title = "Изменить эти данные можно в карточке пациента";
        });
      });
    }
    bindClientNameCapitalization(form);
    bindClientAddressAutocomplete(form, { defaultCountry: Boolean(editingClient) });
    form.elements.gender?.addEventListener("change", () => {
      clientModalSexKey = resolveClientModalSexKey(form.elements.gender?.value);
      const selectedNow = getClientModalSelectedServicesFromDom();
      const container = document.getElementById("serviceSelectorContainer");
      if (container) {
        container.outerHTML = `<div id="serviceSelectorContainer">${renderClientServiceSelector(selectedNow)}</div>`;
        bindClientServiceGroupButtons();
      }
    });

    form.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) {
        return;
      }

      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      if (target.tagName === "TEXTAREA" || target.tagName === "BUTTON") return;
      if (target.closest("#serviceSelectorContainer, #clientDriverPanelContainer, #clientPaymentContainer")) return;

      const focusableFields = Array.from(
        form.querySelectorAll(
          'input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled])',
        ),
      ).filter((element) => {
        if (!(element instanceof HTMLElement)) return false;
        if (element.tagName === "TEXTAREA") return false;
        if (element.closest("#serviceSelectorContainer, #clientDriverPanelContainer, #clientPaymentContainer")) {
          return false;
        }
        return element.offsetParent !== null;
      });

      const currentIndex = focusableFields.indexOf(target);
      if (currentIndex < 0) return;

      event.preventDefault();
      const nextField = focusableFields[currentIndex + 1];
      if (nextField instanceof HTMLElement) {
        nextField.focus();
        if (typeof nextField.select === "function" && nextField.tagName === "INPUT") {
          nextField.select();
        }
      }
    });
  }

  bindClientServiceGroupButtons();
  bindClientDriverCategoryCheckboxes();
  bindClientPaymentRows();

  cancel?.addEventListener("click", () => {
    actionModal.classList.add("hidden");
  });

  contractSubmitButtons.forEach((contractSubmitButton) => {
    contractSubmitButton.addEventListener("click", () => {
      clientModalSubmitAction = "contract";
      clientModalContractCenterName = contractSubmitButton.dataset.contractCenter || "";
    });
  });

  defaultSubmitButton?.addEventListener("click", () => {
    clientModalSubmitAction = "save";
    clientModalContractCenterName = "";
  });

  form?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const shouldOpenContract = clientModalSubmitAction === "contract" || event.submitter?.value === "contract";
    const formData = new FormData(form);
    ["lastName", "firstName", "middleName"].forEach((fieldName) => {
      formData.set(fieldName, formatClientNameInputValue(formData.get(fieldName)));
    });
    const birthDateText = String(formData.get("birthDate") || "").trim();
    const passportDateText = String(formData.get("passportDate") || "").trim();
    const birthDateIso = window.parseRuDateToIso?.(birthDateText, "") || "";
    const passportDateIso = window.parseRuDateToIso?.(passportDateText, "") || "";
    const invalidDateField = birthDateText && !birthDateIso
      ? { name: "birthDate", label: "дату рождения" }
      : passportDateText && !passportDateIso
        ? { name: "passportDate", label: "дату выдачи документа" }
        : null;
    if (invalidDateField) {
      const input = form.elements.namedItem(invalidDateField.name);
      input?.focus?.();
      showToast(`Проверьте ${invalidDateField.label}: нужна существующая дата в формате ДД.ММ.ГГГГ`);
      return;
    }
    const selectedCenterNames = showCenterChoice
      ? Array.from(form.querySelectorAll('input[name="clientCenter"]:checked'), (input) => input.value)
      : [];
    if (showCenterChoice && !selectedCenterNames.length) {
      showToast("Отметьте хотя бы один медцентр клиента");
      return;
    }
    const encounterDateText = String(
      editingClient?.encounterDate || editingClient?.lastVisit || formatDateTime(new Date()),
    ).trim();
    const center = getWorkspaceCenterName();
    const fullName = [formData.get("lastName"), formData.get("firstName"), formData.get("middleName")]
      .map((value) => String(value || "").trim())
      .filter(Boolean)
      .join(" ");
    const selectedServiceValues = getClientModalSelectedServicesFromDom()
      .map((value) => String(value).trim())
      .filter(Boolean);
    const selectedServiceIds = getClientServiceIdsByNames(selectedServiceValues);
    const serviceDetails = buildClientServiceDetails(selectedServiceValues);
    const paymentSummary = getClientVisitPaymentSummary(selectedServiceValues, serviceDetails, formData.get("comment"));
    const visitAmount = window.calculateVisitAmountByIds
      ? window.calculateVisitAmountByIds(selectedServiceIds, serviceDetails)
      : window.calculateVisitAmount?.(selectedServiceValues);
    const submittedGender = encounterMode
      ? (editingClient?.gender || editingClient?.sex || editingClient?.rawApiClient?.sex || "")
      : formData.get("gender");
    const normalizedGender = String(submittedGender || "").toLowerCase();
    const formSex = normalizedGender === "f" || normalizedGender.startsWith("ж") ? "F" : "M";
    const omsPolicy = String(formData.get("omsPolicy") || "").trim();
    const streetValue = composeClientStreet(formData.get("streetType"), formData.get("street"));

    const isCreated = !editingClient;

    let targetClient =
      editingClient ||
      {
        id: `draft-${Date.now()}`,
        patientNumber: "",
      };

    if (!encounterMode) Object.assign(targetClient, {
      fullName: fullName || "Новый клиент",
      birthDate: String(formData.get("birthDate") || "").trim(),
      citizenship: String(formData.get("citizenship") || "").trim(),
      arrivalCountry: String(formData.get("arrivalCountry") || "").trim(),
      sex: formSex,
      gender: formSex,
      phone: String(formData.get("phone") || "").trim(),
      profession: String(formData.get("profession") || "").trim(),
      workPlace: String(formData.get("workPlace") || "").trim(),
      center: editingClient?.center || center,
      document: [
        String(formData.get("documentType") || "").trim(),
        String(formData.get("passportSeries") || "").trim(),
        String(formData.get("passportNumber") || "").trim(),
      ]
        .filter(Boolean)
        .join(" "),
      snils: String(formData.get("snils") || "").trim(),
      agent: String(formData.get("agent") || "").trim(),
      note:
        String(formData.get("comment") || "").trim() ||
        (String(formData.get("city") || "").trim() || streetValue
          ? `Адрес: ${String(formData.get("city") || "").trim()}, ${streetValue}`.trim()
          : ""),
      encounterDate: encounterDateText,
      lastVisit: encounterDateText,
      services: selectedServiceValues,
    });

    try {
      const addressText = [
        formData.get("country"),
        formData.get("subject"),
        withClientDistrictWord(formData.get("district")),
        formData.get("city"),
        streetValue,
        withClientAddressMarker(formData.get("house"), "д.", "house"),
        withClientAddressMarker(formData.get("building"), "корп.", "body"),
        withClientAddressMarker(formData.get("flat"), "кв.", "apartment"),
      ]
        .map((value) => String(value || "").trim())
        .filter(Boolean)
        .join(", ");
      saveClientAddressSuggestion({
        subject: formData.get("subject"),
        district: formData.get("district"),
        city: formData.get("city"),
        street: splitClientStreetType(streetValue).name,
      });
      saveClientStreetDistrict({
        city: formData.get("city"),
        streetType: splitClientStreetType(streetValue).type,
        street: splitClientStreetType(streetValue).name,
        district: formData.get("district"),
      });
      saveClientIssuedBySuggestion(formData.get("issuedBy"));
      rememberClientRecentFields({
        documentType: formData.get("documentType"),
        issuedBy: formData.get("issuedBy"),
        country: formData.get("country"),
        subject: formData.get("subject"),
        district: formData.get("district"),
        city: formData.get("city"),
        street: splitClientStreetType(streetValue).name,
        agent: formData.get("agent"),
        profession: formData.get("profession"),
        workPlace: formData.get("workPlace"),
      });
      if (!encounterMode) {
        const backendId = editingClient?.backendId || (editingClient?.rawApiClient ? editingClient.id : null);
        if (!window.apiRequest) throw new Error("Backend API недоступен");
        // Новый клиент попадает в выбранные центры (без выбора — в рабочий). У
        // существующего центры меняются, только если их отметили иначе, и только
        // среди тех, что сотрудник вправе менять: остальные остаются как были.
        let centerIdsPayload = {};
        if (!backendId) {
          const newClientCenterNames = showCenterChoice ? selectedCenterNames : [getWorkspaceCenterName()];
          centerIdsPayload = { center_ids: await Promise.all(newClientCenterNames.map(resolveCenterIdByName)) };
        } else if (showCenterChoice) {
          const selectedIds = await Promise.all(selectedCenterNames.map(resolveCenterIdByName));
          const manageableIds = await Promise.all(centerChoiceNames.map(resolveCenterIdByName));
          // Центры берём с сервера: карточка могла устареть, и тогда центр, которым
          // сотрудник не управляет, пропал бы при сохранении.
          const serverClient = await window.apiRequest?.(`/clients/${backendId}`);
          const knownIds = Array.isArray(serverClient?.center_ids) ? serverClient.center_ids : knownClientCenterIds;
          const untouchedIds = knownIds.filter((centerId) => !manageableIds.includes(centerId));
          const nextCenterIds = [...new Set([...untouchedIds, ...selectedIds])].sort((a, b) => a - b);
          const currentCenterIds = [...knownIds].sort((a, b) => a - b);
          if (nextCenterIds.join(",") !== currentCenterIds.join(",")) centerIdsPayload = { center_ids: nextCenterIds };
        }
        const savedClient = await window.apiRequest?.(backendId ? `/clients/${backendId}` : "/clients", {
        method: backendId ? "PUT" : "POST",
        body: JSON.stringify({
          ...centerIdsPayload,
          last_name: String(formData.get("lastName") || "").trim() || "Без фамилии",
          first_name: String(formData.get("firstName") || "").trim() || "Без имени",
          middle_name: String(formData.get("middleName") || "").trim() || null,
          birth_date: birthDateIso || "1900-01-01",
          citizenship: String(formData.get("citizenship") || "").trim() || null,
          arrival_country: String(formData.get("arrivalCountry") || "").trim() || null,
          sex: formSex,
          phone: String(formData.get("phone") || "").trim() || null,
          email: String(formData.get("email") || "").trim() || null,
          document_type: String(formData.get("documentType") || "").trim() || null,
          document_series: String(formData.get("passportSeries") || "").trim() || null,
          document_number: String(formData.get("passportNumber") || "").trim() || null,
          document_issued_by: String(formData.get("issuedBy") || "").trim() || null,
          document_issued_date: passportDateIso || null,
          snils: String(formData.get("snils") || "").trim() || null,
          ...(knowsOmsPolicy || omsPolicy ? { oms_policy: omsPolicy || null } : {}),
          address_text: addressText || null,
          profession: String(formData.get("profession") || "").trim() || null,
          work_place: String(formData.get("workPlace") || "").trim() || null,
          encounter_date_text: encounterDateText || null,
          notes: String(formData.get("comment") || "").trim() || null,
          registration_text: addressText || null,
          legacy_payload_json: {
            source: "demo-client-modal",
            services: selectedServiceValues,
            agent: String(formData.get("agent") || "").trim() || null,
            profession: String(formData.get("profession") || "").trim() || null,
            work_place: String(formData.get("workPlace") || "").trim() || null,
          },
        }),
      });
        if (savedClient) {
          const savedMapped = window.upsertClientInMemory?.(savedClient);
          if (savedMapped) {
            Object.assign(savedMapped, {
            ...targetClient,
            centerIds: savedMapped.centerIds,
            id: savedClient.id,
            backendId: savedClient.id,
            patientNumber: savedClient.patient_number,
            cardNumber: savedClient.card_number || targetClient.cardNumber || (savedClient.patient_number ? String(savedClient.patient_number).padStart(7, "0") : ""),
            agent: String(formData.get("agent") || "").trim() || savedMapped.agent || "",
            profession: String(formData.get("profession") || "").trim() || savedMapped.profession || "",
            workPlace: String(formData.get("workPlace") || "").trim() || savedMapped.workPlace || "",
            sex: savedClient.sex || formSex,
            gender: savedClient.sex || formSex,
            rawApiClient: savedClient,
          });
            targetClient = savedMapped;
            targetClient = window.showClientInDashboardResults?.(targetClient, {
              resetSearch: isCreated,
              refresh: false,
            }) || targetClient;
          }
        }
      }
    } catch (error) {
      console.warn("Client backend save failed", error);
      showToast(window.humanizeApiError?.(error, "Backend не сохранил клиента") || "Backend не сохранил клиента");
      return;
    }

    if (isCreated && !data.clients.some((client) => String(client.id) === String(targetClient.id))) {
      targetClient.__demoCreated = true;
      data.clients.unshift(targetClient);
    }

    appState.selectedClientId = targetClient.id;
    appState.clientSearch = isCreated ? "" : targetClient.fullName || fullName;
    data.backendSearch = appState.clientSearch.trim();
    if (!encounterMode) window.markClientChanged?.(targetClient, isCreated);

    let createdVisits = [];
    let currentVisit = null;
    // Группа загружена при открытии карточки. Пустая значит, что обращений у
    // клиента нет, и выбранные услуги заводятся как у нового клиента.
    const shouldSplitIntoServiceEncounters =
      (isCreated || encounterMode || (Array.isArray(serviceGroup) && !serviceGroup.length)) &&
      selectedServiceValues.length > 0;

    if (encounterMode && !selectedServiceValues.length) {
      showToast("Выберите хотя бы одну услугу");
      return;
    }

    if (shouldSplitIntoServiceEncounters) {
      const serviceDrafts = buildClientServiceDrafts(
        getClientServiceItemsByNames(selectedServiceValues),
        serviceDetails,
        formSex,
        formData.get("comment"),
      );

      try {
        createdVisits = await window.createVisitsForClientByServices?.(targetClient, serviceDrafts) || [];
      } catch (error) {
        console.warn("Failed to create encounters by services", error);
        showToast(window.humanizeApiError?.(error, "Не удалось создать обращения") || "Не удалось создать обращения");
        return;
      }
      if (createdVisits.length !== serviceDrafts.length) {
        showToast("Backend не сохранил все выбранные услуги");
        return;
      }
      // До обновления таблицы, иначе она покажет старое примечание.
      if (encounterMode) await saveClientNoteFromVisitComment(targetClient, formData.get("comment"));
      currentVisit = createdVisits[0] || null;
      await window.loadDashboardDoctorStatuses?.(
        createdVisits.map((visit) => ({ ...targetClient, encounterId: visit.backendId })),
        { render: false },
      );
      await window.refreshDashboardEncounterRows?.();
    } else if (serviceGroup?.length) {
      let savedGroup;
      try {
        savedGroup = await saveClientServiceGroup(targetClient, serviceGroup, {
          selectedServiceValues,
          serviceDetails,
          clientSex: formSex,
          baseComment: formData.get("comment"),
        });
      } catch (error) {
        console.warn("Failed to save the client's service group", error);
        showToast(window.humanizeApiError?.(error, "Не удалось сохранить услуги") || "Не удалось сохранить услуги");
        return;
      }
      createdVisits = savedGroup.createdVisits;
      const touchedEncounterIds = [...savedGroup.savedVisits, ...createdVisits]
        .map((visit) => visit.backendId)
        .filter(Boolean);
      await window.loadClientServiceGroup?.(targetClient, initialVisit?.backendId || null);
      currentVisit = window.getCurrentVisitForClient?.(targetClient.id) || null;
      if (touchedEncounterIds.length) {
        await window.loadDashboardDoctorStatuses?.(
          touchedEncounterIds.map((encounterId) => ({ ...targetClient, encounterId })),
          { render: false },
        );
      }
      await window.refreshDashboardEncounterRows?.();
      window.persistDemoState?.();
    } else {
      const shouldCreateOrUpdateVisit = isCreated || selectedServiceValues.length;
      currentVisit = shouldCreateOrUpdateVisit
        ? window.createVisitForClientIfNeeded?.(targetClient.id, {
            serviceNames: selectedServiceValues,
            serviceIds: selectedServiceIds,
            serviceDetails,
            clientSex: formSex,
            amount: visitAmount,
            paymentType: paymentSummary.paymentType,
            comment: paymentSummary.comment,
          })
        : window.getCurrentVisitForClient?.(targetClient.id);
    }

    if (!shouldSplitIntoServiceEncounters && !serviceGroup?.length && currentVisit && currentVisit.status !== "closed") {
      const visitPatch = {
        serviceNames: selectedServiceValues,
        serviceIds: selectedServiceIds,
        serviceDetails,
        clientSex: formSex,
        amount: visitAmount ?? currentVisit.amount,
        paymentType: paymentSummary.paymentType,
        comment: paymentSummary.comment,
      };
      const syncedVisit = isCreated
        ? Object.assign(currentVisit, visitPatch)
        : window.updateVisit?.(currentVisit.id, visitPatch);
      const effectiveVisit = syncedVisit || Object.assign(currentVisit, visitPatch);
      const effectiveEncounterDate = String(effectiveVisit?.visitDate || encounterDateText || "").trim();
      if (effectiveEncounterDate) {
        targetClient.encounterDate = effectiveEncounterDate;
        targetClient.lastVisit = effectiveEncounterDate;
        if (targetClient.rawApiClient) {
          targetClient.rawApiClient.encounter_date_text = effectiveEncounterDate;
        }
      }
      const backendSyncedVisit = await window.syncVisitToBackend?.(effectiveVisit, targetClient);
      if (backendSyncedVisit?.backendId) {
        effectiveVisit.backendId = backendSyncedVisit.backendId;
      }
      await window.ensureRequiredDoctorExamsForVisit?.(targetClient, effectiveVisit, { syncToBackend: Boolean(effectiveVisit?.backendId) });
      await window.loadDashboardDoctorStatuses?.([targetClient], { render: true });
      targetClient = window.showClientInDashboardResults?.(targetClient, {
        resetSearch: false,
        refresh: true,
      }) || targetClient;
      window.persistDemoState?.();
    }

    actionModal.classList.add("hidden");
    // После сохранения оператор возвращается на чистую Главную, как по кнопке меню.
    appState.page = "dashboard";
    if (shouldOpenContract) {
      renderApp();
      // Договор один на все услуги дня: backend сам соберёт их со всех строк журнала.
      // Клиента договор берёт из выделения, поэтому Главную очищаем только после него.
      const contractCenterName = event.submitter?.dataset?.contractCenter || clientModalContractCenterName;
      await window.openDemoDocument?.("contract", {
        autoOpenFile: true,
        ...(contractCenterName ? { templateCenterName: contractCenterName } : {}),
      });
      window.resetDashboardClientSelection?.();
      return;
    }
    window.resetDashboardClientSelection?.();
    showToast(
      createdVisits.length > 1
        ? `Сохранено обращений: ${createdVisits.length}`
        : encounterMode
          ? "Обращение сохранено"
          : (editingClient ? `Клиент ${fullName || "клиент"} обновлен` : `Клиент ${fullName || "Новый клиент"} добавлен`),
    );
  });
}

window.openClientModal = openClientModal;
window.renderClientServiceSelector = renderClientServiceSelector;
