import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// Уведомления ntfy: блок в «Сотрудниках», где админ задает сервер, топик и токен, придумывает
// случайный топик и отправляет тестовое уведомление. Проверяем связку в app.js по исходнику.

const testDir = dirname(fileURLToPath(import.meta.url));
const appSource = readFileSync(resolve(testDir, "../public/demo/app.js"), "utf8").replace(/\r\n/g, "\n");
const indexSource = readFileSync(resolve(testDir, "../public/demo/index.html"), "utf8");

function functionBody(name) {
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

test("блок ntfy стоит на странице сотрудников рядом с учетными записями", () => {
  assert.match(appSource, /<\/section>\n\s*\$\{renderNotificationSettingsCard\(\)\}\n(\s*\$\{renderPrintSettingsCard\(\)\}\n)?\s*<\/div>/);
  const loader = functionBody("loadStaffWorkspace");
  assert.match(loader, /await loadNotificationSettings\(\);/);
});

test("форма: сервер, топик, токен паролем и кнопки сохранения, топика и проверки", () => {
  const card = functionBody("renderNotificationSettingsCard");
  assert.match(card, /name="ntfy_url"/);
  assert.match(card, /name="ntfy_topic"[^>]*maxlength="64"/);
  assert.match(card, /name="ntfy_token" type="password" value=""/);
  assert.match(card, /name="clear_token" type="checkbox"/);
  assert.match(card, /id="notificationTopicGenerate"/);
  assert.match(card, /id="notificationTestSend"[^>]*settings\.source !== "off"/);
  assert.doesNotMatch(card, /ntfy_token \|\|/, "токен не подставляется в форму");
});

test("сохранение и проверка идут в API настроек уведомлений", () => {
  assert.match(functionBody("loadNotificationSettings"), /apiRequest\("\/notification-settings"\)/);
  const save = functionBody("saveNotificationSettings");
  assert.match(save, /apiRequest\("\/notification-settings", \{\s*method: "PUT"/);
  assert.match(save, /return humanizeApiError\(error, "Не удалось сохранить настройки уведомлений"\);/);
  assert.match(functionBody("sendTestNotification"), /apiRequest\("\/notification-settings\/test", \{ method: "POST"/);
});

test("придуманный топик длинный и случайный", () => {
  const generate = functionBody("generateNotificationTopic");
  assert.match(generate, /crypto\.getRandomValues\(bytes\)/);
  assert.match(generate, /new Uint8Array\(12\)/);
  const topic = new Function("window", `${generate}; return generateNotificationTopic();`)({ crypto: globalThis.crypto });
  assert.match(topic, /^medcenter-[0-9a-f]{24}$/);
});

test("выход сбрасывает настройки уведомлений, кэш app.js поднят", () => {
  assert.match(functionBody("signOutDemoStaff"), /data\.notificationSettings = null;/);
  // Токен не ниже поднятого под настройки ntfy: следующие правки app.js поднимают его дальше.
  const token = indexSource.match(/app\.js\?v=(\d{8})-/)?.[1];
  assert.ok(token && token >= "20261212", `токен кэша app.js: ${token}`);
});
