(function () {
  const NUMBER_ONLY_RE = /^\d+$/;
  // Как BLANK_BATCH_PART_NAME_MAX_LENGTH на бэкенде.
  const PACK_NAME_MAX_LENGTH = 120;

  function esc(value) {
    return window.escapeHtml ? window.escapeHtml(value) : String(value ?? "");
  }

  function formatDate(value) {
    if (!value) return "—";
    try {
      return new Date(value).toLocaleDateString("ru-RU", {
        day: "2-digit",
        month: "2-digit",
        year: "2-digit",
        timeZone: "Europe/Moscow",
      });
    } catch {
      return String(value);
    }
  }

  function formatDateTime(value) {
    if (!value) return "—";
    try {
      return new Date(value).toLocaleString("ru-RU", {
        day: "2-digit",
        month: "2-digit",
        year: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        timeZone: "Europe/Moscow",
      });
    } catch {
      return String(value);
    }
  }

  function normalizeText(value) {
    return String(value ?? "").trim().toLowerCase();
  }

  function getTypeName(code) {
    const item = (window.data?.blanksTypes || []).find((entry) => entry.code === code);
    return item?.name || code;
  }

  // Справки на обычной бумаге (ГТО, 095у и др.) получают автономер и в базе лежат
  // под типом «Водительская». Показываем их отдельным разделом, чтобы в
  // «Водительской» были только ВУ. Тип виртуальный: бэкенд принимает его код как
  // фильтр списка и партий и отдаёт в статистике отдельной строкой.
  const PAPER_CERTIFICATES_CODE = "paper_certificates";
  const PAPER_CERTIFICATES_NAME = "Справки на бумаге";

  function getFormTypeName(item) {
    return item?.is_paper_certificate ? PAPER_CERTIFICATES_NAME : getTypeName(item?.blank_type);
  }

  // Бланк выдан дубликатом утраченной справки: номер и дата выдачи первоначального бланка.
  function renderDuplicateOfNote(item) {
    if (!item?.duplicate_of_full_number) return "";
    const issuedAt = item.duplicate_of_issued_at ? ` от ${formatDate(item.duplicate_of_issued_at)}` : "";
    return `<div class="blank-duplicate-of">Дубликат бланка ${esc(item.duplicate_of_full_number)}${esc(issuedAt)}</div>`;
  }

  function getStatusMeta(status) {
    const map = {
      free: { label: "Свободен", className: "free" },
      issued: { label: "Выдан", className: "issued" },
      spoiled: { label: "Испорчен", className: "spoiled" },
      cancelled: { label: "Аннулирован", className: "cancelled" },
    };
    return map[status] || { label: status || "—", className: "free" };
  }

  const BLANKS_FORMS_PAGE_SIZE = 50;
  const BLANKS_CLEAR_CONFIRM_WORD = "ОЧИСТИТЬ";
  let blanksSearchTimer = null;

  // Номер последнего запроса списка номеров. Поиск уходит на сервер по мере ввода, и
  // ответ на «00» мог прийти позже ответа на «000123» и подменить его. Показываем
  // только ответ на последний запрос; номер берёт и полная загрузка раздела.
  let blanksFormsRequestId = 0;

  // Раздел перерисовывается целиком (renderApp заменяет innerHTML), и строка поиска
  // каждый раз создаётся заново. Из «Номеров бланков» фокус уходил после первой же
  // цифры — ответ на поиск перерисовывал страницу, и остальные цифры терялись, — а в
  // «Истории выдачи» курсор прыгал в конец номера, и следующая цифра вставала не туда.
  // Перед перерисовкой запоминаем, в какой строке поиска и где стоял курсор, после
  // неё возвращаем его в новую строку.
  const BLANKS_SEARCH_FIELDS = ["[data-blanks-search]", "[data-blanks-history-search]"];
  let focusedSearchField = null;

  function getPageDocument() {
    return typeof document === "undefined" ? null : document;
  }

  function rememberFocusedSearchField() {
    focusedSearchField = null;
    const active = getPageDocument()?.activeElement;
    if (!active || typeof active.matches !== "function") return;
    const selector = BLANKS_SEARCH_FIELDS.find((item) => active.matches(item));
    if (!selector) return;
    focusedSearchField = {
      selector,
      selectionStart: active.selectionStart,
      selectionEnd: active.selectionEnd,
      selectionDirection: active.selectionDirection,
    };
  }

  function restoreFocusedSearchField() {
    const saved = focusedSearchField;
    focusedSearchField = null;
    const pageDocument = getPageDocument();
    if (!saved || !pageDocument) return;
    // Фокус, который за время перерисовки ушёл в другое поле, не отнимаем.
    const active = pageDocument.activeElement;
    if (active && active !== pageDocument.body && active !== pageDocument.documentElement) return;
    const input = pageDocument.querySelector(saved.selector);
    if (!input || typeof input.focus !== "function") return;
    input.focus();
    const length = String(input.value ?? "").length;
    const position = (value) => (Number.isInteger(value) ? Math.min(value, length) : length);
    try {
      input.setSelectionRange?.(position(saved.selectionStart), position(saved.selectionEnd), saved.selectionDirection || "none");
    } catch {
      // Поле без выделения текста: курсор остаётся там, где его поставил браузер.
    }
  }

  // Очистка удаляет номера медцентра без возможности вернуть, поэтому обе
  // кнопки очистки доступны только админу — это же проверяет бэкенд.
  function canClearBlanks() {
    return window.appState?.auth?.roleCode === "admin";
  }

  // Обе кнопки очистки открывают одно окно: в нём выбирают один номер, диапазон
  // номеров или все номера медцентра. Окно заранее показывает, сколько номеров и в
  // каких статусах попадёт под удаление, и просит ввести слово ОЧИСТИТЬ.
  const BLANKS_CLEAR_MODES = {
    free: {
      path: "/blanks/clear-free",
      title: "Очистить свободные",
      intro:
        "Удаляются только свободные номера. Выданные, испорченные и аннулированные номера остаются вместе с историей выдачи.",
      submitLabel: "Удалить свободные",
    },
    all: {
      path: "/blanks/clear",
      title: "Очистить бланки",
      intro:
        "Номера удаляются в любом статусе вместе с историей выдачи. Напечатанные документы остаются, но теряют связь с номером бланка.",
      submitLabel: "Удалить номера",
    },
  };

  const BLANKS_CLEAR_SCOPES = [
    { value: "number", label: "Один номер" },
    { value: "range", label: "Диапазон номеров" },
    { value: "center", label: "Все номера медцентра" },
  ];

  // Номер и диапазон удаляет отдельный запрос, а не /blanks/clear с лишними полями:
  // сервер старой версии ответит на него 404 и ничего не удалит, а не очистит
  // весь медцентр.
  const BLANKS_CLEAR_RANGE_PATH = "/blanks/clear-range";

  function buildBlanksClearRequest(mode, selection, centerId) {
    const config = BLANKS_CLEAR_MODES[mode];
    if (selection.scope === "center") return { path: config.path, body: { center_id: centerId } };
    return {
      path: BLANKS_CLEAR_RANGE_PATH,
      body: { center_id: centerId, ...selection.payload, only_free: mode === "free" },
    };
  }

  function humanizeBlanksError(error, fallback) {
    return window.humanizeApiError
      ? window.humanizeApiError(error, fallback)
      : String(error?.message || error || fallback);
  }

  function getClearTypeOptions() {
    const types = Array.isArray(window.data?.blanksTypes) ? window.data.blanksTypes : [];
    return [
      ...types.map((item) => ({ code: item.code, name: item.name })),
      { code: PAPER_CERTIFICATES_CODE, name: PAPER_CERTIFICATES_NAME },
    ];
  }

  // Подсказки для поля «Серия»: серии заведённых партий выбранного типа бланка.
  function getClearSeriesOptions(typeCode) {
    const batches = Array.isArray(window.data?.blanksBatches) ? window.data.blanksBatches : [];
    const series = batches
      .filter((batch) =>
        typeCode === PAPER_CERTIFICATES_CODE
          ? batch.is_paper_certificate
          : batch.blank_type === typeCode && !batch.is_paper_certificate,
      )
      .map((batch) => String(batch.series || "").trim())
      .filter(Boolean);
    return [...new Set(series)].sort((left, right) => left.localeCompare(right, "ru"));
  }

  // Номера сравниваем строками: «000010» больше «9», а длинный номер не теряет точность.
  function compareNumberStrings(left, right) {
    const a = left.replace(/^0+(?=\d)/, "");
    const b = right.replace(/^0+(?=\d)/, "");
    return a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
  }

  function readBlanksClearSelection(form) {
    const scope = form.elements.scope?.value || "number";
    if (scope === "center") return { scope, payload: {} };

    const blankType = String(form.elements.blank_type?.value || "").trim();
    const series = String(form.elements.series?.value || "").trim();
    const numberFrom = String(form.elements.number_from?.value || "").trim();
    const numberTo = scope === "range" ? String(form.elements.number_to?.value || "").trim() : numberFrom;
    if (!blankType) return { scope, error: "Выберите тип бланка.", incomplete: true };
    if (!numberFrom) {
      return {
        scope,
        error: scope === "range" ? "Укажите первый номер диапазона." : "Укажите номер бланка.",
        incomplete: true,
      };
    }
    if (!numberTo) return { scope, error: "Укажите последний номер диапазона.", incomplete: true };
    if (!NUMBER_ONLY_RE.test(numberFrom) || !NUMBER_ONLY_RE.test(numberTo)) {
      return { scope, error: "Номер вводите только цифрами, без серии. Серию впишите в поле «Серия»." };
    }
    if (compareNumberStrings(numberTo, numberFrom) < 0) {
      return { scope, error: "Последний номер диапазона меньше первого." };
    }
    return {
      scope,
      payload: { blank_type: blankType, series: series || null, number_from: numberFrom, number_to: numberTo },
    };
  }

  function describeBlanksClearPreview(mode, scope, preview) {
    const count = (key) => Number(preview?.[key] || 0);
    const total = count("total");
    const free = count("free");
    const kept = total - free;
    if (!total) {
      if (scope === "center") return "В этом медцентре номеров бланков нет.";
      return scope === "range"
        ? "В этом диапазоне номеров нет. Проверьте тип бланка, серию и номера."
        : "Такого номера в этом медцентре нет. Проверьте тип бланка, серию и номер.";
    }

    const lines = [];
    const first = preview?.first_number;
    const last = preview?.last_number;
    if (first) lines.push(first === last ? `Номер ${first}` : `Номера с ${first} по ${last}`);
    const byStatus = [
      ["свободных", free],
      ["выданных", count("issued")],
      ["испорченных", count("spoiled")],
      ["аннулированных", count("cancelled")],
    ]
      .filter(([, value]) => value)
      .map(([label, value]) => `${label} ${value}`);
    lines.push(`Найдено номеров: ${total}${byStatus.length ? ` — ${byStatus.join(", ")}` : ""}.`);
    const series = Array.isArray(preview?.series) ? preview.series : [];
    if (series.length > 1) {
      lines.push(
        `Серии: ${series.map((item) => item || "без серии").join(", ")}. ` +
          "Чтобы удалить номера одной серии, впишите её в поле «Серия».",
      );
    }
    if (mode === "free") {
      lines.push(free ? `Будет удалено свободных номеров: ${free}.` : "Свободных среди них нет — удалять нечего.");
      if (kept) lines.push(`Останутся с историей выдачи: ${kept}. Их удаляет кнопка «Очистить бланки».`);
      if (free) {
        lines.push(
          scope === "center"
            ? "Партии и пачки, где не останется номеров, исчезнут."
            : "Партия или пачка, где не останется номеров, исчезнет. Удалённые номера можно завести заново через «Добавить».",
        );
      }
    } else {
      lines.push(`Будет удалено номеров: ${total}.`);
      if (kept) {
        lines.push(
          `История выдачи ${total === 1 ? "этого номера" : "этих номеров"} тоже удалится, напечатанные документы останутся.`,
        );
      }
      lines.push(
        scope === "center"
          ? "Все партии и пачки медцентра удалятся, автонумерация начнётся с 1. Нумерация справок ЛМК не меняется."
          : "Партия или пачка, где не останется номеров, исчезнет. Удалённые номера можно завести заново через «Добавить».",
      );
    }
    return lines.join("\n");
  }

  function describeBlanksClearResult(mode, scope, result) {
    const deleted = Number(result?.forms_deleted || 0);
    const batches = Number(result?.batches_deleted || 0);
    const kept = Number(result?.forms_kept || 0);
    if (scope === "center") {
      return mode === "free"
        ? `Свободные бланки удалены: номеров ${deleted}, пустых партий ${batches}`
        : `Бланки очищены: удалено партий ${batches}, номеров ${deleted}`;
    }
    if (!deleted) {
      return kept
        ? `Ничего не удалено: свободных номеров нет, выданные и испорченные остались (${kept})`
        : "Ничего не удалено: таких номеров нет";
    }
    let text = `${mode === "free" ? "Удалено свободных номеров" : "Удалено номеров"}: ${deleted}`;
    if (batches) text += `, пустых партий: ${batches}`;
    if (kept) text += `. Остались с историей выдачи: ${kept}`;
    return text;
  }

  function openBlanksClearDialog(mode) {
    const config = BLANKS_CLEAR_MODES[mode];
    const data = window.data || {};
    if (!config || data.blanksClearing) return;

    const centerName = window.getWorkspaceCenterName?.() || window.appState?.centerFilter || "Медцентр";
    // Медцентр берём при открытии окна: при смене медцентра окно закрывается.
    const centerIdPromise = Promise.resolve().then(() => window.resolveWorkspaceCenterId?.());
    centerIdPromise.catch(() => {});
    const types = getClearTypeOptions();
    const filterType = window.appState?.blanksFilterType;
    const selectedType = types.some((item) => item.code === filterType) ? filterType : types[0]?.code || "";

    window.openActionModal(
      `${config.title} — ${centerName}`,
      `
      <form id="blanksClearForm" class="blank-split-form blank-clear-form" novalidate>
        <p>${esc(config.intro)}</p>
        <fieldset class="blank-clear-scope">
          <legend>Что очистить</legend>
          ${BLANKS_CLEAR_SCOPES.map(
            (scope, index) => `
            <label><input type="radio" name="scope" value="${scope.value}" ${index === 0 ? "checked" : ""} /> ${esc(scope.label)}</label>`,
          ).join("")}
        </fieldset>
        <div class="visit-form__grid" data-clear-fields>
          <label class="field">
            <span>Тип бланка</span>
            <select name="blank_type">
              ${types
                .map((item) => `<option value="${esc(item.code)}" ${item.code === selectedType ? "selected" : ""}>${esc(item.name)}</option>`)
                .join("")}
            </select>
          </label>
          <label class="field">
            <span>Серия</span>
            <input name="series" list="blanksClearSeriesOptions" placeholder="Любая" autocomplete="off" />
            <datalist id="blanksClearSeriesOptions" data-clear-series-options></datalist>
          </label>
          <label class="field">
            <span data-clear-from-label>Номер</span>
            <input name="number_from" inputmode="numeric" placeholder="000001" autocomplete="off" />
          </label>
          <label class="field" data-clear-to-field hidden>
            <span>Номер по</span>
            <input name="number_to" inputmode="numeric" placeholder="000010" autocomplete="off" />
          </label>
        </div>
        <p class="muted" data-clear-fields-hint>Номер вводите без серии, как при добавлении партии. Пустая серия — любая серия этого типа.</p>
        <div class="blank-split-preview" data-clear-preview aria-live="polite"></div>
        <label class="field">
          <span>Чтобы подтвердить, введите слово ${BLANKS_CLEAR_CONFIRM_WORD}</span>
          <input name="confirm_word" autocomplete="off" />
        </label>
        <p class="muted">Вернуть удалённое нельзя.</p>
        <div data-clear-error class="form-error" role="alert" hidden></div>
        <div class="visit-form__actions">
          <button type="button" class="ghost-button" data-clear-cancel>Отмена</button>
          <button type="submit" class="ghost-button danger-button">${esc(config.submitLabel)}</button>
        </div>
      </form>`,
      "modal--blank-split modal--blank-clear",
    );

    const form = document.getElementById("blanksClearForm");
    if (!form) return;
    const fields = form.querySelector("[data-clear-fields]");
    const fieldsHint = form.querySelector("[data-clear-fields-hint]");
    const toField = form.querySelector("[data-clear-to-field]");
    const fromLabel = form.querySelector("[data-clear-from-label]");
    const seriesOptions = form.querySelector("[data-clear-series-options]");
    const preview = form.querySelector("[data-clear-preview]");
    const errorBox = form.querySelector("[data-clear-error]");
    let saving = false;
    let previewTimer = null;
    let previewRequest = 0;

    const showError = (message) => {
      errorBox.textContent = message;
      errorBox.hidden = false;
    };

    const refreshPreview = () => {
      window.clearTimeout?.(previewTimer);
      const request = ++previewRequest;
      const selection = readBlanksClearSelection(form);
      if (selection.error) {
        preview.textContent = selection.incomplete ? "" : selection.error;
        return;
      }
      preview.textContent = "Считаю номера…";
      previewTimer = window.setTimeout(async () => {
        try {
          const centerId = await centerIdPromise;
          const result = await window.apiRequest("/blanks/clear/preview", {
            method: "POST",
            body: JSON.stringify({ center_id: Number(centerId), ...selection.payload }),
          });
          if (request === previewRequest) preview.textContent = describeBlanksClearPreview(mode, selection.scope, result);
        } catch (error) {
          if (request === previewRequest) preview.textContent = humanizeBlanksError(error, "Не удалось посчитать номера");
        }
      }, 300);
    };

    const applyType = () => {
      seriesOptions.innerHTML = getClearSeriesOptions(form.elements.blank_type?.value || "")
        .map((series) => `<option value="${esc(series)}"></option>`)
        .join("");
    };

    const applyScope = () => {
      const scope = form.elements.scope?.value || "number";
      fields.hidden = scope === "center";
      fieldsHint.hidden = scope === "center";
      toField.hidden = scope !== "range";
      fromLabel.textContent = scope === "range" ? "Номер с" : "Номер";
      errorBox.hidden = true;
      refreshPreview();
    };

    form.addEventListener("change", (event) => {
      const name = event.target?.name;
      if (name === "scope") applyScope();
      if (name === "blank_type") {
        applyType();
        refreshPreview();
      }
    });
    form.addEventListener("input", (event) => {
      const name = event.target?.name;
      if (!["series", "number_from", "number_to", "confirm_word"].includes(name)) return;
      errorBox.hidden = true;
      if (name !== "confirm_word") refreshPreview();
    });
    form.querySelector("[data-clear-cancel]").addEventListener("click", () => window.closeActionModal());

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (saving) return;
      const selection = readBlanksClearSelection(form);
      if (selection.error) {
        showError(selection.error);
        return;
      }
      if (String(form.elements.confirm_word?.value || "").trim().toUpperCase() !== BLANKS_CLEAR_CONFIRM_WORD) {
        showError(`Чтобы подтвердить удаление, введите слово ${BLANKS_CLEAR_CONFIRM_WORD}.`);
        form.elements.confirm_word?.focus?.();
        return;
      }

      saving = true;
      errorBox.hidden = true;
      window.clearTimeout?.(previewTimer);
      previewRequest += 1;
      const controls = [...form.querySelectorAll("input, select, button")];
      controls.forEach((control) => {
        control.disabled = true;
      });
      data.blanksClearing = true;
      window.renderApp?.();
      let cleared = false;
      try {
        const centerId = await centerIdPromise;
        const request = buildBlanksClearRequest(mode, selection, Number(centerId));
        const result = await window.apiRequest(request.path, {
          method: "POST",
          body: JSON.stringify(request.body),
        });
        cleared = true;
        if (document.getElementById("blanksClearForm") === form) window.closeActionModal();
        window.appState.blanksFormOpen = false;
        window.appState.blanksHistorySearch = "";
        resetFormsPage();
        window.persistDemoState?.();
        window.showToast?.(describeBlanksClearResult(mode, selection.scope, result));
      } catch (error) {
        showError(humanizeBlanksError(error, "Не удалось очистить бланки"));
      } finally {
        saving = false;
        controls.forEach((control) => {
          control.disabled = false;
        });
        data.blanksClearing = false;
        if (cleared) {
          await loadBlanksData({ force: true });
        } else {
          window.renderApp?.();
        }
      }
    });

    applyType();
    applyScope();
    form.elements.number_from?.focus?.();
  }

  function getFormsPage() {
    const page = Number.parseInt(String(window.appState?.blanksFormsPage || "1"), 10);
    return Number.isFinite(page) && page > 0 ? page : 1;
  }

  function resetFormsPage() {
    window.appState.blanksFormsPage = 1;
  }

  function buildFormsPageQuery(centerId) {
    const page = getFormsPage();
    const params = new URLSearchParams({
      center_id: String(centerId),
      limit: String(BLANKS_FORMS_PAGE_SIZE),
      offset: String((page - 1) * BLANKS_FORMS_PAGE_SIZE),
    });
    const status = window.appState?.blanksFilterStatus || "all";
    const blankType = window.appState?.blanksFilterType || "all";
    const search = String(window.appState?.blanksSearch || "").trim();
    if (status !== "all") params.set("status", status);
    if (blankType !== "all") params.set("blank_type", blankType);
    if (search) params.set("search", search);
    return params.toString();
  }

  function applyFormsPage(forms) {
    const data = window.data;
    data.blanksForms = Array.isArray(forms?.items) ? forms.items : [];
    data.blanksFormsTotal = Number(forms?.total || 0);
    data.blanksFormsLimit = Number(forms?.limit || BLANKS_FORMS_PAGE_SIZE);
    data.blanksFormsOffset = Number(forms?.offset || 0);
  }

  // Номера могли кончиться раньше открытой страницы: тогда открываем последнюю.
  function moveToLastFormsPageIfBeyond() {
    const totalPages = Math.max(1, Math.ceil(Number(window.data?.blanksFormsTotal || 0) / BLANKS_FORMS_PAGE_SIZE));
    if (getFormsPage() <= totalPages) return false;
    window.appState.blanksFormsPage = totalPages;
    window.persistDemoState?.();
    return true;
  }

  async function loadBlanksData(options = {}) {
    const force = options.force === true;
    const data = window.data;
    if (!data || data.blanksLoading) return;

    // Флаг занятости ставим до первого await: раздел загружают и сам модуль, и
    // loadPageData() из app.js, а без этого оба вызова успевали пройти проверку
    // выше и уходили в API одновременно.
    data.blanksLoading = true;

    let centerId = null;
    try {
      centerId = await window.resolveWorkspaceCenterId?.();
    } catch (error) {
      data.blanksLoading = false;
      data.blanksError = window.humanizeApiError
        ? window.humanizeApiError(error, "Не удалось определить текущий медцентр")
        : String(error?.message || error || "Не удалось определить текущий медцентр");
      if (window.appState?.page === "blanks") window.renderApp?.();
      return;
    }

    if (data.blanksLoaded && Number(data.blanksCenterId) === Number(centerId) && !force) {
      data.blanksLoading = false;
      return;
    }

    data.blanksError = "";
    if (window.appState?.page === "blanks") {
      window.renderApp?.();
    }

    try {
      const centerQuery = new URLSearchParams({ center_id: String(centerId) }).toString();
      const formsQuery = buildFormsPageQuery(centerId);
      const formsRequestId = ++blanksFormsRequestId;
      const historyQuery = new URLSearchParams({
        center_id: String(centerId),
        status: "issued",
        limit: "1000",
      }).toString();
      const [types, stats, batches, forms, historyForms, numbering] = await Promise.all([
        window.apiRequest("/blanks/types"),
        window.apiRequest(`/blanks/stats?${centerQuery}`),
        window.apiRequest(`/blanks/batches?${centerQuery}`),
        window.apiRequest(`/blanks/forms/page?${formsQuery}`),
        window.apiRequest(`/blanks/forms?${historyQuery}`),
        window.apiRequest(`/centers/${centerId}/numbering`),
      ]);

      data.blanksTypes = Array.isArray(types) ? types : [];
      data.blanksStats = Array.isArray(stats?.items) ? stats.items : [];
      data.blanksBatches = Array.isArray(batches) ? batches : [];
      // Пока шла загрузка, поиск, фильтр или страница могли смениться: свежий список
      // номеров тогда приносит свой запрос, а этот ответ уже устарел.
      const formsAreCurrent = formsRequestId === blanksFormsRequestId;
      if (formsAreCurrent) applyFormsPage(forms);
      data.blanksHistoryForms = Array.isArray(historyForms) ? historyForms : [];
      data.blanksLmkNumbering = numbering && typeof numbering === "object" ? numbering : null;
      data.blanksLoaded = true;
      data.blanksCenterId = Number(centerId);

      if (formsAreCurrent && moveToLastFormsPageIfBeyond()) {
        data.blanksLoading = false;
        await loadBlanksData({ force: true });
        return;
      }
    } catch (error) {
      data.blanksError = window.humanizeApiError
        ? window.humanizeApiError(error, "Не удалось загрузить номерные бланки")
        : String(error?.message || error || "Не удалось загрузить номерные бланки");
    } finally {
      data.blanksLoading = false;
      if (window.appState?.page === "blanks") {
        window.renderApp?.();
      }
    }
  }

  // Ответ нужен, только если после него не ушёл новый запрос и медцентр не сменился.
  function isCurrentFormsRequest(requestId, centerId) {
    const data = window.data;
    return (
      requestId === blanksFormsRequestId &&
      Boolean(data?.blanksLoaded) &&
      Number(data?.blanksCenterId) === Number(centerId)
    );
  }

  // Поиск, фильтры и страницы меняют только список номеров, его и перечитываем одним
  // запросом. Полная загрузка тянет ещё остатки, партии и всю историю выдачи; поиску
  // она отвечала секундами, а набранное за это время не уходило на сервер вовсе:
  // loadBlanksData() молча пропускает вызов, пока идёт прежняя загрузка.
  async function loadBlanksFormsPage() {
    const data = window.data;
    if (!data) return;
    if (!data.blanksLoaded) {
      await loadBlanksData({ force: true });
      return;
    }

    let centerId = null;
    try {
      centerId = await window.resolveWorkspaceCenterId?.();
    } catch (error) {
      data.blanksError = window.humanizeApiError
        ? window.humanizeApiError(error, "Не удалось определить текущий медцентр")
        : String(error?.message || error || "Не удалось определить текущий медцентр");
      if (window.appState?.page === "blanks") window.renderApp?.();
      return;
    }

    const requestId = ++blanksFormsRequestId;
    try {
      const forms = await window.apiRequest(`/blanks/forms/page?${buildFormsPageQuery(centerId)}`);
      if (!isCurrentFormsRequest(requestId, centerId)) return;
      applyFormsPage(forms);
      data.blanksError = "";
      if (moveToLastFormsPageIfBeyond()) {
        await loadBlanksFormsPage();
        return;
      }
    } catch (error) {
      if (!isCurrentFormsRequest(requestId, centerId)) return;
      data.blanksError = window.humanizeApiError
        ? window.humanizeApiError(error, "Не удалось загрузить номера бланков")
        : String(error?.message || error || "Не удалось загрузить номера бланков");
    }
    if (window.appState?.page === "blanks") window.renderApp?.();
  }

  function parseNumbering(value) {
    const numeric = Number.parseInt(String(value ?? ""), 10);
    return Number.isFinite(numeric) && numeric >= 0 ? numeric : null;
  }

  function renderLmkNumberingCard() {
    const centerName = window.getWorkspaceCenterName?.() || window.appState?.centerFilter || "Медцентр";
    const data = window.data || {};
    const numbering = data.blanksLmkNumbering || null;
    const lastNumber = parseNumbering(numbering?.lmk_certificate_last_number);
    // Следующий номер считает бэкенд: после первой печати счёт ведёт уже
    // выданная справка, а не последний номер бумажного журнала.
    const nextNumber = parseNumbering(numbering?.lmk_certificate_next_number) ?? (lastNumber || 0) + 1;

    return `
      <form class="card" id="blanksLmkNumberForm">
        <h3>Нумерация справок ЛМК — ${esc(centerName)}</h3>
        <p class="muted">Справка ЛМК печатается на чистом листе, номерной бланк на неё не расходуется — номер присваивает программа. Впишите последний номер из бумажного журнала этого медцентра, чтобы нумерация продолжилась с него, а не началась заново.</p>
        <div class="visit-form__grid">
          <label class="field">
            <span>Последний выданный номер</span>
            <input name="lmk_certificate_last_number" inputmode="numeric" placeholder="391" value="${lastNumber === null ? "" : String(lastNumber)}" />
          </label>
        </div>
        <p class="muted">${
          lastNumber === null
            ? `Номер из бумажного журнала не задан. Следующая справка получит номер <strong>${nextNumber}</strong>.`
            : `Следующая справка получит номер <strong>${nextNumber}</strong>.`
        }</p>
        ${data.blanksLmkNumberError ? `<div class="form-error">${esc(data.blanksLmkNumberError)}</div>` : ""}
        <div class="visit-form__actions">
          <button type="submit" class="primary-button">${data.blanksLmkNumberSaving ? "Сохранение..." : "Сохранить"}</button>
        </div>
      </form>
    `;
  }

  function renderOverviewTab() {
    const items = Array.isArray(window.data?.blanksStats) ? window.data.blanksStats : [];
    if (!items.length) {
      return '<p class="muted">Пока нет партий бланков. Добавьте первую партию на вкладке «Партии».</p>';
    }

    return `
      <div class="stats-grid">
        ${items
          .map(
            (item) => `
              <article class="stat-card">
                <strong>${esc(item.blank_type_name || item.blank_type)}</strong>
                <span>Всего: ${Number(item.total || 0)}</span>
                <span>Свободно: ${Number(item.free || 0)}</span>
                <span>Выдано: ${Number(item.issued || 0)}</span>
                <span>Испорчено: ${Number(item.spoiled || 0)}</span>
                <span>Аннулировано: ${Number(item.cancelled || 0)}</span>
              </article>
            `,
          )
          .join("")}
      </div>
    `;
  }

  function renderBatchesTab() {
    const data = window.data || {};
    const appState = window.appState || {};
    const batches = Array.isArray(data.blanksBatches) ? data.blanksBatches : [];
    const typeOptions = Array.isArray(data.blanksTypes) ? data.blanksTypes : [];
    const centerName = window.getWorkspaceCenterName?.() || appState.centerFilter || "Медцентр";

    return `
      ${
        appState.blanksFormOpen
          ? `
            <form class="card blanks-batch-form" id="blanksBatchForm">
              <h3>Добавить диапазон номеров — ${esc(centerName)}</h3>
              <p class="muted">Диапазон будет принадлежать только выбранному медцентру. Укажите серию и первый с последним номером.</p>
              <div class="visit-form__grid">
                <label class="field">
                  <span>Тип бланка</span>
                  <select name="blank_type" required ${typeOptions.length ? "" : "disabled"}>
                    ${
                      typeOptions.length
                        ? typeOptions.map((item) => `<option value="${esc(item.code)}">${esc(item.name)}</option>`).join("")
                        : '<option value="">Список типов не загрузился</option>'
                    }
                  </select>
                  ${typeOptions.length ? "" : '<span class="muted">Список типов бланков не загрузился. Нажмите «Обновить» вверху страницы.</span>'}
                </label>
                <label class="field">
                  <span>Серия</span>
                  <input name="series" placeholder="АА" />
                </label>
                <label class="field">
                  <span>Номер с</span>
                  <input name="number_from" required placeholder="000001" />
                </label>
                <label class="field">
                  <span>Номер по</span>
                  <input name="number_to" required placeholder="000010" />
                </label>
                <label class="field">
                  <span>Дата получения</span>
                  <input type="date" name="received_at" />
                </label>
                <label class="field visit-form__wide">
                  <span>Комментарий</span>
                  <input name="comment" placeholder="Источник, примечание" />
                </label>
              </div>
              ${
                data.blanksFormError
                  ? `<div class="form-error">${esc(data.blanksFormError)}</div>`
                  : ""
              }
              <div class="visit-form__actions">
                <button type="button" class="ghost-button" data-blanks-close-form>Отмена</button>
                <button type="submit" class="primary-button" ${typeOptions.length ? "" : "disabled"}>${data.blanksFormSaving ? "Добавление..." : "Добавить"}</button>
              </div>
            </form>
          `
          : ""
      }
      ${renderLmkNumberingCard()}
      <article class="card">
        <h3>Поступившие бланки</h3>
        ${
          batches.length
            ? `
              <div class="data-table">
                <table>
                  <thead>
                    <tr>
                      <th>Пачки оператора</th>
                      <th>Дата</th>
                      <th>Тип</th>
                      <th>Серия</th>
                      <th>Диапазон</th>
                      <th>Кол-во</th>
                      <th>Своб.</th>
                      <th>Выдано</th>
                      <th>Испорч.</th>
                      <th>Аннул.</th>
                      <th>Комментарий</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${batches
                      .map(
                        (item) => `
                          <tr>
                            <td>${renderBatchPartsCell(item)}</td>
                            <td>${esc(formatDate(item.received_at || item.created_at))}</td>
                            <td>${esc(getFormTypeName(item))}</td>
                            <td>${esc(item.series || "—")}</td>
                            <td>${esc(item.series || "")}${String(item.number_from).padStart(item.number_width || 6, "0")}–${esc(item.series || "")}${String(item.number_to).padStart(item.number_width || 6, "0")}</td>
                            <td>${Number(item.quantity || 0)}</td>
                            <td>${Number(item.free_count || 0)}</td>
                            <td>${Number(item.issued_count || 0)}</td>
                            <td>${Number(item.spoiled_count || 0)}</td>
                            <td>${Number(item.cancelled_count || 0)}</td>
                            <td>${esc(item.comment || "—")}</td>
                          </tr>
                        `,
                      )
                      .join("")}
                  </tbody>
                </table>
              </div>
            `
            : '<p class="muted">Партий пока нет.</p>'
        }
      </article>
    `;
  }

  // Номер пачки и присвоенное ей название: «Пачка 2 «Иванова»». Текст без экранирования.
  function packTitle(part, name = part?.name) {
    const cleanName = String(name || "").trim();
    return `Пачка ${Number(part?.part_no)}${cleanName ? ` «${cleanName}»` : ""}`;
  }

  function formatBlankNumber(batch, value) {
    return `${batch.series || ""}${String(value).padStart(batch.number_width || 6, "0")}`;
  }

  function formatBlankRange(batch, from, to) {
    return from === to ? formatBlankNumber(batch, from) : `${formatBlankNumber(batch, from)}–${formatBlankNumber(batch, to)}`;
  }

  // «АА0001, АА0005, АА0009–АА0010»; длинный перечень обрывается.
  function formatBlankRangeList(batch, ranges, limit = 6) {
    const shown = ranges.slice(0, limit).map((range) => formatBlankRange(batch, range.number_from, range.number_to));
    if (ranges.length > limit) shown.push(`… ещё диапазонов: ${ranges.length - limit}`);
    return shown.join(", ");
  }

  function countBlankNumbers(ranges) {
    return ranges.reduce((total, range) => total + range.number_to - range.number_from + 1, 0);
  }

  // Свободные номера партии, не вошедшие ни в одну пачку (у неразбитой — все
  // свободные). Если сервер их не прислал, у неразбитой партии это вся партия.
  function getUnassignedRanges(batch) {
    if (Array.isArray(batch?.unassigned_ranges)) return batch.unassigned_ranges;
    if (batch?.parts?.length) return [];
    return [{ number_from: batch.number_from, number_to: batch.number_to, free_count: Number(batch.free_count ?? batch.quantity ?? 0) }];
  }

  function countUnassignedFree(batch) {
    return getUnassignedRanges(batch).reduce((total, range) => total + Number(range.free_count || 0), 0);
  }

  // Номера ranges, которые не задел ни один из cuts: 1–10 без 2–4 и 6–8 → 1, 5, 9–10.
  function subtractBlankRanges(ranges, cuts) {
    return ranges.flatMap((range) => cuts.reduce((pieces, cut) => pieces.flatMap((piece) => {
      if (cut.number_to < piece.number_from || cut.number_from > piece.number_to) return [piece];
      const rest = [];
      if (cut.number_from > piece.number_from) rest.push({ number_from: piece.number_from, number_to: cut.number_from - 1 });
      if (cut.number_to < piece.number_to) rest.push({ number_from: cut.number_to + 1, number_to: piece.number_to });
      return rest;
    }), [{ number_from: range.number_from, number_to: range.number_to }]));
  }

  // Пачки партии: каждый оператор берёт свою. Пока партия не разбита, предлагаем
  // разбить; у разбитой показываем свободные номера без пачки.
  function renderBatchPartsCell(item) {
    const parts = Array.isArray(item.parts) ? item.parts : [];
    if (!parts.length) {
      if (!canSplitBatch(item)) return '<span class="muted">Без пачек</span>';
      return `<button type="button" class="ghost-button" data-blank-split="${Number(item.id)}">Разбить на пачки</button>`;
    }
    const unassigned = getUnassignedRanges(item);
    return parts
      .map(
        (part) => `
          <div>${esc(packTitle(part))}: ${esc(formatBlankRange(item, part.number_from, part.number_to))}
            · своб. ${Number(part.free_count || 0)}, выдано ${Number(part.issued_count || 0)}</div>
        `,
      )
      .join("") +
      (unassigned.length
        ? `<div>Без пачки: ${esc(formatBlankRangeList(item, unassigned))} · своб. ${countUnassignedFree(item)}</div>`
        : "") +
      (canSplitBatch(item)
        ? `<button type="button" class="ghost-button" data-blank-split="${Number(item.id)}">Добавить пачку</button>`
        : "");
  }

  // У разбитой партии новые пачки делаются из свободных номеров без пачки.
  function canSplitBatch(item) {
    if (item.is_paper_certificate || String(item.comment || "").startsWith("Автонумерация")) return false;
    return !item.parts?.length || getUnassignedRanges(item).length > 0;
  }

  // Куски номеров, из которых программа предлагает пачки: неразбитая партия
  // целиком, у разбитой — свободные номера без пачки.
  function getSplitSpans(batch) {
    return batch.parts?.length ? getUnassignedRanges(batch) : [{ number_from: batch.number_from, number_to: batch.number_to }];
  }

  function splitSpanEvenly(span, count) {
    if (count < 1) return [];
    const total = span.number_to - span.number_from + 1;
    const size = Math.floor(total / count);
    const remainder = total % count;
    let from = span.number_from;
    return Array.from({ length: count }, (_, index) => {
      const to = from + size + (index < remainder ? 1 : 0) - 1;
      const range = { number_from: from, number_to: to };
      from = to + 1;
      return range;
    });
  }

  // Пачка не перескакивает через чужую пачку, поэтому каждый кусок делится
  // отдельно. Пачек на кусок — пропорционально его длине; оставшиеся после
  // округления достаются кускам с наибольшей дробной частью.
  function buildBalancedBlankRanges(spans, count) {
    const sizes = spans.map((span) => span.number_to - span.number_from + 1);
    const total = sizes.reduce((sum, size) => sum + size, 0);
    if (!Number.isSafeInteger(count) || count < 1 || count > Math.min(total, 1000)) return [];
    const shares = sizes.map((size) => (count * size) / total);
    const packs = shares.map((share) => Math.floor(share));
    let left = count - packs.reduce((sum, value) => sum + value, 0);
    const byFraction = shares.map((_, index) => index).sort((a, b) => (shares[b] - packs[b]) - (shares[a] - packs[a]) || a - b);
    for (const index of byFraction) {
      if (left <= 0) break;
      if (packs[index] < sizes[index]) {
        packs[index] += 1;
        left -= 1;
      }
    }
    return spans.flatMap((span, index) => splitSpanEvenly(span, packs[index]));
  }

  // Пачки не обязаны покрывать всю партию: номера между ними остаются без пачки.
  function validateBlankSplitRanges(batch, ranges) {
    if (!batch || !ranges.length) return "Выберите партию и количество пачек от 1 до числа номеров в партии (не больше 1000).";
    for (const range of ranges) {
      const { number_from: from, number_to: to } = range;
      if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to)) return "Укажите целые номера «с» и «по» для каждой пачки.";
      if (from < batch.number_from || to > batch.number_to) return "Номера пачки должны находиться в диапазоне партии.";
      if (from > to) return "Первый номер пачки не может быть больше последнего.";
    }
    const ordered = [...ranges].sort((left, right) => left.number_from - right.number_from);
    for (let index = 1; index < ordered.length; index += 1) {
      const previous = ordered[index - 1];
      const current = ordered[index];
      if (current.number_from <= previous.number_to) {
        return `Пачки не должны пересекаться: ${formatBlankRange(batch, previous.number_from, previous.number_to)} и ${formatBlankRange(batch, current.number_from, current.number_to)}.`;
      }
    }
    for (const range of ranges) {
      const taken = (batch.parts || []).find((part) => range.number_from <= part.number_to && part.number_from <= range.number_to);
      if (taken) {
        const from = Math.max(range.number_from, taken.number_from);
        const to = Math.min(range.number_to, taken.number_to);
        return `Номера ${formatBlankRange(batch, from, to)} уже в пачке ${Number(taken.part_no)}.`;
      }
    }
    return "";
  }

  // Номер следующей пачки присылает сервер: номера удалённых пачек новым не достаются,
  // поэтому после удаления «Пачки 2» новая пачка — «Пачка 3».
  function getNextPartNo(batch) {
    const afterParts = (batch.parts || []).reduce((max, part) => Math.max(max, Number(part.part_no) || 0), 0) + 1;
    const fromServer = Number(batch.next_part_no);
    return Number.isInteger(fromServer) && fromServer > afterParts ? fromServer : afterParts;
  }

  function openBatchSplitForm(batchId = null) {
    const batches = (window.data?.blanksBatches || []).filter(canSplitBatch);
    if (!batches.length) {
      window.showToast?.("Нет партий для новых пачек. Добавьте партию номерных бланков: в разбитой партии пачки делаются только из свободных номеров без пачки.");
      return;
    }
    const selectedId = batches.some((batch) => Number(batch.id) === Number(batchId)) ? Number(batchId) : null;
    const rangeLabel = (batch, from = batch.number_from, to = batch.number_to) => formatBlankRange(batch, from, to);
    window.openActionModal("Разбить партию на пачки", `
      <form id="blankBatchSplitForm" class="blank-split-form">
        <p>Каждый оператор выбирает свою пачку при печати. Номера подбираются только внутри выбранной пачки.</p>
        <label class="field"><span>Партия бланков</span>
          <select name="batch_id" required>
            <option value="">Выберите партию</option>
            ${batches.map((batch) => `<option value="${Number(batch.id)}" ${Number(batch.id) === selectedId ? "selected" : ""}>${esc(getFormTypeName(batch))} · ${esc(rangeLabel(batch))}${batch.parts?.length ? ` · пачек: ${batch.parts.length}` : ""}${batch.comment ? ` · ${esc(batch.comment)}` : ""}</option>`).join("")}
          </select>
        </label>
        <label class="field"><span>Сколько пачек сделать</span>
          <input name="pack_count" type="number" min="1" max="1000" step="1" value="3" inputmode="numeric" required />
        </label>
        <p class="muted">Программа предложит равные пачки. У каждой можно изменить первый и последний номер, например из партии 1–10 сделать пачки 2–4 и 6–8, и присвоить название: фамилию оператора или место, где лежит пачка. Вводите только номера, без серии.</p>
        <div data-split-ranges class="blank-split-ranges"></div>
        <div data-split-preview class="blank-split-preview" aria-live="polite"></div>
        <p class="muted">Номера, не вошедшие в пачки, останутся свободными без пачки: при печати их берут пунктом «Без пачки» в списке «Пачка оператора», а позже из них можно сделать новые пачки. Уже выданные номера и история сохраняются.</p>
        <div data-split-error class="form-error" role="alert" hidden></div>
        <div class="visit-form__actions">
          <button type="button" class="ghost-button" data-split-cancel>Отмена</button>
          <button type="submit" class="primary-button">Разбить на пачки</button>
        </div>
      </form>`, "modal--blank-split");
    const form = document.getElementById("blankBatchSplitForm");
    if (!form) return;
    const batchSelect = form.elements.batch_id;
    const countInput = form.elements.pack_count;
    const rangesHost = form.querySelector("[data-split-ranges]");
    const preview = form.querySelector("[data-split-preview]");
    const errorBox = form.querySelector("[data-split-error]");
    let saving = false;
    let ranges = [];
    // Названия хранятся по номеру пачки и переживают пересчёт диапазонов.
    const names = [];
    const getSelection = () => ({
      batch: batches.find((item) => Number(item.id) === Number(batchSelect.value)),
      count: Number(countInput.value),
    });
    const updatePreview = () => {
      const { batch } = getSelection();
      preview.replaceChildren();
      if (!batch) return;
      const error = validateBlankSplitRanges(batch, ranges);
      if (error) { preview.textContent = error; return; }
      const firstPartNo = getNextPartNo(batch);
      const lines = [`Количество пачек: ${ranges.length}`];
      const indexes = ranges.length <= 4 ? ranges.map((_, i) => i) : [0, 1, 2, ranges.length - 1];
      indexes.forEach((i) => {
        if (i > 2 && ranges.length > 4) lines.push("…");
        lines.push(`${packTitle({ part_no: firstPartNo + i }, names[i])}: ${rangeLabel(batch, ranges[i].number_from, ranges[i].number_to)}`);
      });
      const left = subtractBlankRanges(getUnassignedRanges(batch), ranges);
      if (left.length) lines.push(`Останутся без пачки (${countBlankNumbers(left)}): ${formatBlankRangeList(batch, left)}`);
      preview.textContent = lines.join("\n");
    };
    // У разбитой партии над новыми пачками видно, какие пачки уже есть и что осталось без пачки.
    const renderExistingPacks = (batch) => {
      if (!batch.parts?.length) return "";
      const packs = batch.parts.map((part) => `${packTitle(part)}: ${rangeLabel(batch, part.number_from, part.number_to)}`).join(", ");
      const free = formatBlankRangeList(batch, getUnassignedRanges(batch));
      return `<p class="muted">Уже есть: ${esc(packs)}. Свободные без пачки (${countUnassignedFree(batch)}): ${esc(free)}.</p>`;
    };
    const regenerateRanges = () => {
      const { batch, count } = getSelection();
      ranges = batch ? buildBalancedBlankRanges(getSplitSpans(batch), count) : [];
      const firstPartNo = batch ? getNextPartNo(batch) : 1;
      rangesHost.innerHTML = (batch ? renderExistingPacks(batch) : "") + ranges.map((range, index) => `
        <fieldset class="blank-split-range">
          <legend>Пачка ${firstPartNo + index}</legend>
          <label class="field"><span>Номер с</span><input value="${String(range.number_from).padStart(batch.number_width || 6, "0")}" data-split-index="${index}" data-split-boundary="number_from" inputmode="numeric" pattern="[0-9]+" required /></label>
          <label class="field"><span>Номер по</span><input value="${String(range.number_to).padStart(batch.number_width || 6, "0")}" data-split-index="${index}" data-split-boundary="number_to" inputmode="numeric" pattern="[0-9]+" required /></label>
          <label class="field blank-split-range__name"><span>Название (необязательно)</span><input value="${esc(names[index] || "")}" data-split-index="${index}" data-split-name maxlength="${PACK_NAME_MAX_LENGTH}" placeholder="Например: Иванова" autocomplete="off" /></label>
        </fieldset>`).join("");
      errorBox.hidden = true;
      updatePreview();
    };
    const updateBatch = () => {
      const { batch, count } = getSelection();
      if (batch) {
        const max = Math.min(countBlankNumbers(getSplitSpans(batch)), 1000);
        countInput.max = String(max);
        // В разбитую партию обычно добавляют одну пачку из оставшихся номеров.
        if (batch.parts?.length) countInput.value = "1";
        else if (count > max) countInput.value = String(max);
      }
      regenerateRanges();
    };
    batchSelect.addEventListener("change", updateBatch);
    countInput.addEventListener("input", regenerateRanges);
    rangesHost.addEventListener("input", (event) => {
      const index = Number(event.target.dataset.splitIndex);
      if (event.target.dataset.splitName !== undefined) {
        if (!ranges[index]) return;
        names[index] = event.target.value;
        updatePreview();
        return;
      }
      const boundary = event.target.dataset.splitBoundary;
      if (!ranges[index] || !["number_from", "number_to"].includes(boundary)) return;
      const value = event.target.value.trim();
      ranges[index][boundary] = NUMBER_ONLY_RE.test(value) ? Number(value) : NaN;
      errorBox.hidden = true;
      updatePreview();
    });
    form.querySelector("[data-split-cancel]").addEventListener("click", () => window.closeActionModal());
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (saving) return;
      const { batch, count } = getSelection();
      const error = validateBlankSplitRanges(batch, ranges);
      if (error || ranges.length !== count) {
        errorBox.textContent = error || "Количество диапазонов должно совпадать с количеством пачек.";
        errorBox.hidden = false;
        return;
      }
      saving = true;
      errorBox.hidden = true;
      const leftWithoutPack = subtractBlankRanges(getUnassignedRanges(batch), ranges).length > 0;
      const controls = [...form.querySelectorAll("input, select, button")];
      controls.forEach((control) => { control.disabled = true; });
      // Название уходит только у тех пачек, которым его присвоили.
      const parts = ranges.map((range, index) => {
        const name = String(names[index] || "").trim();
        return name ? { ...range, name } : range;
      });
      try {
        await window.apiRequest(`/blanks/batches/${Number(batch.id)}/parts`, {
          method: "POST", body: JSON.stringify({ parts }),
        });
        if (document.getElementById("blankBatchSplitForm") === form) window.closeActionModal();
        window.showToast?.(leftWithoutPack
          ? "Пачки созданы. При печати выберите свою пачку в списке «Пачка оператора»; номера без пачки там же, пункт «Без пачки»."
          : "Партия разбита на пачки. При печати выберите свою пачку в списке «Пачка оператора».");
        await loadBlanksData({ force: true });
      } catch (error) {
        errorBox.textContent = window.humanizeApiError
          ? window.humanizeApiError(error, "Не удалось разбить партию на пачки")
          : String(error?.message || error);
        errorBox.hidden = false;
      } finally {
        saving = false;
        controls.forEach((control) => { control.disabled = false; });
      }
    });
    updateBatch();
    (selectedId ? countInput : batchSelect).focus();
  }

  function getIssuedHistoryGroups() {
    const forms = Array.isArray(window.data?.blanksHistoryForms)
      ? window.data.blanksHistoryForms
      : Array.isArray(window.data?.blanksForms)
        ? window.data.blanksForms
        : [];
    const types = Array.isArray(window.data?.blanksTypes) ? window.data.blanksTypes : [];
    const search = normalizeText(window.appState?.blanksHistorySearch || "");
    const issuedForms = forms
      .filter((item) => item.status === "issued")
      .filter((item) => !search || normalizeText(item.full_number).includes(search))
      .sort((left, right) => {
        const leftTime = new Date(left.issued_at || 0).getTime();
        const rightTime = new Date(right.issued_at || 0).getTime();
        return rightTime - leftTime || Number(right.id || 0) - Number(left.id || 0);
      });

    const typeCodes = new Set(types.map((item) => item.code));
    const groups = types.map((item) => ({
      code: item.code,
      name: item.name,
      items: issuedForms.filter((form) => form.blank_type === item.code && !form.is_paper_certificate),
    }));

    issuedForms.forEach((form) => {
      if (typeCodes.has(form.blank_type)) return;
      typeCodes.add(form.blank_type);
      groups.push({
        code: form.blank_type,
        name: getTypeName(form.blank_type),
        items: issuedForms.filter((item) => item.blank_type === form.blank_type),
      });
    });

    groups.push({
      code: PAPER_CERTIFICATES_CODE,
      name: PAPER_CERTIFICATES_NAME,
      items: issuedForms.filter((form) => form.is_paper_certificate),
    });

    return groups;
  }

  function renderHistoryTab() {
    const appState = window.appState || {};
    const groups = getIssuedHistoryGroups();
    const visibleCount = groups.reduce((total, group) => total + group.items.length, 0);
    const hasSearch = Boolean(normalizeText(appState.blanksHistorySearch || ""));
    const visibleGroups = hasSearch ? groups.filter((group) => group.items.length) : groups;

    return `
      <article class="card blanks-history">
        <div class="blanks-page__header">
          <div>
            <h3>История выданных документов</h3>
            <p class="muted">Все выданные номерные бланки сгруппированы по услугам.</p>
          </div>
          <span class="blanks-history__total">Найдено: ${visibleCount}</span>
        </div>
        <label class="field blanks-history__search">
          <span>Поиск по номеру</span>
          <input
            type="search"
            data-blanks-history-search
            value="${esc(appState.blanksHistorySearch || "")}"
            placeholder="Введите номер бланка"
            autocomplete="off"
          />
        </label>
        <div class="blanks-history__groups">
          ${
            visibleGroups.length
              ? visibleGroups
                  .map(
                    (group) => `
                <section class="blanks-history-group" data-blank-history-group="${esc(group.code)}">
                  <div class="blanks-history-group__header">
                    <h4>${esc(group.name)}</h4>
                    <span>${group.items.length}</span>
                  </div>
                  ${
                    group.items.length
                      ? `
                        <div class="data-table">
                          <table>
                            <thead>
                              <tr>
                                <th>Номер</th>
                                <th>Пациент</th>
                                <th>Документ</th>
                                <th>Дата выдачи</th>
                                <th>Кто выдал</th>
                              </tr>
                            </thead>
                            <tbody>
                              ${group.items
                                .map(
                                  (item) => `
                                    <tr>
                                      <td><strong>${esc(item.full_number)}</strong></td>
                                      <td>${esc(item.client_full_name || "—")}</td>
                                      <td>${esc(item.document_label || "—")}${renderDuplicateOfNote(item)}</td>
                                      <td>${esc(formatDateTime(item.issued_at))}</td>
                                      <td>${esc(item.issued_by_name || "—")}</td>
                                    </tr>
                                  `,
                                )
                                .join("")}
                            </tbody>
                          </table>
                        </div>
                      `
                      : `<p class="muted blanks-history-group__empty">${
                          hasSearch ? "Документы с таким номером не найдены." : "Выданных документов пока нет."
                        }</p>`
                  }
                </section>
              `,
                  )
                  .join("")
              : '<p class="muted blanks-history__empty">Документ с таким номером не найден.</p>'
          }
        </div>
      </article>
    `;
  }

  function renderFormsTab() {
    const data = window.data || {};
    const appState = window.appState || {};
    const forms = Array.isArray(data.blanksForms) ? data.blanksForms : [];
    const typeOptions = Array.isArray(data.blanksTypes) ? data.blanksTypes : [];
    const total = Number(data.blanksFormsTotal || 0);
    const limit = Number(data.blanksFormsLimit || BLANKS_FORMS_PAGE_SIZE);
    const currentPage = getFormsPage();
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const visibleFrom = total ? Number(data.blanksFormsOffset || 0) + 1 : 0;
    const visibleTo = total ? Math.min(total, Number(data.blanksFormsOffset || 0) + forms.length) : 0;

    return `
      <article class="card">
        <div class="blanks-page__header">
          <div>
            <h3>Номера бланков</h3>
            <p class="muted">Чтобы вернуть ошибочно занятый номер, откройте выданные бланки.</p>
          </div>
          <button type="button" class="primary-button" data-blanks-show-issued>Освободить выданный номер</button>
        </div>
        <div class="blanks-filters">
          <label class="field">
            <span>Статус</span>
            <select data-blanks-filter-status>
              <option value="all" ${appState.blanksFilterStatus === "all" ? "selected" : ""}>Все</option>
              <option value="free" ${appState.blanksFilterStatus === "free" ? "selected" : ""}>Свободные</option>
              <option value="issued" ${appState.blanksFilterStatus === "issued" ? "selected" : ""}>Выданные</option>
              <option value="spoiled" ${appState.blanksFilterStatus === "spoiled" ? "selected" : ""}>Испорченные</option>
              <option value="cancelled" ${appState.blanksFilterStatus === "cancelled" ? "selected" : ""}>Аннулированные</option>
            </select>
          </label>
          <label class="field">
            <span>Тип бланка</span>
            <select data-blanks-filter-type>
              <option value="all" ${appState.blanksFilterType === "all" ? "selected" : ""}>Все</option>
              ${typeOptions
                .map((item) => `<option value="${esc(item.code)}" ${appState.blanksFilterType === item.code ? "selected" : ""}>${esc(item.name)}</option>`)
                .join("")}
              <option value="${PAPER_CERTIFICATES_CODE}" ${appState.blanksFilterType === PAPER_CERTIFICATES_CODE ? "selected" : ""}>${PAPER_CERTIFICATES_NAME}</option>
            </select>
          </label>
          <label class="field blanks-filters__search">
            <span>Поиск</span>
            <input data-blanks-search value="${esc(appState.blanksSearch || "")}" placeholder="Номер, клиент, документ" />
          </label>
        </div>
        ${
          forms.length
            ? `
              <div class="data-table">
                <table>
                  <thead>
                    <tr>
                      <th>Номер</th>
                      <th>Тип</th>
                      <th>Статус</th>
                      <th>Клиент</th>
                      <th>Документ</th>
                      <th>Дата выдачи</th>
                      <th>Кто выдал</th>
                      <th>Причина</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    ${forms
                      .map((item) => {
                        const meta = getStatusMeta(item.status);
                        return `
                          <tr>
                            <td>${esc(item.full_number)}</td>
                            <td>${esc(getFormTypeName(item))}</td>
                            <td><span class="blank-status blank-status--${meta.className}">${esc(meta.label)}</span></td>
                            <td>${esc(item.client_full_name || "—")}</td>
                            <td>${esc(item.document_label || "—")}${renderDuplicateOfNote(item)}</td>
                            <td>${esc(formatDateTime(item.issued_at))}</td>
                            <td>${esc(item.issued_by_name || "—")}</td>
                            <td>${esc(item.spoiled_reason || item.cancelled_reason || "—")}</td>
                            <td>
                              ${
                                item.status === "free"
                                  ? `<button type="button" class="ghost-button" data-blank-spoil="${item.id}">Испорчен</button>`
                                  : item.status === "issued"
                                    ? `<button type="button" class="ghost-button" data-blank-release="${item.id}" data-blank-number="${esc(item.full_number)}">Освободить номер</button>`
                                  : ""
                              }
                            </td>
                          </tr>
                        `;
                      })
                      .join("")}
                  </tbody>
                </table>
              </div>
            `
            : '<p class="muted">По текущим фильтрам бланков не найдено.</p>'
        }
        <div class="table-pagination">
          <span class="muted">Показано ${visibleFrom}–${visibleTo} из ${total}</span>
          <div class="table-pagination__pages">
            <button
              type="button"
              class="ghost-button table-pagination__button"
              data-blanks-forms-page="${Math.max(1, currentPage - 1)}"
              ${currentPage <= 1 ? "disabled" : ""}
            >
              Назад
            </button>
            <button type="button" class="table-pagination__page table-pagination__page--active" disabled>${currentPage}</button>
            <button
              type="button"
              class="ghost-button table-pagination__button"
              data-blanks-forms-page="${Math.min(totalPages, currentPage + 1)}"
              ${currentPage >= totalPages ? "disabled" : ""}
            >
              Вперед
            </button>
          </div>
        </div>
      </article>
    `;
  }

  // Свободные номера разбитой партии, не вошедшие в пачки: карточка рядом с её пачками.
  function renderUnassignedPackCard(batch) {
    const free = getUnassignedRanges(batch);
    if (!free.length) return "";
    return `<section class="blank-pack-card">
          <strong>Без пачки · ${esc(getFormTypeName(batch))}</strong>
          <span>${esc(formatBlankRangeList(batch, free))}</span>
          <span class="muted">Партия ${Number(batch.id)} · ${batch.series ? `серия ${esc(batch.series)}` : "без серии"}</span>
          <span>Свободно: <strong>${countUnassignedFree(batch)}</strong></span>
          ${canSplitBatch(batch) ? `<button type="button" class="ghost-button blank-pack-card__split" data-blank-split="${Number(batch.id)}">Сделать пачку</button>` : ""}
        </section>`;
  }

  function renderPacksTab() {
    const batches = (window.data?.blanksBatches || []).filter((batch) => batch.parts?.length);
    if (!batches.length) {
      return '<article class="card"><h3>Пачки бланков</h3><p class="muted">В этом медцентре пачек пока нет. Нажмите «Разбить на пачки», выберите партию и номера пачек.</p></article>';
    }
    return `<article class="card"><h3>Пачки бланков</h3>
      <p class="muted">При печати выберите свою пачку в списке «Пачка оператора». Присвойте пачке название, например фамилию оператора, и её будет легко найти в этом списке. Здесь показаны все пачки текущего медцентра, включая закончившиеся. Свободные номера, не вошедшие в пачки, собраны в карточке «Без пачки»: при печати их берут пунктом «Без пачки» в том же списке. Ненужную пачку можно удалить: её свободные номера вернутся в «Без пачки».</p>
      <div class="blank-packs-list">${batches.flatMap((batch) => [...batch.parts.map((part) => `<section class="blank-pack-card">
          <strong>${esc(packTitle(part))} · ${esc(getFormTypeName(batch))}</strong>
          <span>${esc(formatBlankRange(batch, part.number_from, part.number_to))}</span>
          <span class="muted">Партия ${Number(batch.id)} · ${batch.series ? `серия ${esc(batch.series)}` : "без серии"}</span>
          <span>Свободно: <strong>${Number(part.free_count || 0)}</strong> · Выдано: ${Number(part.issued_count || 0)}</span>
          ${batch.comment ? `<span class="muted">${esc(batch.comment)}</span>` : ""}
          <div class="blank-pack-card__actions">
            <button type="button" class="ghost-button blank-pack-card__name" data-blank-pack-name="${Number(part.id)}" data-blank-pack-batch="${Number(batch.id)}">${part.name ? "Изменить название" : "Присвоить название"}</button>
            <button type="button" class="ghost-button danger-button" data-blank-pack-delete="${Number(part.id)}" data-blank-pack-batch="${Number(batch.id)}">Удалить пачку</button>
          </div>
        </section>`), renderUnassignedPackCard(batch)]).join("")}</div></article>`;
  }

  // Название пачки: присвоить, изменить или убрать (пустое поле).
  function openPackNameForm(batchId, partId) {
    const batch = (window.data?.blanksBatches || []).find((item) => Number(item.id) === Number(batchId));
    const part = (batch?.parts || []).find((item) => Number(item.id) === Number(partId));
    if (!batch || !part) {
      window.showToast?.("Пачка не найдена. Нажмите «Обновить».");
      return;
    }
    const width = batch.number_width || 6;
    const range = `${batch.series || ""}${String(part.number_from).padStart(width, "0")}–${batch.series || ""}${String(part.number_to).padStart(width, "0")}`;
    window.openActionModal(part.name ? "Изменить название пачки" : "Присвоить название пачке", `
      <form id="blankPackNameForm" class="blank-split-form">
        <p><strong>${esc(packTitle(part, ""))}</strong> · ${esc(getFormTypeName(batch))} · ${esc(range)}</p>
        <label class="field"><span>Название пачки</span>
          <input name="pack_name" type="text" maxlength="${PACK_NAME_MAX_LENGTH}" value="${esc(part.name || "")}" placeholder="Например: Иванова или Кабинет 2" autocomplete="off" />
        </label>
        <p class="muted">По названию оператор найдёт свою пачку в списке «Пачка оператора» при печати. Номера пачки не меняются. Чтобы убрать название, очистите поле.</p>
        <div data-pack-name-error class="form-error" role="alert" hidden></div>
        <div class="visit-form__actions">
          <button type="button" class="ghost-button" data-pack-name-cancel>Отмена</button>
          <button type="submit" class="primary-button">Сохранить</button>
        </div>
      </form>`, "modal--blank-split");
    const form = document.getElementById("blankPackNameForm");
    if (!form) return;
    const input = form.elements.pack_name;
    const errorBox = form.querySelector("[data-pack-name-error]");
    let saving = false;
    form.querySelector("[data-pack-name-cancel]").addEventListener("click", () => window.closeActionModal());
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (saving) return;
      const name = String(input.value || "").trim();
      saving = true;
      errorBox.hidden = true;
      const controls = [...form.querySelectorAll("input, button")];
      controls.forEach((control) => { control.disabled = true; });
      try {
        const saved = await window.apiRequest(`/blanks/batches/${Number(batch.id)}/parts/${Number(part.id)}`, {
          method: "PATCH", body: JSON.stringify({ name: name || null }),
        });
        if (document.getElementById("blankPackNameForm") === form) window.closeActionModal();
        window.showToast?.(saved?.name
          ? `${packTitle(part, "")}: название «${saved.name}» сохранено`
          : `${packTitle(part, "")}: название убрано`);
        await loadBlanksData({ force: true });
      } catch (error) {
        errorBox.textContent = window.humanizeApiError
          ? window.humanizeApiError(error, "Не удалось сохранить название пачки")
          : String(error?.message || error);
        errorBox.hidden = false;
      } finally {
        saving = false;
        controls.forEach((control) => { control.disabled = false; });
      }
    });
    input.focus();
    input.select?.();
  }

  // Удаление пачки: её свободные номера возвращаются в «Без пачки». Выданные номера,
  // история выдачи и документы не меняются, номер удалённой пачки новой не достаётся.
  function openPackDeleteForm(batchId, partId) {
    const batch = (window.data?.blanksBatches || []).find((item) => Number(item.id) === Number(batchId));
    const part = (batch?.parts || []).find((item) => Number(item.id) === Number(partId));
    if (!batch || !part) {
      window.showToast?.("Пачка не найдена. Нажмите «Обновить».");
      return;
    }
    const title = packTitle(part);
    const free = Number(part.free_count || 0);
    window.openActionModal("Удалить пачку", `
      <form id="blankPackDeleteForm" class="blank-split-form">
        <p><strong>${esc(title)}</strong> · ${esc(getFormTypeName(batch))} · ${esc(formatBlankRange(batch, part.number_from, part.number_to))}</p>
        <p>Свободно: <strong>${free}</strong> · Выдано: ${Number(part.issued_count || 0)}</p>
        <p>${free
          ? `Свободные номера пачки (${free}) вернутся в «Без пачки»: при печати их возьмут пунктом «Без пачки», из них можно сделать новую пачку.`
          : "Свободных номеров в пачке нет: она просто исчезнет со вкладки «Пачки»."}</p>
        <p class="muted">Выданные и испорченные номера, история выдачи и документы не изменятся. Кто печатал из этой пачки, выберет пачку заново.</p>
        <div data-pack-delete-error class="form-error" role="alert" hidden></div>
        <div class="visit-form__actions">
          <button type="button" class="ghost-button" data-pack-delete-cancel>Отмена</button>
          <button type="submit" class="ghost-button danger-button">Удалить пачку</button>
        </div>
      </form>`, "modal--blank-split");
    const form = document.getElementById("blankPackDeleteForm");
    if (!form) return;
    const errorBox = form.querySelector("[data-pack-delete-error]");
    let deleting = false;
    form.querySelector("[data-pack-delete-cancel]").addEventListener("click", () => window.closeActionModal());
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (deleting) return;
      deleting = true;
      errorBox.hidden = true;
      const controls = [...form.querySelectorAll("button")];
      controls.forEach((control) => { control.disabled = true; });
      try {
        const deleted = await window.apiRequest(`/blanks/batches/${Number(batch.id)}/parts/${Number(part.id)}`, { method: "DELETE" });
        if (document.getElementById("blankPackDeleteForm") === form) window.closeActionModal();
        const returned = Number(deleted?.free_count ?? free);
        window.showToast?.(returned
          ? `${title} удалена: свободные номера (${returned}) вернулись в «Без пачки»`
          : `${title} удалена`);
        await loadBlanksData({ force: true });
      } catch (error) {
        errorBox.textContent = humanizeBlanksError(error, "Не удалось удалить пачку");
        errorBox.hidden = false;
      } finally {
        deleting = false;
        controls.forEach((control) => { control.disabled = false; });
      }
    });
  }

  function renderActiveTab() {
    const tab = window.appState?.blanksTab || "overview";
    if (tab === "batches") return renderBatchesTab();
    if (tab === "packs") return renderPacksTab();
    if (tab === "forms") return renderFormsTab();
    if (tab === "history") return renderHistoryTab();
    return renderOverviewTab();
  }

  function renderBlanksPage() {
    // renderApp() зовёт эту функцию, пока на экране ещё прежняя страница с полем в фокусе.
    rememberFocusedSearchField();
    const data = window.data || {};
    const appState = window.appState || {};
    const centerName = window.getWorkspaceCenterName?.() || appState.centerFilter || "Медцентр";

    return `
      <section class="card">
        <div class="blanks-page__header">
          <div>
            <h3>Бланки</h3>
            <p class="blanks-page__center">${esc(centerName)}</p>
            <p class="muted">Добавляйте серии и диапазоны для выбранного медцентра. Выдача и статус ведутся по каждому номеру отдельно.</p>
          </div>
          <div class="blanks-page__actions">
            <button type="button" class="primary-button" data-blanks-open-split ${!data.blanksLoaded ? "disabled" : ""}>Разбить на пачки</button>
            <button type="button" class="primary-button" data-blanks-add-numbers ${appState.blanksFormOpen ? "disabled" : ""}>
              ${appState.blanksFormOpen ? "Форма открыта" : "Добавить"}
            </button>
            <button type="button" class="ghost-button" data-blanks-show-info>Инфо о бланках</button>
            <button type="button" class="ghost-button" data-blanks-refresh>Обновить</button>
            ${
              canClearBlanks()
                ? `<button type="button" class="ghost-button danger-button" data-blanks-clear-free ${data.blanksClearing ? "disabled" : ""}>${
                    data.blanksClearing ? "Очистка..." : "Очистить свободные"
                  }</button>
                  <button type="button" class="ghost-button danger-button" data-blanks-clear ${data.blanksClearing ? "disabled" : ""}>${
                    data.blanksClearing ? "Очистка..." : "Очистить бланки"
                  }</button>`
                : ""
            }
          </div>
        </div>
        <div class="tabs">
          <button type="button" class="tabs__item ${appState.blanksTab === "overview" ? "tabs__item--active" : ""}" data-blanks-tab="overview">Обзор</button>
          <button type="button" class="tabs__item ${appState.blanksTab === "history" ? "tabs__item--active" : ""}" data-blanks-tab="history">История выдачи</button>
          <button type="button" class="tabs__item ${appState.blanksTab === "batches" ? "tabs__item--active" : ""}" data-blanks-tab="batches">Партии</button>
          <button type="button" class="tabs__item ${appState.blanksTab === "packs" ? "tabs__item--active" : ""}" data-blanks-tab="packs">Пачки</button>
          <button type="button" class="tabs__item ${appState.blanksTab === "forms" ? "tabs__item--active" : ""}" data-blanks-tab="forms">Номера бланков</button>
        </div>
        ${data.blanksError ? `<div class="form-error">${esc(data.blanksError)}</div>` : ""}
        ${!data.blanksLoaded && !data.blanksError ? '<p class="muted">Загрузка данных по бланкам...</p>' : renderActiveTab()}
      </section>
    `;
  }

  function bindBlanksHandlers() {
    // Новая страница уже на экране: возвращаем курсор в строку поиска.
    restoreFocusedSearchField();
    if (window.appState?.page !== "blanks") return;

    document.querySelector("[data-blanks-open-split]")?.addEventListener("click", () => openBatchSplitForm());

    document.querySelectorAll("[data-blanks-tab]").forEach((button) => {
      button.addEventListener("click", () => {
        window.appState.blanksTab = button.dataset.blanksTab || "overview";
        window.persistDemoState?.();
        window.renderApp?.();
      });
    });

    document.querySelector("[data-blanks-refresh]")?.addEventListener("click", () => {
      loadBlanksData({ force: true });
    });

    document.querySelector("[data-blanks-clear-free]")?.addEventListener("click", () => openBlanksClearDialog("free"));
    document.querySelector("[data-blanks-clear]")?.addEventListener("click", () => openBlanksClearDialog("all"));

    document.querySelector("[data-blanks-show-info]")?.addEventListener("click", () => {
      window.appState.blanksTab = "overview";
      window.appState.blanksFormOpen = false;
      window.persistDemoState?.();
      window.renderApp?.();
    });

    document.querySelector("[data-blanks-add-numbers]")?.addEventListener("click", () => {
      window.appState.blanksTab = "batches";
      window.appState.blanksFormOpen = true;
      window.data.blanksFormError = "";
      window.persistDemoState?.();
      window.renderApp?.();
      window.requestAnimationFrame(() => {
        document.querySelector("#blanksBatchForm select, #blanksBatchForm input")?.focus();
      });
    });

    document.querySelector("[data-blanks-show-issued]")?.addEventListener("click", () => {
      window.appState.blanksFilterStatus = "issued";
      window.appState.blanksSearch = "";
      resetFormsPage();
      window.persistDemoState?.();
      loadBlanksData({ force: true });
      window.showToast?.("Выберите нужный номер и нажмите «Освободить номер» в его строке");
    });

    document.querySelector("[data-blanks-close-form]")?.addEventListener("click", () => {
      window.appState.blanksFormOpen = false;
      window.data.blanksFormError = "";
      window.persistDemoState?.();
      window.renderApp?.();
    });

    document.querySelector("[data-blanks-filter-status]")?.addEventListener("change", (event) => {
      window.appState.blanksFilterStatus = event.target.value || "all";
      resetFormsPage();
      window.persistDemoState?.();
      loadBlanksFormsPage();
    });

    document.querySelector("[data-blanks-filter-type]")?.addEventListener("change", (event) => {
      window.appState.blanksFilterType = event.target.value || "all";
      resetFormsPage();
      window.persistDemoState?.();
      loadBlanksFormsPage();
    });

    document.querySelector("[data-blanks-search]")?.addEventListener("input", (event) => {
      window.appState.blanksSearch = event.target.value || "";
      resetFormsPage();
      window.persistDemoState?.();
      window.clearTimeout(blanksSearchTimer);
      blanksSearchTimer = window.setTimeout(() => {
        loadBlanksFormsPage();
      }, 250);
    });

    document.querySelectorAll("[data-blanks-forms-page]").forEach((button) => {
      button.addEventListener("click", () => {
        const nextPage = Number.parseInt(button.dataset.blanksFormsPage || "1", 10);
        window.appState.blanksFormsPage = Number.isFinite(nextPage) && nextPage > 0 ? nextPage : 1;
        window.persistDemoState?.();
        loadBlanksFormsPage();
      });
    });

    // История ищет по уже загруженному списку и перерисовывается на каждую цифру;
    // курсор остаётся там, где его поставили (restoreFocusedSearchField), а не в конце.
    document.querySelector("[data-blanks-history-search]")?.addEventListener("input", (event) => {
      window.appState.blanksHistorySearch = event.target.value || "";
      window.renderApp?.();
    });

    document.getElementById("blanksLmkNumberForm")?.addEventListener("submit", async (event) => {
      event.preventDefault();
      const raw = String(new FormData(event.currentTarget).get("lmk_certificate_last_number") || "").trim();
      const parsed = raw ? Number.parseInt(raw, 10) : null;
      if (raw && (!Number.isFinite(parsed) || parsed < 0 || !NUMBER_ONLY_RE.test(raw))) {
        window.data.blanksLmkNumberError = "Номер должен быть целым числом, например 391";
        window.renderApp?.();
        return;
      }

      window.data.blanksLmkNumberSaving = true;
      window.data.blanksLmkNumberError = "";
      window.renderApp?.();

      try {
        const centerId = await window.resolveWorkspaceCenterId?.();
        const numbering = await window.apiRequest(`/centers/${centerId}/numbering`, {
          method: "PATCH",
          body: JSON.stringify({ lmk_certificate_last_number: parsed }),
        });
        window.data.blanksLmkNumbering = numbering && typeof numbering === "object" ? numbering : null;
        const nextNumber = parseNumbering(numbering?.lmk_certificate_next_number);
        window.showToast?.(
          nextNumber === null
            ? "Номер сохранён"
            : `Следующая справка ЛМК получит номер ${nextNumber}`,
        );
      } catch (error) {
        window.data.blanksLmkNumberError = window.humanizeApiError
          ? window.humanizeApiError(error, "Не удалось сохранить номер")
          : String(error?.message || error || "Не удалось сохранить номер");
      } finally {
        window.data.blanksLmkNumberSaving = false;
        if (window.appState?.page === "blanks") {
          window.renderApp?.();
        }
      }
    });

    document.getElementById("blanksBatchForm")?.addEventListener("submit", async (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const formData = new FormData(form);

      window.data.blanksFormSaving = true;
      window.data.blanksFormError = "";
      window.renderApp?.();

      try {
        const centerId = await window.resolveWorkspaceCenterId?.();
        await window.apiRequest("/blanks/batches", {
          method: "POST",
          body: JSON.stringify({
            blank_type: formData.get("blank_type"),
            center_id: Number(centerId),
            series: String(formData.get("series") || "").trim() || null,
            number_from: String(formData.get("number_from") || "").trim(),
            number_to: String(formData.get("number_to") || "").trim(),
            received_at: String(formData.get("received_at") || "").trim() || null,
            comment: String(formData.get("comment") || "").trim() || null,
          }),
        });
        window.appState.blanksFormOpen = false;
        window.persistDemoState?.();
        window.showToast?.("Партия бланков добавлена");
        await loadBlanksData({ force: true });
      } catch (error) {
        window.data.blanksFormError = window.humanizeApiError
          ? window.humanizeApiError(error, "Не удалось добавить партию")
          : String(error?.message || error || "Не удалось добавить партию");
        window.renderApp?.();
      } finally {
        window.data.blanksFormSaving = false;
        if (window.appState?.page === "blanks") {
          window.renderApp?.();
        }
      }
    });

    document.querySelectorAll("[data-blank-split]").forEach((button) => {
      button.addEventListener("click", () => openBatchSplitForm(Number(button.dataset.blankSplit)));
    });

    document.querySelectorAll("[data-blank-pack-name]").forEach((button) => {
      button.addEventListener("click", () =>
        openPackNameForm(Number(button.dataset.blankPackBatch), Number(button.dataset.blankPackName)),
      );
    });

    document.querySelectorAll("[data-blank-pack-delete]").forEach((button) => {
      button.addEventListener("click", () =>
        openPackDeleteForm(Number(button.dataset.blankPackBatch), Number(button.dataset.blankPackDelete)),
      );
    });

    document.querySelectorAll("[data-blank-spoil]").forEach((button) => {
      button.addEventListener("click", async () => {
        const formId = button.dataset.blankSpoil;
        if (!formId) return;
        const reason = window.prompt("Укажите причину порчи бланка", "Испорчен при заполнении");
        if (reason === null) return;

        try {
          await window.apiRequest(`/blanks/forms/${encodeURIComponent(formId)}/spoil`, {
            method: "POST",
            body: JSON.stringify({ reason }),
          });
          window.showToast?.("Бланк отмечен как испорченный");
          await loadBlanksData({ force: true });
        } catch (error) {
          window.showToast?.(
            window.humanizeApiError
              ? window.humanizeApiError(error, "Не удалось изменить статус бланка")
              : String(error?.message || error || "Не удалось изменить статус бланка"),
          );
        }
      });
    });

    document.querySelectorAll("[data-blank-release]").forEach((button) => {
      button.addEventListener("click", async () => {
        const formId = button.dataset.blankRelease;
        const blankNumber = button.dataset.blankNumber || "";
        if (!formId) return;
        const confirmed = window.confirm(
          `Освободить номер ${blankNumber}?\n\nИспользуйте это действие, только если документ не был напечатан. Номер снова будет доступен следующему пациенту.`,
        );
        if (!confirmed) return;

        button.disabled = true;
        try {
          await window.apiRequest(`/blanks/forms/${encodeURIComponent(formId)}/release`, {
            method: "POST",
          });
          // Номер справки журнал берёт и из документов, уже загруженных во вкладку.
          window.releaseBlankInLoadedDocuments?.(formId);
          window.showToast?.(`Номер ${blankNumber} освобождён`);
          await loadBlanksData({ force: true });
        } catch (error) {
          button.disabled = false;
          window.showToast?.(
            window.humanizeApiError
              ? window.humanizeApiError(error, "Не удалось освободить номер")
              : String(error?.message || error || "Не удалось освободить номер"),
          );
        }
      });
    });
  }

  window.loadBlanksData = loadBlanksData;
  window.renderBlanksPage = renderBlanksPage;
  window.bindBlanksHandlers = bindBlanksHandlers;

  // app.js подключается раньше и может успеть вызвать loadPageData("blanks") до того,
  // как этот модуль зарегистрировал loadBlanksData. Тогда запрос не уходил вовсе и
  // раздел оставался пустым: без партий, без типов бланков и без сообщения об ошибке.
  if (window.appState?.page === "blanks" && !window.data?.blanksLoaded && !window.data?.blanksLoading) {
    window.renderApp?.();
    loadBlanksData();
  }
})();
