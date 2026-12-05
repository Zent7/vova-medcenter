// Печатные агенты рабочих мест: страница только для админа. Здесь админ выдает токен агента для ПК
// медцентра и отзывает его. Токен показывается один раз: агент хранит его в agent.json, в базе лежит
// только хеш. Список читается через /print-agents; сервер отвечает 403 не-админу сам.
//
// Здесь же выбор «Печать на этом ПК» для любого сотрудника (в конце файла).
//
// Файл грузится после audit-journal.js и до app.js. Из app.js берутся apiRequest, humanizeApiError,
// renderApp, appState, data, ensureCentersLoaded, escapeHtml, showToast, openActionModal, actionModal
// и actionModalContent. app.js вызывает renderPrintAgentsContent (страница), bindPrintAgentsEvents
// (после каждой перерисовки), loadPrintAgents (вход в раздел), resetPrintAgents (выход из программы),
// readPrintTarget (тихая печать), renderPrintTargetButton (перерисовка) и openPrintTargetDialog.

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
// Выбор «Печать на этом ПК» остается: он принадлежит компьютеру, а не сотруднику.
function resetPrintAgents() {
  const requestId = paState.requestId + 1;
  Object.assign(paState, paInitialState(), { requestId });
  ptState.requestId += 1;
  ptState.agents = null;
  ptState.loading = false;
  ptState.error = "";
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

// --- Печать на этом ПК ---------------------------------------------------------------------------
//
// Какой печатный агент печатает документы, отправленные с этого компьютера. Выбор хранится в
// браузере этого ПК (localStorage) и не зависит от сотрудника. Задание печати получает только
// выбранный агент: документ выходит на принтере того рабочего места, где нажали «Печать», а не на
// любом принтере медцентра. Пока агент не выбран, программа открывает документы для ручной печати.
// Список для выбора — /print-jobs/agents: действующие агенты центров сотрудника и агенты без центра.

const PRINT_TARGET_STORAGE_KEY = "silentPrint.target";

const ptState = { agents: null, loading: false, error: "", requestId: 0 };

// { mode: "agent", agentId, agentName } | { mode: "manual" } | { mode: "unset" }
function readPrintTarget() {
  let raw = null;
  try {
    raw = window.localStorage?.getItem(PRINT_TARGET_STORAGE_KEY) ?? null;
  } catch {
    raw = null;
  }
  if (!raw) return { mode: "unset" };
  try {
    const parsed = JSON.parse(raw);
    if (parsed?.mode === "manual") return { mode: "manual" };
    const agentId = Number(parsed?.agentId);
    if (parsed?.mode === "agent" && Number.isInteger(agentId) && agentId > 0) {
      return { mode: "agent", agentId, agentName: String(parsed.agentName || "") };
    }
  } catch {
    // Испорченная запись — как будто агент не выбран.
  }
  return { mode: "unset" };
}

function storePrintTarget(target) {
  const value =
    target?.mode === "agent"
      ? { mode: "agent", agentId: Number(target.agentId), agentName: String(target.agentName || "") }
      : target?.mode === "manual"
        ? { mode: "manual" }
        : null;
  try {
    if (value) window.localStorage?.setItem(PRINT_TARGET_STORAGE_KEY, JSON.stringify(value));
    else window.localStorage?.removeItem(PRINT_TARGET_STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}

function printTargetCaption(target) {
  if (target.mode === "agent") return `Печать: ${target.agentName || `агент №${target.agentId}`}`;
  if (target.mode === "manual") return "Печать: вручную";
  return "Печать: выбрать";
}

function printTargetHint(target) {
  if (target.mode === "agent") {
    return `Документы с этого ПК печатает агент «${target.agentName || target.agentId}». Нажмите, чтобы выбрать другой.`;
  }
  if (target.mode === "manual") {
    return "На этом ПК документы открываются для ручной печати. Нажмите, чтобы выбрать печатный агент.";
  }
  return "На этом ПК не выбран печатный агент: документы открываются для ручной печати. Нажмите, чтобы выбрать.";
}

// Кнопка в строке меню: подпись и подсказка по текущему выбору.
function renderPrintTargetButton() {
  const button = document.getElementById("printTargetButton");
  if (!button) return;
  const target = readPrintTarget();
  button.dataset.mode = target.mode;
  button.title = printTargetHint(target);
  button.setAttribute("aria-label", printTargetHint(target));
  const label = button.querySelector("[data-print-target-label]");
  if (label) label.textContent = printTargetCaption(target);
}

function ptAgentDetails(agent) {
  return [
    agent.center_name || "все центры",
    agent.printer_name ? `принтер ${agent.printer_name}` : "принтер по умолчанию",
  ].join(" · ");
}

function renderPrintTargetDialog() {
  const target = readPrintTarget();
  const agents = ptState.agents;
  const selectedId = target.mode === "agent" ? target.agentId : null;
  const missingSelected =
    selectedId !== null && Array.isArray(agents) && !agents.some((agent) => agent.id === selectedId);
  let list = "";
  if (ptState.loading && !agents) {
    list = `<div class="empty">Загружаем печатные агенты...</div>`;
  } else if (Array.isArray(agents) && !agents.length) {
    list = `<div class="empty">Печатных агентов пока нет. Их выдает админ в разделе «Печатные агенты».</div>`;
  } else if (Array.isArray(agents)) {
    list = agents
      .map(
        (agent) => `
          <button type="button" class="print-target__option${agent.id === selectedId ? " is-selected" : ""}" data-print-target-agent="${escapeHtml(String(agent.id))}" aria-pressed="${agent.id === selectedId ? "true" : "false"}">
            <span class="print-target__name">${escapeHtml(agent.name)}</span>
            <span class="print-target__status print-target__status--${agent.online ? "online" : "offline"}">${agent.online ? "В сети" : "Не в сети"}</span>
            <span class="print-target__details">${escapeHtml(ptAgentDetails(agent))}</span>
          </button>`,
      )
      .join("");
  }
  return `
    <div class="print-target" data-print-target-dialog>
      <p class="print-target__hint">Документы, которые печатают на этом компьютере, напечатает выбранный агент. Выберите агент, который установлен на этом ПК. Выбор запоминается в этом браузере.</p>
      ${missingSelected ? `<div class="note employee-note employee-note--error">Выбранный агент «${escapeHtml(target.agentName || target.agentId)}» больше недоступен: выберите другой.</div>` : ""}
      ${ptState.error ? `<div class="note employee-note employee-note--error">${escapeHtml(ptState.error)}</div>` : ""}
      <div class="print-target__list">
        ${list}
        <button type="button" class="print-target__option print-target__option--manual${target.mode === "manual" ? " is-selected" : ""}" data-print-target-manual aria-pressed="${target.mode === "manual" ? "true" : "false"}">
          <span class="print-target__name">Печатать вручную</span>
          <span class="print-target__details">Документ откроется, напечатайте его сами. Для ПК без агента.</span>
        </button>
      </div>
    </div>`;
}

function isPrintTargetDialogOpen() {
  return Boolean(
    actionModal &&
      !actionModal.classList.contains("hidden") &&
      actionModal.classList.contains("modal--print-target") &&
      actionModalContent?.querySelector("[data-print-target-dialog]"),
  );
}

function refreshPrintTargetDialog() {
  if (!isPrintTargetDialogOpen()) return;
  actionModalContent.innerHTML = renderPrintTargetDialog();
  bindPrintTargetDialog();
}

function choosePrintTarget(target) {
  if (!storePrintTarget(target)) {
    showToast("Не удалось сохранить выбор: браузер не дает записать настройки");
    return;
  }
  renderPrintTargetButton();
  actionModal?.classList.add("hidden");
  showToast(
    target.mode === "agent"
      ? `На этом ПК печатает агент «${target.agentName}»`
      : "На этом ПК документы открываются для ручной печати",
    4000,
  );
}

function bindPrintTargetDialog() {
  const root = actionModalContent?.querySelector("[data-print-target-dialog]");
  if (!root) return;
  root.querySelectorAll("[data-print-target-agent]").forEach((button) => {
    button.addEventListener("click", () => {
      const agentId = Number(button.dataset.printTargetAgent);
      const agent = (ptState.agents || []).find((item) => item.id === agentId);
      if (agent) choosePrintTarget({ mode: "agent", agentId, agentName: agent.name });
    });
  });
  root.querySelector("[data-print-target-manual]")?.addEventListener("click", () => {
    choosePrintTarget({ mode: "manual" });
  });
}

async function openPrintTargetDialog() {
  const requestId = ++ptState.requestId;
  ptState.loading = true;
  ptState.error = "";
  openActionModal("Печать на этом ПК", renderPrintTargetDialog(), "modal--print-target");
  bindPrintTargetDialog();
  try {
    const agents = await apiRequest("/print-jobs/agents");
    if (requestId !== ptState.requestId) return;
    ptState.agents = Array.isArray(agents) ? agents : [];
  } catch (error) {
    if (requestId !== ptState.requestId) return;
    ptState.error = humanizeApiError(error, "Не удалось загрузить печатные агенты");
  } finally {
    if (requestId === ptState.requestId) {
      ptState.loading = false;
      refreshPrintTargetDialog();
    }
  }
}
