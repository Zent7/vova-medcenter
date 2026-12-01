// Печатные агенты рабочих мест: страница только для админа. Здесь админ выдает токен агента для ПК
// медцентра и отзывает его. Токен показывается один раз: агент хранит его в agent.json, в базе лежит
// только хеш. Список читается через /print-agents; сервер отвечает 403 не-админу сам.
//
// Файл грузится после audit-journal.js и до app.js. Из app.js берутся apiRequest, humanizeApiError,
// renderApp, appState, data, ensureCentersLoaded, escapeHtml и showToast. app.js вызывает
// renderPrintAgentsContent (страница), bindPrintAgentsEvents (после каждой перерисовки),
// loadPrintAgents (вход в раздел) и resetPrintAgents (выход из программы).

const PA_TIME_ZONE = "Europe/Moscow";

function canManagePrintAgents() {
  return appState.auth.roleCode === "admin";
}

function paInitialState() {
  return {
    agents: null,
    loading: false,
    error: "",
    requestId: 0,
    formOpen: false,
    saving: false,
    formError: "",
    draft: { name: "", centerId: "", printer: "" },
    issued: null,
    busyId: null,
  };
}

const paState = paInitialState();

// Выход из программы: токен из памяти убираем, ответ, который еще летит, отбрасываем.
function resetPrintAgents() {
  const requestId = paState.requestId + 1;
  Object.assign(paState, paInitialState(), { requestId });
}

// Время последней связи по Москве: «01.12.2026, 21:30». Сервер отдает время с поясом; без пояса считаем UTC.
function paFormatWhen(value) {
  if (!value) return "—";
  const text = String(value);
  const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/.test(text);
  const date = new Date(hasZone ? text : `${text}Z`);
  if (Number.isNaN(date.getTime())) return text;
  return date.toLocaleString("ru-RU", {
    timeZone: PA_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function paStatusLabel(agent) {
  if (agent.revoked_at) return "Отозван";
  return agent.online ? "В сети" : "Не в сети";
}

// Загрузка агентов и списка медцентров (для формы). Каждый запрос получает номер: отвечает только последний.
async function loadPrintAgents() {
  const requestId = ++paState.requestId;
  paState.loading = true;
  paState.error = "";
  renderApp();
  try {
    const [agents] = await Promise.all([
      apiRequest("/print-agents"),
      ensureCentersLoaded().catch(() => []),
    ]);
    if (requestId !== paState.requestId) return;
    paState.agents = Array.isArray(agents) ? agents : [];
  } catch (error) {
    if (requestId !== paState.requestId) return;
    paState.error = humanizeApiError(error, "Не удалось загрузить печатные агенты");
  } finally {
    if (requestId === paState.requestId) {
      paState.loading = false;
      renderApp();
    }
  }
}

function paOpenForm() {
  paState.formOpen = true;
  paState.formError = "";
  paState.draft = { name: "", centerId: "", printer: "" };
  renderApp();
}

function paCloseForm() {
  paState.formOpen = false;
  paState.formError = "";
  renderApp();
}

// Черновик сохраняем до отправки, чтобы перерисовка во время запроса не стерла введенное.
async function paSubmitForm() {
  const root = document.querySelector("[data-print-agents]");
  const name = String(root?.querySelector("[data-pa-name]")?.value ?? "").trim();
  const centerId = String(root?.querySelector("[data-pa-center]")?.value ?? "");
  const printer = String(root?.querySelector("[data-pa-printer]")?.value ?? "").trim();
  paState.draft = { name, centerId, printer };
  if (!name) {
    paState.formError = "Укажите название рабочего места, например «Регистратура, ПК 1»";
    renderApp();
    return;
  }
  paState.saving = true;
  paState.formError = "";
  renderApp();
  try {
    const created = await apiRequest("/print-agents", {
      method: "POST",
      body: {
        name,
        center_id: centerId ? Number(centerId) : null,
        printer_name: printer || null,
      },
    });
    paState.issued = created;
    paState.formOpen = false;
    paState.draft = { name: "", centerId: "", printer: "" };
    paState.saving = false;
    await loadPrintAgents();
  } catch (error) {
    paState.saving = false;
    paState.formError = humanizeApiError(error, "Не удалось выдать токен");
    renderApp();
  }
}

async function paRevokeAgent(agentId) {
  const agent = (paState.agents || []).find((item) => item.id === agentId);
  if (!agent) return;
  const confirmed = window.confirm(
    `Отозвать агент «${agent.name}»? Он перестанет забирать задания печати. Вернуть его можно только новым токеном.`,
  );
  if (!confirmed) return;
  paState.busyId = agentId;
  paState.error = "";
  renderApp();
  try {
    await apiRequest(`/print-agents/${agentId}/revoke`, { method: "POST" });
    paState.busyId = null;
    await loadPrintAgents();
  } catch (error) {
    paState.busyId = null;
    paState.error = humanizeApiError(error, "Не удалось отозвать агент");
    renderApp();
  }
}

async function paCopyToken() {
  const token = paState.issued?.token;
  if (!token) return;
  try {
    await navigator.clipboard.writeText(token);
    showToast("Токен скопирован");
  } catch {
    showToast("Не удалось скопировать: выделите токен и скопируйте вручную");
  }
}

function paDismissIssued() {
  paState.issued = null;
  renderApp();
}

function renderPrintAgentsForm() {
  const centers = data.centers || [];
  const draft = paState.draft;
  return `
    <form class="pa__form" data-pa-form>
      <label class="field">
        <span>Название рабочего места</span>
        <input type="text" maxlength="120" data-pa-name value="${escapeHtml(draft.name)}" placeholder="Регистратура, ПК 1" />
      </label>
      <label class="field">
        <span>Медцентр</span>
        <select data-pa-center>
          <option value="">Все центры</option>
          ${centers
            .map(
              (center) =>
                `<option value="${escapeHtml(String(center.id))}"${String(center.id) === draft.centerId ? " selected" : ""}>${escapeHtml(center.name)}</option>`,
            )
            .join("")}
        </select>
      </label>
      <label class="field">
        <span>Принтер</span>
        <input type="text" maxlength="255" data-pa-printer value="${escapeHtml(draft.printer)}" placeholder="Пусто — принтер по умолчанию" />
      </label>
      <div class="pa__actions">
        <button class="primary-button" type="button" data-pa-save ${paState.saving ? "disabled" : ""}>${paState.saving ? "Выдаем..." : "Выдать токен"}</button>
        <button class="ghost-button" type="button" data-pa-cancel ${paState.saving ? "disabled" : ""}>Отмена</button>
      </div>
      ${paState.formError ? `<div class="note employee-note employee-note--error">${escapeHtml(paState.formError)}</div>` : ""}
    </form>`;
}

function renderPrintAgentsIssued() {
  const issued = paState.issued;
  if (!issued) return "";
  return `
    <div class="note" data-pa-issued>
      <strong>Токен агента «${escapeHtml(issued.name)}»</strong>
      <p>Скопируйте его сейчас и впишите в agent.json на ПК рабочего места. Повторно токен не показывается. Если он потерян, выдайте новый, а этот отзовите.</p>
      <code class="pa__token">${escapeHtml(issued.token)}</code>
      <div class="pa__actions">
        <button class="primary-button" type="button" data-pa-copy>Скопировать</button>
        <button class="ghost-button" type="button" data-pa-dismiss>Скрыть</button>
      </div>
    </div>`;
}

function renderPrintAgentsTable() {
  const agents = paState.agents;
  if (!agents) {
    return `<div class="empty">${paState.loading ? "Загружаем печатные агенты..." : "Список пока не загружен."}</div>`;
  }
  if (!agents.length) {
    return `<div class="empty">Печатных агентов пока нет. Выдайте токен для ПК рабочего места.</div>`;
  }
  return `
    <div class="data-table pa__table">
      <table>
        <thead>
          <tr><th>Рабочее место</th><th>Медцентр</th><th>Принтер</th><th>Связь</th><th>Последний вход</th><th></th></tr>
        </thead>
        <tbody>
          ${agents
            .map(
              (agent) => `
                <tr>
                  <td>${escapeHtml(agent.name)}</td>
                  <td>${escapeHtml(agent.center_name || "Все центры")}</td>
                  <td>${escapeHtml(agent.printer_name || "по умолчанию")}</td>
                  <td>${escapeHtml(paStatusLabel(agent))}</td>
                  <td>${escapeHtml(paFormatWhen(agent.last_seen_at))}</td>
                  <td>
                    ${
                      agent.revoked_at
                        ? `<span class="muted">Отозван ${escapeHtml(paFormatWhen(agent.revoked_at))}</span>`
                        : `<button class="ghost-button danger-button" type="button" data-pa-revoke="${agent.id}" ${paState.busyId === agent.id ? "disabled" : ""}>Отозвать</button>`
                    }
                  </td>
                </tr>`,
            )
            .join("")}
        </tbody>
      </table>
    </div>`;
}

function renderPrintAgentsContent() {
  return `
    <section class="card pa" data-print-agents>
      <div class="pa__head">
        <div>
          <h3>Печатные агенты</h3>
          <p class="muted">Агент стоит на ПК рабочего места и сам забирает задания тихой печати. Выдавать токены и отзывать агенты может только админ.</p>
        </div>
        <div class="pa__actions">
          <button class="ghost-button" type="button" data-pa-refresh ${paState.loading ? "disabled" : ""}>Обновить</button>
          ${paState.formOpen ? "" : `<button class="primary-button" type="button" data-pa-open>Выдать токен</button>`}
        </div>
      </div>
      ${paState.formOpen ? renderPrintAgentsForm() : ""}
      ${renderPrintAgentsIssued()}
      ${paState.error ? `<div class="note employee-note employee-note--error">${escapeHtml(paState.error)}</div>` : ""}
      ${renderPrintAgentsTable()}
    </section>`;
}

function bindPrintAgentsEvents() {
  const root = document.querySelector("[data-print-agents]");
  if (!root) return;
  root.querySelector("[data-pa-refresh]")?.addEventListener("click", () => loadPrintAgents());
  root.querySelector("[data-pa-open]")?.addEventListener("click", () => paOpenForm());
  root.querySelector("[data-pa-cancel]")?.addEventListener("click", () => paCloseForm());
  root.querySelector("[data-pa-save]")?.addEventListener("click", () => paSubmitForm());
  root.querySelector("[data-pa-copy]")?.addEventListener("click", () => paCopyToken());
  root.querySelector("[data-pa-dismiss]")?.addEventListener("click", () => paDismissIssued());
  root.querySelectorAll("[data-pa-revoke]").forEach((button) => {
    button.addEventListener("click", () => paRevokeAgent(Number(button.dataset.paRevoke)));
  });
}
