import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// График работы (work-schedule.js): таблица месяца, правка дня, отпуск и больничный, «Установить смену»
// (день цикла с календарем), статистика план-факт и печать. Чистые функции берутся из файла как есть; права и подключение
// проверяются по app.js и index.html, потому что модуль работает только вместе с ними.

const testDir = dirname(fileURLToPath(import.meta.url));
const demoDir = resolve(testDir, "../public/demo");
const scheduleSource = readFileSync(resolve(demoDir, "work-schedule.js"), "utf8");
// Список отметок рисует вместе с модулем статуса: даты, время и длительность берутся оттуда.
const statusSource = readFileSync(resolve(demoDir, "work-status.js"), "utf8");
const appSource = readFileSync(resolve(demoDir, "app.js"), "utf8");
const indexSource = readFileSync(resolve(demoDir, "index.html"), "utf8");
const stylesSource = readFileSync(resolve(demoDir, "styles.css"), "utf8");

function extractFunction(name) {
  const start = appSource.search(new RegExp(`(async )?function ${name}\\(`));
  assert.ok(start >= 0, `Не найдена функция ${name}`);
  let depth = 0;
  for (let index = appSource.indexOf("{", appSource.indexOf(")", start)); index < appSource.length; index += 1) {
    if (appSource[index] === "{") depth += 1;
    if (appSource[index] === "}") {
      depth -= 1;
      if (depth === 0) return appSource.slice(start, index + 1);
    }
  }
  assert.fail(`Не удалось вырезать функцию ${name}`);
}

// Модуль с настоящим canViewWorkSchedule из app.js: права в тестах те же, что в программе.
function loadSchedule(roleCode = "admin", userId = null) {
  const appState = { auth: { roleCode, userId } };
  const canViewWorkSchedule = new Function(
    "appState",
    `${extractFunction("canViewWorkSchedule")}\nreturn canViewWorkSchedule;`,
  )(appState);
  return new Function(
    "appState",
    "canViewWorkSchedule",
    `${scheduleSource}
${statusSource}
return {
  appState, wsState, wsCanEdit, wsCanOpen, wsDayValuesToRequest, wsAbsenceRequest, wsFactItemsFromValues,
  wsIsPastMonth, wsCreateResultText, wsShiftMonth, wsFormatDateLabel, wsIsWeekend, buildWsHoursChart, wsCellContent,
  wsEscape, renderWorkScheduleContent, wsRenderCenterTabs, wsWithCenter, wsCenterQuery, wsConflictText, wsStatsKey,
  wsStatsReady, wsCanSeeMoney, wsMonthReportHtml, wsRenderMarksTable, wsStatsListing,
  wsCycleParts, wsCycleDayLabel, wsCycleOptions, wsCycleAnchor, wsCycleRequest, wsCyclePreview, wsCycleWeekSummary,
  wsCycleModalHtml, wsCycleInitialDay, wsDateKey,
};`,
  )(appState, canViewWorkSchedule);
}

// Модуль админа с заглушками app.js: запросы, окна и сообщения записываются, чтобы проверить путь целиком.
// Таблица месяца приходит за тот месяц, что назван в запросе; «Создать график» отвечает созданными сменами.
function loadScheduleWithApi({ fail = null } = {}) {
  const calls = [];
  const toasts = [];
  const modals = [];
  const appState = { auth: { roleCode: "admin", userId: null } };
  const apiRequest = async (path, options = {}) => {
    calls.push({ path, method: options.method || "GET", body: options.body });
    if (fail && fail(path)) throw new Error("ошибка сервера");
    const month = /^\/work-schedule\/month\?year=(\d+)&month=(\d+)/.exec(path);
    if (month) return sampleGrid({ year: Number(month[1]), month: Number(month[2]) });
    if (path === "/work-schedule/month/generate") return { created: 22, users_without_start: ["Борис"] };
    return { changed: 1 };
  };
  const module = new Function(
    "appState",
    "canViewWorkSchedule",
    "window",
    "apiRequest",
    "showToast",
    "renderApp",
    "humanizeApiError",
    "openActionModal",
    "closeActionModal",
    "actionModalContent",
    `${scheduleSource}
return {
  wsState, wsCellClick, wsSubmitCycleDay, wsStartCycle, wsCreateSchedule, wsToggleEdit, wsSetMonth, wsSelectUser,
  wsShiftMonth, wsDateKey, wsFormatDateLabel, renderWorkScheduleContent,
};`,
  )(
    appState,
    () => true,
    {},
    apiRequest,
    (text) => toasts.push(text),
    () => {},
    (error, fallback) => `${fallback}: ${error.message}`,
    (title, html, className) => modals.push({ title, html, className }),
    () => modals.push({ closed: true }),
    null,
  );
  return { ...module, calls, toasts, modals };
}

// Админ в режиме «Редактировать» открытого месяца (по умолчанию текущего) ставит смену цикла Анне (строка 1).
function pickCycle(schedule, { year, month } = currentMonth()) {
  Object.assign(schedule.wsState, {
    grid: sampleGrid({ year, month }),
    centerId: 1,
    year,
    month,
    mode: "edit",
    selectedUserId: 1,
    cycleUserId: 1,
  });
  return { year, month };
}

function nextMonth() {
  const { year, month } = currentMonth();
  return month === 12 ? { year: year + 1, month: 1 } : { year, month: month + 1 };
}

function previousMonth() {
  const { year, month } = currentMonth();
  return month === 1 ? { year: year - 1, month: 12 } : { year, month: month - 1 };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

function currentMonth() {
  const now = new Date();
  return { year: now.getFullYear(), month: now.getMonth() + 1 };
}

test("прошлый месяц закрыт: раньше текущего, через год тоже; текущий и будущие открыты", () => {
  const { wsIsPastMonth } = loadSchedule();
  const today = { year: 2026, month: 12, day: 5 };
  assert.equal(wsIsPastMonth(2026, 11, today), true);
  assert.equal(wsIsPastMonth(2025, 12, today), true);
  assert.equal(wsIsPastMonth(2026, 12, today), false, "текущий месяц открыт");
  assert.equal(wsIsPastMonth(2027, 1, today), false, "следующий месяц открыт");
});

test("«Создать график» строит тот месяц, что открыт: текущий — его, следующий — его", async () => {
  for (const target of [currentMonth(), nextMonth()]) {
    const schedule = loadScheduleWithApi();
    pickCycle(schedule, target);
    schedule.wsState.cycleUserId = null;
    await schedule.wsCreateSchedule();
    assert.deepEqual(schedule.calls[0], {
      path: "/work-schedule/month/generate",
      method: "POST",
      body: { year: target.year, month: target.month, center_id: 1 },
    });
    assert.match(schedule.calls[1].path, new RegExp(`^/work-schedule/month\\?year=${target.year}&month=${target.month}&center_id=1$`));
    assert.equal(schedule.wsState.year, target.year, "открытый месяц не меняется");
    assert.equal(schedule.wsState.month, target.month);
    assert.equal(schedule.wsState.mode, "edit", "правка не выключается");
    assert.equal(schedule.wsState.selectedUserId, 1, "выбор сотрудника остается");
    assert.match(schedule.toasts[0], /^График Медцентр А на \S+ \d{4} создан: смен 22\./);
    assert.match(schedule.toasts[0], /Цикл не задан: Борис\. Выберите сотрудника и нажмите «Установить смену»\./);
  }
});

test("«Создать график» в прошлом месяце: кнопка выключена, запроса нет", async () => {
  const schedule = loadScheduleWithApi();
  const past = previousMonth();
  Object.assign(schedule.wsState, { grid: sampleGrid(past), centerId: 1, ...past, mode: "view" });
  const html = schedule.renderWorkScheduleContent();
  assert.match(html, /<button class="primary-button" type="button" data-ws-create disabled title="Прошлый месяц закрыт: график создается на текущий или будущий месяц">Создать график на /);
  assert.match(html, /Прошлый месяц закрыт: смены в нем не меняются\. «Редактировать» откроет текущий месяц\./);
  await schedule.wsCreateSchedule();
  assert.equal(schedule.calls.length, 0);
  assert.deepEqual(schedule.toasts, ["Прошлый месяц закрыт: график создается на текущий или будущий месяц."]);
});

test("сообщение «Создать график»: месяц и медцентр, без новых смен — так и сказано", () => {
  const { wsCreateResultText } = loadSchedule();
  const december = { year: 2026, month: 12 };
  assert.equal(wsCreateResultText({ created: 5, users_without_start: [] }, december, "Мед-Авто"), "График Мед-Авто на декабрь 2026 создан: смен 5.");
  assert.equal(
    wsCreateResultText({ created: 0, users_without_start: [] }, december, ""),
    "График на декабрь 2026: новых смен нет, заполненные дни не меняются.",
  );
  assert.match(
    wsCreateResultText({ created: 0, users_without_start: ["Анна", "Борис"] }, december, ""),
    /Цикл не задан: Анна, Борис\./,
  );
});

test("переход между месяцами через год не ломается", () => {
  const { wsShiftMonth } = loadSchedule();
  assert.deepEqual(wsShiftMonth(2026, 12, 1), { year: 2027, month: 1 });
  assert.deepEqual(wsShiftMonth(2027, 1, -1), { year: 2026, month: 12 });
});

test("даты в тексте — в родительном падеже: «6 ноября 2026»", () => {
  const { wsFormatDateLabel } = loadSchedule();
  assert.equal(wsFormatDateLabel("2026-11-06"), "6 ноября 2026");
  assert.equal(wsFormatDateLabel("2026-03-01"), "1 марта 2026");
  assert.equal(wsFormatDateLabel("2026-05-09"), "9 мая 2026");
  assert.equal(wsFormatDateLabel("2026-08-15"), "15 августа 2026");
});

test("выходные — суббота и воскресенье", () => {
  const { wsIsWeekend } = loadSchedule();
  assert.equal(wsIsWeekend(2026, 11, 1), true);
  assert.equal(wsIsWeekend(2026, 11, 2), false);
  assert.equal(wsIsWeekend(2026, 11, 7), true);
});

test("день: смена со временем (в том числе ночная), отгул, очистка; без времени смена не сохраняется", () => {
  const { wsDayValuesToRequest } = loadSchedule();
  assert.deepEqual(
    wsDayValuesToRequest({ kind: "shift", start: "08:00", end: "20:00" }),
    { body: { kind: "shift", start_time: "08:00", end_time: "20:00" } },
  );
  assert.deepEqual(
    wsDayValuesToRequest({ kind: "shift", start: "22:00", end: "06:00" }),
    { body: { kind: "shift", start_time: "22:00", end_time: "06:00" } },
  );
  assert.deepEqual(wsDayValuesToRequest({ kind: "dayoff" }), { body: { kind: "dayoff" } });
  assert.deepEqual(wsDayValuesToRequest({ kind: "none" }), { clear: true });
  assert.match(wsDayValuesToRequest({ kind: "shift", start: "08:00", end: "" }).error, /со скольки и до скольки/);
  assert.match(wsDayValuesToRequest({ kind: "shift", start: "08:00", end: "08:00" }).error, /не должны совпадать/);
  assert.match(wsDayValuesToRequest({ kind: "" }).error, /Выберите/);
});

test("отпуск и больничный: период с датами, порядок дат, не больше 366 дней", () => {
  const { wsAbsenceRequest } = loadSchedule();
  assert.deepEqual(
    wsAbsenceRequest({ kind: "vacation", from: "2026-11-01", to: "2026-11-14" }),
    { body: { kind: "vacation", date_from: "2026-11-01", date_to: "2026-11-14" } },
  );
  assert.ok(wsAbsenceRequest({ kind: "sick", from: "2026-01-01", to: "2027-01-01" }).body, "366 дней — можно");
  assert.match(wsAbsenceRequest({ kind: "vacation", from: "2026-01-01", to: "2027-01-02" }).error, /длиннее года/);
  assert.match(wsAbsenceRequest({ kind: "sick", from: "2026-11-10", to: "2026-11-01" }).error, /не может быть раньше/);
  assert.match(wsAbsenceRequest({ kind: "sick", from: "", to: "2026-11-01" }).error, /Укажите даты/);
});

test("факт: оба времени или ни одного; пустые значит «из отметок»", () => {
  const { wsFactItemsFromValues } = loadSchedule();
  assert.deepEqual(
    wsFactItemsFromValues([{ date: "2026-11-06", start: "", end: "" }]),
    { items: [{ work_date: "2026-11-06", start_time: null, end_time: null }] },
  );
  assert.deepEqual(
    wsFactItemsFromValues([{ date: "2026-11-06", start: "09:00", end: "21:00" }]),
    { items: [{ work_date: "2026-11-06", start_time: "09:00", end_time: "21:00" }] },
  );
  assert.match(wsFactItemsFromValues([{ date: "2026-11-06", start: "09:00", end: "" }]).error, /6 ноября 2026/);
  assert.match(wsFactItemsFromValues([{ date: "2026-11-06", start: "09:00", end: "09:00" }]).error, /не должны совпадать/);
});

test("график часов: план и факт столбиками, шкала выше пика, пустой месяц не ломает шкалу", () => {
  const { buildWsHoursChart } = loadSchedule();
  const chart = buildWsHoursChart([
    { work_date: "2026-11-01", plan_hours: 12, fact_hours: 13 },
    { work_date: "2026-11-02", plan_hours: 0, fact_hours: 0 },
  ]);
  assert.equal(chart.bars.length, 2);
  assert.ok(chart.yMax >= 13);
  assert.equal(chart.yMax % 4, 0);
  assert.ok(chart.bars[0].fact.height > chart.bars[0].plan.height, "факт выше плана");
  assert.equal(chart.bars[1].plan.height, 0);

  const empty = buildWsHoursChart([]);
  assert.deepEqual(empty.bars, []);
  assert.equal(empty.yMax, 12);
});

test("ячейка дня: смена показывает время и номер смены, отгул, больничный и отпуск — код", () => {
  const { wsCellContent } = loadSchedule();
  const shift = wsCellContent({ kind: "shift", start_time: "08:00:00", end_time: "20:00:00", shift_no: 3 });
  assert.match(shift, /08:00/);
  assert.match(shift, /20:00/);
  assert.match(shift, /08:00-20:00/, "время смены одной строкой: 08:00-20:00");
  assert.match(shift, /смена 3/);
  assert.match(wsCellContent({ kind: "dayoff" }), /Отг/);
  assert.match(wsCellContent({ kind: "sick" }), /Бол/);
  assert.match(wsCellContent({ kind: "vacation" }), /Отп/);
  assert.equal(wsCellContent(null), "");
});

test("текст из базы экранируется", () => {
  const { wsEscape } = loadSchedule();
  assert.equal(wsEscape('<img src=x onerror="a">'), "&lt;img src=x onerror=&quot;a&quot;&gt;");
});

test("править может только админ в режиме «Редактировать», в текущем и будущих месяцах; прошлые закрыты", () => {
  const { year, month } = currentMonth();
  const admin = loadSchedule("admin");
  admin.wsState.mode = "edit";
  admin.wsState.year = year;
  admin.wsState.month = month;
  assert.equal(admin.wsCanEdit(), true);

  Object.assign(admin.wsState, nextMonth());
  assert.equal(admin.wsCanEdit(), true, "следующий месяц правится заранее");

  Object.assign(admin.wsState, previousMonth());
  assert.equal(admin.wsCanEdit(), false, "прошлый месяц закрыт");

  admin.wsState.mode = "view";
  admin.wsState.year = year;
  admin.wsState.month = month;
  assert.equal(admin.wsCanEdit(), false, "без режима «Редактировать» правки нет");

  const employee = loadSchedule("employee");
  employee.wsState.mode = "edit";
  employee.wsState.year = year;
  employee.wsState.month = month;
  assert.equal(employee.wsCanEdit(), false, "сотрудник график не правит");
});

test("день цикла: сначала смены, потом выходные; подписи — как на сервере", () => {
  const { wsCycleParts, wsCycleDayLabel, wsCycleOptions } = loadSchedule();
  assert.deepEqual(wsCycleParts("5/2"), { work: 5, rest: 2, length: 7 });
  assert.equal(wsCycleParts(""), null);
  assert.equal(wsCycleParts(null), null);
  assert.deepEqual(
    [1, 2, 3, 4, 5, 6, 7].map((day) => wsCycleDayLabel("5/2", day)),
    ["1-я смена", "2-я смена", "3-я смена", "4-я смена", "5-я смена", "1-й выходной", "2-й выходной"],
  );
  assert.equal(wsCycleDayLabel("6/1", 7), "выходной", "один выходной в цикле — без номера");
  assert.equal(wsCycleDayLabel("2/2", 4), "2-й выходной");
  assert.deepEqual(
    wsCycleOptions("2/2").map(({ value, kind, number }) => [value, kind, number]),
    [[1, "shift", 1], [2, "shift", 2], [3, "rest", 1], [4, "rest", 2]],
  );
  assert.deepEqual(wsCycleOptions(null), []);
});

test("«3-я смена» в среду 1-го: цикл от понедельника прошлого месяца, в запросе — день и его номер", () => {
  const { wsCycleAnchor, wsCycleRequest } = loadSchedule();
  // 1 сентября 2027 — среда, 1 декабря 2026 — вторник, 1 января 2027 — пятница.
  assert.equal(wsCycleAnchor("2027-09-01", 3), "2027-08-30");
  assert.equal(wsCycleAnchor("2026-12-01", 2), "2026-11-30");
  assert.equal(wsCycleAnchor("2027-01-01", 5), "2026-12-28", "через год");
  assert.equal(wsCycleAnchor("2026-12-07", 1), "2026-12-07", "первая смена — сам день");
  assert.deepEqual(wsCycleRequest("5/2", "2027-09-01", 3), { body: { work_date: "2027-09-01", cycle_day: 3 } });
  assert.deepEqual(wsCycleRequest("5/2", "2026-12-05", 6), { body: { work_date: "2026-12-05", cycle_day: 6 } });
  assert.match(wsCycleRequest("5/2", "2026-12-05", 8).error, /Выберите, какая это смена или выходной/);
  assert.match(wsCycleRequest("5/2", "2026-12-05", 0).error, /Выберите/);
  assert.match(wsCycleRequest(null, "2026-12-05", 1).error, /не задан график/);
});

test("календарь окна: две недели с понедельника, дни до отмеченного не меняются, ручные записи остаются", () => {
  const { wsCyclePreview } = loadSchedule();
  const kept = new Map([["2027-09-08", { work_date: "2027-09-08", kind: "vacation", source: "manual" }]]);
  const [first, second] = wsCyclePreview("5/2", "2027-09-01", 3, kept);
  assert.deepEqual(
    first.map((cell) => cell.dateKey),
    ["2027-08-30", "2027-08-31", "2027-09-01", "2027-09-02", "2027-09-03", "2027-09-04", "2027-09-05"],
  );
  assert.deepEqual(first.map((cell) => cell.state), ["before", "before", "shift", "shift", "shift", "rest", "rest"]);
  assert.deepEqual(first.slice(2, 5).map((cell) => cell.shiftNo), [3, 4, 5]);
  assert.equal(first[2].marked, true, "отмеченный день выделен");
  assert.deepEqual(first.map((cell) => cell.weekend), [false, false, false, false, false, true, true]);
  assert.deepEqual(second.map((cell) => cell.state), ["shift", "shift", "kept", "shift", "shift", "rest", "rest"]);
  assert.deepEqual(second.map((cell) => cell.shiftNo ?? null), [1, 2, null, 4, 5, null, null]);
  assert.equal(second[2].kind, "vacation", "отпуск в календаре остается отпуском");
  // 2/2 с воскресенья 6 декабря 2026: по две смены и два выходных, неделю цикл не держит.
  const twoTwo = wsCyclePreview("2/2", "2026-12-06", 1).flat();
  assert.deepEqual(twoTwo.slice(6, 12).map((cell) => cell.state), ["shift", "shift", "rest", "rest", "shift", "shift"]);
});

test("сводка недели: 5/2 и 6/1 ложатся на дни недели, у 2/2 и 4/4 сводки нет", () => {
  const { wsCycleWeekSummary } = loadSchedule();
  assert.equal(wsCycleWeekSummary("5/2", "2027-09-01", 3), "Каждую неделю: смены пн–пт, выходные сб–вс.");
  assert.equal(wsCycleWeekSummary("5/2", "2026-12-05", 6), "Каждую неделю: смены пн–пт, выходные сб–вс.", "суббота — 1-й выходной");
  assert.equal(wsCycleWeekSummary("5/2", "2026-12-02", 1), "Каждую неделю: смены ср–вс, выходные пн–вт.");
  assert.equal(wsCycleWeekSummary("5/2", "2026-12-05", 1), "Каждую неделю: смены сб–ср, выходные чт–пт.", "через воскресенье");
  assert.equal(wsCycleWeekSummary("6/1", "2026-12-07", 1), "Каждую неделю: смены пн–сб, выходной вс.");
  assert.equal(wsCycleWeekSummary("2/2", "2026-12-07", 1), "");
  assert.equal(wsCycleWeekSummary("4/4", "2026-12-07", 1), "");
});

test("окно «Установить смену»: номера смен и выходных, выбран день из клетки, календарь и подсказка", () => {
  const { wsState, wsCycleModalHtml, wsCycleInitialDay } = loadSchedule("admin");
  const grid = sampleGrid({ year: 2026, month: 12 });
  wsState.grid = grid;
  const row = { ...grid.rows[0], pattern: "5/2" };
  const html = wsCycleModalHtml(row, "2026-12-02", 3);
  assert.match(html, /<p class="ws-day-form__date">2 декабря 2026, среда · Анна · Медцентр А<\/p>/);
  assert.match(html, /Какая это смена по графику 5\/2 \(08:00–20:00\)\?/);
  assert.equal((html.match(/name="cycle_day"/g) || []).length, 7, "пять смен и два выходных");
  assert.match(html, /<legend>Смена<\/legend>/);
  assert.match(html, /<legend>Выходной<\/legend>/);
  assert.match(html, /value="3" aria-label="3-я смена" checked \/>/);
  assert.match(html, /value="6" aria-label="1-й выходной" \/>/);
  assert.match(html, /<b>2 декабря 2026 — 3-я смена\.<\/b> Первая смена цикла — 30 ноября 2026, понедельник\./);
  assert.match(html, /Каждую неделю: смены пн–пт, выходные сб–вс\./);
  assert.match(html, /<table class="ws-cycle__calendar"/);
  assert.match(html, /title="30 ноября 2026: не меняется"/, "дни до отмеченного — без изменений");
  assert.match(html, /С 2 декабря 2026 смены по графику пересчитаются, в том числе в уже созданных следующих месяцах\. Дни раньше не меняются/);
  assert.match(html, /data-ws-cycle-form="1" data-ws-date="2026-12-02"/);

  // В клетке смена по графику — окно открывается с ее номером; ручная смена и пустой день — с первой смены.
  assert.equal(wsCycleInitialDay(row, "2026-12-01"), 1);
  const withShift = { ...row, days: [{ work_date: "2026-12-03", kind: "shift", source: "pattern", shift_no: 4 }] };
  assert.equal(wsCycleInitialDay(withShift, "2026-12-03"), 4);
  const manual = { ...row, days: [{ work_date: "2026-12-03", kind: "shift", source: "manual", shift_no: null }] };
  assert.equal(wsCycleInitialDay(manual, "2026-12-03"), 1);
  assert.equal(wsCycleInitialDay(row, "2026-12-20"), 1);
});

test("баннер «Установить смену»: нажать на день в строке сотрудника, поля даты прошлого месяца нет", () => {
  const admin = loadSchedule("admin");
  const { year, month } = currentMonth();
  Object.assign(admin.wsState, { grid: sampleGrid({ year, month }), year, month, mode: "edit", selectedUserId: 1, cycleUserId: 1 });
  const html = admin.renderWorkScheduleContent();
  const banner = html.match(/<div class="ws__banner"[\s\S]*?<\/div>/)?.[0] ?? "";
  assert.match(banner, /Нажмите на любой день в строке <b>Анна<\/b> и выберите, какая это смена по графику 4\/4: график пойдет от этого дня\./);
  assert.match(banner, /data-ws-cycle-cancel/);
  assert.doesNotMatch(html, /name="first_shift"/, "поля даты прошлого месяца больше нет");
  assert.match(html, /data-ws-cycle-start="1"[^>]*>Установить смену<\/button>/);
  assert.doesNotMatch(html, /Назначить первую смену/);
  assert.match(scheduleSource, /root\.querySelectorAll\("\[data-ws-cycle-start\]"\)/);
  assert.match(scheduleSource, /root\.querySelector\("\[data-ws-cycle-cancel\]"\)/);
});

test("клик по дню в режиме «Установить смену» открывает окно; клик в чужой строке называет, чья строка", async () => {
  const schedule = loadScheduleWithApi();
  const { year, month } = pickCycle(schedule);
  await schedule.wsCellClick(2, schedule.wsDateKey(year, month, 3));
  assert.deepEqual(schedule.toasts, ["Выберите день в строке: Анна."]);
  assert.equal(schedule.modals.length, 0);

  await schedule.wsCellClick(1, schedule.wsDateKey(year, month, 3));
  assert.equal(schedule.modals.length, 1);
  assert.equal(schedule.modals[0].title, "Установить смену — Анна");
  assert.equal(schedule.modals[0].className, "modal--schedule-day modal--schedule-cycle");
  assert.match(schedule.modals[0].html, /data-ws-cycle-form="1"/);
  assert.equal(schedule.calls.length, 0, "без «Сохранить» запроса нет");
});

test("«Сохранить» шлет отмеченный день и его номер в цикле, окно закрывается, таблица перечитывается", async () => {
  const schedule = loadScheduleWithApi();
  const { year, month } = pickCycle(schedule);
  const dateKey = schedule.wsDateKey(year, month, 2);
  let closed = 0;
  const error = await schedule.wsSubmitCycleDay(1, dateKey, 3, () => {
    closed += 1;
  });
  assert.equal(error, "");
  assert.deepEqual(schedule.calls[0], {
    path: "/work-schedule/1/first-shift?center_id=1",
    method: "POST",
    body: { work_date: dateKey, cycle_day: 3 },
  });
  assert.match(schedule.calls[1].path, new RegExp(`^/work-schedule/month\\?year=${year}&month=${month}&center_id=1$`));
  assert.equal(closed, 1);
  assert.deepEqual(schedule.toasts, [`Анна: ${schedule.wsFormatDateLabel(dateKey)} — 3-я смена. График 4/4 пересчитан с этого дня.`]);
  assert.equal(schedule.wsState.cycleUserId, null, "баннер закрыт");
});

test("день вне цикла не отправляется; при ошибке сервера окно и баннер остаются", async () => {
  const schedule = loadScheduleWithApi();
  const { year, month } = pickCycle(schedule);
  const dateKey = schedule.wsDateKey(year, month, 2);
  assert.match(await schedule.wsSubmitCycleDay(1, dateKey, 9), /Выберите, какая это смена или выходной/);
  assert.equal(schedule.calls.length, 0);

  const failing = loadScheduleWithApi({ fail: (path) => path.includes("/first-shift") });
  pickCycle(failing);
  let closed = 0;
  const error = await failing.wsSubmitCycleDay(1, dateKey, 2, () => {
    closed += 1;
  });
  assert.match(error, /^Не удалось сохранить график/);
  assert.equal(closed, 0);
  assert.equal(failing.wsState.cycleUserId, 1);
  assert.equal(failing.calls.length, 1, "таблица не перечитывается");
});

test("следующий месяц правится заранее: «Установить смену» на 1-е число уходит днем того месяца", async () => {
  const schedule = loadScheduleWithApi();
  const target = nextMonth();
  pickCycle(schedule, target);
  const dateKey = schedule.wsDateKey(target.year, target.month, 1);
  await schedule.wsCellClick(1, dateKey);
  assert.equal(schedule.modals.length, 1, "окно открывается и в следующем месяце");
  assert.equal(await schedule.wsSubmitCycleDay(1, dateKey, 5), "");
  assert.deepEqual(schedule.calls[0].body, { work_date: dateKey, cycle_day: 5 });
  assert.match(schedule.calls[1].path, new RegExp(`year=${target.year}&month=${target.month}&`));
});

test("месяцы: в будущем правка остается, в прошлом выключается; «Редактировать» из прошлого ведет в текущий", () => {
  const schedule = loadScheduleWithApi();
  pickCycle(schedule);
  const next = nextMonth();
  schedule.wsSetMonth(next.year, next.month);
  assert.equal(schedule.wsState.mode, "edit");
  assert.equal(schedule.wsState.cycleUserId, null, "баннер сбрасывается при смене месяца");

  const past = previousMonth();
  schedule.wsSetMonth(past.year, past.month);
  assert.equal(schedule.wsState.mode, "view");
  schedule.wsToggleEdit();
  assert.equal(schedule.wsState.mode, "edit");
  assert.deepEqual({ year: schedule.wsState.year, month: schedule.wsState.month }, currentMonth());

  schedule.wsSetMonth(next.year, next.month);
  schedule.wsToggleEdit();
  schedule.wsToggleEdit();
  assert.equal(schedule.wsState.mode, "edit", "в будущем месяце «Редактировать» остается в нем");
  assert.deepEqual({ year: schedule.wsState.year, month: schedule.wsState.month }, next);
});

test("выбор другого сотрудника закрывает баннер «Установить смену»", () => {
  const schedule = loadScheduleWithApi();
  pickCycle(schedule);
  schedule.wsSelectUser(2);
  assert.equal(schedule.wsState.selectedUserId, 2);
  assert.equal(schedule.wsState.cycleUserId, null);
});

test("график видят админ и сотрудник; председатель и без роли — нет", () => {
  for (const roleCode of ["admin", "employee"]) {
    assert.equal(loadSchedule(roleCode).wsCanOpen(), true, roleCode);
  }
  for (const roleCode of ["chairman", ""]) {
    assert.equal(loadSchedule(roleCode).wsCanOpen(), false, roleCode || "без роли");
  }
});

function sampleGrid({ year, month }) {
  const center = { id: 1, name: "Медцентр А", color: "#2F6FB3" };
  const day = {
    work_date: `${year}-${String(month).padStart(2, "0")}-01`,
    kind: "shift",
    start_time: "08:00",
    end_time: "20:00",
    fact_start_time: null,
    fact_end_time: null,
    source: "pattern",
    shift_no: 1,
  };
  return {
    year,
    month,
    days_in_month: 30,
    can_edit: true,
    center,
    centers: [center],
    rows: [
      {
        user_id: 1, full_name: "Анна", role_code: "employee", role_name: "Сотрудник", is_active: true,
        pattern: "4/4", shift_start: "08:00", shift_end: "20:00", days: [day],
      },
      {
        user_id: 2, full_name: "Борис", role_code: "employee", role_name: "Сотрудник", is_active: true,
        pattern: null, shift_start: null, shift_end: null, days: [],
      },
    ],
  };
}

test("таблица: сотрудник видит график без правки и без денег; у него есть статистика и отчет", () => {
  const { wsState, renderWorkScheduleContent } = loadSchedule("employee", 2);
  wsState.grid = sampleGrid(currentMonth());
  const html = renderWorkScheduleContent();
  assert.ok(html.indexOf("Анна") > 0 && html.indexOf("Борис") > html.indexOf("Анна"), "порядок строк сохранен");
  assert.doesNotMatch(html, /data-ws-cell/);
  assert.doesNotMatch(html, /data-ws-name/);
  assert.doesNotMatch(html, /Создать график|Редактировать/);
  assert.match(html, /data-ws-stats-toggle>Статистика<\/button>/, "статистика открывается по своим часам");
  assert.match(html, /data-ws-report>Сформировать месяц<\/button>/, "отчет открыт");
  assert.doesNotMatch(html, /₽|ставк/i);
  assert.match(html, /data-ws-month="-1"/);
  assert.match(html, /data-ws-month="1"/);
});

function sampleStats({ year, month, rows }) {
  return { year, month, days_in_month: 30, center: { id: 1, name: "Медцентр А", color: "#2F6FB3" }, rows };
}

// Строка статистики как ее отдает сервер: ставка и суммы приходят только админу.
function statsRow({ year, month, userId, name, rate, planHours, factHours, marks = [] }) {
  const amount = (hours) => (rate == null ? null : hours * rate);
  return {
    user_id: userId,
    full_name: name,
    role_name: "Сотрудник",
    center_name: "Медцентр А",
    pattern: null,
    shift_start: null,
    shift_end: null,
    hourly_rate: rate,
    days: [{ work_date: `${year}-${String(month).padStart(2, "0")}-01`, plan_hours: planHours, fact_hours: factHours }],
    marks,
    plan: { days: 1, hours: planHours, amount: amount(planHours) },
    fact: { days: 1, hours: factHours, amount: amount(factHours) },
  };
}

test("статистика сотрудника: только своя строка, без ставки и сумм, без правки факта", () => {
  const { year, month } = currentMonth();
  const employee = loadSchedule("employee", 2);
  employee.wsState.grid = sampleGrid({ year, month });
  employee.wsState.year = year;
  employee.wsState.month = month;
  employee.wsState.statsOpen = true;
  // Сервер сотруднику отдает только его строку; ставка и суммы в ней пустые.
  employee.wsState.stats = sampleStats({
    year,
    month,
    rows: [statsRow({ year, month, userId: 2, name: "Борис", rate: null, planHours: 12, factHours: 0.97 })],
  });
  const html = employee.renderWorkScheduleContent();
  const panel = html.match(/<div class="ws__stats"[\s\S]*?<\/table>/)?.[0] ?? "";
  assert.match(panel, /Статистика: Борис/);
  assert.match(panel, /План по графику/);
  assert.doesNotMatch(panel, /Анна/);
  assert.doesNotMatch(panel, /Сумма|₽|ставк|Редактировать факт/i);
  assert.doesNotMatch(html, /data-ws-fact-toggle/);
  assert.match(html, /data-ws-report>Сформировать месяц<\/button>/, "отчет доступен и при открытой статистике");
});

test("статистика админа: выбранный сотрудник, ставка и суммы на месте, правка факта доступна", () => {
  const { year, month } = currentMonth();
  const admin = loadSchedule("admin");
  admin.wsState.grid = sampleGrid({ year, month });
  admin.wsState.year = year;
  admin.wsState.month = month;
  admin.wsState.selectedUserId = 1;
  admin.wsState.statsOpen = true;
  admin.wsState.stats = sampleStats({
    year,
    month,
    rows: [
      statsRow({ year, month, userId: 1, name: "Анна", rate: 300, planHours: 12, factHours: 0.97 }),
      statsRow({ year, month, userId: 2, name: "Борис", rate: null, planHours: 4, factHours: 0 }),
    ],
  });
  const html = admin.renderWorkScheduleContent();
  const panel = html.match(/<div class="ws__stats"[\s\S]*?<\/table>/)?.[0] ?? "";
  assert.match(panel, /Статистика: Анна/);
  assert.match(panel, /ставка 300 ₽ в час/);
  assert.match(panel, /Сумма \(часы × ставка\)/);
  assert.match(panel, /3\s600 ₽/, "план 12 ч × 300 ₽ = 3 600 ₽");
  assert.doesNotMatch(panel, /Борис/);
  assert.match(html, /data-ws-fact-toggle/);
});

test("список отметок: таблица Сотрудник | Начало | Конец | Длит. из поля marks; открытая и длинная отметки красные", () => {
  const { year, month } = currentMonth();
  const mm = String(month).padStart(2, "0");
  const admin = loadSchedule("admin");
  admin.wsState.grid = sampleGrid({ year, month });
  admin.wsState.year = year;
  admin.wsState.month = month;
  admin.wsState.selectedUserId = 1;
  admin.wsState.statsOpen = true;
  admin.wsState.statsView = "list";
  admin.wsState.stats = sampleStats({
    year,
    month,
    rows: [
      statsRow({
        year,
        month,
        userId: 1,
        name: "Анна",
        rate: 300,
        planHours: 12,
        factHours: 25.08,
        // Как отдает сервер: новые сверху, время в UTC; в таблице время московское.
        marks: [
          { started_at: `${year}-${mm}-22T06:00:00Z`, ended_at: `${year}-${mm}-23T05:00:00Z`, duration_seconds: 82800 },
          { started_at: `${year}-${mm}-21T05:00:00Z`, ended_at: null, duration_seconds: 9000 },
          { started_at: `${year}-${mm}-02T06:05:00Z`, ended_at: `${year}-${mm}-02T14:40:00Z`, duration_seconds: 30900 },
        ],
      }),
      statsRow({
        year,
        month,
        userId: 2,
        name: "Борис",
        rate: null,
        planHours: 4,
        factHours: 1,
        marks: [{ started_at: `${year}-${mm}-03T07:00:00Z`, ended_at: `${year}-${mm}-03T08:00:00Z`, duration_seconds: 3600 }],
      }),
    ],
  });
  const html = admin.renderWorkScheduleContent();
  const table = html.match(/<table class="ws__summary wst-marks__table">[\s\S]*?<\/table>/)?.[0] ?? "";
  const stamp = (d, time) => `<span class="wst-marks__date">${String(d).padStart(2, "0")}-${mm}-${year}</span> ${time}`;
  assert.match(html, /data-ws-stats-view="list"/);
  assert.match(table, /<th>Сотрудник<\/th><th>Начало<\/th><th>Конец<\/th><th>Длит\.<\/th>/);
  assert.match(
    table,
    new RegExp(`<tr class="wst-marks__row wst-marks__row--long" title="[^"]*"><td>Анна</td><td>${stamp(22, "09:00:00")}</td><td>${stamp(23, "08:00:00")}</td><td>23:00:00</td></tr>`),
  );
  assert.match(
    table,
    new RegExp(`<tr class="wst-marks__row wst-marks__row--open" title="Нет отметки «С работы»"><td>Анна</td><td>${stamp(21, "08:00:00")}</td><td>на работе</td><td>02:30:00</td></tr>`),
  );
  assert.match(table, new RegExp(`<tr class="wst-marks__row"><td>Анна</td><td>${stamp(2, "09:05:00")}</td><td>${stamp(2, "17:40:00")}</td><td>08:35:00</td></tr>`));
  assert.doesNotMatch(table, /Борис/, "список показывает одного сотрудника — выбранного");
  assert.doesNotMatch(table, /Итого/, "итога нет: список как в статусе");
  assert.doesNotMatch(html, /class="ws-chart"|по факту, часов в день/, "вместо графика — список");
  assert.doesNotMatch(html, /wst-marks-block/, "блок отметок под статистикой убран: таблица вместо него");
  assert.match(html, /План по графику/, "итоги план-факт остаются под списком");
});

test("«Списки» переключают статистику: из графика открывают таблицу, из таблицы кнопка возвращает график", () => {
  const { year, month } = currentMonth();
  const label = (html) => html.match(/data-ws-list-toggle>([^<]+)<\/button>/)?.[1];
  const admin = loadSchedule("admin");
  admin.wsState.grid = sampleGrid({ year, month });
  admin.wsState.year = year;
  admin.wsState.month = month;
  admin.wsState.selectedUserId = 1;
  const oneMark = [{ started_at: `${year}-${String(month).padStart(2, "0")}-02T06:00:00Z`, ended_at: `${year}-${String(month).padStart(2, "0")}-02T07:00:00Z`, duration_seconds: 3600 }];
  admin.wsState.stats = sampleStats({
    year,
    month,
    rows: [statsRow({ year, month, userId: 1, name: "Анна", rate: 300, planHours: 12, factHours: 1, marks: oneMark })],
  });
  assert.equal(label(admin.renderWorkScheduleContent()), "Списки", "статистика закрыта: кнопка откроет таблицу");
  admin.wsState.statsOpen = true;
  admin.wsState.statsView = "chart";
  let html = admin.renderWorkScheduleContent();
  assert.equal(label(html), "Списки");
  assert.match(html, /class="ws-chart"/);
  admin.wsState.statsView = "list";
  html = admin.renderWorkScheduleContent();
  assert.equal(label(html), "График");
  assert.doesNotMatch(html, /class="ws-chart"/);
  assert.match(html, /<table class="ws__summary wst-marks__table">/);

  const employee = loadSchedule("employee", 2);
  employee.wsState.grid = sampleGrid({ year, month });
  employee.wsState.year = year;
  employee.wsState.month = month;
  employee.wsState.statsOpen = true;
  employee.wsState.statsView = "list";
  employee.wsState.stats = sampleStats({
    year,
    month,
    rows: [statsRow({ year, month, userId: 2, name: "Борис", rate: null, planHours: 12, factHours: 0.97 })],
  });
  const employeeHtml = employee.renderWorkScheduleContent();
  // Таблица медцентра сотруднику видна вся, а статистика — только своя строка: проверяем панель статистики.
  const employeePanel = employeeHtml.slice(employeeHtml.indexOf('<div class="ws__stats"'), employeeHtml.indexOf('<div class="ws__footer">'));
  assert.equal(label(employeeHtml), "График", "сотрудник тоже переключает таблицу");
  assert.match(employeePanel, /Статистика: Борис/);
  assert.doesNotMatch(employeePanel, /Анна/);
  assert.doesNotMatch(employeePanel, /ставк|₽/i, "список сотруднику без денег");
});

test("список без отметок: пустое сообщение, таблицы нет", () => {
  const { year, month } = currentMonth();
  const admin = loadSchedule("admin");
  admin.wsState.grid = sampleGrid({ year, month });
  admin.wsState.year = year;
  admin.wsState.month = month;
  admin.wsState.selectedUserId = 1;
  admin.wsState.statsOpen = true;
  admin.wsState.statsView = "list";
  admin.wsState.stats = sampleStats({ year, month, rows: [statsRow({ year, month, userId: 1, name: "Анна", rate: 300, planHours: 12, factHours: 0 })] });
  const html = admin.renderWorkScheduleContent();
  assert.match(html, /В этом месяце отметок «На работу» пока нет\./);
  assert.doesNotMatch(html, /wst-marks__table/);
});

test("ручная правка факта в списке: строка помечена «вручную», красной не бывает даже длиннее 12 часов", () => {
  const { year, month } = currentMonth();
  const mm = String(month).padStart(2, "0");
  const admin = loadSchedule("admin");
  admin.wsState.grid = sampleGrid({ year, month });
  admin.wsState.year = year;
  admin.wsState.month = month;
  admin.wsState.selectedUserId = 1;
  admin.wsState.statsOpen = true;
  admin.wsState.statsView = "list";
  admin.wsState.stats = sampleStats({
    year,
    month,
    rows: [
      statsRow({
        year,
        month,
        userId: 1,
        name: "Анна",
        rate: 300,
        planHours: 24,
        factHours: 22,
        // Как отдает сервер: правка 2 числа без отметки (09:00–22:00, 13 часов) и отметка 1 числа; новые сверху.
        marks: [
          { started_at: `${year}-${mm}-02T06:00:00Z`, ended_at: `${year}-${mm}-02T19:00:00Z`, duration_seconds: 13 * 3600, manual: true },
          { started_at: `${year}-${mm}-01T05:50:00Z`, ended_at: `${year}-${mm}-01T10:00:00Z`, duration_seconds: 4 * 3600 + 600 },
        ],
      }),
    ],
  });
  const html = admin.renderWorkScheduleContent();
  const table = html.match(/<table class="ws__summary wst-marks__table">[\s\S]*?<\/table>/)?.[0] ?? "";
  const stamp = (d, time) => `<span class="wst-marks__date">${String(d).padStart(2, "0")}-${mm}-${year}</span> ${time}`;
  assert.match(
    table,
    new RegExp(
      `<tr class="wst-marks__row" title="Ручная правка факта: в статистике день считается по ней, а не по отметкам"><td>Анна<span class="wst-marks__manual">вручную</span></td><td>${stamp(2, "09:00:00")}</td><td>${stamp(2, "22:00:00")}</td><td>13:00:00</td></tr>`,
    ),
  );
  assert.match(table, new RegExp(`<tr class="wst-marks__row"><td>Анна</td><td>${stamp(1, "08:50:00")}</td><td>${stamp(1, "13:00:00")}</td><td>04:10:00</td></tr>`));
  assert.doesNotMatch(table, /wst-marks__row--long/, "правка длиннее 12 часов не красная: это не отметка");
  assert.equal((table.match(/вручную/g) || []).length, 1, "подпись только у правки");
  assert.match(stylesSource, /\.wst-marks__manual \{/);
});

test("статистику открывает сотрудник сам; админу без выбранного сотрудника — нет", () => {
  const employee = loadSchedule("employee", 2);
  employee.wsState.statsOpen = true;
  assert.equal(employee.wsStatsReady(), true);
  const admin = loadSchedule("admin");
  admin.wsState.statsOpen = true;
  assert.equal(admin.wsStatsReady(), false, "админу нужен выбранный сотрудник");
  admin.wsState.selectedUserId = 1;
  assert.equal(admin.wsStatsReady(), true);
  admin.wsState.statsOpen = false;
  assert.equal(admin.wsStatsReady(), false, "закрытая статистика не грузится");
});

test("деньги: ставку и суммы видит только админ", () => {
  assert.equal(loadSchedule("admin").wsCanSeeMoney(), true);
  assert.equal(loadSchedule("employee", 2).wsCanSeeMoney(), false);
});

test("отчет «Сформировать месяц»: сотруднику без ставки и сумм, админу — с колонками денег", () => {
  const { year, month } = currentMonth();
  const stats = sampleStats({
    year,
    month,
    rows: [statsRow({ year, month, userId: 2, name: "Борис", rate: null, planHours: 12, factHours: 0.97 })],
  });
  const employeeReport = loadSchedule("employee", 2).wsMonthReportHtml(stats);
  assert.match(employeeReport, /Борис/);
  assert.doesNotMatch(employeeReport, /Ставка|сумма|₽/i);
  assert.match(employeeReport, /<td colspan="5">Итого<\/td>/);

  const adminReport = loadSchedule("admin").wsMonthReportHtml(stats);
  assert.match(adminReport, /Ставка, ₽\/ч/);
  assert.match(adminReport, /Факт: сумма/);
  assert.match(adminReport, /<td colspan="6">Итого<\/td>/);
});

test("печать и статистика в коде: сотруднику открыты, правка и деньги — только админу", () => {
  assert.match(scheduleSource, /async function openWsMonthReport\(\) \{\s*if \(!wsCanOpen\(\)\) return;/);
  assert.match(scheduleSource, /async function loadWorkStats\(\) \{\s*if \(!wsCanOpen\(\)\) return null;/);
  assert.match(scheduleSource, /function wsToggleStats\(\) \{\s*if \(!wsCanOpen\(\)\) return;\s*if \(wsIsAdmin\(\) && !wsState\.selectedUserId\) \{/);
  assert.match(scheduleSource, /function wsToggleEdit\(\) \{\s*if \(!wsIsAdmin\(\)\) return;/);
  assert.match(scheduleSource, /async function wsCreateSchedule\(\) \{\s*if \(!wsIsAdmin\(\) \|\| wsState\.busy\) return;/);
});

test("таблица: админ в режиме «Редактировать» видит все кнопки и может нажать на день", () => {
  const { wsState, renderWorkScheduleContent } = loadSchedule("admin");
  const { year, month } = currentMonth();
  wsState.grid = sampleGrid({ year, month });
  wsState.mode = "edit";
  const html = renderWorkScheduleContent();
  assert.match(html, /data-ws-cell/);
  assert.match(html, /data-ws-name="1"/);
  // «Создать график» называет месяц, который заполнит, — открытый.
  const monthName = ["январь", "февраль", "март", "апрель", "май", "июнь", "июль", "август", "сентябрь", "октябрь", "ноябрь", "декабрь"][month - 1];
  assert.match(html, new RegExp(`data-ws-create title="[^"]*">Создать график на ${monthName}</button>`));
  assert.match(html, /Сформировать месяц/);
  assert.match(html, /Закрыть редактирование/);
});

test("вкладки медцентров: каждый медцентр своя вкладка, активный отмечен, пустой медцентр тоже вкладка", () => {
  const { wsRenderCenterTabs } = loadSchedule();
  const centers = [
    { id: 1, name: "Мед-Авто", color: "#2F6FB3" },
    { id: 2, name: "Медилэнд", color: "#2E9E6A" },
    { id: 3, name: "Здравница", color: "#D9822B" },
  ];
  const html = wsRenderCenterTabs(centers, 2);
  for (const center of centers) {
    assert.match(html, new RegExp(`data-ws-center="${center.id}"`), center.name);
  }
  assert.match(html, /class="ws__tab is-active" type="button" aria-pressed="true" data-ws-center="2"/);
  assert.equal((html.match(/is-active/g) || []).length, 1, "активна одна вкладка");
  assert.match(wsRenderCenterTabs([], 1), /Медцентры не назначены/);
});

test("пустой медцентр: вкладка есть, таблица говорит, что сотрудников пока нет, админу — куда добавить", () => {
  const { wsState, renderWorkScheduleContent } = loadSchedule("admin");
  const empty = { id: 3, name: "Здравница", color: "#D9822B" };
  const grid = sampleGrid(currentMonth());
  grid.center = empty;
  grid.centers = [{ id: 1, name: "Мед-Авто", color: "#2F6FB3" }, empty];
  grid.rows = [];
  wsState.grid = grid;
  wsState.centers = grid.centers;
  wsState.centerId = empty.id;
  const html = renderWorkScheduleContent();
  assert.match(html, /class="ws__tab is-active" type="button" aria-pressed="true" data-ws-center="3"/);
  assert.match(html, /В этом медцентре пока нет сотрудников/);
  assert.match(html, /Добавьте их в разделе «Сотрудники»/);
});

test("пересечение смен: день в двух медцентрах красный, в подсказке назван второй медцентр", () => {
  const { wsState, renderWorkScheduleContent, wsConflictText } = loadSchedule("admin");
  const grid = sampleGrid(currentMonth());
  grid.rows[0].days[0].conflicts = [{ center_id: 3, center_name: "Здравница", start_time: "09:00", end_time: "21:00" }];
  wsState.grid = grid;
  wsState.centers = grid.centers;
  wsState.centerId = grid.center.id;
  const html = renderWorkScheduleContent();
  assert.match(html, /<td class="ws__cell[^"]*is-conflict[^"]*"/, "клетка с пересечением красная");
  assert.equal((html.match(/is-conflict/g) || []).length, 1, "только одна клетка с пересечением");
  assert.match(html, /Здравница 09:00–21:00/, "подсказка называет второй медцентр");
  assert.match(html, /ws__key--conflict/, "в легенде есть ключ красного цвета");
  assert.equal(wsConflictText({ conflicts: [] }), "");
  assert.equal(wsConflictText({}), "");
});

test("запросы графика называют медцентр таблицы: правка, отпуск, первая смена, факт, месяц и статистика", () => {
  const { wsState, wsCenterQuery, wsWithCenter, wsStatsKey } = loadSchedule("admin");
  wsState.grid = { center: { id: 3, name: "Здравница" }, centers: [] };
  wsState.centerId = 3;
  assert.equal(wsCenterQuery(), "center_id=3");
  assert.equal(wsWithCenter("/work-schedule/7/days/2026-11-05"), "/work-schedule/7/days/2026-11-05?center_id=3");
  wsState.year = 2026;
  wsState.month = 11;
  assert.equal(wsStatsKey(), "2026-11-3", "статистика кэшируется по медцентру");
  wsState.centerId = null;
  wsState.grid = null;
  assert.equal(wsWithCenter("/work-schedule/7/facts"), "/work-schedule/7/facts", "без медцентра путь не меняется");

  for (const name of ["days", "absences", "first-shift", "facts"]) {
    assert.ok(scheduleSource.includes(`wsWithCenter(\`/work-schedule/\${encodeURIComponent(userId)}/${name}`), name);
  }
  assert.ok(scheduleSource.includes("center_id: wsCenterId()"), "«Создать график» — для медцентра таблицы");
  assert.ok(scheduleSource.includes('${query ? `&${query}` : ""}'), "месяц и статистика — с медцентром");
});

test("app.js: меню, загрузка и страница ведут на модуль графика, старой страницы нет", () => {
  assert.match(appSource, /if \(item\.id === "schedule"\) return canViewWorkSchedule\(\);/);
  assert.match(appSource, /\(appState\.page === "schedule" && !canViewWorkSchedule\(\)\) \|\|/);
  assert.match(
    extractFunction("loadPageData"),
    /if \(page === "schedule" && canViewWorkSchedule\(\) && !wsState\.loading\) \{\s*loadWorkSchedule\(\);\s*\}/,
  );
  assert.match(extractFunction("renderContent"), /if \(appState\.page === "schedule"\) return renderWorkScheduleContent\(\);/);
  assert.doesNotMatch(appSource, /renderSchedulePage/);
  assert.doesNotMatch(appSource, /function formatStaffRate\(/);
});

test("app.js: выход сбрасывает график, перерисовка заново вешает его обработчики", () => {
  assert.match(extractFunction("signOutDemoStaff"), /resetWorkSchedule\(\);/);
  assert.match(extractFunction("bindContentEvents"), /bindWorkScheduleEvents\(\);/);
});

test("index.html: модуль графика грузится до app.js, все файлы с токеном кэша", () => {
  assert.match(indexSource, /<script src="\.\/work-schedule\.js\?v=[\w-]+"><\/script>/);
  assert.match(indexSource, /<script src="\.\/app\.js\?v=[\w-]+"><\/script>/);
  assert.match(indexSource, /styles\.css\?v=[\w-]+/);
  assert.ok(indexSource.indexOf("work-schedule.js?v=") < indexSource.indexOf("app.js?v="), "модуль раньше app.js");
});

test("styles.css: стили таблицы, окна дня и статистики есть", () => {
  assert.match(stylesSource, /\.ws__table \{/);
  assert.match(stylesSource, /\.ws-chart__plan \{/);
  assert.match(stylesSource, /#actionModal\.modal--schedule-day \.modal__card \{/);
  assert.match(stylesSource, /\.ws__tab\.is-active \{/);
  assert.match(stylesSource, /\.ws__cell\.is-conflict \{/);
  assert.match(stylesSource, /#actionModal\.modal--schedule-cycle \.modal__card \{/);
  assert.match(stylesSource, /\.ws-cycle__calendar \{/);
  assert.match(stylesSource, /\.ws-cycle__option input:checked \+ span \{/);
  assert.doesNotMatch(stylesSource, /\.ws__banner-date/, "стили поля даты прошлого месяца убраны вместе с полем");
});

test("API графика: пути совпадают с маршрутами backend", () => {
  for (const path of [
    "/work-schedule/month?year=",
    "/work-schedule/stats?year=",
    "/work-schedule/month/generate",
    "/work-schedule/${encodeURIComponent(userId)}/days/${dateKey}",
    "/work-schedule/${encodeURIComponent(userId)}/absences",
    "/work-schedule/${encodeURIComponent(userId)}/first-shift",
    "/work-schedule/${encodeURIComponent(userId)}/facts",
  ]) {
    assert.ok(scheduleSource.includes(path), path);
  }
});
