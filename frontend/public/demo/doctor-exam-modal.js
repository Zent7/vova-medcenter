(function () {
  const CHAIRMAN_MEDICAL_REQUIREMENTS_HISTORY_KEY = "vova-chairman-medical-requirements-history-v1";
  // Текст справки 082/у, который карточка председателя вписывает сама.
  const CERTIFICATE_082_DEFAULT_FINDINGS =
    "клинически здоров, инфекционными заболеваниями не болеет. Не страдает заболеваниями, способными нанести вред здоровью людей, оговоренными в Международном Положении о медико-санитарных правилах от 2005г.";
  const CERTIFICATE_082_DEFAULT_TERM = "1 год";

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function normalizeMedicalRequirementValue(value) {
    return String(value ?? "").trim();
  }

  function loadMedicalRequirementsHistory() {
    try {
      const raw = window.localStorage?.getItem(CHAIRMAN_MEDICAL_REQUIREMENTS_HISTORY_KEY);
      const values = raw ? JSON.parse(raw) : [];
      return Array.isArray(values)
        ? values.map(normalizeMedicalRequirementValue).filter(Boolean)
        : [];
    } catch {
      return [];
    }
  }

  function saveMedicalRequirementsHistory(values) {
    const uniqueValues = [];
    const seen = new Set();
    (Array.isArray(values) ? values : []).forEach((value) => {
      const normalized = normalizeMedicalRequirementValue(value);
      const key = normalized.toLowerCase();
      if (!normalized || seen.has(key)) return;
      seen.add(key);
      uniqueValues.push(normalized);
    });
    try {
      window.localStorage?.setItem(CHAIRMAN_MEDICAL_REQUIREMENTS_HISTORY_KEY, JSON.stringify(uniqueValues.slice(0, 80)));
    } catch {
      // localStorage may be unavailable in embedded views.
    }
    return uniqueValues;
  }

  function rememberMedicalRequirementValue(value) {
    const normalized = normalizeMedicalRequirementValue(value);
    if (!normalized) return loadMedicalRequirementsHistory();
    return saveMedicalRequirementsHistory([normalized, ...loadMedicalRequirementsHistory()]);
  }

  window.rememberChairmanMedicalRequirement = rememberMedicalRequirementValue;

  function repairPresetText(value) {
    const text = String(value ?? "");
    if (!text) return "";
    if (typeof window.repairDemoText === "function") {
      const repaired = window.repairDemoText(text);
      if (repaired && repaired !== text) return repaired;
    }
    try {
      return decodeURIComponent(escape(text));
    } catch {
      return text;
    }
  }

  function normalizePresetKey(value) {
    return repairPresetText(value).trim().toLowerCase();
  }

  function findDoctorPreset(presets, presetName) {
    if (!presets || typeof presets !== "object") return null;
    if (Object.prototype.hasOwnProperty.call(presets, presetName)) {
      return presets[presetName];
    }

    const normalizedPresetName = normalizePresetKey(presetName);
    const match = Object.entries(presets).find(([key]) => normalizePresetKey(key) === normalizedPresetName);
    return match ? match[1] : null;
  }

  function isPresetTextField(element) {
    if (!element || element.type === "radio" || element.type === "checkbox") return false;
    if (element.tagName === "TEXTAREA") return true;
    if (element.tagName !== "INPUT") return false;
    return ["", "text", "search", "tel", "url", "email", "number"].includes(element.type || "");
  }

  function getFirstNamedControl(elements) {
    if (!elements) return null;
    if (elements.length && elements.tagName === undefined) return elements[0] || null;
    return elements;
  }

  function getNamedControls(elements) {
    if (!elements) return [];
    if (elements.length && elements.tagName === undefined) return Array.from(elements);
    return [elements];
  }

  function dispatchPresetFieldEvents(element) {
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function escapeCssAttributeValue(value) {
    if (window.CSS?.escape) return window.CSS.escape(String(value));
    return String(value).replace(/["\\]/g, "\\$&");
  }

  function applyPresetFieldValue(form, fieldKey, value) {
    const element = getFirstNamedControl(form.elements[fieldKey]);
    if (!isPresetTextField(element)) return false;

    const nextValue = value == null ? "" : repairPresetText(value);
    if (element.value === nextValue) return false;

    element.value = nextValue;
    dispatchPresetFieldEvents(element);
    return true;
  }

  function notifyMissingDoctorPreset(doctorRoleId, presetName, presets) {
    const availablePresets = presets && typeof presets === "object" ? Object.keys(presets) : [];
    console.warn("Doctor preset was not found", {
      doctorRoleId,
      presetName,
      availablePresets,
    });
    window.showToast?.(`Не найден пресет врача: ${repairPresetText(presetName) || "без названия"}`);
  }

  const AUTO_EKG_CONCLUSION_PREFIX =
    "Ритм синусовый, ЧСС , нормальная электрическая позиция сердца, ЭКГ-комплексы без особенностей";
  const GUARD_AUTO_EKG_CONCLUSION_PREFIX =
    "Ритм синусовый, ЧСС, ЭОС нормальное положение, ЭКГ без особенностей";

  function extractRuDate(value) {
    return String(value ?? "").match(/\b\d{2}\.\d{2}\.(?:\d{2}|\d{4})\b/)?.[0] || "";
  }

  function todayRuDate(useFullYear = false) {
    return new Date().toLocaleDateString("ru-RU", {
      day: "2-digit",
      month: "2-digit",
      year: useFullYear ? "numeric" : "2-digit",
    });
  }

  function getAutoEkgConclusionPrefix(chairmanType = "") {
    return chairmanType === "guard" ? GUARD_AUTO_EKG_CONCLUSION_PREFIX : AUTO_EKG_CONCLUSION_PREFIX;
  }

  function buildAutoEkgConclusion(date, chairmanType = "") {
    const finalDate = extractRuDate(date) || todayRuDate(chairmanType === "guard");
    return `${getAutoEkgConclusionPrefix(chairmanType)} от ${finalDate}`;
  }

  function isAutoEkgConclusion(value, chairmanType = "") {
    const normalized = String(value ?? "").trim();
    if (normalized.startsWith(`${getAutoEkgConclusionPrefix(chairmanType)} от `)) return true;
    return chairmanType === "guard" && normalized.startsWith(`${AUTO_EKG_CONCLUSION_PREFIX} от `);
  }

  function closeMedicalRequirementsPicker() {
    document.querySelector("[data-medical-requirements-picker]")?.remove();
  }

  function openMedicalRequirementsPicker(textarea) {
    if (!textarea) return;
    closeMedicalRequirementsPicker();

    const currentTextareaValue = normalizeMedicalRequirementValue(textarea.value);
    let history = currentTextareaValue
      ? rememberMedicalRequirementValue(currentTextareaValue)
      : saveMedicalRequirementsHistory(loadMedicalRequirementsHistory());
    let selectedValue = currentTextareaValue || history[0] || "";
    const overlay = document.createElement("div");
    overlay.className = "medical-requirements-picker";
    overlay.dataset.medicalRequirementsPicker = "true";
    overlay.innerHTML = `
      <div class="medical-requirements-picker__panel" role="dialog" aria-modal="true" aria-label="Выбор значений">
        <div class="medical-requirements-picker__head">
          <strong>Выбор значений</strong>
          <button type="button" class="medical-requirements-picker__close" data-medical-requirements-close aria-label="Закрыть">×</button>
        </div>
        <label class="medical-requirements-picker__label">Начните поиск с трех символов</label>
        <div class="medical-requirements-picker__top">
          <input class="medical-requirements-picker__search" data-medical-requirements-search value="${escapeHtml(selectedValue)}" />
          <button type="button" class="medical-requirements-picker__small" data-medical-requirements-remove>-</button>
          <button type="button" class="medical-requirements-picker__small" data-medical-requirements-add>+</button>
          <button type="button" class="medical-requirements-picker__ok" data-medical-requirements-ok>OK</button>
        </div>
        <div class="medical-requirements-picker__list" data-medical-requirements-list></div>
      </div>
    `;

    const panel = overlay.querySelector(".medical-requirements-picker__panel");
    const searchInput = overlay.querySelector("[data-medical-requirements-search]");
    const listNode = overlay.querySelector("[data-medical-requirements-list]");

    const commitValue = (value) => {
      const normalized = normalizeMedicalRequirementValue(value);
      if (!normalized) return;
      textarea.value = normalized;
      rememberMedicalRequirementValue(normalized);
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
      textarea.dispatchEvent(new Event("change", { bubbles: true }));
      closeMedicalRequirementsPicker();
    };

    const renderList = () => {
      const query = normalizeMedicalRequirementValue(searchInput?.value).toLowerCase();
      const visibleValues = history.filter((item) => !query || item.toLowerCase().includes(query));
      listNode.innerHTML = visibleValues.length
        ? visibleValues
            .map(
              (item) => `
                <button type="button" class="medical-requirements-picker__item${item === selectedValue ? " medical-requirements-picker__item--active" : ""}" data-medical-requirements-value="${escapeHtml(item)}">
                  <span>${escapeHtml(item)}</span>
                </button>
              `,
            )
            .join("")
        : `<div class="medical-requirements-picker__empty">Введите значение и нажмите + или OK</div>`;

      listNode.querySelectorAll("[data-medical-requirements-value]").forEach((button) => {
        button.addEventListener("click", () => {
          selectedValue = normalizeMedicalRequirementValue(button.dataset.medicalRequirementsValue);
          if (searchInput) searchInput.value = selectedValue;
          renderList();
        });
        button.addEventListener("dblclick", () => commitValue(button.dataset.medicalRequirementsValue));
      });
    };

    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) closeMedicalRequirementsPicker();
    });
    panel?.addEventListener("click", (event) => event.stopPropagation());
    overlay.querySelector("[data-medical-requirements-close]")?.addEventListener("click", closeMedicalRequirementsPicker);
    overlay.querySelector("[data-medical-requirements-ok]")?.addEventListener("click", () => {
      commitValue(selectedValue || searchInput?.value);
    });
    overlay.querySelector("[data-medical-requirements-add]")?.addEventListener("click", () => {
      selectedValue = normalizeMedicalRequirementValue(searchInput?.value);
      history = rememberMedicalRequirementValue(selectedValue);
      renderList();
    });
    overlay.querySelector("[data-medical-requirements-remove]")?.addEventListener("click", () => {
      const removeKey = normalizeMedicalRequirementValue(selectedValue || searchInput?.value).toLowerCase();
      history = saveMedicalRequirementsHistory(history.filter((item) => item.toLowerCase() !== removeKey));
      selectedValue = history[0] || "";
      if (searchInput) searchInput.value = "";
      renderList();
    });
    searchInput?.addEventListener("input", () => {
      selectedValue = normalizeMedicalRequirementValue(searchInput.value);
      renderList();
    });
    searchInput?.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        commitValue(selectedValue || searchInput.value);
      }
      if (event.key === "Escape") {
        event.preventDefault();
        closeMedicalRequirementsPicker();
      }
    });

    document.body.appendChild(overlay);
    renderList();
    setTimeout(() => searchInput?.focus(), 0);
  }

  function renderClassicRadio(name, value, options) {
    return `
      <div class="doctor-classic-radio-group">
        ${(options || [])
          .map(
            (option) => `
              <label class="doctor-classic-radio">
                <input
                  type="radio"
                  name="${escapeHtml(name)}"
                  value="${escapeHtml(option)}"
                  ${option === value ? "checked" : ""}
                />
                <span>${escapeHtml(option)}</span>
              </label>
            `,
          )
          .join("")}
      </div>
    `;
  }

  function renderCheckboxField(name, checked, label) {
    return `
      <label class="chairman-checkbox">
        <input type="checkbox" name="${escapeHtml(name)}" ${checked ? "checked" : ""} />
        <span>${escapeHtml(label)}</span>
      </label>
    `;
  }

  function renderPhthisiatristClassic(template, exam, client) {
    const fields = exam.fields || {};
    const fullName = client?.fullName || client?.name || client?.fio || "Клиент";

    return `
      <div class="doctor-classic-backdrop" data-doctor-exam-modal>
        <div class="doctor-classic-window">
          <div class="doctor-classic-titlebar">
            <div class="doctor-classic-title">${escapeHtml(template.name)}</div>
            <button type="button" class="doctor-classic-close" data-doctor-exam-close>×</button>
          </div>

          <form
            class="doctor-classic-form"
            data-doctor-exam-form
            data-exam-id="${escapeHtml(exam.id)}"
            data-doctor-role-id="${escapeHtml(template.id)}"
          >
            <div class="doctor-classic-body">
              <div class="doctor-classic-main">
                <div class="doctor-classic-row doctor-classic-row--fio">
                  <div class="doctor-classic-label">Ф.И.О.</div>
                  <div class="doctor-classic-field">
                    <input
                      class="doctor-classic-input doctor-classic-input--fio"
                      type="text"
                      name="patientFullName"
                      value="${escapeHtml(fullName)}"
                      readonly
                    />
                  </div>
                </div>

                <div class="doctor-classic-row doctor-classic-row--complaints">
                  <div class="doctor-classic-label">Жалобы:</div>
                  <div class="doctor-classic-field doctor-classic-field--complaints">
                    <div class="doctor-classic-complaints-left">
                      <select class="doctor-classic-select" name="complaintsPreset">
                        ${(template.fields.find((f) => f.key === "complaintsPreset")?.options || [])
                          .map(
                            (option) => `
                              <option value="${escapeHtml(option)}" ${
                                option === (fields.complaintsPreset ?? "") ? "selected" : ""
                              }>
                                ${escapeHtml(option)}
                              </option>
                            `,
                          )
                          .join("")}
                      </select>
                    </div>
                    <div class="doctor-classic-complaints-right">
                      <input
                        class="doctor-classic-input"
                        type="text"
                        name="complaints"
                        value="${escapeHtml(fields.complaints ?? "")}"
                      />
                    </div>
                  </div>
                </div>

                <div class="doctor-classic-row">
                  <div class="doctor-classic-label">Анамнез:</div>
                  <div class="doctor-classic-field">
                    <textarea
                      class="doctor-classic-textarea doctor-classic-textarea--mid"
                      name="anamnesis"
                    >${escapeHtml(fields.anamnesis ?? "")}</textarea>
                  </div>
                </div>

                <div class="doctor-classic-row">
                  <div class="doctor-classic-label">Объективно:</div>
                  <div class="doctor-classic-field">
                    <textarea
                      class="doctor-classic-textarea doctor-classic-textarea--mid"
                      name="objective"
                    >${escapeHtml(fields.objective ?? "")}</textarea>
                  </div>
                </div>

                <div class="doctor-classic-row">
                  <div class="doctor-classic-label">Диагноз:</div>
                  <div class="doctor-classic-field">
                    <textarea
                      class="doctor-classic-textarea doctor-classic-textarea--diagnosis"
                      name="diagnosis"
                    >${escapeHtml(fields.diagnosis ?? "")}</textarea>
                  </div>
                </div>

                <div class="doctor-classic-row doctor-classic-row--conclusion">
                  <div class="doctor-classic-label">Заключение:</div>
                  <div class="doctor-classic-field">
                    ${renderClassicRadio(
                      "conclusion",
                      fields.conclusion ?? "Годен",
                      template.fields.find((f) => f.key === "conclusion")?.options || [],
                    )}

                    <div class="doctor-classic-bottom-line">
                      <div class="doctor-classic-bottom-item doctor-classic-bottom-item--validity">
                        <label class="doctor-classic-inline-label">Срок:</label>
                        <select class="doctor-classic-select doctor-classic-select--small" name="validity">
                          ${(template.fields.find((f) => f.key === "validity")?.options || [])
                            .map(
                              (option) => `
                                <option value="${escapeHtml(option)}" ${
                                  option === (fields.validity ?? "") ? "selected" : ""
                                }>
                                  ${escapeHtml(option)}
                                </option>
                              `,
                            )
                            .join("")}
                        </select>
                      </div>

                      <div class="doctor-classic-bottom-item doctor-classic-bottom-item--mkb">
                        <label class="doctor-classic-inline-label">МКБ10:</label>
                        <input
                          class="doctor-classic-input doctor-classic-input--mkb"
                          type="text"
                          name="mkb10"
                          value="${escapeHtml(fields.mkb10 ?? "")}"
                        />
                      </div>
                    </div>
                  </div>
                </div>

                <div class="doctor-classic-row doctor-classic-row--note">
                  <div class="doctor-classic-label">Примечание:</div>
                  <div class="doctor-classic-field">
                    <textarea
                      class="doctor-classic-textarea doctor-classic-textarea--note"
                      name="note"
                    >${escapeHtml(fields.note ?? "")}</textarea>
                  </div>
                </div>
              </div>

              <div class="doctor-classic-sidebar">
                <button type="submit" class="doctor-classic-sidebtn">ОК</button>
                <button type="button" class="doctor-classic-sidebtn" data-doctor-exam-close>Отмена</button>
                <button type="button" class="doctor-classic-sidebtn doctor-classic-sidebtn--danger" data-doctor-exam-delete>удалить врача</button>
              </div>
            </div>
          </form>
        </div>
      </div>
    `;
  }

  function renderTherapistClassic(template, exam, client) {
    const fields = exam.fields || {};
    const fullName = client?.fullName || client?.name || client?.fio || "Клиент";

    const fieldOptions = (key) => template.fields.find((f) => f.key === key)?.options || [];
    const fieldDefault = (key) => template.fields.find((f) => f.key === key)?.defaultValue ?? "";
    const fieldValue = (key) => fields[key] ?? fieldDefault(key);

    return `
      <div class="doctor-classic-backdrop" data-doctor-exam-modal>
        <div class="doctor-classic-window therapist-window">
          <div class="doctor-classic-titlebar">
            <div class="doctor-classic-title">${escapeHtml(template.name)}</div>
            <button type="button" class="doctor-classic-close" data-doctor-exam-close>×</button>
          </div>

          <form
            class="doctor-classic-form therapist-form"
            data-doctor-exam-form
            data-exam-id="${escapeHtml(exam.id)}"
            data-doctor-role-id="${escapeHtml(template.id)}"
          >
            <div class="doctor-classic-body therapist-body">
              <div class="doctor-classic-main therapist-main">
                <div class="doctor-classic-row doctor-classic-row--fio therapist-row">
                  <div class="doctor-classic-label">Ф.И.О.</div>
                  <div class="doctor-classic-field">
                    <input
                      class="doctor-classic-input doctor-classic-input--fio"
                      type="text"
                      name="patientFullName"
                      value="${escapeHtml(fullName)}"
                      readonly
                    />
                  </div>
                </div>

                <div class="doctor-classic-row doctor-classic-row--complaints therapist-row">
                  <div class="doctor-classic-label">Жалобы:</div>
                  <div class="doctor-classic-field doctor-classic-field--complaints">
                    <div class="doctor-classic-complaints-left">
                      <select class="doctor-classic-select" name="complaintsPreset">
                        ${fieldOptions("complaintsPreset")
                          .map(
                            (option) => `
                              <option value="${escapeHtml(option)}" ${
                                option === fieldValue("complaintsPreset") ? "selected" : ""
                              }>
                                ${escapeHtml(option)}
                              </option>
                            `,
                          )
                          .join("")}
                      </select>
                    </div>
                    <div class="doctor-classic-complaints-right">
                      <input
                        class="doctor-classic-input"
                        type="text"
                        name="complaints"
                        value="${escapeHtml(fieldValue("complaints"))}"
                      />
                    </div>
                  </div>
                </div>

                <div class="doctor-classic-row therapist-row">
                  <div class="doctor-classic-label">Анамнез:</div>
                  <div class="doctor-classic-field">
                    <textarea class="doctor-classic-textarea therapist-textarea--short" name="anamnesis">${escapeHtml(fieldValue("anamnesis"))}</textarea>
                  </div>
                </div>

                <div class="doctor-classic-row therapist-row">
                  <div class="doctor-classic-label">Эпиданамнез:</div>
                  <div class="doctor-classic-field">
                    <textarea class="doctor-classic-textarea therapist-textarea--short" name="epidemiologicalAnamnesis">${escapeHtml(fieldValue("epidemiologicalAnamnesis"))}</textarea>
                  </div>
                </div>

                <div class="doctor-classic-row therapist-row">
                  <div class="doctor-classic-label">Аллергологический анамнез:</div>
                  <div class="doctor-classic-field">
                    <textarea class="doctor-classic-textarea therapist-textarea--short" name="allergicAnamnesis">${escapeHtml(fieldValue("allergicAnamnesis"))}</textarea>
                  </div>
                </div>

                <div class="therapist-section-label">Объективно:</div>
                <div class="therapist-objective-grid">
                  <div class="therapist-field">
                    <label>Состояние:</label>
                    <input class="doctor-classic-input" type="text" name="generalCondition" value="${escapeHtml(fieldValue("generalCondition"))}" />
                  </div>
                  <div class="therapist-field">
                    <label>Лимфоузлы:</label>
                    <input class="doctor-classic-input" type="text" name="lymphNodes" value="${escapeHtml(fieldValue("lymphNodes"))}" />
                  </div>
                  <div class="therapist-field">
                    <label>Кожные покровы:</label>
                    <input class="doctor-classic-input" type="text" name="skin" value="${escapeHtml(fieldValue("skin"))}" />
                  </div>
                  <div class="therapist-field">
                    <label>Пульс:</label>
                    <input class="doctor-classic-input" type="text" name="pulse" value="${escapeHtml(fieldValue("pulse"))}" />
                  </div>
                  <div class="therapist-field">
                    <label>АД:</label>
                    <input class="doctor-classic-input" type="text" name="bloodPressure" value="${escapeHtml(fieldValue("bloodPressure"))}" />
                  </div>
                  <div class="therapist-field">
                    <label>Дыхание:</label>
                    <input class="doctor-classic-input" type="text" name="breathing" value="${escapeHtml(fieldValue("breathing"))}" />
                  </div>
                  <div class="therapist-field">
                    <label>Тоны сердца:</label>
                    <input class="doctor-classic-input" type="text" name="heartSounds" value="${escapeHtml(fieldValue("heartSounds"))}" />
                  </div>
                  <div class="therapist-field">
                    <label>Живот:</label>
                    <input class="doctor-classic-input" type="text" name="abdomen" value="${escapeHtml(fieldValue("abdomen"))}" />
                  </div>
                  <div class="therapist-field">
                    <label>Язык:</label>
                    <input class="doctor-classic-input" type="text" name="tongue" value="${escapeHtml(fieldValue("tongue"))}" />
                  </div>
                  <div class="therapist-field">
                    <label>Глюкоза:</label>
                    <input class="doctor-classic-input" type="text" name="glucose" value="${escapeHtml(fieldValue("glucose"))}" />
                  </div>
                  <div class="therapist-field">
                    <label>Холестерин:</label>
                    <input class="doctor-classic-input" type="text" name="cholesterol" value="${escapeHtml(fieldValue("cholesterol"))}" />
                  </div>
                  <div class="therapist-field">
                    <label>Вес:</label>
                    <input class="doctor-classic-input" type="text" name="weight" value="${escapeHtml(fieldValue("weight"))}" />
                  </div>
                  <div class="therapist-field">
                    <label>Рост:</label>
                    <input class="doctor-classic-input" type="text" name="height" value="${escapeHtml(fieldValue("height"))}" />
                  </div>
                </div>

                <div class="doctor-classic-row therapist-row therapist-row--diagnosis">
                  <div class="doctor-classic-label">Диагноз:</div>
                  <div class="doctor-classic-field">
                    <textarea class="doctor-classic-textarea doctor-classic-textarea--diagnosis" name="diagnosis">${escapeHtml(fieldValue("diagnosis"))}</textarea>
                  </div>
                </div>

                <div class="doctor-classic-row doctor-classic-row--conclusion therapist-row">
                  <div class="doctor-classic-label">Заключение:</div>
                  <div class="doctor-classic-field">
                    <div class="doctor-classic-bottom-line therapist-bottom-line">
                      <div class="doctor-classic-bottom-item doctor-classic-bottom-item--validity">
                        <label class="doctor-classic-inline-label">Срок:</label>
                        <select class="doctor-classic-select doctor-classic-select--small" name="validity">
                          ${fieldOptions("validity")
                            .map(
                              (option) => `
                                <option value="${escapeHtml(option)}" ${option === fieldValue("validity") ? "selected" : ""}>
                                  ${escapeHtml(option)}
                                </option>
                              `,
                            )
                            .join("")}
                        </select>
                      </div>

                      ${renderClassicRadio("conclusion", fieldValue("conclusion"), fieldOptions("conclusion"))}

                      <div class="doctor-classic-bottom-item doctor-classic-bottom-item--mkb">
                        <label class="doctor-classic-inline-label">МКБ10:</label>
                        <input
                          class="doctor-classic-input doctor-classic-input--mkb"
                          type="text"
                          name="mkb10"
                          value="${escapeHtml(fieldValue("mkb10"))}"
                        />
                      </div>
                    </div>
                  </div>
                </div>

                <div class="doctor-classic-row doctor-classic-row--note therapist-row">
                  <div class="doctor-classic-label">Примечание:</div>
                  <div class="doctor-classic-field">
                    <textarea class="doctor-classic-textarea doctor-classic-textarea--note" name="note">${escapeHtml(fieldValue("note"))}</textarea>
                  </div>
                </div>
              </div>

              <div class="doctor-classic-sidebar">
                <button type="submit" class="doctor-classic-sidebtn">ОК</button>
                <button type="button" class="doctor-classic-sidebtn" data-doctor-exam-close>Отмена</button>
                <button type="button" class="doctor-classic-sidebtn doctor-classic-sidebtn--danger" data-doctor-exam-delete>удалить врача</button>
              </div>
            </div>
          </form>
        </div>
      </div>
    `;
  }

  function renderSectionedClassic(template, exam, client, config) {
    const fields = exam.fields || {};
    const fullName = client?.fullName || client?.name || client?.fio || "Клиент";
    const fieldOptions = (key) => template.fields.find((f) => f.key === key)?.options || [];
    const fieldDefault = (key) => template.fields.find((f) => f.key === key)?.defaultValue ?? "";
    const fieldValue = (key) => fields[key] ?? fieldDefault(key);
    const sections = config.sections || [];

    return `
      <div class="doctor-classic-backdrop" data-doctor-exam-modal>
        <div class="doctor-classic-window sectioned-doctor-window">
          <div class="doctor-classic-titlebar">
            <div class="doctor-classic-title">${escapeHtml(template.name)}</div>
            <button type="button" class="doctor-classic-close" data-doctor-exam-close>×</button>
          </div>

          <form
            class="doctor-classic-form"
            data-doctor-exam-form
            data-exam-id="${escapeHtml(exam.id)}"
            data-doctor-role-id="${escapeHtml(template.id)}"
          >
            <div class="doctor-classic-body sectioned-doctor-body">
              <div class="doctor-classic-main sectioned-doctor-main">
                <div class="doctor-classic-row doctor-classic-row--fio sectioned-doctor-row">
                  <div class="doctor-classic-label">Ф.И.О.</div>
                  <div class="doctor-classic-field">
                    <input class="doctor-classic-input doctor-classic-input--fio" type="text" name="patientFullName" value="${escapeHtml(fullName)}" readonly />
                  </div>
                </div>

                <div class="doctor-classic-row doctor-classic-row--complaints sectioned-doctor-row">
                  <div class="doctor-classic-label">Жалобы:</div>
                  <div class="doctor-classic-field doctor-classic-field--complaints">
                    <div class="doctor-classic-complaints-left">
                      <select class="doctor-classic-select" name="complaintsPreset">
                        ${fieldOptions("complaintsPreset")
                          .map(
                            (option) => `
                              <option value="${escapeHtml(option)}" ${option === fieldValue("complaintsPreset") ? "selected" : ""}>
                                ${escapeHtml(option)}
                              </option>
                            `,
                          )
                          .join("")}
                      </select>
                    </div>
                    <div class="doctor-classic-complaints-right">
                      <input class="doctor-classic-input" type="text" name="complaints" value="${escapeHtml(fieldValue("complaints"))}" />
                    </div>
                  </div>
                </div>

                <div class="doctor-classic-row sectioned-doctor-row">
                  <div class="doctor-classic-label">Анамнез:</div>
                  <div class="doctor-classic-field">
                    <textarea class="doctor-classic-textarea therapist-textarea--short" name="anamnesis">${escapeHtml(fieldValue("anamnesis"))}</textarea>
                  </div>
                </div>

                ${sections
                  .map((section) => `
                    <div class="sectioned-doctor-section">
                      <div class="therapist-section-label">${escapeHtml(section.title)}</div>
                      <div class="sectioned-doctor-grid ${section.columns === 1 ? "sectioned-doctor-grid--single" : ""}">
                        ${(section.items || [])
                          .map((item) => `
                            <div class="sectioned-doctor-field ${item.type === "textarea" ? "sectioned-doctor-field--full" : ""}">
                              <label>${escapeHtml(item.label)}</label>
                              ${item.type === "textarea"
                                ? `<textarea class="doctor-classic-textarea sectioned-doctor-textarea" name="${escapeHtml(item.key)}">${escapeHtml(fieldValue(item.key))}</textarea>`
                                : `<input class="doctor-classic-input" type="text" name="${escapeHtml(item.key)}" value="${escapeHtml(fieldValue(item.key))}" />`}
                            </div>
                          `)
                          .join("")}
                      </div>
                    </div>
                  `)
                  .join("")}

                <div class="doctor-classic-row sectioned-doctor-row">
                  <div class="doctor-classic-label">Диагноз:</div>
                  <div class="doctor-classic-field">
                    <textarea class="doctor-classic-textarea doctor-classic-textarea--diagnosis" name="diagnosis">${escapeHtml(fieldValue("diagnosis"))}</textarea>
                  </div>
                </div>

                <div class="doctor-classic-row doctor-classic-row--conclusion sectioned-doctor-row">
                  <div class="doctor-classic-label">Заключение:</div>
                  <div class="doctor-classic-field">
                    <div class="doctor-classic-bottom-line sectioned-doctor-bottom-line">
                      <div class="doctor-classic-bottom-item doctor-classic-bottom-item--validity">
                        <label class="doctor-classic-inline-label">Срок:</label>
                        <select class="doctor-classic-select doctor-classic-select--small" name="validity">
                          ${fieldOptions("validity")
                            .map(
                              (option) => `
                                <option value="${escapeHtml(option)}" ${option === fieldValue("validity") ? "selected" : ""}>
                                  ${escapeHtml(option)}
                                </option>
                              `,
                            )
                            .join("")}
                        </select>
                      </div>

                      ${renderClassicRadio("conclusion", fieldValue("conclusion"), fieldOptions("conclusion"))}

                      <div class="doctor-classic-bottom-item doctor-classic-bottom-item--mkb">
                        <label class="doctor-classic-inline-label">МКБ10:</label>
                        <input class="doctor-classic-input doctor-classic-input--mkb" type="text" name="mkb10" value="${escapeHtml(fieldValue("mkb10"))}" />
                      </div>
                    </div>
                  </div>
                </div>

                <div class="doctor-classic-row doctor-classic-row--note sectioned-doctor-row">
                  <div class="doctor-classic-label">Примечание:</div>
                  <div class="doctor-classic-field">
                    <textarea class="doctor-classic-textarea doctor-classic-textarea--note" name="note">${escapeHtml(fieldValue("note"))}</textarea>
                  </div>
                </div>
              </div>

              <div class="doctor-classic-sidebar">
                <button type="submit" class="doctor-classic-sidebtn">ОК</button>
                <button type="button" class="doctor-classic-sidebtn" data-doctor-exam-close>Отмена</button>
                <button type="button" class="doctor-classic-sidebtn doctor-classic-sidebtn--danger" data-doctor-exam-delete>удалить врача</button>
              </div>
            </div>
          </form>
        </div>
      </div>
    `;
  }

  function renderOtolaryngologistClassic(template, exam, client) {
    return renderSectionedClassic(template, exam, client, {
      sections: [
        {
          title: "Объективно:",
          items: [
            { key: "objective", label: "Описание", type: "textarea" },
            { key: "earRight", label: "AD" },
            { key: "earLeft", label: "AS" },
            { key: "op", label: "OP" },
            { key: "vestibular", label: "Вестиб." },
          ],
        },
      ],
    });
  }

  function renderOphthalmologistClassic(template, exam, client) {
    return renderSectionedClassic(template, exam, client, {
      sections: [
        {
          title: "Объективно:",
          items: [
            { key: "visualAcuityRight", label: "Острота зрения OD" },
            { key: "visualAcuityLeft", label: "Острота зрения OS" },
            { key: "visualFieldsRight", label: "Поля зрения OD" },
            { key: "visualFieldsLeft", label: "Поля зрения OS" },
            { key: "colorVision", label: "Цветоощущение" },
            { key: "ocularFundus", label: "Глазное дно" },
          ],
        },
      ],
    });
  }

  function renderUzistClassic(template, exam, client) {
    return renderSectionedClassic(template, exam, client, {
      sections: [
        {
          title: "Исследование:",
          items: [
            { key: "studyName", label: "Исследование" },
            { key: "objective", label: "Описание УЗИ", type: "textarea" },
            { key: "recommendation", label: "Рекомендации", type: "textarea" },
          ],
          columns: 1,
        },
      ],
    });
  }

  function buildSanatoriumResearchResults(fields = {}) {
    const value = (key) => String(fields[key] ?? "").trim();
    const joinValues = (items) => items
      .filter(([, itemValue]) => String(itemValue || "").trim())
      .map(([label, itemValue]) => `${label} ${String(itemValue).trim()}`)
      .join("; ");
    const studyLine = (title, dateValue, items) => {
      const details = joinValues(items);
      if (!dateValue && !details) return "";
      return `${title}${dateValue ? ` от ${dateValue}` : ""}${details ? `: ${details}` : ""}`;
    };
    return [
      studyLine("ОАК", value("researchOakDate"), [
        ["гемоглобин", value("researchHemoglobin")],
        ["эритроциты", value("researchErythrocytes")],
        ["лейкоциты", value("researchLeukocytes")],
        ["тромбоциты", value("researchPlatelets")],
        ["СОЭ", value("researchEsr")],
      ]),
      studyLine("Б/Х", value("researchBiochemistryDate"), [
        ["глюкоза", value("researchGlucose")],
        ["холестерин", value("researchCholesterol")],
      ]),
      studyLine("ОАМ", value("researchOamDate"), [
        ["удельный вес", value("researchUrineSpecificGravity")],
        ["белок", value("researchUrineProtein")],
        ["лейкоциты", value("researchUrineLeukocytes")],
        ["эритроциты", value("researchUrineErythrocytes")],
      ]),
      studyLine("ФЛГ", value("researchFluorographyDate"), [
        ["заключение", value("researchFluorographyResult")],
      ]),
      studyLine("ЭКГ", value("researchEkgDate"), [
        ["ритм", value("researchEkgRhythm")],
        ["ЧСС", value("researchEkgHeartRate")],
        ["ЭОС", value("researchEkgAxis")],
        ["заключение", value("researchEkgFeatures")],
      ]),
      value("researchNotes"),
    ].filter(Boolean).join("\n");
  }

  // Дата рождения в карточках председателя и психиатра берётся только из записи клиента:
  // поле карточки её не меняет, а печать читает дату клиента. Пустая дата и заглушка
  // 01.01.1900 показываются как «не указана».
  function birthDateStatic(client, tag = "span") {
    const placeholder = "01.01.1900";
    const value = client?.birthDate || window.formatApiDate?.(client?.rawApiClient?.birth_date) || "";
    const known = Boolean(value) && value !== placeholder;
    const classes = known
      ? "doctor-classic-input doctor-classic-static"
      : "doctor-classic-input doctor-classic-static doctor-classic-static--empty";
    return `<${tag} class="${classes}">${known ? escapeHtml(value) : "не указана"}</${tag}>`;
  }

  function renderSanatoriumChairmanClassic(template, exam, client, chairmanInfo) {
    const fields = exam.fields || {};
    const chairmanType = chairmanInfo.type || "certificate072";
    const fullName = client?.fullName || client?.name || client?.fio || "Клиент";
    const therapistExam = window.getDoctorExam?.(exam.clientId, exam.visitId, "therapist") || null;
    const fieldValue = (key, fallback = "") => String(fields[key] ?? fallback ?? "");
    const textInput = (name, value = "", options = {}) => `
      <input
        class="doctor-classic-input ${escapeHtml(options.className || "")}"
        type="${escapeHtml(options.type || "text")}"
        name="${escapeHtml(name)}"
        value="${escapeHtml(value)}"
        ${options.placeholder ? `placeholder="${escapeHtml(options.placeholder)}"` : ""}
        ${options.readonly ? "readonly" : ""}
        ${options.dateMask ? "data-date-mask" : ""}
      />
    `;
    const textarea = (name, value = "", placeholder = "") => `
      <textarea
        class="doctor-classic-textarea sanatorium-card-textarea"
        name="${escapeHtml(name)}"
        ${placeholder ? `placeholder="${escapeHtml(placeholder)}"` : ""}
      >${escapeHtml(value)}</textarea>
    `;
    const diagnosisRow = (label, diagnosisKey, mkbKey) => `
      <div class="sanatorium-diagnosis-row">
        <label>${escapeHtml(label)}</label>
        ${textInput(diagnosisKey, fieldValue(diagnosisKey))}
        <span>МКБ-10</span>
        ${textInput(mkbKey, fieldValue(mkbKey), { className: "sanatorium-card-input--mkb" })}
      </div>
    `;
    const accompaniment = fieldValue("accompaniment", "2");
    const treatmentType = fieldValue("treatmentType", "1");
    const chairmanTitle = chairmanInfo.label || template.name;
    const formLabel = chairmanType === "certificate070" ? "070/у" : "072/у";
    const rawClient = client?.rawApiClient || {};
    const chairmanName = fieldValue("chairmanName", exam.doctorName || "");
    const attendingDoctorName = fieldValue("attendingDoctorName", therapistExam?.doctorName || "");
    const researchField = (name, label, options = {}) => `
      <label class="sanatorium-research-field ${escapeHtml(options.className || "")}">
        <span>${escapeHtml(label)}</span>
        ${textInput(name, fieldValue(name, options.fallback || ""), {
          className: options.inputClassName || "",
          dateMask: Boolean(options.dateMask),
          placeholder: options.placeholder || "",
        })}
      </label>
    `;
    const researchStudy = (title, dateName, fieldsMarkup) => `
      <div class="sanatorium-research-study">
        <div class="sanatorium-research-study__heading">
          <strong>${escapeHtml(title)}</strong>
          ${researchField(dateName, "Дата", { dateMask: true, placeholder: "дд.мм.гггг", className: "sanatorium-research-field--date" })}
        </div>
        <div class="sanatorium-research-study__fields">${fieldsMarkup}</div>
      </div>
    `;

    return `
      <div class="doctor-classic-backdrop" data-doctor-exam-modal>
        <div class="chairman-window sanatorium-chairman-window">
          <div class="doctor-classic-titlebar">
            <div class="doctor-classic-title doctor-classic-title--stacked">
              <span>${escapeHtml(chairmanTitle)}</span>
              <small>Карточка председателя для форм 070/у и 072/у · текущая форма ${escapeHtml(formLabel)}</small>
            </div>
            <button type="button" class="doctor-classic-close" data-doctor-exam-close>×</button>
          </div>

          <form
            class="chairman-form chairman-form--${escapeHtml(chairmanType)} sanatorium-chairman-form"
            data-doctor-exam-form
            data-exam-id="${escapeHtml(exam.id)}"
            data-doctor-role-id="${escapeHtml(template.id)}"
            data-chairman-form-type="${escapeHtml(chairmanType)}"
          >
            <div class="chairman-form-context">
              <strong>${escapeHtml(chairmanTitle)}</strong>
              <span>Поля собраны по рабочему эскизу председателя и сохраняются в осмотр для печати формы ${escapeHtml(formLabel)}.</span>
            </div>

            <div class="sanatorium-patient-strip">
              <label><span>Дата рождения</span>${birthDateStatic(client)}</label>
              <label class="sanatorium-patient-strip__fio"><span>Ф.И.О.</span>${textInput("patientFullName", fullName, { readonly: true })}</label>
              <div class="sanatorium-patient-strip__flags">
                ${renderCheckboxField("hasGlasses", !!fields.hasGlasses, "очки")}
                ${renderCheckboxField("hasHearingAid", !!fields.hasHearingAid, "слуховой аппарат")}
              </div>
            </div>

            <label class="sanatorium-wide-field"><span>Медицинские требования</span>${textarea("medicalRequirements", fieldValue("medicalRequirements"))}</label>

            <div class="sanatorium-chairman-grid">
              <section class="sanatorium-card-page">
                <h3>Пациент и право на социальную поддержку</h3>
                <div class="sanatorium-field-grid sanatorium-field-grid--two">
                  <label><span>Полис ОМС</span>${textInput("omsPolicy", fieldValue("omsPolicy", rawClient.oms_policy || ""))}</label>
                  <label><span>СНИЛС</span>${textInput("snils", fieldValue("snils", rawClient.snils || client?.snils || ""))}</label>
                </div>
                <label class="sanatorium-wide-field sanatorium-wide-field--compact"><span>Наименование страховой медицинской организации</span>${textInput("insuranceOrganization", fieldValue("insuranceOrganization"))}</label>

                <div class="sanatorium-subsection">
                  <h4>Документ, подтверждающий право на набор социальных услуг</h4>
                  <div class="sanatorium-field-grid sanatorium-field-grid--three">
                    <label><span>Серия</span>${textInput("benefitDocumentSeries", fieldValue("benefitDocumentSeries"))}</label>
                    <label><span>Номер</span>${textInput("benefitDocumentNumber", fieldValue("benefitDocumentNumber"))}</label>
                    <label><span>Дата выдачи</span>${textInput("benefitDocumentIssueDate", fieldValue("benefitDocumentIssueDate"), { dateMask: true })}</label>
                  </div>
                </div>

                <div class="sanatorium-subsection sanatorium-subsection--accent">
                  <h4>Данные для санаторно-курортной карты 072/у</h4>
                  <label class="sanatorium-wide-field sanatorium-wide-field--compact"><span>Наименование санаторно-курортной организации</span>${textInput("sanatoriumName", fieldValue("sanatoriumName"))}</label>
                  <div class="sanatorium-field-grid sanatorium-field-grid--two">
                    <label><span>ОГРН организации</span>${textInput("sanatoriumOgrn", fieldValue("sanatoriumOgrn"))}</label>
                    <label><span>Номер путевки</span>${textInput("voucherNumber", fieldValue("voucherNumber"))}</label>
                  </div>
                  <div class="sanatorium-course-grid">
                    <label><span>Период с</span>${textInput("treatmentStartDate", fieldValue("treatmentStartDate"), { dateMask: true })}</label>
                    <label><span>по</span>${textInput("treatmentEndDate", fieldValue("treatmentEndDate"), { dateMask: true })}</label>
                    <label><span>Курс, дней</span>${textInput("treatmentDurationDays", fieldValue("treatmentDurationDays"), { type: "number" })}</label>
                  </div>
                </div>

                <div class="sanatorium-subsection">
                  <h4>Диагнозы</h4>
                  ${diagnosisRow("Основное заболевание", "diagnosis", "mkb10")}
                  ${diagnosisRow("Сопутствующие заболевания", "comorbidDiagnosis", "comorbidMkb10")}
                  ${diagnosisRow("Осложнение основного заболевания", "complicationDiagnosis", "complicationMkb10")}
                  ${diagnosisRow("Заболевание — причина инвалидности", "disabilityDiagnosis", "disabilityMkb10")}
                </div>

                <label class="sanatorium-wide-field"><span>Жалобы</span>${textarea("complaints", fieldValue("complaints"))}</label>
                <label class="sanatorium-wide-field"><span>Анамнез заболевания</span>${textarea("anamnesis", fieldValue("anamnesis"))}</label>
                <section class="sanatorium-research-panel">
                  <h4>Данные клинических, лабораторных, рентгенологических и других исследований</h4>
                  ${researchStudy("ОАК", "researchOakDate", [
                    researchField("researchHemoglobin", "Гемоглобин"),
                    researchField("researchErythrocytes", "Эритроциты"),
                    researchField("researchLeukocytes", "Лейкоциты"),
                    researchField("researchPlatelets", "Тромбоциты"),
                    researchField("researchEsr", "СОЭ"),
                  ].join(""))}
                  ${researchStudy("Биохимический анализ крови", "researchBiochemistryDate", [
                    researchField("researchGlucose", "Глюкоза"),
                    researchField("researchCholesterol", "Холестерин"),
                  ].join(""))}
                  ${researchStudy("ОАМ", "researchOamDate", [
                    researchField("researchUrineSpecificGravity", "Удельный вес"),
                    researchField("researchUrineProtein", "Белок"),
                    researchField("researchUrineLeukocytes", "Лейкоциты"),
                    researchField("researchUrineErythrocytes", "Эритроциты"),
                  ].join(""))}
                  ${researchStudy(
                    "ФЛГ",
                    "researchFluorographyDate",
                    researchField("researchFluorographyResult", "Заключение", { fallback: fieldValue("fluorography") }),
                  )}
                  ${researchStudy("ЭКГ", "researchEkgDate", [
                    researchField("researchEkgRhythm", "Ритм"),
                    researchField("researchEkgHeartRate", "ЧСС"),
                    researchField("researchEkgAxis", "ЭОС"),
                    researchField("researchEkgFeatures", "Заключение", { fallback: fieldValue("ekgConclusion") }),
                  ].join(""))}
                  <label class="sanatorium-wide-field sanatorium-wide-field--compact sanatorium-research-notes">
                    <span>Дополнительные результаты</span>
                    ${textarea("researchNotes", fieldValue("researchNotes", fieldValue("researchResults")), "Дополнительные исследования и результаты")}
                  </label>
                </section>
              </section>

              <section class="sanatorium-card-page sanatorium-card-page--decision">
                <h3>Направление и заключение 070/у</h3>
                <div class="sanatorium-code-grid">
                  <label><span>Код субъекта РФ</span>${textInput("subjectCode", fieldValue("subjectCode"))}</label>
                  <label><span>Климат в месте проживания (код)</span>${textInput("climateCode", fieldValue("climateCode"))}</label>
                  <label><span>Климатический фактор (код)</span>${textInput("climateFactorCode", fieldValue("climateFactorCode"))}</label>
                  <label><span>Код меры социальной поддержки</span>${textInput("supportMeasureCode", fieldValue("supportMeasureCode"))}</label>
                </div>

                <fieldset class="sanatorium-radio-fieldset">
                  <legend>Сопровождение</legend>
                  <label><input type="radio" name="accompaniment" value="1" ${accompaniment === "1" ? "checked" : ""} /> Да — 1</label>
                  <label><input type="radio" name="accompaniment" value="2" ${accompaniment !== "1" ? "checked" : ""} /> Нет — 2</label>
                </fieldset>

                <label class="sanatorium-wide-field"><span>Диагноз заболевания, для лечения которого пациент направляется в санаторно-курортную организацию</span>${textarea("referralDiagnosis", fieldValue("referralDiagnosis", fieldValue("diagnosis")))}</label>
                <label class="sanatorium-wide-field sanatorium-wide-field--compact"><span>МКБ-10 диагноза направления</span>${textInput("referralMkb10", fieldValue("referralMkb10", fieldValue("mkb10")))}</label>
                <label class="sanatorium-wide-field sanatorium-wide-field--compact"><span>Предпочтительное место лечения</span>${textInput("preferredTreatmentPlace", fieldValue("preferredTreatmentPlace", fieldValue("sanatoriumName")))}</label>

                <fieldset class="sanatorium-season-fieldset">
                  <legend>Рекомендуемые сезоны лечения</legend>
                  ${renderCheckboxField("seasonWinter", !!fields.seasonWinter, "Зима")}
                  ${renderCheckboxField("seasonSpring", !!fields.seasonSpring, "Весна")}
                  ${renderCheckboxField("seasonSummer", !!fields.seasonSummer, "Лето")}
                  ${renderCheckboxField("seasonAutumn", !!fields.seasonAutumn, "Осень")}
                </fieldset>

                <label class="sanatorium-wide-field sanatorium-wide-field--compact">
                  <span>Условия лечения</span>
                  <select class="doctor-classic-select" name="treatmentType">
                    <option value="1" ${treatmentType !== "2" ? "selected" : ""}>1 — в условиях санаторно-курортной организации</option>
                    <option value="2" ${treatmentType === "2" ? "selected" : ""}>2 — амбулаторно</option>
                  </select>
                </label>

                <label class="sanatorium-wide-field"><span>Дополнительные сведения</span>${textarea("additionalInformation", fieldValue("additionalInformation"))}</label>

                <div class="sanatorium-subsection sanatorium-signers">
                  <h4>Подписи</h4>
                  <label><span>Лечащий врач</span>${textInput("attendingDoctorName", attendingDoctorName)}</label>
                  <label><span>Должность врача-специалиста</span>${textInput("attendingDoctorPosition", fieldValue("attendingDoctorPosition"))}</label>
                  <label><span>Заведующий отделением / председатель врачебной комиссии</span>${textInput("chairmanName", chairmanName)}</label>
                  ${renderCheckboxField("stampApplied", !!fields.stampApplied, "Печать поставлена")}
                </div>

                <label class="sanatorium-wide-field"><span>Примечание</span>${textarea("note", fieldValue("note"))}</label>
              </section>
            </div>

            <div class="chairman-actions sanatorium-chairman-actions">
              <button type="submit" class="chairman-action-btn">Сохранить</button>
              <button type="button" class="chairman-action-btn" data-doctor-exam-close>Отмена</button>
            </div>
          </form>
        </div>
      </div>
    `;
  }

  // Справка 082/у в карточке председателя: только то, что меняется в самой справке —
  // текст «При осмотре установлено» (уже вписан, врач может поправить), страна и срок.
  function renderCertificate082ChairmanClassic(template, exam, client, chairmanInfo) {
    const fields = exam.fields || {};
    const fullName = client?.fullName || client?.name || client?.fio || "Клиент";
    const fieldDefault = (key) => template.fields?.find((field) => field.key === key)?.defaultValue ?? "";
    const findings = fields.certificate082Findings ?? (fieldDefault("certificate082Findings") || CERTIFICATE_082_DEFAULT_FINDINGS);
    const term = fields.certificate082Term ?? (fieldDefault("certificate082Term") || CERTIFICATE_082_DEFAULT_TERM);
    const sexKey = window.getClientSexKey?.(client) || "";
    const sexLabel = sexKey === "female" ? "Женский" : sexKey === "male" ? "Мужской" : "";
    const conclusion = String(fields.conclusion || fields.healthStatus || "Здоров");

    return `
      <div class="doctor-classic-backdrop" data-doctor-exam-modal>
        <div class="chairman-window certificate082-chairman-window">
          <div class="doctor-classic-titlebar">
            <div class="doctor-classic-title doctor-classic-title--stacked">
              <span>${escapeHtml(chairmanInfo.label || "Председатель: справка 082у")}</span>
              <small>${escapeHtml(chairmanInfo.templateName || "Справка 082у")}</small>
            </div>
            <button type="button" class="doctor-classic-close" data-doctor-exam-close>×</button>
          </div>

          <form
            class="chairman-form chairman-form--certificate082 certificate082-chairman-form"
            data-doctor-exam-form
            data-exam-id="${escapeHtml(exam.id)}"
            data-doctor-role-id="${escapeHtml(template.id)}"
            data-chairman-form-type="certificate082"
          >
            <div class="certificate082-patient-row">
              <label class="certificate082-patient-row__fio">
                <span>Ф.И.О.</span>
                <input class="doctor-classic-input doctor-classic-input--fio" type="text" name="patientFullName" value="${escapeHtml(fullName)}" readonly />
              </label>
              <label>
                <span>Дата рождения</span>
                ${birthDateStatic(client)}
              </label>
              <label>
                <span>Пол</span>
                <span class="doctor-classic-input doctor-classic-static${sexLabel ? "" : " doctor-classic-static--empty"}">${sexLabel ? escapeHtml(sexLabel) : "не указан"}</span>
              </label>
            </div>

            <label class="certificate082-findings">
              <span>При осмотре установлено:</span>
              <textarea class="doctor-classic-textarea certificate082-findings__input" name="certificate082Findings">${escapeHtml(findings)}</textarea>
            </label>

            <label class="certificate082-line">
              <span>Страна:</span>
              <input class="doctor-classic-input" type="text" name="country" value="${escapeHtml(fields.country ?? "")}" />
            </label>

            <label class="certificate082-line">
              <span>Срок:</span>
              <input class="doctor-classic-input" type="text" name="certificate082Term" value="${escapeHtml(term)}" placeholder="например, 1 год" />
            </label>

            <input type="hidden" name="conclusion" value="${escapeHtml(conclusion)}" />

            <div class="chairman-actions certificate082-actions">
              <button type="submit" class="chairman-action-btn">Сохранить</button>
              <button type="button" class="chairman-action-btn" data-doctor-exam-close>Отмена</button>
            </div>
          </form>
        </div>
      </div>
    `;
  }

  // Справка ГТО (приказ 484н): в карточке только то, что печатается в самой справке.
  function renderGtoChairmanClassic(template, exam, client, chairmanInfo) {
    const fields = exam.fields || {};
    const fullName = client?.fullName || client?.name || client?.fio || "Клиент";
    // В старых карточках этих полей нет. Допуск в них ко всему, ограничений нет — как в новой.
    const isAdmitted = (key) => fields[key] == null || fields[key] === "" || Boolean(fields[key]);
    const hasRestrictions = fields.gtoRestrictions === "ДА";
    const textRow = (label, name) => `
      <label class="gto-chairman-row">
        <span>${escapeHtml(label)}</span>
        <input class="doctor-classic-input" type="text" name="${escapeHtml(name)}" value="${escapeHtml(fields[name] ?? "")}" />
      </label>
    `;
    const restrictionRadio = (value) => `
      <label class="doctor-classic-radio">
        <input type="radio" name="gtoRestrictions" value="${value}" ${(hasRestrictions ? "ДА" : "НЕТ") === value ? "checked" : ""} />
        <span>${value}</span>
      </label>
    `;

    return `
      <div class="doctor-classic-backdrop" data-doctor-exam-modal>
        <div class="chairman-window gto-chairman-window">
          <div class="doctor-classic-titlebar">
            <div class="doctor-classic-title doctor-classic-title--stacked">
              <span>${escapeHtml(chairmanInfo.label || "Председатель: справка ГТО")}</span>
              <small>${escapeHtml(chairmanInfo.templateName || "Справка ГТО")}</small>
            </div>
            <button type="button" class="doctor-classic-close" data-doctor-exam-close>×</button>
          </div>

          <form
            class="chairman-form chairman-form--gto gto-chairman-form"
            data-doctor-exam-form
            data-exam-id="${escapeHtml(exam.id)}"
            data-doctor-role-id="${escapeHtml(template.id)}"
            data-chairman-form-type="gto"
          >
            <div class="gto-chairman-patient">
              <label>
                <span>Дата рождения</span>
                ${birthDateStatic(client)}
              </label>
              <label>
                <span>Ф.И.О.</span>
                <input class="doctor-classic-input doctor-classic-input--fio" type="text" name="patientFullName" value="${escapeHtml(fullName)}" readonly />
              </label>
            </div>

            <section class="gto-chairman-section">
              ${textRow("Реестровый номер лица (спортсмена):", "gtoAthleteRegistryNumber")}
              ${textRow("Название мероприятия:", "gtoEventName")}
              ${textRow("Вид спорта:", "gtoSportKind")}
              ${textRow("Спортивная дисциплина:", "gtoSportDiscipline")}
              ${textRow("Этап спортивной подготовки:", "gtoTrainingStage")}
            </section>

            <section class="gto-chairman-section">
              <div class="gto-chairman-title">ДОПУЩЕН к:</div>
              <div class="gto-chairman-admission">
                ${renderCheckboxField("gtoAdmitTraining", isAdmitted("gtoAdmitTraining"), "к тренировочным мероприятиям")}
                ${renderCheckboxField("gtoAdmitCompetitions", isAdmitted("gtoAdmitCompetitions"), "к участию в спортивных соревнованиях")}
                ${renderCheckboxField("gtoAdmitPhysicalEvents", isAdmitted("gtoAdmitPhysicalEvents"), "к участию в физкультурных мероприятиях")}
                ${renderCheckboxField("gtoAdmitComplex", isAdmitted("gtoAdmitComplex"), "к выполнению комплекса ГТО")}
              </div>
            </section>

            <section class="gto-chairman-section">
              <div class="gto-chairman-restrictions">
                <span class="gto-chairman-title">Ограничения, в том числе физических нагрузок, сроки ограничений:</span>
                <div class="doctor-classic-radio-group">
                  ${restrictionRadio("НЕТ")}
                  ${restrictionRadio("ДА")}
                </div>
              </div>
              <label class="gto-chairman-row gto-chairman-restrictions-text" data-gto-restrictions-text ${hasRestrictions ? "" : "hidden"}>
                <span>Описать:</span>
                <textarea class="doctor-classic-textarea" name="gtoRestrictionsText">${escapeHtml(fields.gtoRestrictionsText ?? "")}</textarea>
              </label>
            </section>

            <label class="gto-chairman-row">
              <span>Дата выдачи заключения:</span>
              <input class="doctor-classic-input" type="text" name="examDate" data-date-mask placeholder="по умолчанию — дата обращения" value="${escapeHtml(fields.examDate ?? "")}" />
            </label>

            <div class="chairman-actions gto-chairman-actions">
              <button type="submit" class="chairman-action-btn">Сохранить</button>
              <button type="button" class="chairman-action-btn" data-doctor-exam-close>Отмена</button>
            </div>
          </form>
        </div>
      </div>
    `;
  }

  // Справка 342н (заключение врачебной психиатрической комиссии). Окно целиком
  // помещается в экран без прокрутки. Все поля правятся; пока поле не сохранено,
  // в нём стоит значение из карточки клиента или из осмотра психиатра.
  const PSYCH342_WORK_FACTORS_DEFAULT = "не имеет";

  function psych342SexLabel(value) {
    const text = String(value || "").trim().toLowerCase();
    if (text.startsWith("м") || text === "male") return "Мужской";
    if (text.startsWith("ж") || text === "f" || text === "female") return "Женский";
    return String(value || "").trim();
  }

  function psych342PsychiatristDefaults(exam) {
    const psychiatristExam = window.getDoctorExam?.(exam.clientId, exam.visitId, "psychiatrist") || null;
    const psych = psychiatristExam?.fields || {};
    const join = (parts) => parts.filter(([, value]) => String(value ?? "").trim())
      .map(([label, value]) => (label ? `${label} ${String(value).trim()}` : String(value).trim()))
      .join(", ");
    const anamnesis = join([
      ["наследственность", psych.anamnesisHeredity],
      ["перенесенные травмы, заболевания:", psych.anamnesisDiseases],
    ]);
    const mental = [
      join([
        ["ориентировка", psych.mentalOrientation],
        ["настроение", psych.mentalMood],
        ["на вопросы отвечает", psych.mentalAnswers],
        ["галлюцинации", psych.mentalHallucinations],
        ["память", psych.mentalMemory],
        ["интеллект", psych.mentalIntellect],
      ]),
      String(psych.mentalNote ?? "").trim(),
    ].filter(Boolean).join(". ");
    const capitalize = (text) => (text ? text.charAt(0).toUpperCase() + text.slice(1) : "");
    return {
      psych342Complaints: capitalize(String(psych.complaints ?? "").trim()),
      psych342Anamnesis: capitalize(anamnesis),
      psych342MentalStatus: capitalize(mental),
      psych342ExamResults: String(psych.diagnosisShort ?? "").trim(),
    };
  }

  function renderPsych342ChairmanClassic(template, exam, client, chairmanInfo) {
    const fields = exam.fields || {};
    const rawClient = client?.rawApiClient || {};
    const placeholderBirthDate = "01.01.1900";
    const clientBirthDate = client?.birthDate || window.formatApiDate?.(rawClient.birth_date) || "";
    const referenceNumber = String(client?.referenceNumber || rawClient.reference_number || "").trim();
    const visitDate = window.formatApiDate?.(client?.encounterDate) || "";
    const psychiatristDefaults = psych342PsychiatristDefaults(exam);
    const defaults = {
      psych342PatientName: client?.fullName || client?.name || client?.fio || "",
      psych342BirthDate: clientBirthDate === placeholderBirthDate ? "" : clientBirthDate,
      psych342Sex: psych342SexLabel(client?.sex || rawClient.sex),
      psych342Organization: client?.workPlace || rawClient.work_place || rawClient.organization || "",
      psych342Department: "",
      psych342Position: client?.profession || rawClient.profession || "",
      psych342Okved: "",
      psych342EmployerPhone: "",
      psych342EmployerEmail: "",
      psych342Referral: referenceNumber
        ? `Направление № ${referenceNumber}${visitDate ? ` от ${visitDate}` : ""}`
        : "",
      psych342ActivityType: String(fields.medicalRequirements || rawClient.indications || "").trim(),
      psych342WorkFactors: PSYCH342_WORK_FACTORS_DEFAULT,
      ...psychiatristDefaults,
      psych342Decision: "",
      psych342Justification: "",
    };
    // Сохранённое поле (даже пустое) важнее значения по умолчанию.
    const value = (key) => String(Object.hasOwn(fields, key) && fields[key] != null ? fields[key] : defaults[key] ?? "");
    const input = (key, label, options = {}) => `
      <label class="psych342-field ${escapeHtml(options.className || "")}">
        <span>${escapeHtml(label)}</span>
        <input
          class="psych342-input"
          type="text"
          name="${key}"
          value="${escapeHtml(value(key))}"
          placeholder="${escapeHtml(options.placeholder || "—")}"
          ${options.dateMask ? "data-date-mask" : ""}
        />
      </label>
    `;
    const textarea = (key, label, placeholder, className = "") => `
      <label class="psych342-field psych342-field--grow ${escapeHtml(className)}">
        <span>${escapeHtml(label)}</span>
        <textarea class="psych342-textarea" name="${key}" placeholder="${escapeHtml(placeholder)}">${escapeHtml(value(key))}</textarea>
      </label>
    `;
    const sexValue = value("psych342Sex");
    const sexOptions = ["", "Мужской", "Женский"];
    if (sexValue && !sexOptions.includes(sexValue)) sexOptions.push(sexValue);
    const decision = value("psych342Decision");
    const decisionOption = (option) => `
      <label class="psych342-decision${decision === option ? " psych342-decision--on" : ""}">
        <input type="radio" name="psych342Decision" value="${option}" ${decision === option ? "checked" : ""} />
        <span>${option}</span>
      </label>
    `;
    const status = exam.status === "completed" || exam.isCompleted ? "Сохранено" : "Черновик";
    const icon = (path) => `<svg class="psych342-icon" viewBox="0 0 24 24" aria-hidden="true">${path}</svg>`;

    return `
      <div class="doctor-classic-backdrop" data-doctor-exam-modal>
        <div class="chairman-window psych342-chairman-window">
          <div class="doctor-classic-titlebar">
            <div class="doctor-classic-title doctor-classic-title--stacked">
              <span>Заключение психиатрической комиссии</span>
              <small>Обязательное психиатрическое освидетельствование · ${escapeHtml(chairmanInfo.templateName || "Справка 342н")}</small>
            </div>
            <button type="button" class="doctor-classic-close" data-doctor-exam-close>×</button>
          </div>

          <form
            class="chairman-form chairman-form--psych342 psych342-chairman-form"
            data-doctor-exam-form
            data-exam-id="${escapeHtml(exam.id)}"
            data-doctor-role-id="${escapeHtml(template.id)}"
            data-chairman-form-type="psych342"
          >
            <div class="psych342-grid">
              <section class="psych342-card psych342-card--patient">
                <h3>${icon('<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/>')}Пациент</h3>
                <div class="psych342-fields psych342-fields--patient">
                  ${input("psych342PatientName", "ФИО", { className: "psych342-field--wide" })}
                  ${input("psych342BirthDate", "Дата рождения", { dateMask: true, placeholder: "дд.мм.гггг" })}
                  <label class="psych342-field">
                    <span>Пол</span>
                    <select class="psych342-input" name="psych342Sex">
                      ${sexOptions.map((option) => `<option value="${escapeHtml(option)}" ${option === sexValue ? "selected" : ""}>${escapeHtml(option || "—")}</option>`).join("")}
                    </select>
                  </label>
                </div>
              </section>

              <section class="psych342-card psych342-card--employer">
                <h3>${icon('<rect x="4" y="3" width="16" height="18" rx="1"/><path d="M9 7h2M13 7h2M9 11h2M13 11h2M10 21v-4h4v4"/>')}Работодатель</h3>
                <div class="psych342-fields psych342-fields--employer">
                  ${input("psych342Organization", "Организация")}
                  ${input("psych342Department", "Подразделение")}
                  ${input("psych342Position", "Должность")}
                  ${input("psych342Okved", "ОКВЭД")}
                  ${input("psych342EmployerPhone", "Телефон")}
                  ${input("psych342EmployerEmail", "Электронная почта")}
                </div>
              </section>

              <section class="psych342-card psych342-card--basis">
                <h3>${icon('<path d="M6 3h8l4 4v14H6z"/><path d="M9 12h6M9 16h6"/>')}Основание</h3>
                <div class="psych342-fields psych342-fields--basis">
                  ${input("psych342Referral", "Направление работодателя", { placeholder: "Направление № … от …" })}
                  <label class="psych342-field">
                    <span>Вид деятельности по приказу № 342н</span>
                    <textarea class="psych342-textarea psych342-textarea--short" name="psych342ActivityType" placeholder="П. … Вид деятельности">${escapeHtml(value("psych342ActivityType"))}</textarea>
                  </label>
                  ${input("psych342WorkFactors", "Перечень выполняемых работ и вредных и (или) опасных производственных факторов", {
                    className: "psych342-field--wide",
                    placeholder: PSYCH342_WORK_FACTORS_DEFAULT,
                  })}
                </div>
              </section>

              <section class="psych342-card psych342-card--medical">
                <h3>${icon('<rect x="5" y="4" width="14" height="17" rx="1"/><path d="M9 4V2h6v2M9 10h6M9 14h6M9 18h3"/>')}Медицинские данные</h3>
                <div class="psych342-fields psych342-fields--medical">
                  ${textarea("psych342Complaints", "Жалобы", "Данные осмотра психиатра")}
                  ${textarea("psych342Anamnesis", "Анамнез", "Данные осмотра психиатра")}
                  ${textarea("psych342MentalStatus", "Психический статус", "Данные осмотра психиатра")}
                  ${textarea("psych342ExamResults", "Результаты обследования", "Результаты обследования")}
                </div>
              </section>

              <section class="psych342-card psych342-card--decision">
                <h3>${icon('<rect x="5" y="4" width="14" height="17" rx="1"/><path d="M9 4V2h6v2M9 13l2 2 4-4"/>')}Решение</h3>
                <div class="psych342-decision-title">Пригодность к указанному виду деятельности</div>
                <div class="psych342-decisions" data-psych342-decisions>
                  ${decisionOption("Пригоден")}
                  ${decisionOption("Непригоден")}
                </div>
                ${textarea("psych342Justification", "Медицинское обоснование", "Введите обоснование решения комиссии")}
              </section>
            </div>

            <div class="psych342-footer">
              <span class="psych342-status">${status}</span>
              <div class="chairman-actions psych342-actions">
                <button type="submit" class="chairman-action-btn psych342-save">Сохранить</button>
              </div>
            </div>
          </form>
        </div>
      </div>
    `;
  }

  // Справка 095/у: в карточке только то, что печатается в самой справке. Печатать надо
  // ровно то, что видно на экране, поэтому дату рождения берём у клиента и не даём править.
  function renderCertificate095ChairmanClassic(template, exam, client, chairmanInfo) {
    const fields = exam.fields || {};
    const fullName = client?.fullName || client?.name || client?.fio || "Клиент";
    // В старых карточках этих полей нет: показываем то же, что по умолчанию печатает сервер.
    const isMarked = (key, byDefault) => (fields[key] == null || fields[key] === "" ? byDefault : Boolean(fields[key]));
    const hasContact = fields.certificate095InfectiousContact === "ДА";
    const contactRadio = (value) => `
      <label class="doctor-classic-radio">
        <input type="radio" name="certificate095InfectiousContact" value="${value}" ${(hasContact ? "ДА" : "НЕТ") === value ? "checked" : ""} />
        <span>${value}</span>
      </label>
    `;
    const textRow = (label, control) => `
      <div class="certificate095-row">
        <span class="certificate095-title">${escapeHtml(label)}</span>
        ${control}
      </div>
    `;

    return `
      <div class="doctor-classic-backdrop" data-doctor-exam-modal>
        <div class="chairman-window certificate095-chairman-window">
          <div class="doctor-classic-titlebar">
            <div class="doctor-classic-title doctor-classic-title--stacked">
              <span>${escapeHtml(chairmanInfo.label || "Председатель: справка 095у")}</span>
              <small>${escapeHtml(chairmanInfo.templateName || "Справка 095у")}</small>
            </div>
            <button type="button" class="doctor-classic-close" data-doctor-exam-close>×</button>
          </div>

          <form
            class="chairman-form chairman-form--certificate095 certificate095-chairman-form"
            data-doctor-exam-form
            data-exam-id="${escapeHtml(exam.id)}"
            data-doctor-role-id="${escapeHtml(template.id)}"
            data-chairman-form-type="certificate095"
          >
            <div class="certificate095-patient">
              <label>
                <span>Фамилия, имя, отчество</span>
                <input class="doctor-classic-input doctor-classic-input--fio" type="text" name="patientFullName" value="${escapeHtml(fullName)}" readonly />
              </label>
              <div>
                <span>Дата рождения</span>
                ${birthDateStatic(client, "div")}
              </div>
            </div>

            <section class="certificate095-section">
              <div class="certificate095-title">Наименование учебного заведения:</div>
              <div class="certificate095-choices">
                ${renderCheckboxField("certificate095KindSchool", isMarked("certificate095KindSchool", true), "школу")}
                ${renderCheckboxField("certificate095KindPreschool", isMarked("certificate095KindPreschool", false), "детское дошкольное учреждение")}
              </div>
              <div class="certificate095-hint">Отмеченное попадает в заголовок справки.</div>
            </section>

            <section class="certificate095-section">
              <div class="certificate095-title">Статус обучающегося:</div>
              <div class="certificate095-choices">
                ${renderCheckboxField("certificate095StatusStudent", isMarked("certificate095StatusStudent", false), "Студенту")}
                ${renderCheckboxField("certificate095StatusPupil", isMarked("certificate095StatusPupil", true), "учащемуся")}
                ${renderCheckboxField("certificate095StatusChild", isMarked("certificate095StatusChild", false), "ребенку, посещающему дошкольное учреждение")}
              </div>
              <div class="certificate095-hint">Отмеченное печатается в строке под датой выдачи.</div>
            </section>

            <section class="certificate095-section">
              ${textRow(
                "Название учебного заведения, дошкольного учреждения:",
                `<input class="doctor-classic-input" type="text" name="educationInstitution" value="${escapeHtml(fields.educationInstitution ?? "")}" />`,
              )}
              ${textRow(
                "Диагноз заболевания (прочие причины отсутствия):",
                `<textarea class="doctor-classic-textarea certificate095-textarea" name="illnessDiagnosis">${escapeHtml(fields.illnessDiagnosis ?? "")}</textarea>`,
              )}
            </section>

            <section class="certificate095-section">
              <div class="certificate095-contact">
                <span class="certificate095-title">Наличие контакта с инфекционными больными:</span>
                <div class="doctor-classic-radio-group">
                  ${contactRadio("НЕТ")}
                  ${contactRadio("ДА")}
                </div>
              </div>
              <label class="certificate095-row" data-certificate095-contact-who ${hasContact ? "" : "hidden"}>
                <span class="certificate095-title">Какими:</span>
                <input class="doctor-classic-input" type="text" name="certificate095InfectiousContactWho" value="${escapeHtml(fields.certificate095InfectiousContactWho ?? "")}" />
              </label>
            </section>

            <section class="certificate095-section">
              ${textRow(
                "Дата окончания заболевания:",
                `<input class="doctor-classic-input" type="text" name="sickLeaveEndDate" data-date-mask value="${escapeHtml(fields.sickLeaveEndDate ?? "")}" />`,
              )}
              ${textRow(
                "Продлено с — по:",
                `<div class="chairman-sick-leave-extension">
                  <input class="doctor-classic-input" type="text" name="sickLeaveExtensionStartDate" data-date-mask value="${escapeHtml(fields.sickLeaveExtensionStartDate ?? "")}" />
                  <input class="doctor-classic-input" type="text" name="sickLeaveExtensionEndDate" data-date-mask value="${escapeHtml(fields.sickLeaveExtensionEndDate ?? "")}" />
                </div>`,
              )}
            </section>

            <div class="chairman-actions certificate095-actions">
              <button type="submit" class="chairman-action-btn">Сохранить</button>
              <button type="button" class="chairman-action-btn" data-doctor-exam-close>Отмена</button>
            </div>
          </form>
        </div>
      </div>
    `;
  }

  // Справка СЭМД-196 (бланки 086у для мужчин и женщин). У каждого поля карточки
  // свой атрибут шаблона: поле semd196X печатается в [Semd196X]. Значения по
  // умолчанию — текст бланка заказчика, тот же список у сервера
  // (semd196_default_fields в document_generator.py). ФИО врачей печатаются
  // фамилией с инициалами; строка гинеколога есть только у женщин.
  const SEMD196_DOCTORS = [
    { role: "therapist", key: "Therapist", label: "Терапевт", conclusion: ["Пр здоров", "Пр здорова"], placeholder: "Заключение терапевта" },
    { role: "surgeon", key: "Surgeon", label: "Хирург", conclusion: "хирургической патологии не выявлено", placeholder: "Заключение хирурга" },
    { role: "neurologist", key: "Neurologist", label: "Невролог", conclusion: "очаговой неврологической симптоматики не выявлено", placeholder: "Заключение невролога" },
    { role: "ophthalmologist", key: "Ophthalmologist", label: "Офтальмолог", conclusion: "патологии органа зрения не выявлено", placeholder: "Заключение офтальмолога" },
    { role: "otolaryngologist", key: "Otolaryngologist", label: "Оториноларинголог", conclusion: "патологии ЛОР-органов не выявлено", placeholder: "Заключение ЛОР-врача" },
    { role: "gynecologist", key: "Gynecologist", label: "Гинеколог", conclusion: "практически здорова", placeholder: "Заключение гинеколога", femaleOnly: true },
  ];
  const SEMD196_TEXT_DEFAULTS = {
    semd196PastDiseases: "ОРВИ",
    semd196Vaccinations: "по возрасту",
    semd196EkgRhythm: "синусовый",
    semd196EkgAxis: "нормальная",
    semd196EkgComplexes: "без особенностей",
    semd196CytologyResult: "без патологии.",
    semd196BacterioscopyResult: "без патологии.",
    semd196Contraindications: "Медицинские противопоказания для обучения отсутствуют.",
    semd196HealthGroup: "1 (основная)",
  };
  const SEMD196_SUITABILITY_DEFAULTS = [
    "Годен к поступлению (на работу) в вышеуказанное заведение",
    "Годна к поступлению (на работу) в вышеуказанное заведение",
  ];

  function isFemaleClient(client) {
    const sex = String(client?.sex || client?.rawApiClient?.sex || client?.gender || "").toLowerCase();
    if (/^(f|female|woman|ж|жен|женский)$/.test(sex) || sex.includes("жен")) return true;
    if (/^(m|male|man|м|муж|мужской)$/.test(sex) || sex.includes("муж")) return false;
    const patronymic = String(client?.fullName || "").trim().split(/\s+/)[2] || "";
    return /(вна|чна|ична)$/i.test(patronymic);
  }

  // «Сибирцев Вячеслав Александрович» → «Сибирцев В.А.», как печатает сервер.
  function shortDoctorName(value) {
    const words = String(value || "").trim().split(/\s+/).filter(Boolean);
    if (!words.length) return "";
    const [surname, ...rest] = words;
    const initials = [];
    rest.forEach((word) => {
      const letters = Array.from(word).filter((char) => /\p{L}/u.test(char));
      if (word.includes(".")) initials.push(...letters);
      else if (letters.length) initials.push(letters[0]);
    });
    return initials.length ? `${surname} ${initials.join(".")}.` : surname;
  }

  function renderSemd196ChairmanClassic(template, exam, client, chairmanInfo) {
    const fields = exam.fields || {};
    const female = isFemaleClient(client);
    const fullName = client?.fullName || client?.name || client?.fio || "Клиент";
    const rawClient = client?.rawApiClient || {};
    const address = client?.registration || rawClient.registration_text || rawClient.address_text || client?.address || "";
    const workPlace = client?.workPlace || rawClient.work_place || "";
    const defaults = {
      ...SEMD196_TEXT_DEFAULTS,
      semd196Suitability: SEMD196_SUITABILITY_DEFAULTS[female ? 1 : 0],
    };
    SEMD196_DOCTORS.forEach((doctor) => {
      const conclusion = Array.isArray(doctor.conclusion) ? doctor.conclusion[female ? 1 : 0] : doctor.conclusion;
      defaults[`semd196${doctor.key}Conclusion`] = conclusion;
      const doctorExam = window.getDoctorExam?.(exam.clientId, exam.visitId, doctor.role) || null;
      defaults[`semd196${doctor.key}Doctor`] = shortDoctorName(doctorExam?.doctorName || client?.[doctor.role] || "");
    });
    // Поля нет — значение бланка; стёртое председателем поле остаётся пустым.
    const value = (key) => String(fields[key] ?? defaults[key] ?? "");
    const input = (key, placeholder = "", options = {}) => `
      <input
        class="doctor-classic-input semd196-input"
        type="text"
        name="${escapeHtml(key)}"
        value="${escapeHtml(value(key))}"
        placeholder="${escapeHtml(placeholder)}"
        ${options.date ? "data-date-mask" : ""}
        ${options.readonly ? "readonly" : ""}
      />
    `;
    const textarea = (key, placeholder = "") => `
      <textarea class="doctor-classic-textarea semd196-textarea" name="${escapeHtml(key)}" placeholder="${escapeHtml(placeholder)}">${escapeHtml(value(key))}</textarea>
    `;
    const field = (label, control, className = "") => `
      <label class="semd196-field ${className}"><span>${escapeHtml(label)}</span>${control}</label>
    `;
    const staticField = (label, text, className = "") => `
      <div class="semd196-field ${className}"><span>${escapeHtml(label)}</span><div class="doctor-classic-input doctor-classic-static ${text ? "" : "doctor-classic-static--empty"}">${escapeHtml(text || "не указано")}</div></div>
    `;
    const section = (title, body, note = "") => `
      <section class="semd196-section">
        <div class="semd196-section__head"><h3>${escapeHtml(title)}</h3>${note ? `<small>${escapeHtml(note)}</small>` : ""}</div>
        ${body}
      </section>
    `;
    const study = (title, body) => `<div class="semd196-study"><h4>${escapeHtml(title)}</h4><div class="semd196-grid">${body}</div></div>`;
    const doctorRows = SEMD196_DOCTORS.filter((doctor) => female || !doctor.femaleOnly)
      .map((doctor) => `
        <div class="semd196-doctor-row">
          <strong>${escapeHtml(doctor.label)}</strong>
          ${input(`semd196${doctor.key}Conclusion`, doctor.placeholder)}
          ${input(`semd196${doctor.key}Doctor`, "ФИО врача")}
        </div>
      `)
      .join("");

    return `
      <div class="doctor-classic-backdrop" data-doctor-exam-modal>
        <div class="chairman-window semd196-chairman-window">
          <div class="doctor-classic-titlebar">
            <div class="doctor-classic-title doctor-classic-title--stacked">
              <span>${escapeHtml(chairmanInfo.label || "Председатель: справка СЭМД-196")}</span>
              <small>${escapeHtml(chairmanInfo.templateName || "Справка СЭМД-196")}</small>
            </div>
            <button type="button" class="doctor-classic-close" data-doctor-exam-close>×</button>
          </div>

          <form
            class="chairman-form chairman-form--semt196 semd196-chairman-form"
            data-doctor-exam-form
            data-exam-id="${escapeHtml(exam.id)}"
            data-doctor-role-id="${escapeHtml(template.id)}"
            data-chairman-form-type="semt196"
          >
            <section class="semd196-section semd196-patient">
              <label class="semd196-field semd196-field--wide">
                <span>Фамилия, имя, отчество</span>
                <input class="doctor-classic-input doctor-classic-input--fio" type="text" name="patientFullName" value="${escapeHtml(fullName)}" readonly />
              </label>
              <div class="semd196-field"><span>Дата рождения</span>${birthDateStatic(client, "div")}</div>
              ${staticField("Место регистрации", address)}
              ${staticField("Место учёбы, работы", workPlace, "semd196-field--wide")}
              <div class="semd196-hint">ФИО, дата рождения, адрес и место учёбы или работы берутся из карточки клиента.</div>
            </section>

            ${section("Анамнез", `
              <div class="semd196-grid semd196-grid--two">
                ${field("Перенесённые заболевания", textarea("semd196PastDiseases", "Укажите перенесённые заболевания"))}
                ${field("Профилактические прививки", textarea("semd196Vaccinations", "Сведения о прививках"))}
              </div>
            `)}

            ${section("Объективные данные и состояние здоровья", `
              <div class="semd196-doctor-row semd196-doctor-row--head">
                <span>Специалист</span><span>Диагноз / заключение</span><span>ФИО врача</span>
              </div>
              ${doctorRows}
            `, "Результаты осмотров специалистов")}

            ${section("Инструментальные исследования", `
              ${study("Флюорография (ФЛГ)", `
                ${field("Дата исследования", input("semd196FluorographyDate", "дд.мм.гггг", { date: true }))}
                ${field("Результат ФЛГ", input("semd196FluorographyResult", "Заключение исследования"), "semd196-field--span2")}
              `)}
              ${study("ЭКГ", `
                ${field("Дата ЭКГ", input("semd196EkgDate", "дата обращения", { date: true }))}
                ${field("Ритм", input("semd196EkgRhythm", "Характеристика ритма"))}
                ${field("ЧСС", input("semd196EkgHeartRate", "уд/мин"))}
                ${field("Электрическая позиция сердца", input("semd196EkgAxis", "Результат"))}
                ${field("ЭКГ-комплексы", input("semd196EkgComplexes", "Характеристика комплексов"), "semd196-field--span2")}
              `)}
            `)}

            ${section("Лабораторные исследования", `
              ${study("Общий анализ крови (ОАК)", `
                ${field("Дата ОАК", input("semd196OakDate", "дд.мм.гггг", { date: true }))}
                ${field("Hb (гемоглобин)", input("semd196OakHemoglobin", "—"))}
                ${field("Эритроциты", input("semd196OakErythrocytes", "—"))}
                ${field("Лейкоциты", input("semd196OakLeukocytes", "—"))}
                ${field("Цветовой показатель", input("semd196OakColorIndex", "—"))}
                ${field("СОЭ", input("semd196OakEsr", "—"))}
              `)}
              ${study("Общий анализ мочи (ОАМ)", `
                ${field("Дата ОАМ", input("semd196OamDate", "дд.мм.гггг", { date: true }))}
                ${field("Белок", input("semd196OamProtein", "—"))}
                ${field("Глюкоза", input("semd196OamGlucose", "—"))}
                ${field("Лейкоциты (в п/зр.)", input("semd196OamLeukocytes", "—"))}
                ${field("Эритроциты (в п/зр.)", input("semd196OamErythrocytes", "—"))}
              `)}
              ${study("Биохимический анализ крови", `
                ${field("Дата анализа", input("semd196BiochemistryDate", "дд.мм.гггг", { date: true }))}
                ${field("Холестерин", input("semd196BiochemistryCholesterol", "—"))}
                ${field("Глюкоза", input("semd196BiochemistryGlucose", "—"))}
              `)}
              <div class="semd196-grid semd196-grid--two">
                ${study("Мазок на онкоцитологию", `
                  ${field("Дата", input("semd196CytologyDate", "дд.мм.гггг", { date: true }))}
                  ${field("Результат", input("semd196CytologyResult", "Заключение"), "semd196-field--span2")}
                `)}
                ${study("Бактериоскопия", `
                  ${field("Дата", input("semd196BacterioscopyDate", "дд.мм.гггг", { date: true }))}
                  ${field("Результат", input("semd196BacterioscopyResult", "Заключение"), "semd196-field--span2")}
                `)}
              </div>
            `, "По результатам анализов")}

            ${section("Заключение о профессиональной пригодности", `
              ${field("Заключение о пригодности к поступлению / работе", textarea("semd196Suitability", "Введите заключение о профессиональной пригодности"))}
              <div class="semd196-grid semd196-grid--two">
                ${field("Медицинские противопоказания для обучения", textarea("semd196Contraindications", "Укажите наличие или отсутствие противопоказаний"))}
                ${field("Группа здоровья", input("semd196HealthGroup", "Укажите группу здоровья"))}
              </div>
            `, "Заполняет председатель")}

            <div class="chairman-actions semd196-actions">
              <button type="submit" class="chairman-action-btn">Сохранить</button>
              <button type="button" class="chairman-action-btn" data-doctor-exam-close>Отмена</button>
            </div>
          </form>
        </div>
      </div>
    `;
  }

  // Таблица «Лабораторные и инструментальные исследования» выписки из амб.
  // карты профа: строки в порядке бланка, ключ полей карточки (<ключ>Date,
  // <ключ>Result) и заготовка результата из бланка. Тот же список печатает
  // сервер (PROF_EXTRACT_LAB_ROWS в document_generator.py), тест сверяет их.
  const PROF_LAB_ROWS = [
    {"key": "labOak", "title": "ОАК (клин. + тромбоциты + ретикулоциты)", "hint": ""},
    {"key": "labOam", "title": "ОАМ", "hint": "УВ -        Белок -        Лейкоциты -"},
    {"key": "labEkg", "title": "ЭКГ", "hint": ""},
    {"key": "labBxSugar", "title": "Б/Х (сахар, холестерин)", "hint": "Хол-ин:        ммоль/л; Гл-за:        ммоль/л"},
    {"key": "labBxLiver", "title": "Б/Х (АЛТ, АСТ, билирубин)", "hint": "АЛТ -        ед/л; АСТ -        ед/л"},
    {"key": "labSpirometry", "title": "ФВД (спирография)", "hint": "ЖЕЛ -        %"},
    {"key": "labPerimetry", "title": "Периметрия", "hint": "Поля зрения соответствуют норме"},
    {"key": "labTonometry", "title": "Тонометрия", "hint": "OD:        мм.рт.ст.; OS:        мм.рт.ст."},
    {"key": "labDynamometry", "title": "Динамометрия", "hint": "Правая кисть:        Левая кисть:"},
    {"key": "labRw", "title": "Кровь на RW", "hint": "RW от:"},
    {"key": "labHiv", "title": "Кровь на ВИЧ", "hint": "Форма 50 от:"},
    {"key": "labHepatitis", "title": "Кровь на маркёры гепатитов В и С", "hint": "HBsAg -        HCV -"},
    {"key": "labTyphoid", "title": "Кровь на брюшной тиф", "hint": "не обнаружено"},
    {"key": "labStaphylococcus", "title": "Мазок из зева и носа на стафилококк", "hint": "S. aureus - не обнаружено"},
    {"key": "labCytology", "title": "Мазок на цитологию и степень чистоты", "hint": ""},
    {"key": "labFluorography", "title": "ФЛГ лёгких, рентгенография грудной клетки", "hint": ""},
    {"key": "labStoolBacteria", "title": "Кал на баканализ", "hint": ""},
    {"key": "labStoolHelminths", "title": "Кал на яйца гельминтов и простейшие", "hint": ""},
    {"key": "labEnterobiasis", "title": "Соскоб на энтеробиоз", "hint": ""},
    {"key": "labAudiometry", "title": "Аудиометрия", "hint": "AD:        Дц; AS:        Дц."},
    {"key": "labUltrasound", "title": "УЗИ органов брюшной полости", "hint": "Без патологии/"},
    {"key": "labFgds", "title": "ФГДС", "hint": "Без патологии/"},
    {"key": "labOther", "title": "Прочие", "hint": ""}
  ];
  // Строки ЭКГ и ФЛГ без своего результата печатают поля карточки выше.
  const PROF_LAB_FALLBACK_HINTS = {
    labEkg: "из «Заключение ЭКГ»",
    labFluorography: "из «Флюорография»",
  };
  // Первый столбец таблицы «Годы» выписки. Пустые рост, вес, ЧСС и АД
  // печатаются из карточки терапевта, пустой год — год осмотра.
  const PROF_INDICATOR_FIELDS = [
    ["profIndicatorsYear", "Год", "год осмотра"],
    ["profHeight", "Рост", "терапевт"],
    ["profWeight", "Вес", "терапевт"],
    ["profPulse", "ЧСС", "терапевт"],
    ["profBloodPressure", "АД", "терапевт"],
    ["profOtherIndicators", "Прочие", ""],
  ];
  const PROF_HEALTH_GROUPS = ["I группа", "II группа", "III группа", "IV группа", "V группа"];

  // Карточка председателя профосмотра 29Н: компактная, в две колонки. Слева
  // данные заключения, справа исследования и показатели выписки из амб. карты.
  // Номера логотипа и аттестационной комиссии и категории ВУ профосмотру не нужны.
  function renderProfChairmanClassic(template, exam, client, chairmanInfo) {
    const fields = exam.fields || {};
    const fullName = client?.fullName || client?.name || client?.fio || "Клиент";
    const value = (key, fallback = "") => String(fields[key] ?? fallback ?? "");
    const fieldOptions = (key) => template.fields?.find((field) => field.key === key)?.options || [];
    const select = (name, current, options, emptyLabel = null) => {
      const currentValue = String(current ?? "");
      const list = currentValue && !options.includes(currentValue) ? [...options, currentValue] : options;
      return `
        <select class="doctor-classic-select" name="${escapeHtml(name)}">
          ${emptyLabel === null ? "" : `<option value="" ${currentValue ? "" : "selected"}>${escapeHtml(emptyLabel)}</option>`}
          ${list.map((option) => `<option value="${escapeHtml(option)}" ${option === currentValue ? "selected" : ""}>${escapeHtml(option)}</option>`).join("")}
        </select>
      `;
    };
    const input = (name, current, attributes = "") =>
      `<input class="doctor-classic-input" type="text" name="${escapeHtml(name)}" value="${escapeHtml(current)}" ${attributes} />`;
    const row = (label, control, extraClass = "") => `
      <div class="prof-chairman-row ${extraClass}">
        <label class="prof-chairman-label">${escapeHtml(label)}</label>
        <div class="prof-chairman-control">${control}</div>
      </div>
    `;
    const conclusion = fields.conclusion ?? "Годен";
    const chairmanTitle = chairmanInfo.label || template.name;
    const templateLabel = chairmanInfo.templateName || "шаблон будет выбран по услуге";

    const labRows = PROF_LAB_ROWS.map(({ key, title, hint }, index) => {
      const resultKey = `${key}Result`;
      const fallbackHint = PROF_LAB_FALLBACK_HINTS[key];
      return `
        <tr>
          <td class="prof-lab-table__number">${index + 1}</td>
          <td class="prof-lab-table__title" title="${escapeHtml(title)}">${escapeHtml(title)}</td>
          <td><input class="doctor-classic-input" type="text" name="${key}Date" data-date-mask value="${escapeHtml(value(`${key}Date`))}" aria-label="${escapeHtml(title)}: дата" /></td>
          <td><input class="doctor-classic-input" type="text" name="${resultKey}" value="${escapeHtml(fields[resultKey] ?? hint)}" ${fallbackHint ? `placeholder="${escapeHtml(fallbackHint)}"` : ""} aria-label="${escapeHtml(title)}: результат" /></td>
        </tr>
      `;
    }).join("");

    return `
      <div class="doctor-classic-backdrop" data-doctor-exam-modal>
        <div class="chairman-window prof-chairman-window">
          <div class="doctor-classic-titlebar">
            <div class="doctor-classic-title doctor-classic-title--stacked">
              <span>${escapeHtml(chairmanTitle)}</span>
              <small>${escapeHtml(templateLabel)}</small>
            </div>
            <button type="button" class="doctor-classic-close" data-doctor-exam-close>×</button>
          </div>

          <form
            class="chairman-form chairman-form--prof prof-chairman-form"
            data-doctor-exam-form
            data-exam-id="${escapeHtml(exam.id)}"
            data-doctor-role-id="${escapeHtml(template.id)}"
            data-chairman-form-type="prof"
          >
            <section class="prof-chairman-main">
              <div class="prof-chairman-row prof-chairman-row--person">
                <label class="prof-chairman-label">Ф.И.О.</label>
                <div class="prof-chairman-control prof-chairman-person">
                  <input class="doctor-classic-input doctor-classic-input--fio" type="text" name="patientFullName" value="${escapeHtml(fullName)}" readonly />
                  <span class="prof-chairman-inline-label">дата рожд.</span>
                  ${birthDateStatic(client)}
                </div>
              </div>

              <div class="prof-chairman-row prof-chairman-row--requirements">
                <label class="prof-chairman-label">Пункты вредности:</label>
                <div class="prof-chairman-control chairman-requirements-control">
                  <textarea class="doctor-classic-textarea chairman-textarea" name="medicalRequirements" rows="2" data-medical-requirements-input>${escapeHtml(value("medicalRequirements"))}</textarea>
                  <button
                    type="button"
                    class="chairman-requirements-picker-btn"
                    data-medical-requirements-open
                    title="Выбрать из сохраненных"
                    aria-label="Выбрать из сохраненных"
                  >...</button>
                </div>
              </div>

              ${row("Цех/участок:", `
                <div class="prof-chairman-pair">
                  ${input("workshop", value("workshop"))}
                  ${renderCheckboxField("hasGlasses", !!fields.hasGlasses, "очки")}
                  ${renderCheckboxField("hasHearingAid", !!fields.hasHearingAid, "слух. аппарат")}
                </div>
              `)}
              ${row("ЭКГ:", input("ekg", value("ekg")))}
              ${row("Заключение ЭКГ:", `<textarea class="doctor-classic-textarea chairman-textarea" name="ekgConclusion" rows="2">${escapeHtml(value("ekgConclusion"))}</textarea>`)}
              ${row("Флюорография:", input("fluorography", value("fluorography")))}
              ${row("Группа крови:", `
                <div class="prof-chairman-pair prof-chairman-pair--blood">
                  ${select("bloodGroup", fields.bloodGroup ?? "0 (I)", fieldOptions("bloodGroup"))}
                  ${select("rhesusFactor", fields.rhesusFactor ?? "Rh(+)", fieldOptions("rhesusFactor"))}
                  <input class="doctor-classic-input" type="text" name="bloodSource" value="${escapeHtml(value("bloodSource"))}" placeholder="откуда данные" aria-label="кровь - откуда данные" />
                </div>
              `)}
              <div class="prof-chairman-flags">
                ${renderCheckboxField("vaccinationRefusal", !!fields.vaccinationRefusal, "Подписан отказ от прививок")}
                ${renderCheckboxField("needsKekReferral", !!fields.needsKekReferral, "Нуждается в направлении на КЭК")}
              </div>
              ${row("Дата экзамена:", `
                <div class="prof-chairman-pair prof-chairman-pair--exam">
                  ${input("examDate", value("examDate"), "data-date-mask")}
                  <span class="prof-chairman-inline-label">МКБ10:</span>
                  ${input("mkb10", value("mkb10"))}
                </div>
              `)}
              ${row("Группа здоровья:", select("healthGroup", fields.healthGroup ?? "", PROF_HEALTH_GROUPS, "— из медкарты —"))}
              ${row("Диагноз:", `<textarea class="doctor-classic-textarea chairman-textarea" name="diagnosis" rows="2">${escapeHtml(value("diagnosis"))}</textarea>`)}
              ${row("Заключение:", `
                <div class="prof-chairman-pair prof-chairman-pair--conclusion">
                  <span class="prof-chairman-inline-label">Срок</span>
                  ${select("validity", fields.validity ?? "", fieldOptions("validity"))}
                  <span class="prof-chairman-inline-label">орган.</span>
                  ${select("organ", fields.organ ?? "", fieldOptions("organ"))}
                  <span class="prof-chairman-radios">
                    <label class="doctor-classic-radio">
                      <input type="radio" name="conclusion" value="Годен" ${conclusion === "Годен" ? "checked" : ""} />
                      <span>Годен</span>
                    </label>
                    <label class="doctor-classic-radio">
                      <input type="radio" name="conclusion" value="Не годен" ${conclusion === "Не годен" ? "checked" : ""} />
                      <span>Не годен</span>
                    </label>
                  </span>
                </div>
              `)}
              ${row("Примечание:", `<textarea class="doctor-classic-textarea chairman-textarea" name="note" rows="2">${escapeHtml(value("note") === "прио/" ? "" : value("note"))}</textarea>`)}

              <div class="chairman-actions prof-chairman-actions">
                <button type="submit" class="chairman-action-btn">Сохранить</button>
                <button type="button" class="chairman-action-btn" data-doctor-exam-close>Отмена</button>
              </div>
            </section>

            <section class="prof-chairman-side">
              <div class="prof-chairman-side__title">Лабораторные и инструментальные исследования</div>
              <table class="prof-lab-table">
                <thead>
                  <tr><th>№</th><th>Исследование</th><th>Дата</th><th>Результат</th></tr>
                </thead>
                <tbody>${labRows}</tbody>
              </table>

              <div class="prof-chairman-side__title">Показатели (в выписку, первый год)</div>
              <div class="prof-indicators">
                ${PROF_INDICATOR_FIELDS.map(([key, label, placeholder]) => `
                  <label class="prof-indicators__item">
                    <span>${escapeHtml(label)}</span>
                    <input class="doctor-classic-input" type="text" name="${key}" value="${escapeHtml(value(key))}" ${placeholder ? `placeholder="${escapeHtml(placeholder)}"` : ""} />
                  </label>
                `).join("")}
              </div>
            </section>
          </form>
        </div>
      </div>
    `;
  }

  function renderChairmanClassic(template, exam, client) {
    const fields = exam.fields || {};
    const fullName = client?.fullName || client?.name || client?.fio || "Клиент";
    const emptyLegacyValue = (value, legacyValues = []) => {
      const normalized = String(value ?? "");
      return legacyValues.includes(normalized) ? "" : normalized;
    };
    const chairmanInfo = window.getChairmanFormInfo?.(exam, client) || {};
    const chairmanType = chairmanInfo.type || "default";
    if (["certificate070", "certificate072"].includes(chairmanType)) {
      return renderSanatoriumChairmanClassic(template, exam, client, chairmanInfo);
    }
    if (chairmanType === "certificate082") {
      return renderCertificate082ChairmanClassic(template, exam, client, chairmanInfo);
    }
    if (chairmanType === "gto") {
      return renderGtoChairmanClassic(template, exam, client, chairmanInfo);
    }
    if (chairmanType === "certificate095") {
      return renderCertificate095ChairmanClassic(template, exam, client, chairmanInfo);
    }
    if (chairmanType === "semt196") {
      return renderSemd196ChairmanClassic(template, exam, client, chairmanInfo);
    }
    if (chairmanType === "prof") {
      return renderProfChairmanClassic(template, exam, client, chairmanInfo);
    }
    if (chairmanType === "psych342") {
      return renderPsych342ChairmanClassic(template, exam, client, chairmanInfo);
    }
    const keepEkgFieldsManual = ["lmk", "prof"].includes(chairmanType);
    const ekgValue = emptyLegacyValue(fields.ekg, ['Медицинский центр ООО "ЦМО "ЮЛМЕД" ЭКГ от 07.04.2025']);
    const examDateValue = fields.examDate ?? "";
    const ekgDate = extractRuDate(ekgValue) || extractRuDate(examDateValue);
    const rawStoredEkgConclusionValue = emptyLegacyValue(fields.ekgConclusion, [
      "Ритм синусовый, ЧСС , нормальная электрическая позиция сердца, ЭКГ-комплексы без особенностей от 07.04.2025",
    ]);
    const storedEkgConclusionValue =
      chairmanType === "guard" &&
      String(rawStoredEkgConclusionValue).trim().startsWith(`${AUTO_EKG_CONCLUSION_PREFIX} от `)
        ? ""
        : rawStoredEkgConclusionValue;
    const ekgConclusionValue =
      keepEkgFieldsManual || String(storedEkgConclusionValue).trim()
        ? storedEkgConclusionValue
        : buildAutoEkgConclusion(ekgDate, chairmanType);
    const noteValue = emptyLegacyValue(fields.note, ["прио/"]);
    const fieldOptions = (key) => template.fields.find((field) => field.key === key)?.options || [];
    const isDriverChairmanFlow = chairmanInfo.printMode === "driver-flow";
    // В водительской комиссии нет галочек «очки» и «слух аппарат» под пунктами
    // вредности, «без найма» и «на год» в показаниях и колонки «Ограничения»:
    // очки и слуховой аппарат отмечаются в показаниях, ограничения AM, BBE и CCE —
    // в карточке клиента, а остальное в водительскую справку не попадает.
    const showDriverRestrictions = !isDriverChairmanFlow && chairmanType !== "tractor";
    // У тракторной справки вместо категорий ВУ — категории тракториста-машиниста.
    const tractorCategoryChecks = chairmanType === "tractor"
      ? window.getChairmanTractorCategoryChecks?.(fields) || []
      : null;
    // Отмеченная A/B/C/D открывает свою подкатегорию и M. Печать добавляет их сама,
    // поэтому и на экране они отмечены: врач видит то, что напечатается.
    const impliedCategoryKeys = new Set(window.getChairmanImpliedCategoryFieldKeys?.(fields) || []);
    const categoryChecked = (key, legacyValue = false) => Boolean(fields[key] || legacyValue || impliedCategoryKeys.has(key));
    const renderTractorChecks = (checks) =>
      checks.map(({ category, fieldKey, checked }) => renderCheckboxField(fieldKey, checked, category)).join("");
    const hideDriverDetails = [
      "sport",
      "pool",
      "gto",
      "certificate072",
      "certificate086",
      "certificate095",
      "semt196",
      "gsu",
      "gostaina",
      "guard",
    ].includes(chairmanType);
    const renderChairmanSelect = (name, value, options) => {
      const currentValue = String(value ?? "");
      const selectOptions = currentValue && !options.includes(currentValue) ? [...options, currentValue] : options;

      return `
        <select class="doctor-classic-select" name="${escapeHtml(name)}">
          ${selectOptions
            .map(
              (option) => `
                <option value="${escapeHtml(option)}" ${option === currentValue ? "selected" : ""}>
                  ${escapeHtml(option)}
                </option>
              `,
            )
            .join("")}
        </select>
      `;
    };

    const chairmanTitle = chairmanInfo.label || template.name;
    const templateLabel = chairmanInfo.templateName || "шаблон будет выбран по услуге";
    // «Лишение прав» стоит под галочками категорий, но крупно и красным: от неё
    // зависит, как печатается справка, и среди мелких галочек её нельзя не заметить.
    const revocationControl = isDriverChairmanFlow || chairmanType === "tractor"
      ? `
            <label class="chairman-revocation${fields.licenseRevoked ? " chairman-revocation--on" : ""}" data-chairman-revocation>
              <input type="checkbox" name="licenseRevoked" ${fields.licenseRevoked ? "checked" : ""} />
              <span class="chairman-revocation__title">ЛИШЕНИЕ ПРАВ</span>
              <span class="chairman-revocation__hint">Строка лабораторных исследований в справке остаётся пустой</span>
            </label>
      `
      : "";

    return `
      <div class="doctor-classic-backdrop" data-doctor-exam-modal>
        <div class="chairman-window">
          <div class="doctor-classic-titlebar">
            <div class="doctor-classic-title doctor-classic-title--stacked">
              <span>${escapeHtml(chairmanTitle)}</span>
              <small>${escapeHtml(templateLabel)}</small>
            </div>
            <button type="button" class="doctor-classic-close" data-doctor-exam-close>×</button>
          </div>

          <form
            class="chairman-form chairman-form--${escapeHtml(chairmanType)}"
            data-doctor-exam-form
            data-exam-id="${escapeHtml(exam.id)}"
            data-doctor-role-id="${escapeHtml(template.id)}"
            data-chairman-form-type="${escapeHtml(chairmanType)}"
          >
            <div class="chairman-form-context">
              <strong>${escapeHtml(chairmanTitle)}</strong>
              <span>${escapeHtml(chairmanInfo.note || "")}</span>
            </div>

            <div class="chairman-top">
              <div class="chairman-top-left">
                <div class="chairman-mini-row">
                  <label class="chairman-mini-label">дата рождения</label>
                  ${birthDateStatic(client)}
                </div>
              </div>

              <div class="chairman-top-main">
                <div class="chairman-main-row">
                  <label class="chairman-main-label">Ф.И.О.</label>
                  <input class="doctor-classic-input doctor-classic-input--fio" type="text" name="patientFullName" value="${escapeHtml(fullName)}" readonly />
                </div>

                <div class="chairman-main-row chairman-main-row--requirements">
                  <label class="chairman-main-label">Пункты вредности:</label>
                  <div class="chairman-requirements-control">
                    <textarea class="doctor-classic-textarea chairman-textarea chairman-textarea--big" name="medicalRequirements" data-medical-requirements-input>${escapeHtml(fields.medicalRequirements ?? "")}</textarea>
                    <button
                      type="button"
                      class="chairman-requirements-picker-btn"
                      data-medical-requirements-open
                      title="Выбрать из сохраненных"
                      aria-label="Выбрать из сохраненных"
                    >...</button>
                  </div>
                </div>
              </div>

              ${isDriverChairmanFlow ? "" : `
              <div class="chairman-top-right">
                ${renderCheckboxField("hasGlasses", !!fields.hasGlasses, "очки")}
                ${renderCheckboxField("hasHearingAid", !!fields.hasHearingAid, "слух аппарат")}
              </div>
              `}
            </div>

            <div class="chairman-middle">
              <div class="chairman-row">
                <label class="chairman-row-label">ЭКГ:</label>
                <input class="doctor-classic-input" type="text" name="ekg" value="${escapeHtml(ekgValue)}" />
              </div>

              <div class="chairman-row chairman-row--ekg-conclusion">
                <label class="chairman-row-label">Заключение ЭКГ:</label>
                <textarea class="doctor-classic-textarea chairman-textarea chairman-textarea--small" name="ekgConclusion">${escapeHtml(ekgConclusionValue)}</textarea>
                <div class="chairman-blood">
                  <div class="chairman-blood-row">
                    <label>Группа крови</label>
                    ${renderChairmanSelect("bloodGroup", fields.bloodGroup ?? "0 (I)", fieldOptions("bloodGroup"))}
                  </div>
                  <div class="chairman-blood-row">
                    <label>резус-фактор</label>
                    ${renderChairmanSelect("rhesusFactor", fields.rhesusFactor ?? "Rh(+)", fieldOptions("rhesusFactor"))}
                  </div>
                  <div class="chairman-blood-row">
                    <label>кровь - откуда данные</label>
                    <input class="doctor-classic-input" type="text" name="bloodSource" value="${escapeHtml(fields.bloodSource ?? "")}" />
                  </div>
                </div>
              </div>

              <div class="chairman-row">
                <label class="chairman-row-label">Флюорография:</label>
                <input class="doctor-classic-input" type="text" name="fluorography" value="${escapeHtml(fields.fluorography ?? "")}" />
              </div>

              <div class="chairman-flags">
                ${renderCheckboxField("vaccinationRefusal", !!fields.vaccinationRefusal, "Подписан отказ от прививок")}
                ${renderCheckboxField("needsKekReferral", !!fields.needsKekReferral, "Нуждается в направлении на КЭК")}
              </div>

              <div class="chairman-meta-grid">
                <div class="chairman-meta-item">
                  <label>Дата экзамена:</label>
                  <input class="doctor-classic-input" type="text" name="examDate" value="${escapeHtml(examDateValue)}" />
                </div>
                <div class="chairman-meta-item">
                  <label>№ Логотипа:</label>
                  <input class="doctor-classic-input" type="text" name="logotypeNumber" value="${escapeHtml(fields.logotypeNumber ?? "")}" />
                </div>
                <div class="chairman-meta-item">
                  <label>№ Атт.комиссии:</label>
                  <input class="doctor-classic-input" type="text" name="commissionNumber" value="${escapeHtml(fields.commissionNumber ?? "")}" />
                </div>
                <div class="chairman-meta-item">
                  <label>МКБ10:</label>
                  <input class="doctor-classic-input" type="text" name="mkb10" value="${escapeHtml(fields.mkb10 ?? "")}" />
                </div>
              </div>

              <div class="chairman-row chairman-row--diagnosis">
                <label class="chairman-row-label">Диагноз:</label>
                <textarea class="doctor-classic-textarea chairman-textarea chairman-textarea--diagnosis" name="diagnosis">${escapeHtml(fields.diagnosis ?? "")}</textarea>
              </div>
            </div>

            <div class="chairman-bottom">
              <div class="chairman-conclusion-left">
                <div class="chairman-conclusion-title">Заключение:</div>

                <div class="chairman-inline-controls">
                  <label>Срок:</label>
                  <select class="doctor-classic-select doctor-classic-select--small" name="validity">
                    ${(template.fields.find((f) => f.key === "validity")?.options || [])
                      .map(
                        (option) => `
                          <option value="${escapeHtml(option)}" ${option === (fields.validity ?? "") ? "selected" : ""}>
                            ${escapeHtml(option)}
                          </option>
                        `,
                      )
                      .join("")}
                  </select>

                  <label>орган.</label>
                  <select class="doctor-classic-select" name="organ">
                    ${(template.fields.find((f) => f.key === "organ")?.options || [])
                      .map(
                        (option) => `
                          <option value="${escapeHtml(option)}" ${option === (fields.organ ?? "") ? "selected" : ""}>
                            ${escapeHtml(option)}
                          </option>
                        `,
                      )
                      .join("")}
                  </select>
                </div>

                <div class="doctor-classic-radio-group chairman-radio-group">
                  <label class="doctor-classic-radio">
                    <input type="radio" name="conclusion" value="Годен" ${(fields.conclusion ?? "Годен") === "Годен" ? "checked" : ""} />
                    <span>Годен</span>
                  </label>
                  <label class="doctor-classic-radio">
                    <input type="radio" name="conclusion" value="Не годен" ${(fields.conclusion ?? "") === "Не годен" ? "checked" : ""} />
                    <span>Не годен</span>
                  </label>
                </div>
              </div>

              ${hideDriverDetails ? "" : `
              <div class="chairman-conclusion-right">
                <div class="chairman-columns">
                  <div class="chairman-column">
                    <div class="chairman-column-title">Категории</div>
                    ${tractorCategoryChecks
                      ? renderTractorChecks(tractorCategoryChecks)
                      : `
                    ${renderCheckboxField("categoryA", categoryChecked("categoryA"), "A")}
                    ${renderCheckboxField("categoryB", categoryChecked("categoryB"), "B")}
                    ${renderCheckboxField("categoryC", categoryChecked("categoryC"), "C")}
                    ${renderCheckboxField("categoryD", categoryChecked("categoryD"), "D")}
                    ${renderCheckboxField("categoryBE", !!(fields.categoryBE || fields.categoryE), "BE")}
                    ${renderCheckboxField("categoryCE", !!(fields.categoryCE || fields.categoryE), "CE")}
                    ${renderCheckboxField("categoryDE", !!(fields.categoryDE || fields.categoryE), "DE")}
                    ${renderCheckboxField("categoryTram", !!fields.categoryTram, "Tm")}
                    ${renderCheckboxField("categoryTrolleybus", !!fields.categoryTrolleybus, "Tb")}
                    ${renderCheckboxField("categoryM", categoryChecked("categoryM"), "M")}
                    ${renderCheckboxField("categoryA1", categoryChecked("categoryA1"), "A1")}
                    ${renderCheckboxField("categoryB1", categoryChecked("categoryB1"), "B1")}
                    ${renderCheckboxField("categoryC1", categoryChecked("categoryC1"), "C1")}
                    ${renderCheckboxField("categoryD1", categoryChecked("categoryD1"), "D1")}
                    ${renderCheckboxField("categoryC1E", categoryChecked("categoryC1E"), "C1E")}
                    ${renderCheckboxField("categoryD1E", categoryChecked("categoryD1E"), "D1E")}
                    `}
                    ${renderCheckboxField("categoryTractor", !!fields.categoryTractor, "тракторы (п.8.)")}
                    ${renderCheckboxField("categoryBoat", !!fields.categoryBoat, "лайнеры и катера (п.9)")}
                    ${isDriverChairmanFlow ? "" : renderCheckboxField("categorySailing", !!fields.categorySailing, "парусный спорт")}
                    ${revocationControl}
                  </div>

                  <div class="chairman-column">
                    <div class="chairman-column-title">Показания:</div>
                    ${renderCheckboxField("indicationManual", !!fields.indicationManual, "с ручн.управлением")}
                    ${renderCheckboxField("indicationAutomatic", !!fields.indicationAutomatic, "с автоматом")}
                    ${renderCheckboxField("indicationAcoustic", !!fields.indicationAcoustic, "с акустикой")}
                    ${renderCheckboxField("indicationGlasses", !!fields.indicationGlasses, "очки/линзы")}
                    ${renderCheckboxField("indicationHearingAid", !!fields.indicationHearingAid, "слуховой аппарат")}
                    ${isDriverChairmanFlow ? "" : `
                    ${renderCheckboxField("indicationNoHiring", !!fields.indicationNoHiring, "без найма")}
                    ${renderCheckboxField("indicationOneYear", !!fields.indicationOneYear, "на год")}
                    `}
                  </div>

                  ${showDriverRestrictions ? `
                  <div class="chairman-column">
                    <div class="chairman-column-title">Ограничения:</div>
                    ${renderCheckboxField("restrictionAM", !!fields.restrictionAM, "AM")}
                    ${renderCheckboxField("restrictionBBE", !!fields.restrictionBBE, "BBE")}
                    ${renderCheckboxField("restrictionCCE", !!fields.restrictionCCE, "CCE")}
                    ${renderCheckboxField("restrictionNoHands", !!fields.restrictionNoHands, "Без руки")}
                    ${renderCheckboxField("restrictionNoLegs", !!fields.restrictionNoLegs, "Без ноги")}
                  </div>
                  ` : ""}
                </div>
              </div>
              `}

              <div class="chairman-actions">
                <button type="submit" class="chairman-action-btn">Сохранить</button>
                <button type="button" class="chairman-action-btn" data-doctor-exam-close>Отмена</button>
              </div>
            </div>

            ${isDriverChairmanFlow || hideDriverDetails ? "" : `
              <div class="chairman-footer">
                ${renderCheckboxField("periodicProf", !!fields.periodicProf, "Периодический проф")}
                ${renderCheckboxField("stampApplied", !!fields.stampApplied, "Печать поставлена")}
              </div>
            `}

            <div class="chairman-note">
              <label>Примечание:</label>
              <textarea class="doctor-classic-textarea chairman-textarea chairman-textarea--note" name="note">${escapeHtml(noteValue)}</textarea>
            </div>
          </form>
        </div>
      </div>
    `;
  }

    function renderPsychiatristClassic(template, exam, client) {
    const fields = exam.fields || {};
    const fullName = client?.fullName || client?.name || client?.fio || "Клиент";
    const address = fields.address || client?.address || "";
    const activeTab = fields.tab || "Анамнез";

    function tabClass(tabName) {
      return activeTab === tabName ? "psy-tab psy-tab--active" : "psy-tab";
    }

    return `
      <div class="doctor-classic-backdrop" data-doctor-exam-modal>
        <div class="psy-window">
          <div class="doctor-classic-titlebar">
            <div class="doctor-classic-title">${escapeHtml(template.name)}</div>
            <button type="button" class="doctor-classic-close" data-doctor-exam-close>×</button>
          </div>

          <form
            class="psy-form"
            data-doctor-exam-form
            data-exam-id="${escapeHtml(exam.id)}"
            data-doctor-role-id="${escapeHtml(template.id)}"
          >
            <div class="psy-top">
              <div class="psy-row psy-row--fio">
                <div class="psy-label">Ф.И.О.</div>
                <div class="psy-field-main">
                  <input
                    class="doctor-classic-input doctor-classic-input--fio"
                    type="text"
                    name="patientFullName"
                    value="${escapeHtml(fullName)}"
                    readonly
                  />
                </div>
              </div>

              <div class="psy-row psy-row--meta-grid">
                <div class="psy-meta-item">
                  <label class="psy-small-label">Дата рождения</label>
                  ${birthDateStatic(client, "div")}
                </div>

                <div class="psy-meta-item psy-meta-item--address">
                  <label class="psy-small-label">Адрес</label>
                  <input
                    class="doctor-classic-input"
                    type="text"
                    name="address"
                    value="${escapeHtml(address)}"
                  />
                </div>

                <div class="psy-meta-item">
                  <label class="psy-small-label">№ п/п</label>
                  <input
                    class="doctor-classic-input"
                    type="text"
                    name="serialNumber"
                    value="${escapeHtml(fields.serialNumber ?? "")}"
                  />
                </div>
              </div>

              <div class="psy-row psy-row--complaints">
                <div class="psy-complaints-left">
                  <label class="psy-small-label">Жалобы</label>
                  <select class="doctor-classic-select" name="complaintsPreset">
                    ${(template.fields.find((f) => f.key === "complaintsPreset")?.options || [])
                      .map(
                        (option) => `
                          <option value="${escapeHtml(option)}" ${
                            option === (fields.complaintsPreset ?? "") ? "selected" : ""
                          }>
                            ${escapeHtml(option)}
                          </option>
                        `,
                      )
                      .join("")}
                  </select>
                </div>

                <div class="psy-complaints-right">
                  <label class="psy-small-label">Текст жалоб</label>
                  <input
                    class="doctor-classic-input"
                    type="text"
                    name="complaints"
                    value="${escapeHtml(fields.complaints ?? "")}"
                  />
                </div>
              </div>

              <div class="psy-row psy-row--tabs">
                <div class="psy-tabs">
                  <button type="button" class="${tabClass("Анамнез")}" data-psy-tab="Анамнез">Анамнез</button>
                  <button type="button" class="${tabClass("Психическое состояние")}" data-psy-tab="Психическое состояние">Психическое состояние</button>
                  <button type="button" class="${tabClass("Алкоголь")}" data-psy-tab="Алкоголь">Алкоголь</button>
                  <button type="button" class="${tabClass("Диагноз")}" data-psy-tab="Диагноз">Диагноз</button>
                  <input type="hidden" name="tab" value="${escapeHtml(activeTab)}" />
                </div>
              </div>
            </div>

            <div class="psy-main-layout">
              <div class="psy-content">
                <div class="psy-body">
                  <div class="psy-panel ${activeTab === "Анамнез" ? "" : "hidden"}" data-psy-panel="Анамнез">
                    <div class="psy-grid psy-grid--two">
                      <div class="psy-field">
                        <label>Наследственность</label>
                        <input
                          class="doctor-classic-input"
                          type="text"
                          name="anamnesisHeredity"
                          value="${escapeHtml(fields.anamnesisHeredity ?? "")}"
                        />
                      </div>

                      <div class="psy-field">
                        <label>Перенесенные травмы, заболевания</label>
                        <input
                          class="doctor-classic-input"
                          type="text"
                          name="anamnesisDiseases"
                          value="${escapeHtml(fields.anamnesisDiseases ?? "")}"
                        />
                      </div>

                      <div class="psy-field">
                        <label>Номер справки ПНД</label>
                        <input
                          class="doctor-classic-input"
                          type="text"
                          name="anamnesisPndNumber"
                          value="${escapeHtml(fields.anamnesisPndNumber ?? "")}"
                        />
                      </div>

                      <div class="psy-field">
                        <label>Номер справки НД</label>
                        <input
                          class="doctor-classic-input"
                          type="text"
                          name="anamnesisNdNumber"
                          value="${escapeHtml(fields.anamnesisNdNumber ?? "")}"
                        />
                      </div>
                    </div>
                  </div>

                  <div class="psy-panel ${activeTab === "Психическое состояние" ? "" : "hidden"}" data-psy-panel="Психическое состояние">
                    <div class="psy-grid psy-grid--two">
                      <div class="psy-field">
                        <label>Ориентировка</label>
                        <input class="doctor-classic-input" type="text" name="mentalOrientation" value="${escapeHtml(fields.mentalOrientation ?? "")}" />
                      </div>

                      <div class="psy-field">
                        <label>Настроение</label>
                        <input class="doctor-classic-input" type="text" name="mentalMood" value="${escapeHtml(fields.mentalMood ?? "")}" />
                      </div>

                      <div class="psy-field">
                        <label>На вопросы отвечает</label>
                        <input class="doctor-classic-input" type="text" name="mentalAnswers" value="${escapeHtml(fields.mentalAnswers ?? "")}" />
                      </div>

                      <div class="psy-field">
                        <label>Галлюцинации</label>
                        <input class="doctor-classic-input" type="text" name="mentalHallucinations" value="${escapeHtml(fields.mentalHallucinations ?? "")}" />
                      </div>

                      <div class="psy-field">
                        <label>Память</label>
                        <input class="doctor-classic-input" type="text" name="mentalMemory" value="${escapeHtml(fields.mentalMemory ?? "")}" />
                      </div>

                      <div class="psy-field">
                        <label>Интеллект</label>
                        <input class="doctor-classic-input" type="text" name="mentalIntellect" value="${escapeHtml(fields.mentalIntellect ?? "")}" />
                      </div>

                      <div class="psy-field psy-field--full">
                        <label>Примечание</label>
                        <textarea class="doctor-classic-textarea psy-textarea" name="mentalNote">${escapeHtml(fields.mentalNote ?? "")}</textarea>
                      </div>
                    </div>
                  </div>

                  <div class="psy-panel ${activeTab === "Алкоголь" ? "" : "hidden"}" data-psy-panel="Алкоголь">
                    <div class="psy-grid psy-grid--two">
                      <div class="psy-field">
                        <label>Как часто алкоголизируется</label>
                        <input class="doctor-classic-input" type="text" name="alcoholFrequency" value="${escapeHtml(fields.alcoholFrequency ?? "")}" />
                      </div>

                      <div class="psy-field">
                        <label>Состояние языка</label>
                        <input class="doctor-classic-input" type="text" name="alcoholTongue" value="${escapeHtml(fields.alcoholTongue ?? "")}" />
                      </div>

                      <div class="psy-field">
                        <label>Какие напитки предпочитает</label>
                        <input class="doctor-classic-input" type="text" name="alcoholPreference" value="${escapeHtml(fields.alcoholPreference ?? "")}" />
                      </div>

                      <div class="psy-field">
                        <label>Зрачки</label>
                        <input class="doctor-classic-input" type="text" name="alcoholPupils" value="${escapeHtml(fields.alcoholPupils ?? "")}" />
                      </div>

                      <div class="psy-field">
                        <label>Макс. количество выпитого за раз</label>
                        <input class="doctor-classic-input" type="text" name="alcoholMaxDose" value="${escapeHtml(fields.alcoholMaxDose ?? "")}" />
                      </div>

                      <div class="psy-field">
                        <label>Реакция на свет</label>
                        <input class="doctor-classic-input" type="text" name="alcoholLightReaction" value="${escapeHtml(fields.alcoholLightReaction ?? "")}" />
                      </div>

                      <div class="psy-field">
                        <label>Самочувствие на след. день</label>
                        <input class="doctor-classic-input" type="text" name="alcoholNextDay" value="${escapeHtml(fields.alcoholNextDay ?? "")}" />
                      </div>

                      <div class="psy-field">
                        <label>Тремор</label>
                        <input class="doctor-classic-input" type="text" name="alcoholTremor" value="${escapeHtml(fields.alcoholTremor ?? "")}" />
                      </div>

                      <div class="psy-field psy-field--full">
                        <label>Были ли случаи употребления спиртного несколько дней подряд</label>
                        <input class="doctor-classic-input" type="text" name="alcoholMultiDay" value="${escapeHtml(fields.alcoholMultiDay ?? "")}" />
                      </div>

                      <div class="psy-field psy-field--full">
                        <label>Употреблял ли психотропные препараты</label>
                        <input class="doctor-classic-input" type="text" name="alcoholPsychotropic" value="${escapeHtml(fields.alcoholPsychotropic ?? "")}" />
                      </div>

                      <div class="psy-field psy-field--full">
                        <label>Употреблял ли наркотики</label>
                        <input class="doctor-classic-input" type="text" name="alcoholDrugs" value="${escapeHtml(fields.alcoholDrugs ?? "")}" />
                      </div>
                    </div>
                  </div>

                  <div class="psy-panel ${activeTab === "Диагноз" ? "" : "hidden"}" data-psy-panel="Диагноз">
                    <div class="psy-grid psy-grid--single">
                      <div class="psy-field">
                        <label>Диагноз</label>
                        <input
                          class="doctor-classic-input"
                          type="text"
                          name="diagnosisShort"
                          value="${escapeHtml(fields.diagnosisShort ?? "")}"
                        />
                      </div>

                      <div class="psy-field">
                        <label>Выдано заключение</label>
                        <textarea class="doctor-classic-textarea psy-issued-textarea" name="issuedConclusion">${escapeHtml(fields.issuedConclusion ?? "")}</textarea>
                      </div>

                      <div class="psy-footer-box">
                        <div class="psy-footer-title">Заключение</div>

                        <div class="psy-conclusion-inline">
                          <label>Срок:</label>
                          <select class="doctor-classic-select doctor-classic-select--small" name="validity">
                            ${(template.fields.find((f) => f.key === "validity")?.options || [])
                              .map(
                                (option) => `
                                  <option value="${escapeHtml(option)}" ${option === (fields.validity ?? "") ? "selected" : ""}>
                                    ${escapeHtml(option)}
                                  </option>
                                `,
                              )
                              .join("")}
                          </select>
                        </div>

                        <div class="doctor-classic-radio-group chairman-radio-group">
                          <label class="doctor-classic-radio">
                            <input type="radio" name="conclusion" value="Годен" ${(fields.conclusion ?? "Годен") === "Годен" ? "checked" : ""} />
                            <span>Годен</span>
                          </label>
                          <label class="doctor-classic-radio">
                            <input type="radio" name="conclusion" value="Не годен" ${(fields.conclusion ?? "") === "Не годен" ? "checked" : ""} />
                            <span>Не годен</span>
                          </label>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                <div class="psy-note-block">
                  <label>Примечание</label>
                  <textarea class="doctor-classic-textarea psy-note-textarea" name="note">${escapeHtml(fields.note ?? "")}</textarea>
                </div>
              </div>

              <div class="psy-sidebar">
                <button type="submit" class="doctor-classic-sidebtn">Сохранить</button>
                <button type="button" class="doctor-classic-sidebtn" data-doctor-exam-close>Отмена</button>
                <button type="button" class="doctor-classic-sidebtn doctor-classic-sidebtn--danger" data-doctor-exam-delete>удалить врача</button>

                <div class="psy-sidebar-meta">
                  <div class="psy-sidebar-meta__row">
                    <label>МКБ10</label>
                    <input
                      class="doctor-classic-input"
                      type="text"
                      name="mkb10"
                      value="${escapeHtml(fields.mkb10 ?? "")}"
                    />
                  </div>
                </div>
              </div>
            </div>
          </form>
        </div>
      </div>
    `;
  }

  function renderDefaultModal(template, exam, client) {
    const fullName = client?.fullName || client?.name || client?.fio || "Клиент";

    return `
      <div class="doctor-exam-modal-backdrop" data-doctor-exam-modal>
        <div class="doctor-exam-modal">
          <div class="doctor-exam-modal__header">
            <div>
              <div class="doctor-exam-modal__title">${escapeHtml(template.name)}</div>
              <div class="doctor-exam-modal__subtitle">${escapeHtml(fullName)}</div>
            </div>

            <button type="button" class="doctor-exam-modal__close" data-doctor-exam-close>×</button>
          </div>

          <form
            class="doctor-exam-form"
            data-doctor-exam-form
            data-exam-id="${escapeHtml(exam.id)}"
            data-doctor-role-id="${escapeHtml(template.id)}"
          >
            <div class="doctor-exam-form__grid">
              ${(template.fields || [])
                .map((field) => {
                  if (field.key === "complaintsPreset") return "";

                  const value = exam.fields?.[field.key] ?? "";

                  if (field.type === "textarea") {
                    return `
                      <div class="doctor-exam-field">
                        <label class="doctor-exam-label">${escapeHtml(field.label)}</label>
                        <textarea class="doctor-exam-textarea" name="${escapeHtml(field.key)}" rows="4">${escapeHtml(value)}</textarea>
                      </div>
                    `;
                  }

                  if (field.type === "select") {
                    return `
                      <div class="doctor-exam-field">
                        <label class="doctor-exam-label">${escapeHtml(field.label)}</label>
                        <select class="doctor-exam-select" name="${escapeHtml(field.key)}">
                          ${(field.options || [])
                            .map(
                              (option) => `
                                <option value="${escapeHtml(option)}" ${option === value ? "selected" : ""}>
                                  ${escapeHtml(option)}
                                </option>
                              `,
                            )
                            .join("")}
                        </select>
                      </div>
                    `;
                  }

                  if (field.type === "radio") {
                    return `
                      <div class="doctor-exam-field">
                        <label class="doctor-exam-label">${escapeHtml(field.label)}</label>
                        <div class="doctor-exam-radio-group">
                          ${(field.options || [])
                            .map(
                              (option) => `
                                <label class="doctor-exam-radio">
                                  <input
                                    type="radio"
                                    name="${escapeHtml(field.key)}"
                                    value="${escapeHtml(option)}"
                                    ${option === value ? "checked" : ""}
                                  />
                                  <span>${escapeHtml(option)}</span>
                                </label>
                              `,
                            )
                            .join("")}
                        </div>
                      </div>
                    `;
                  }

                  if (field.type === "checkbox") {
                    return `
                      <div class="doctor-exam-field">
                        <label class="doctor-exam-label">${escapeHtml(field.label)}</label>
                        <label class="chairman-checkbox">
                          <input type="checkbox" name="${escapeHtml(field.key)}" ${value ? "checked" : ""} />
                          <span>${escapeHtml(field.label)}</span>
                        </label>
                      </div>
                    `;
                  }

                  return `
                    <div class="doctor-exam-field">
                      <label class="doctor-exam-label">${escapeHtml(field.label)}</label>
                      <input class="doctor-exam-input" type="text" name="${escapeHtml(field.key)}" value="${escapeHtml(value)}" />
                    </div>
                  `;
                })
                .join("")}
            </div>

            <div class="doctor-exam-form__actions">
              <button type="button" class="doctor-exam-btn doctor-exam-btn--secondary" data-doctor-exam-close>Отмена</button>
              <button type="submit" class="doctor-exam-btn doctor-exam-btn--primary">Сохранить</button>
            </div>
          </form>
        </div>
      </div>
    `;
  }

  function collectFormData(form, template) {
    const result = {};
    const missingControl = Symbol("missingControl");
    const readInputValue = (input) => {
      if (!input) return "";
      if (input.type === "radio") {
        const checked = form.querySelector(`input[name="${input.name}"]:checked`);
        return checked ? checked.value : "";
      }
      if (input.type === "checkbox") {
        return !!input.checked;
      }
      return input.value ?? "";
    };
    const readNamedValue = (name, fieldType = "") => {
      const controls = getNamedControls(form.elements[name]).filter(Boolean);
      if (!controls.length) return missingControl;
      if (fieldType === "radio") {
        return form.querySelector(`input[name="${escapeCssAttributeValue(name)}"]:checked`)?.value || "";
      }
      if (fieldType === "checkbox") {
        return controls.length > 1
          ? controls.filter((input) => input.checked).map((input) => input.value)
          : Boolean(controls[0].checked);
      }
      return readInputValue(controls[0]);
    };

    (template.fields || []).forEach((field) => {
      const value = readNamedValue(field.key, field.type);
      if (value !== missingControl) result[field.key] = value;
    });

    form.querySelectorAll("input[name], textarea[name], select[name]").forEach((input) => {
      if (!input.name || Object.prototype.hasOwnProperty.call(result, input.name)) {
        return;
      }
      result[input.name] = readInputValue(input);
    });

    if (["certificate070", "certificate072"].includes(form.dataset.chairmanFormType || "")) {
      result.researchResults = buildSanatoriumResearchResults(result);
    }

    if (form.dataset.doctorRoleId === "chairman") {
      rememberMedicalRequirementValue(result.medicalRequirements);
      // В водительской карточке нет отдельных «очки» и «слух аппарат»: их заменяют
      // «очки/линзы» и «слуховой аппарат» в показаниях. Отметку «очки» на главной
      // ставит любое из двух полей, поэтому скрытое повторяет показание — иначе
      // снятые «очки/линзы» её бы не снимали.
      [["hasGlasses", "indicationGlasses"], ["hasHearingAid", "indicationHearingAid"]].forEach(([hiddenKey, shownKey]) => {
        if (!Object.hasOwn(result, hiddenKey) && Object.hasOwn(result, shownKey)) {
          result[hiddenKey] = Boolean(result[shownKey]);
        }
      });
    }

    return result;
  }

  function bindDoctorExamModal() {
    const modal = document.querySelector("[data-doctor-exam-modal]");
    if (!modal) return;

    const suppressDoctorCellReopen = () => {
      window.__suppressDoctorCellClickUntil = Date.now() + 400;
    };

    modal.addEventListener("click", (event) => {
      event.stopPropagation();
    });

    modal.addEventListener("mousedown", (event) => {
      event.stopPropagation();
    });

    modal.addEventListener("mouseup", (event) => {
      event.stopPropagation();
    });

    modal.addEventListener("pointerdown", (event) => {
      event.stopPropagation();
    });

    modal.addEventListener("pointerup", (event) => {
      event.stopPropagation();
    });

    modal.querySelectorAll("[data-doctor-exam-close]").forEach((button) => {
      button.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        suppressDoctorCellReopen();
        window.setTimeout(() => {
          window.closeDoctorExamCard();
        }, 0);
      });
    });

    modal.querySelectorAll("[data-doctor-exam-delete]").forEach((button) => {
      button.textContent = "удалить врача";

      button.addEventListener("click", async () => {
        const form = modal.querySelector("[data-doctor-exam-form]");
        const examId = form?.dataset.examId;
        if (!examId) return;
        if (!window.confirm("Удалить карточку врача?")) return;
        const deleted = await window.deleteDoctorExam?.(examId);
        if (deleted) {
          window.closeDoctorExamCard();
        }
      });
    });

    const form = modal.querySelector("[data-doctor-exam-form]");
    if (!form) return;

    if (form.dataset.doctorRoleId === "chairman") {
      // Строка «Описать» нужна только при ограничениях: с ответом «НЕТ» её нет.
      if (form.dataset.chairmanFormType === "gto") {
        const restrictionsText = form.querySelector("[data-gto-restrictions-text]");
        const syncRestrictionsText = (focusText = false) => {
          const answer = form.querySelector('input[name="gtoRestrictions"]:checked')?.value;
          if (!restrictionsText) return;
          restrictionsText.hidden = answer !== "ДА";
          if (focusText && !restrictionsText.hidden) restrictionsText.querySelector("textarea")?.focus();
        };
        form.querySelectorAll('input[name="gtoRestrictions"]').forEach((input) => {
          input.addEventListener("change", () => syncRestrictionsText(true));
        });
        syncRestrictionsText();
      }

      // Строка «Какими» нужна только при контакте с инфекционными больными.
      if (form.dataset.chairmanFormType === "certificate095") {
        const contactWho = form.querySelector("[data-certificate095-contact-who]");
        const syncContactWho = (focusText = false) => {
          const answer = form.querySelector('input[name="certificate095InfectiousContact"]:checked')?.value;
          if (!contactWho) return;
          contactWho.hidden = answer !== "ДА";
          if (focusText && !contactWho.hidden) contactWho.querySelector("input")?.focus();
        };
        form.querySelectorAll('input[name="certificate095InfectiousContact"]').forEach((input) => {
          input.addEventListener("change", () => syncContactWho(true));
        });
        syncContactWho();
      }

      const medicalRequirementsInput = form.querySelector("[data-medical-requirements-input]");
      if (medicalRequirementsInput) {
        let medicalRequirementsRememberTimer = null;
        const rememberCurrentRequirements = () => rememberMedicalRequirementValue(medicalRequirementsInput.value);
        const rememberCurrentRequirementsSoon = () => {
          window.clearTimeout(medicalRequirementsRememberTimer);
          medicalRequirementsRememberTimer = window.setTimeout(rememberCurrentRequirements, 250);
        };
        const openRequirementsPicker = (event) => {
          event.preventDefault();
          event.stopPropagation();
          rememberCurrentRequirements();
          openMedicalRequirementsPicker(medicalRequirementsInput);
        };
        const medicalRequirementsOpenButton = form.querySelector("[data-medical-requirements-open]");
        medicalRequirementsOpenButton?.addEventListener("click", openRequirementsPicker);
        medicalRequirementsInput.addEventListener("click", openRequirementsPicker);
        medicalRequirementsInput.addEventListener("focus", openRequirementsPicker);
        medicalRequirementsInput.addEventListener("input", rememberCurrentRequirementsSoon);
        medicalRequirementsInput.addEventListener("change", rememberCurrentRequirements);
        medicalRequirementsInput.addEventListener("blur", rememberCurrentRequirements);
      }

      // Как в карточке клиента: отметил категорию — её подкатегория и M отмечаются сами,
      // а CE и DE отмечают C1E и D1E.
      ["categoryA", "categoryB", "categoryC", "categoryD", "categoryCE", "categoryDE"].forEach((name) => {
        const categoryInput = form.querySelector(`input[name="${name}"]`);
        categoryInput?.addEventListener("change", () => {
          if (!categoryInput.checked) return;
          const marked = { [name]: true };
          (window.getChairmanImpliedCategoryFieldKeys?.(marked) || []).forEach((impliedName) => {
            const impliedInput = form.querySelector(`input[name="${impliedName}"]`);
            if (!impliedInput || impliedInput.checked) return;
            impliedInput.checked = true;
            impliedInput.dispatchEvent(new Event("change", { bubbles: true }));
          });
        });
      });

      const revocation = form.querySelector("[data-chairman-revocation]");
      const revocationInput = revocation?.querySelector('input[name="licenseRevoked"]');
      if (revocation && revocationInput) {
        const syncRevocation = () => revocation.classList.toggle("chairman-revocation--on", revocationInput.checked);
        revocationInput.addEventListener("change", syncRevocation);
        syncRevocation();
      }

      form.querySelectorAll(".chairman-checkbox, .chairman-checkbox input").forEach((element) => {
        ["click", "mousedown", "mouseup", "pointerdown", "pointerup"].forEach((eventName) => {
          element.addEventListener(eventName, (event) => {
            event.stopPropagation();
          });
        });
      });

      if (!["lmk", "prof"].includes(form.dataset.chairmanFormType || "")) {
        const syncAutoEkgConclusion = () => {
          const chairmanType = form.dataset.chairmanFormType || "";
          const conclusionInput = getFirstNamedControl(form.elements.ekgConclusion);
          if (!conclusionInput) return;
          const currentValue = String(conclusionInput.value || "").trim();
          if (currentValue && !isAutoEkgConclusion(currentValue, chairmanType)) return;
          const ekgInput = getFirstNamedControl(form.elements.ekg);
          const examDateInput = getFirstNamedControl(form.elements.examDate);
          const ekgDate =
            extractRuDate(ekgInput?.value) ||
            extractRuDate(examDateInput?.value);
          conclusionInput.value = buildAutoEkgConclusion(ekgDate, chairmanType);
        };
        const examDateInput = getFirstNamedControl(form.elements.examDate);
        const ekgInput = getFirstNamedControl(form.elements.ekg);
        examDateInput?.addEventListener("input", syncAutoEkgConclusion);
        examDateInput?.addEventListener("change", syncAutoEkgConclusion);
        ekgInput?.addEventListener("input", syncAutoEkgConclusion);
        ekgInput?.addEventListener("change", syncAutoEkgConclusion);
      }

    }

    window.attachDateMask?.(form);

    const saveDraftFromCurrentForm = () => {
      captureDoctorExamDraftFromDom({ userInput: true });
    };

    form.querySelectorAll("input, textarea, select").forEach((field) => {
      field.addEventListener("input", saveDraftFromCurrentForm);
      field.addEventListener("change", saveDraftFromCurrentForm);
    });

    // Enter в однострочном поле раньше отправлял форму: карточка врача
    // сохранялась и закрывалась прямо во время заполнения, и врач видел вместо
    // своих данных пустой экран. Теперь Enter переводит курсор в следующее поле,
    // как в старой программе, а сохраняет карточку только кнопка «Сохранить».
    const getFormFieldsInOrder = () =>
      Array.from(form.querySelectorAll("input, select, textarea")).filter(
        (field) =>
          !field.disabled &&
          field.type !== "hidden" &&
          !field.readOnly &&
          field.offsetParent !== null,
      );

    form.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;

      const field = event.target;
      const tagName = field?.tagName;
      if (tagName !== "INPUT" && tagName !== "SELECT") return;
      if (["submit", "button", "reset"].includes(field.type)) return;

      event.preventDefault();

      const fields = getFormFieldsInOrder();
      const currentIndex = fields.indexOf(field);
      if (currentIndex < 0) return;
      fields[currentIndex + 1]?.focus();
    });

    form.querySelectorAll('button[type="submit"]').forEach((button) => {
      button.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        form.requestSubmit();
      });
    });

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();

      const examId = form.dataset.examId;
      const doctorRoleId = form.dataset.doctorRoleId;
      const template = window.getDoctorTemplate(doctorRoleId);
      if (!template) return;

      const values = collectFormData(form, template);
      rememberMedicalRequirementValue(values.medicalRequirements);
      suppressDoctorCellReopen();
      const submitButtons = Array.from(form.querySelectorAll('button[type="submit"]'));
      submitButtons.forEach((button) => {
        button.disabled = true;
      });
      try {
        const saved = await window.saveDoctorExam(examId, values);
        if (saved) {
          window.closeDoctorExamCard();
        }
      } finally {
        submitButtons.forEach((button) => {
          button.disabled = false;
        });
      }
    });

    // Применение пресета жалоб: при смене select[name=complaintsPreset] подставляем
    // соответствующие значения полей из window.doctorPresets.
    const presetSelect = form.querySelector('select[name="complaintsPreset"]');
    if (presetSelect) {
      presetSelect.addEventListener("change", () => {
        const doctorRoleId = form.dataset.doctorRoleId;
        const presetName = presetSelect.value;
        const presets = (window.doctorPresets || {})[doctorRoleId];
        const preset = findDoctorPreset(presets, presetName);
        if (!preset) {
          notifyMissingDoctorPreset(doctorRoleId, presetName, presets);
          return;
        }

        Object.entries(preset).forEach(([fieldKey, value]) => {
          applyPresetFieldValue(form, fieldKey, value);
        });
      });
    }

    // Вкладки психиатра переключаются на месте: без сохранения и
    // перерисовки карточки. Выбранная вкладка уходит в поле "tab" и
    // сохраняется вместе с карточкой по кнопке "Сохранить".
    modal.querySelectorAll("[data-psy-tab]").forEach((button) => {
      button.addEventListener("click", () => {
        const localForm = modal.querySelector("[data-doctor-exam-form]");
        if (!localForm) return;

        const tabName = button.dataset.psyTab || "Анамнез";
        const hiddenTabInput = localForm.elements.tab;
        if (hiddenTabInput) {
          hiddenTabInput.value = tabName;
        }

        modal.querySelectorAll("[data-psy-tab]").forEach((tabButton) => {
          tabButton.classList.toggle("psy-tab--active", tabButton.dataset.psyTab === tabName);
        });
        modal.querySelectorAll("[data-psy-panel]").forEach((panel) => {
          panel.classList.toggle("hidden", panel.dataset.psyPanel !== tabName);
        });
      });
    });

    setTimeout(() => {
      const inputs = modal.querySelectorAll("input, textarea, select");

      inputs.forEach((el) => {
        if (el.name !== "patientFullName") {
          el.removeAttribute("readonly");
        }
        el.removeAttribute("disabled");

        el.addEventListener("click", (e) => e.stopPropagation());
        el.addEventListener("mousedown", (e) => e.stopPropagation());
        el.addEventListener("focus", (e) => e.stopPropagation());
      });

      // Поле «Пункты вредности» открывает подбор уже по фокусу, поэтому при открытии карточки его пропускаем.
      const first = modal.querySelector(
        'select, input:not([readonly]):not([type="radio"]), textarea:not([data-medical-requirements-input])'
      );

      if (first) {
        first.focus();
      }
    }, 50);
  }

  function renderDoctorExamModal() {
    const modalState = window.appState?.doctorExamModal;
    if (!modalState || !modalState.isOpen) return "";

    const { clientId, visitId, doctorRoleId } = modalState;

    const template = window.getDoctorTemplate(doctorRoleId);
    if (!template) return "";

    const exam = window.getDoctorExam(clientId, visitId, doctorRoleId);
    if (!exam) return "";

    const clientPool = window.getClientPool?.() || window.data?.clients || [];
    const client = clientPool.find((item) => String(item.id) === String(clientId)) || null;

    setTimeout(bindDoctorExamModal, 0);

    if (template.layout === "phthisiatristClassic") {
      return renderPhthisiatristClassic(template, exam, client);
    }

    if (template.layout === "therapistClassic") {
      return renderTherapistClassic(template, exam, client);
    }

    if (template.layout === "otolaryngologistClassic") {
      return renderOtolaryngologistClassic(template, exam, client);
    }

    if (template.layout === "ophthalmologistClassic") {
      return renderOphthalmologistClassic(template, exam, client);
    }

    if (template.layout === "uzistClassic") {
      return renderUzistClassic(template, exam, client);
    }

    if (template.layout === "chairmanClassic") {
      return renderChairmanClassic(template, exam, client);
    }

    if (template.layout === "psychiatristClassic") {
      return renderPsychiatristClassic(template, exam, client);
    }

    return renderDefaultModal(template, exam, client);
  }

  // Забирает в черновик осмотра все, что сейчас набрано в открытой карточке
  // врача. Вызывается на каждый ввод и перед перерисовкой страницы: карточка
  // всегда собирается заново из полей осмотра, поэтому несохраненный ввод
  // должен попасть туда раньше, чем страница перерисуется.
  function captureDoctorExamDraftFromDom({ userInput = false } = {}) {
    const form = document.querySelector("[data-doctor-exam-form]");
    if (!form) return false;

    const doctorRoleId = form.dataset.doctorRoleId;
    const template = window.getDoctorTemplate?.(doctorRoleId);
    if (!template) return false;

    const values = collectFormData(form, template);
    return Boolean(window.saveDoctorExamDraft?.(form.dataset.examId, values, { doctorRoleId, userInput }));
  }

  window.captureDoctorExamDraftFromDom = captureDoctorExamDraftFromDom;
  window.renderDoctorExamModal = renderDoctorExamModal;
})();
