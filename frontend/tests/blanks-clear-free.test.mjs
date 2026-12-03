import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../public/demo/blanks-page.js", import.meta.url), "utf8");

function harness({ roleCode = "chairman", answer = "ОЧИСТИТЬ" } = {}) {
  const buttons = new Map();
  const button = () => ({
    handlers: {},
    addEventListener(event, handler) { this.handlers[event] = handler; },
  });
  const document = {
    querySelector: (selector) => {
      if (!buttons.has(selector)) buttons.set(selector, button());
      return buttons.get(selector);
    },
    querySelectorAll: () => [],
    getElementById: () => null,
  };
  const calls = [];
  const messages = [];
  const prompts = [];
  const window = {
    appState: { page: "blanks", blanksTab: "overview", auth: { roleCode } },
    data: {
      blanksLoaded: true,
      blanksBatches: [{ id: 1 }],
      blanksStats: [
        { blank_type: "driver_medical_certificate", total: 10, free: 7 },
        { blank_type: "paper_certificates", total: 3, free: 2 },
      ],
    },
    escapeHtml: (value) => String(value ?? ""),
    getWorkspaceCenterName: () => "Медцентр 1",
    resolveWorkspaceCenterId: async () => 4,
    apiRequest: async (url, options) => {
      calls.push({ url, options });
      return url === "/blanks/clear-free" ? { center_id: 4, batches_deleted: 1, forms_deleted: 9, documents_detached: 0 } : [];
    },
    prompt: (text) => { prompts.push(text); return answer; },
    showToast: (text) => messages.push(text),
    renderApp: () => {},
  };
  vm.runInNewContext(source, { window, document, URLSearchParams, Date });
  return { window, buttons, calls, messages, prompts };
}

test("the chairman sees «Очистить свободные» next to «Очистить бланки», other roles see neither", () => {
  const chairman = harness().window.renderBlanksPage();
  assert.match(chairman, /data-blanks-clear-free[^>]*>Очистить свободные</);
  assert.match(chairman, /data-blanks-clear [^>]*>Очистить бланки</);

  for (const roleCode of ["admin", "operator", "doctor"]) {
    const html = harness({ roleCode }).window.renderBlanksPage();
    assert.doesNotMatch(html, /data-blanks-clear/, roleCode);
  }
});

test("«Очистить свободные» asks for the word and posts only the current center", async () => {
  const h = harness();
  h.window.bindBlanksHandlers();
  await h.buttons.get("[data-blanks-clear-free]").handlers.click();

  assert.match(h.prompts[0], /свободные номера \(9\)/);
  assert.match(h.prompts[0], /история выдачи останутся/);
  const clear = h.calls.filter((call) => call.url.startsWith("/blanks/clear"));
  assert.deepEqual(clear.map((call) => call.url), ["/blanks/clear-free"]);
  assert.equal(clear[0].options.method, "POST");
  assert.deepEqual(JSON.parse(clear[0].options.body), { center_id: 4 });
  assert.equal(h.messages.at(-1), "Свободные бланки удалены: номеров 9, пустых партий 1");
  assert.equal(h.window.data.blanksClearing, false);
});

test("without the confirmation word nothing is deleted", async () => {
  const h = harness({ answer: "да" });
  h.window.bindBlanksHandlers();
  await h.buttons.get("[data-blanks-clear-free]").handlers.click();

  assert.equal(h.calls.filter((call) => call.url.startsWith("/blanks/clear")).length, 0);
  assert.equal(h.messages.at(-1), "Очистка отменена: слово ОЧИСТИТЬ не введено");
});

test("«Очистить бланки» still clears the whole center through /blanks/clear", async () => {
  const h = harness();
  h.window.bindBlanksHandlers();
  await h.buttons.get("[data-blanks-clear]").handlers.click();

  assert.match(h.prompts[0], /вместе с историей выдачи/);
  assert.deepEqual(
    h.calls.filter((call) => call.url.startsWith("/blanks/clear")).map((call) => call.url),
    ["/blanks/clear"],
  );
});
