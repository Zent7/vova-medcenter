import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// Тихая печать на агент этого ПК. Документ печатает только агент, выбранный на компьютере, где нажали
// «Печать» (выбор «Печать на этом ПК» в print-agents.js, хранится в localStorage). Без выбора документ
// открывается для ручной печати. Документ, открытый вручную, сервер агенту уже не отдаст; документ,
// который агент скачал и не подтвердил, вручную не открывается: оператор проверяет принтер.
//
// 3 декабря один бланк прошел через принтер дважды, с документами двух клиентов: задание тогда забирал
// любой агент медцентра. printGeneratedDocumentDirectly берется из app.js как есть, сеть подменяется.

const testDir = dirname(fileURLToPath(import.meta.url));
const demoDir = resolve(testDir, "../public/demo");
const read = (name) => readFileSync(resolve(demoDir, name), "utf8").replace(/\r\n/g, "\n");
const appSource = read("app.js");
const agentsSource = read("print-agents.js");
const indexSource = read("index.html");
const stylesSource = read("styles.css");

const OPENERS = { "(": ")", "[": "]", "{": "}" };
const CLOSERS = new Set([")", "]", "}"]);

// Вырезает функцию верхнего уровня целиком (вместе с async), считая скобки.
function extractFunction(source, name) {
  const markers = [`async function ${name}(`, `function ${name}(`];
  const start = markers.map((marker) => source.indexOf(marker)).find((index) => index >= 0);
  assert.ok(typeof start === "number", `Не найдена функция ${name}`);
  let depth = 0;
  let opened = false;
  for (let index = source.indexOf("{", source.indexOf(")", start)); index < source.length; index += 1) {
    const char = source[index];
    if (OPENERS[char]) {
      depth += 1;
      opened = true;
    } else if (CLOSERS.has(char)) {
      depth -= 1;
      if (opened && depth === 0) return source.slice(start, index + 1);
    }
  }
  assert.fail(`Не удалось вырезать функцию ${name}`);
}

const constantLine = (name) => {
  const line = appSource.match(new RegExp(`^const ${name} = [^;]+;$`, "m"))?.[0];
  assert.ok(line, `Не найдена константа ${name}`);
  return line;
};

const printSource = [
  constantLine("SILENT_PRINT_POLL_MS"),
  constantLine("SILENT_PRINT_WAIT_MS"),
  extractFunction(appSource, "printGeneratedDocumentDirectly"),
].join("\n\n");

const DOCUMENT = { fileName: "driver_front_7.xls", title: "Водительская справка" };

// Поднимает printGeneratedDocumentDirectly с подменной сетью и часами. answer(path, method, calls)
// возвращает ответ сервера или Error (с полем status), который apiRequest бросит.
function loadPrint({ target, answer }) {
  const calls = [];
  const toasts = [];
  const opened = [];
  let now = 0;
  const env = {
    readPrintTarget: () => target,
    apiRequest: async (path, options = {}) => {
      const call = { path, method: options.method || "GET", body: options.body };
      calls.push(call);
      const response = answer(path, call.method, calls);
      if (response instanceof Error) throw response;
      return response;
    },
    showToast: (message) => toasts.push(String(message)),
    openGeneratedDocumentDirectly: async (documentItem) => {
      opened.push(documentItem.fileName);
    },
    closeDocumentTargetWindow: () => {},
    waitForSilentPrint: async (ms) => {
      now += ms;
    },
    Date: { now: () => now },
  };
  const print = new Function(...Object.keys(env), `${printSource}\nreturn printGeneratedDocumentDirectly;`)(
    ...Object.values(env),
  );
  return { print, calls, toasts, opened, elapsed: () => now };
}

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

const AGENT = { mode: "agent", agentId: 5, agentName: "Регистратура, ПК 1" };

// Ответы сервера: создание задания и затем статусы по очереди; последний статус повторяется.
function queue(statuses, { cancel = { status: "cancelled" } } = {}) {
  let index = 0;
  return (path, method) => {
    if (path === "/print-jobs" && method === "POST") return { id: 41, status: "queued" };
    if (path === "/print-jobs/41/cancel") return typeof cancel === "function" ? cancel() : cancel;
    if (path === "/print-jobs/41") {
      const status = statuses[Math.min(index, statuses.length - 1)];
      index += 1;
      return status;
    }
    throw new Error(`Неожиданный запрос ${method} ${path}`);
  };
}

test("без выбранного агента документ открывается вручную и задание не ставится", async () => {
  const run = loadPrint({ target: { mode: "unset" }, answer: () => assert.fail("сервер не вызывается") });
  assert.equal(await run.print({ ...DOCUMENT }), "opened");
  assert.deepEqual(run.calls, []);
  assert.deepEqual(run.opened, [DOCUMENT.fileName]);
  assert.match(run.toasts.join("\n"), /На этом ПК не выбран печатный агент/);
});

test("выбор «Печатать вручную» открывает документ без подсказок и без очереди", async () => {
  const run = loadPrint({ target: { mode: "manual" }, answer: () => assert.fail("сервер не вызывается") });
  assert.equal(await run.print({ ...DOCUMENT }), "opened");
  assert.deepEqual(run.calls, []);
  assert.deepEqual(run.toasts, []);
});

test("задание уходит агенту этого ПК: в запросе его номер", async () => {
  const run = loadPrint({ target: AGENT, answer: queue([{ status: "queued" }, { status: "printing" }, { status: "done" }]) });
  assert.equal(await run.print({ ...DOCUMENT }), "printed");
  assert.deepEqual(run.calls[0], {
    path: "/print-jobs",
    method: "POST",
    body: { file_name: DOCUMENT.fileName, copies: 1, agent_id: 5 },
  });
  assert.deepEqual(run.opened, []);
  assert.match(run.toasts.at(-1), /^Напечатано: Водительская справка/);
});

test("сервер отказал (агент не в сети, отозван, чужой центр): причина видна, документ открыт", async () => {
  const run = loadPrint({
    target: AGENT,
    answer: () => httpError(409, "Печатный агент этого компьютера не в сети"),
  });
  assert.equal(await run.print({ ...DOCUMENT }), "opened");
  assert.match(run.toasts.join("\n"), /Печатный агент этого компьютера не в сети\. Документ открыт для ручной печати/);
  assert.equal(run.calls.length, 1);
});

test("агент сообщил об ошибке — документ открыт для ручной печати с причиной", async () => {
  const run = loadPrint({ target: AGENT, answer: queue([{ status: "failed", error: "Принтер выключен" }]) });
  assert.equal(await run.print({ ...DOCUMENT }), "opened");
  assert.match(run.toasts.join("\n"), /Печать не удалась: Принтер выключен/);
});

test("агент скачал документ и пропал — вручную не открываем, просим проверить принтер", async () => {
  const run = loadPrint({
    target: AGENT,
    answer: queue([{ status: "failed", error: "Агент не сообщил результат печати: проверьте принтер", result_unknown: true }]),
  });
  assert.equal(await run.print({ ...DOCUMENT }), "pending");
  assert.deepEqual(run.opened, []);
  assert.match(run.toasts.at(-1), /не подтвердил печать.*второй раз не отправляйте/);
});

test("агент не взял задание за отведенное время — программа снимает его и открывает документ", async () => {
  const run = loadPrint({ target: AGENT, answer: queue([{ status: "queued" }]) });
  assert.equal(await run.print({ ...DOCUMENT }), "opened");
  assert.equal(run.calls.at(-1).path, "/print-jobs/41/cancel");
  assert.ok(run.elapsed() >= 120000, "программа ждет 120 секунд, как сервер держит задание");
  assert.ok(run.calls.length <= 2 + 120000 / 1500, "опрос не чаще раза в 1,5 секунды");
  assert.match(run.toasts.join("\n"), /Печатный агент не ответил/);
});

test("сервер сам снял просроченное задание — отмена возвращает его статус, документ открыт", async () => {
  const run = loadPrint({
    target: AGENT,
    answer: queue([{ status: "claimed" }], { cancel: { status: "failed", error: "Агент не скачал файл документа вовремя" } }),
  });
  assert.equal(await run.print({ ...DOCUMENT }), "opened");
  assert.match(run.toasts.join("\n"), /Агент не скачал файл документа вовремя/);
});

test("документ у принтера и отмена невозможна — итог «не подтверждено», второй раз не печатаем", async () => {
  const run = loadPrint({
    target: AGENT,
    answer: queue([{ status: "printing" }], {
      cancel: () => httpError(409, "Агент уже получил файл: документ ушел на принтер, отменить нельзя"),
    }),
  });
  assert.equal(await run.print({ ...DOCUMENT }), "pending");
  assert.deepEqual(run.opened, []);
  assert.match(run.toasts.at(-1), /Проверьте принтер и очередь печати Windows/);
});

test("агент закончил ровно к отмене — документ считается напечатанным", async () => {
  const run = loadPrint({ target: AGENT, answer: queue([{ status: "printing" }], { cancel: { status: "done" } }) });
  assert.equal(await run.print({ ...DOCUMENT }), "printed");
  assert.deepEqual(run.opened, []);
});

test("сервер недоступен при отмене — состояние неизвестно, документ второй раз не отправляем", async () => {
  const run = loadPrint({ target: AGENT, answer: queue([{ status: "printing" }], { cancel: () => new Error("Failed to fetch") }) });
  assert.equal(await run.print({ ...DOCUMENT }), "pending");
  assert.deepEqual(run.opened, []);
});

// --- Выбор «Печать на этом ПК» --------------------------------------------------------------------

const escapeSource = appSource.match(/^function escapeHtml\(value\) \{[\s\S]*?^\}/m)?.[0];

function loadTarget(initial = {}) {
  assert.ok(escapeSource, "escapeHtml найден в app.js");
  const storage = new Map(Object.entries(initial));
  const window = {
    localStorage: {
      getItem: (key) => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => storage.set(key, String(value)),
      removeItem: (key) => storage.delete(key),
    },
  };
  const api = new Function(
    "window",
    `const appState = { auth: { roleCode: "employee" } };
const data = { centers: [] };
${escapeSource}
${agentsSource}
return { ptState, readPrintTarget, storePrintTarget, printTargetCaption, renderPrintTargetDialog, PRINT_TARGET_STORAGE_KEY, resetPrintAgents };`,
  )(window);
  return { ...api, storage };
}

test("выбор агента хранится в браузере этого ПК и читается обратно", () => {
  const api = loadTarget();
  assert.deepEqual(api.readPrintTarget(), { mode: "unset" });
  assert.equal(api.storePrintTarget({ mode: "agent", agentId: 5, agentName: "Регистратура, ПК 1" }), true);
  assert.equal(api.PRINT_TARGET_STORAGE_KEY, "silentPrint.target");
  assert.deepEqual(api.readPrintTarget(), { mode: "agent", agentId: 5, agentName: "Регистратура, ПК 1" });
  assert.equal(api.printTargetCaption(api.readPrintTarget()), "Печать: Регистратура, ПК 1");
  api.storePrintTarget({ mode: "manual" });
  assert.deepEqual(api.readPrintTarget(), { mode: "manual" });
  assert.equal(api.printTargetCaption(api.readPrintTarget()), "Печать: вручную");
});

test("испорченная запись считается невыбранным агентом", () => {
  for (const raw of ["{", "null", JSON.stringify({ mode: "agent", agentId: "abc" }), JSON.stringify({ mode: "agent", agentId: -1 })]) {
    const api = loadTarget({ "silentPrint.target": raw });
    assert.deepEqual(api.readPrintTarget(), { mode: "unset" }, raw);
  }
});

test("выход сотрудника не сбрасывает выбор: он принадлежит компьютеру", () => {
  const api = loadTarget({ "silentPrint.target": JSON.stringify({ mode: "agent", agentId: 2, agentName: "ПК 2" }) });
  api.ptState.agents = [{ id: 2, name: "ПК 2", online: true }];
  api.resetPrintAgents();
  assert.equal(api.ptState.agents, null);
  assert.equal(api.readPrintTarget().agentId, 2);
});

test("в окне выбора агенты экранированы, выбранный отмечен, есть ручная печать", () => {
  const api = loadTarget({ "silentPrint.target": JSON.stringify({ mode: "agent", agentId: 2, agentName: "ПК 2" }) });
  api.ptState.agents = [
    { id: 1, name: "<img src=x onerror=alert(1)>", center_name: "Мед-Авто", printer_name: "HP", online: true },
    { id: 2, name: "ПК 2", center_name: null, printer_name: null, online: false },
  ];
  const html = api.renderPrintTargetDialog();
  assert.doesNotMatch(html, /<img src=x/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(html, /data-print-target-agent="2" aria-pressed="true"/);
  assert.match(html, /data-print-target-agent="1" aria-pressed="false"/);
  assert.match(html, /В сети/);
  assert.match(html, /Не в сети/);
  assert.match(html, /все центры · принтер по умолчанию/);
  assert.match(html, /data-print-target-manual/);
  assert.doesNotMatch(html, /больше недоступен/);
});

test("отозванный или удаленный агент из выбора помечается: нужно выбрать другой", () => {
  const api = loadTarget({ "silentPrint.target": JSON.stringify({ mode: "agent", agentId: 9, agentName: "Старый ПК" }) });
  api.ptState.agents = [{ id: 1, name: "ПК 1", online: true }];
  assert.match(api.renderPrintTargetDialog(), /Выбранный агент «Старый ПК» больше недоступен/);
});

// --- Связка со страницей --------------------------------------------------------------------------

test("кнопка «Печать на этом ПК» стоит в строке меню и видна после входа", () => {
  const actions = indexSource.slice(indexSource.indexOf('<div class="topbar-actions">'), indexSource.indexOf("</aside>"));
  assert.match(actions, /id="printTargetButton"/);
  assert.match(actions, /data-print-target-label/);
  assert.match(appSource, /getElementById\("printTargetButton"\)\?\.classList\.toggle\("hidden", !isSignedIn\)/);
  assert.match(appSource, /getElementById\("printTargetButton"\)\?\.addEventListener\("click", \(\) => \{\s*void openPrintTargetDialog\(\);/);
  assert.match(stylesSource, /\.print-target-button\[data-mode="unset"\]/);
});

test("список агентов для выбора берется у очереди печати, а не со страницы админа", () => {
  assert.match(agentsSource, /apiRequest\("\/print-jobs\/agents"\)/);
});

test("новые app.js, print-agents.js и styles.css не берутся из кэша браузера", () => {
  for (const file of ["app.js", "print-agents.js", "styles.css"]) {
    const token = indexSource.match(new RegExp(`${file.replace(".", "\\.")}\\?v=(\\d{8})`))?.[1];
    assert.ok(token && token >= "20261205", `${file}: метка кэша ${token}`);
  }
});

// --- Окно «Результат печати» -----------------------------------------------------------------------

const promptApi = new Function(
  `${extractFunction(appSource, "renderUnconfirmedPrintWarning")}
${extractFunction(appSource, "renderDriverFrontCheckPrompt")}
return { renderDriverFrontCheckPrompt };`,
)();

test("если агент не подтвердил печать, окно «Бланк напечатался?» предупреждает про очередь Windows", () => {
  const pending = promptApi.renderDriverFrontCheckPrompt("pending");
  assert.match(pending, /Агент не подтвердил печать/);
  assert.match(pending, /удалите задание, прежде чем нажимать «Нет»/);
  for (const outcome of ["printed", "opened", undefined]) {
    assert.doesNotMatch(promptApi.renderDriverFrontCheckPrompt(outcome), /не подтвердил/);
  }
  assert.match(appSource, /handleFrontPrintResult\(result, printOutcome\)/);
  assert.match(appSource, /handleStandardPrintResult\(result, printedDocument, printOutcome\)/);
});
