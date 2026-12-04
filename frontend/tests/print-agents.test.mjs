import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// Печатные агенты (print-agents.js): страница только для админа, имена экранируются, токен виден
// только сразу после выдачи и не попадает в таблицу, отмена черновика и выход из программы.
// Функции берутся из файла как есть; escapeHtml берется из app.js. Связка со страницей проверяется
// по app.js, index.html и styles.css.

const testDir = dirname(fileURLToPath(import.meta.url));
const demoDir = resolve(testDir, "../public/demo");
const read = (name) => readFileSync(resolve(demoDir, name), "utf8").replace(/\r\n/g, "\n");
const agentsSource = read("print-agents.js");
const appSource = read("app.js");
const indexSource = read("index.html");
const stylesSource = read("styles.css");

const escapeSource = appSource.match(/^function escapeHtml\(value\) \{[\s\S]*?^\}/m)?.[0];

function loadAgents(roleCode = "admin") {
  assert.ok(escapeSource, "escapeHtml найден в app.js");
  return new Function(
    `const appState = { auth: { roleCode: ${JSON.stringify(roleCode)} } };
const data = { centers: [{ id: 1, name: "Медилэнд" }, { id: 2, name: "Здравница" }] };
${escapeSource}
${agentsSource}
return { paState, canManagePrintAgents, renderPrintAgentsContent, renderPrintAgentsIssued, paFormatWhen, paStatusLabel, resetPrintAgents };`,
  )();
}

function agent(overrides = {}) {
  return {
    id: 1,
    name: "Регистратура, ПК 1",
    center_id: null,
    center_name: null,
    printer_name: null,
    online: false,
    last_seen_at: null,
    created_at: "2026-12-01T18:00:00Z",
    revoked_at: null,
    ...overrides,
  };
}

test("страница и пункт меню доступны только админу", () => {
  assert.equal(loadAgents("admin").canManagePrintAgents(), true);
  assert.equal(loadAgents("employee").canManagePrintAgents(), false);
  assert.equal(loadAgents("chairman").canManagePrintAgents(), false);
});

test("название и принтер выводятся экранированными, пустые поля получают подписи", () => {
  const api = loadAgents();
  api.paState.agents = [agent({ name: "<img src=x onerror=alert(1)>", printer_name: "" })];
  const html = api.renderPrintAgentsContent();
  assert.doesNotMatch(html, /<img src=x/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(html, /Все центры/);
  assert.match(html, /по умолчанию/);
  assert.match(html, /Не в сети/);
});

test("токен показывается только в блоке после выдачи и не попадает в таблицу", () => {
  const api = loadAgents();
  api.paState.agents = [agent()];
  assert.doesNotMatch(api.renderPrintAgentsContent(), /TOKEN-VALUE-123/);

  api.paState.issued = { id: 1, name: "Регистратура, ПК 1", token: "TOKEN-VALUE-123" };
  const html = api.renderPrintAgentsContent();
  assert.equal(html.split("TOKEN-VALUE-123").length - 1, 1);
  assert.match(html, /Повторно токен не показывается/);
  assert.match(html, /data-pa-copy/);

  const issuedOnly = api.renderPrintAgentsIssued();
  assert.match(issuedOnly, /TOKEN-VALUE-123/);
});

test("отозванный агент показан без кнопки отзыва", () => {
  const api = loadAgents();
  api.paState.agents = [agent({ revoked_at: "2026-12-01T19:00:00Z" })];
  const html = api.renderPrintAgentsContent();
  assert.match(html, /Отозван/);
  assert.doesNotMatch(html, /data-pa-revoke=/);
});

test("агент в сети и активная кнопка отзыва для живого агента", () => {
  const api = loadAgents();
  api.paState.agents = [agent({ online: true, center_name: "Медилэнд", printer_name: "HP LaserJet" })];
  const html = api.renderPrintAgentsContent();
  assert.match(html, /В сети/);
  assert.match(html, /Медилэнд/);
  assert.match(html, /HP LaserJet/);
  assert.match(html, /data-pa-revoke="1"/);
  assert.equal(api.paStatusLabel(agent({ online: true })), "В сети");
  assert.equal(api.paStatusLabel(agent({ revoked_at: "2026-12-01T19:00:00Z", online: true })), "Отозван");
});

test("черновик формы сохраняется при перерисовке, а название экранируется", () => {
  const api = loadAgents();
  api.paState.agents = [];
  api.paState.formOpen = true;
  api.paState.draft = { name: 'ПК "1" <админ>', centerId: "2", printer: "HP" };
  const html = api.renderPrintAgentsContent();
  assert.match(html, /value="ПК &quot;1&quot; &lt;админ&gt;"/);
  assert.match(html, /<option value="2" selected>Здравница<\/option>/);
  assert.match(html, /value="HP"/);
});

test("сброс при выходе из программы убирает токен и отбрасывает ответ в полете", () => {
  const api = loadAgents();
  api.paState.issued = { id: 1, name: "ПК", token: "TOKEN-VALUE-123" };
  const before = api.paState.requestId;
  api.resetPrintAgents();
  assert.equal(api.paState.issued, null);
  assert.equal(api.paState.requestId, before + 1);
  assert.equal(api.paState.agents, null);
});

test("дата последней связи выводится по Москве, пустая — прочерком", () => {
  const api = loadAgents();
  assert.equal(api.paFormatWhen(null), "—");
  assert.match(api.paFormatWhen("2026-12-01T18:30:00Z"), /01\.12\.2026/);
  assert.match(api.paFormatWhen("2026-12-01T18:30:00Z"), /21:30/);
});

test("страница подключена: пункт меню, перерисовка, выход и защита от не-админа", () => {
  assert.match(appSource, /\{ id: "agents", label: "Печатные агенты"/);
  assert.match(appSource, /if \(item\.id === "agents"\) return canManagePrintAgents\(\);/);
  assert.match(appSource, /if \(page === "agents" && !canManagePrintAgents\(\)\)/);
  assert.match(appSource, /if \(appState\.page === "agents"\) return renderPrintAgentsContent\(\);/);
  assert.match(appSource, /bindPrintAgentsEvents\(\);/);
  assert.match(appSource, /resetPrintAgents\(\);/);
  assert.match(appSource, /\(appState\.page === "agents" && !canManagePrintAgents\(\)\) \|\|/);
  assert.match(appSource, /if \(page === "agents" && canManagePrintAgents\(\) && !paState\.loading\)/);
  assert.match(appSource, /\n  "agents",\n/);
});

test("index.html грузит print-agents.js между журналом и app.js", () => {
  const journal = indexSource.indexOf("audit-journal.js?v=");
  const agents = indexSource.indexOf("print-agents.js?v=");
  const app = indexSource.indexOf("app.js?v=");
  assert.ok(journal > 0 && agents > journal, "print-agents.js идет после audit-journal.js");
  assert.ok(agents < app, "print-agents.js идет до app.js");
  // Токен растёт с каждой правкой стилей; он не может быть старше стилей печатных агентов.
  const stylesToken = indexSource.match(/styles\.css\?v=(\d{8})[\w-]*/)?.[1] || "";
  assert.ok(stylesToken >= "20261201", `токен styles.css старше стилей печатных агентов: ${stylesToken}`);
});

test("стили страницы объявлены", () => {
  assert.match(stylesSource, /\.pa__token \{/);
  assert.match(stylesSource, /\.pa__form \{/);
});
