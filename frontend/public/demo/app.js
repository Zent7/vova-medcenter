const API_BASE_URL = window.DEMO_API_BASE_URL || "http://127.0.0.1:8000/api/v1";
const HIDDEN_SERVICE_LEGACY_IDS = new Set([39]);


function getLocalDateInputValue(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

// Медцентры, доступные в переключателе. Это начало списка WORKSPACE_CENTERS из
// backend/app/services/seed.py: центр подбирается по названию, поэтому имена и
// порядок обязаны совпадать, а варианты #centerSelect в index.html — этому
// списку. Новый центр достаточно дописать сюда и в index.html.
const WORKSPACE_CENTER_NAMES = ["Мед-Авто", "Медилэнд", "ПЕРВАЯ ЗДРАВНИЦА"];

// Рабочие названия центров, пока заказчик не назвал их. Они остались в
// localStorage открытой вкладки (выбранный центр, кэш справочника врачей, центр
// заведённых клиентов и обращений); при чтении сохранения их заменяют на
// настоящие. Те же названия — LEGACY_CENTER_NAMES в backend/app/services/seed.py.
const LEGACY_CENTER_NAMES = {
  "Медцентр 1": "Мед-Авто",
  "Медцентр 2": "Медилэнд",
  "Медцентр 3": "ПЕРВАЯ ЗДРАВНИЦА",
};

const appState = {
  page: "start",
  dashboardPage: 1,
  auth: {
    accessToken: "",
    userId: null,
    userName: "",
    roleCode: "",
    roleName: "",
    centerName: "",
    centerNames: [],
    allCenters: false,
  },
  selectedClientId: null,
  centerFilter: WORKSPACE_CENTER_NAMES[0],
  clientSearch: "",
  clientEncounterDate: "",
  clientEncounterDateFrom: "",
  clientEncounterDateTo: "",
  clientPeriodFilterApplied: false,
  // Фильтр журнала по услуге: id услуги из каталога или "" — все услуги.
  clientServiceFilter: "",
  serviceGroupFilter: "all",
  visitServiceGroupFilter: "all",
  visitServiceSearch: "",
  cashDateFrom: getLocalDateInputValue(),
  cashDateTo: getLocalDateInputValue(),
  reportDateFrom: getLocalDateInputValue(),
  reportDateTo: getLocalDateInputValue(),
  calendarFilter: "active",
  calendarServiceGroupFilter: "all",
  blanksTab: "overview",
  blanksFormOpen: false,
  blanksFilterStatus: "all",
  blanksFilterBatchId: "all",
  blanksFilterType: "all",
  blanksFormsPage: 1,
  blanksSearch: "",
  restoreInputId: null,
  selectedEncounterId: null,
  activeVisitId: null,
  doctorExamModal: {
    isOpen: false,
    clientId: null,
    visitId: null,
    doctorRoleId: null,
  },
};

let serviceGroups = [];
let doctorRoles = [];
let structuredServices = [];

const DEFAULT_DOCTOR_DIRECTORY = {
  therapist: "Казаков И.В.",
  chairman: "Казаков И.В.",
  psychiatrist: "Аносов И.Е.",
  "psychiatrist-narcologist": "Аносов И.Е.",
  neurologist: "Казаков И.В.",
  otolaryngologist: "Барсуков А.Ф.",
  surgeon: "Конюк М.В.",
  ophthalmologist: "Дадалина Т.В.",
  dermatologist: "Мехдиева Н.Ш.К.",
  dentist: "Шадрикова Ю.А.",
};

function isExcludedDoctorRole(role) {
  return false;
}

function normalizeDoctorRoleIds(roleIds) {
  return Array.isArray(roleIds) ? roleIds.slice() : [];
}

const data = {
  serviceCatalog:
    structuredServices.length
      ? structuredServices
          .filter((service) => service.isActive !== false)
          .slice()
          .map((service) => service.name)
      : [
          "Справка водительская",
          "Справка в бассейн",
          "Медосмотр",
          "ЭКГ",
          "Флюорография",
          "Психиатр",
          "Терапевт",
          "Офтальмолог",
          "ЛОР",
        ],
  clients: [],
  fullClientsById: {},
  visits: [],
  documents: [],
  doctorExams: [],
  mkb10History: [],
  backendClients: [],
  dashboardPinnedClientIds: new Set(),
  backendClientsLoaded: false,
  dashboardDoctorStatuses: {},
  dashboardDoctorStatusesLoading: false,
  dashboardDoctorStatusesError: "",
  dashboardDoctorStatusesRequestId: 0,
  backendSearch: "",
  backendSearchLoading: false,
  backendSearchError: "",
  centers: [],
  centersLoaded: false,
  centersLoadingPromise: null,
  serverServices: [],
  serverServicesLoaded: false,
  documentTemplates: [],
  documentTemplatesLoaded: false,
  generatedDocuments: [],
  xmlExportDays: [],
  documentJournals: [],
  spoiledBlanks: [],
  blanksTypes: [],
  blanksStats: [],
  blanksBatches: [],
  blanksForms: [],
  blanksFormsTotal: 0,
  blanksFormsLimit: 50,
  blanksFormsOffset: 0,
  blanksLoading: false,
  blanksLoaded: false,
  blanksCenterId: null,
  blanksError: "",
  blanksFormError: "",
  blanksFormSaving: false,
  patientConsents: [],
  medicalRecords: [],
  medicalRecordEntries: [],
  medicalRecordEditMode: false,
  medicalRecordSaving: false,
  medicalRecordSaveError: "",
  workflowDataLoaded: false,
  workflowDataLoading: false,
  workflowDataError: "",
  recallItems: [],
  recallItemsLoaded: false,
  recallItemsLoading: false,
  recallItemsError: "",
  importFileName: "",
  importFileBase64: "",
  importPreview: null,
  importLoading: false,
  importError: "",
  importSuccess: "",
  clientOverrides: {},
  doctorDirectory: {},
  // Справочник врачей свой у каждого медцентра, поэтому кэш держим по названию
  // центра: иначе после переключения на экране остались бы чужие ФИО.
  doctorDirectoryByCenter: {},
  doctorDirectoryCenterId: null,
  doctorDirectoryLoaded: false,
  servicesDirty: false,
  staffUsers: [],
  staffRoles: [],
  staffLoading: false,
  staffError: "",
  staffCreateError: "",
  staffListError: "",
  editingStaffCentersId: null,
  staffCentersError: "",
  editingStaffScheduleId: null,
  editingStaffEmailId: null,
  notificationSettings: null,
  notificationSettingsError: "",
  printSettings: null,
  printSettingsError: "",
  lastCreatedStaffUser: null,
  reportSummary: null,
  reportLoading: false,
  reportError: "",
  cashRows: [],
  cashLoading: false,
  cashError: "",
  cashRequestKey: "",
  cashRequestId: 0,
};

let clientSearchTimer = null;
// Перерисовка на время печати договора откладывается, см. holdRenderApp().
let renderAppHoldCount = 0;
let renderAppSkipped = false;
// Было ли на прошлой проверке открыто окно или карточка, см. scrollDashboardToTopAfterOverlayClosed().
let dashboardOverlayWasOpen = false;
let clientSearchRequestId = 0;
let clientSearchAbortController = null;
// Тихое обновление Главной (см. refreshDashboardQuietly).
const DASHBOARD_AUTO_REFRESH_INTERVAL_MS = 3000;
const DASHBOARD_AUTO_REFRESH_USER_IDLE_MS = 1500;
let dashboardRowsSnapshot = { url: "", text: "" };
let dashboardAutoRefreshRunning = false;
let dashboardLastUserActionAt = 0;
let clientRowClickTimer = null;
const doctorDirectorySavePromises = new Map();
// Номер последнего запроса календаря: ответы прошлых медцентров отбрасываем.
let recallCalendarRequestId = 0;
// Растёт при каждой правке справочника врачей: ответ запроса, отправленного до
// правки, применять уже нельзя.
let doctorDirectoryRevision = 0;
const DASHBOARD_PAGE_SIZE = 50;
const DASHBOARD_CLIENT_LOAD_LIMIT = 100;
const CLIENT_ROW_SINGLE_CLICK_DELAY = 300;

const DEMO_STORAGE_KEY = "vova-medcenter-demo-state-v2";
const COLUMN_WIDTHS_STORAGE_KEY = "vova-medcenter-column-widths-v1";
const SELECTION_STORAGE_KEY = "vova-medcenter-selection-v1";
// Ключи, под которыми сессию хранили прошлые версии программы. Сейчас она живет
// только в памяти открытой страницы, а эти записи при загрузке вычищаются.
const LEGACY_AUTH_STORAGE_KEYS = ["vova-medcenter-auth-v1", "vova-medcenter-auth-seen-v1"];
// Два часа без единого действия - и сессия заканчивается сама: программу,
// оставленную открытой на ночь, утром встречает экран входа.
const AUTH_IDLE_TIMEOUT_MS = 2 * 60 * 60 * 1000;
const AUTH_IDLE_CHECK_INTERVAL_MS = 30000;
const MEDICAL_RECORD_PANEL_HEIGHT_KEY = "vova-medcenter-medical-record-height-v1";

// navItems объявляется ниже по файлу, а applyPersistedDemoState() вызывается раньше,
// поэтому список разделов для восстановления держим отдельно. "start" сюда не входит:
// это экран входа, возвращаться на него авторизованному сотруднику незачем.
const RESTORABLE_PAGES = new Set([
  "dashboard",
  "chart",
  "calendar",
  "doctors",
  "services",
  "blanks",
  "templates",
  "upload",
  "employee",
  "cash",
  "xml",
  "reports",
  "journal",
  "agents",
  "documents",
  "schedule",
  "status",
]);

function isRestorablePage(page) {
  return typeof page === "string" && RESTORABLE_PAGES.has(page);
}

// Разделы, чьи данные loadWorkflowData() запрашивает по выбранному клиенту.
const CLIENT_SCOPED_PAGES = new Set(["chart", "xml", "documents"]);

function getMedicalRecordPanelHeight() {
  try {
    const raw = window.localStorage?.getItem(MEDICAL_RECORD_PANEL_HEIGHT_KEY);
    const parsed = Number.parseInt(String(raw || ""), 10);
    if (Number.isFinite(parsed)) {
      return Math.min(520, Math.max(160, parsed));
    }
  } catch (error) {
    console.warn("Не удалось прочитать высоту медкарты", error);
  }
  return 280;
}

function persistMedicalRecordPanelHeight(height) {
  try {
    const normalized = Math.min(520, Math.max(160, Math.round(Number(height) || 280)));
    window.localStorage?.setItem(MEDICAL_RECORD_PANEL_HEIGHT_KEY, String(normalized));
  } catch (error) {
    console.warn("Не удалось сохранить высоту медкарты", error);
  }
}

function isHiddenService(service) {
  const legacyId = Number(service?.legacySourceId ?? service?.legacy_source_id ?? service?.id);
  return HIDDEN_SERVICE_LEGACY_IDS.has(legacyId);
}

function normalizeSemd196ServiceGroup(service) {
  const legacyId = Number(service?.legacySourceId ?? service?.legacy_source_id);
  const name = String(service?.name || "").toLowerCase();
  if (legacyId !== 43 && legacyId !== 44 && !/сэмд|сэмт|сэнд/u.test(name)) return;

  const certificates = serviceGroups.find((group) => group.code === "legacy-group-7")
    || serviceGroups.find((group) => String(group.name || "").trim().toLowerCase() === "справки");
  if (certificates) service.groupId = certificates.id;
}

function initializeFallbackServiceCatalog() {
  const fallback = window.servicesData;
  if (!fallback || !Array.isArray(fallback.services)) return;

  const fallbackRoleCodes = {
    1: "therapist",
    2: "psychiatrist",
    3: "psychiatrist-narcologist",
    4: "neurologist",
    5: "otolaryngologist",
    6: "gynecologist",
    7: "ophthalmologist",
    8: "dermatologist",
    9: "dentist",
    10: "surgeon",
    11: "phthisiatrist",
    12: "uzist",
    13: "chairman",
  };

  serviceGroups = Array.isArray(fallback.serviceGroups)
    ? fallback.serviceGroups.map((group) => ({
        ...group,
        code: group.code || `legacy-group-${group.id}`,
      }))
    : [];
  doctorRoles = Array.isArray(fallback.doctorRoles)
    ? fallback.doctorRoles.map((role) => ({
        ...role,
        code: role.code || fallbackRoleCodes[Number(role.id)] || String(role.id),
      })).filter((role) => !isExcludedDoctorRole(role))
    : [];

  if (!doctorRoles.some((role) => String(role.id) === "13")) {
    doctorRoles.push({
      id: 13,
      code: "chairman",
      name: "Председатель",
      sortOrder: 130,
      isActive: true,
    });
  }

  data.serverServices = fallback.services.filter((service) => !isHiddenService(service)).map((service) => ({
    ...service,
    backendId: service.backendId || service.id,
    legacySourceId: service.legacySourceId || service.legacy_source_id || service.id,
    recallAfterDays: service.recallAfterDays || null,
    doctorRoleIds: normalizeDoctorRoleIds(service.doctorRoleIds),
  }));
  structuredServices = data.serverServices.slice();
  data.serverServicesLoaded = true;
  refreshServiceCatalog();
}

function decodeEarlyLatin1Utf8Mojibake(value) {
  const str = String(value ?? "");
  if (!str || Array.from(str).some((char) => char.charCodeAt(0) > 255)) return str;
  try {
    return decodeURIComponent(
      Array.from(str)
        .map((char) => `%${char.charCodeAt(0).toString(16).padStart(2, "0")}`)
        .join(""),
    );
  } catch (error) {
    return str;
  }
}

function normalizeGuardCertificateServiceName(name) {
  const raw = String(name || "").trim();
  return `${raw} ${decodeEarlyLatin1Utf8Mojibake(raw)}`.toLowerCase();
}

function isGuardCertificateServiceName(name) {
  const normalized = normalizeGuardCertificateServiceName(name);
  return normalized.includes("\u0447\u043e\u0434") || (normalized.includes("002") && normalized.includes("\u043e\u0445\u0440\u0430\u043d"));
}

function hasGuardCertificateServiceName(services) {
  return Array.isArray(services) && services.some((service) => isGuardCertificateServiceName(service));
}

function normalizeAdmissionServiceNames(...sources) {
  const names = [];
  sources.forEach((source) => {
    const values = Array.isArray(source) ? source : [source];
    values
      .map((value) => String(value || "").trim())
      .filter(Boolean)
      .forEach((value) => {
        if (!names.some((item) => item.toLowerCase() === value.toLowerCase())) {
          names.push(value);
        }
      });
  });
  return names;
}

function getClientAdmissionServiceNames(client) {
  const rawClient = client?.rawApiClient || client || {};
  return normalizeAdmissionServiceNames(
    client?.services,
    rawClient?.services,
    rawClient?.legacy_payload_json?.services,
  );
}

loadColumnWidths();
initializeFallbackServiceCatalog();
applyPersistedDemoState();
startAuthIdleWatch();
startDashboardAutoRefresh();

const pageTitle = document.getElementById("page-title");
const navRoot = document.getElementById("nav");
const contentRoot = document.getElementById("content");
const loginModal = document.getElementById("loginModal");
const authStatusLabel = document.getElementById("authStatusLabel");
const showLoginButton = document.getElementById("showLogin");
const signOutButton = document.getElementById("signOut");
const actionModal = document.getElementById("actionModal");
const actionModalTitle = document.getElementById("actionModalTitle");
const actionModalContent = document.getElementById("actionModalContent");
const centerSelect = document.getElementById("centerSelect");
const workspaceCenter = document.getElementById("workspaceCenter");
const toast = document.getElementById("toast");

const navItems = [
  { id: "dashboard", label: "Главная" },
  { id: "chart", label: "Амбулаторная карта", toast: "Открыта амбулаторная карта" },
  { id: "calendar", label: "Календарь", toast: "Открыт календарь сроков" },
  { id: "doctors", label: "Врачи", toast: "Открыт раздел: Врачи" },
  { id: "services", label: "Услуги", toast: "Открыт раздел: Услуги" },
  { id: "blanks", label: "Бланки", toast: "Открыт раздел: Бланки" },
  { id: "templates", label: "Шаблоны", toast: "Открыт раздел: Шаблоны" },
  { id: "upload", label: "Загрузка клиентов", toast: "Открыта загрузка клиентов" },
  { id: "employee", label: "Сотрудник", toast: "Открыт блок: Сотрудник" },
  { id: "cash", label: "Касса", toast: "Открыт блок: Касса" },
  { id: "xml", label: "XML", toast: "Открыт блок: XML" },
  { id: "reports", label: "Отчеты", toast: "Открыт блок: Отчеты" },
  { id: "journal", label: "Журнал", toast: "Открыт раздел: Журнал" },
  { id: "agents", label: "Печатные агенты", toast: "Открыт раздел: Печатные агенты" },
  { id: "schedule", label: "График работы", toast: "Открыт раздел: График работы" },
  { id: "status", label: "Статус", toast: "Открыт раздел: Статус" },
];

// Учетные записи бывают двух ролей: «Сотрудник» (employee) и «Админ» (admin).
// Учетные записи сотрудников и отчеты — только у админа; сервер закрывает те же маршруты
// по роли, так что скрытого пункта меню для защиты недостаточно и не нужно.
function canManageEmployeeWorkspace() {
  return appState.auth.roleCode === "admin";
}

// Врач и оператор работают под одной ролью «Сотрудник» (employee) с правами обеих: бланки,
// касса своих медцентров и график работы.

// График работы: таблицу видят админ и сотрудник; правит, считает статистику и ставки только админ.
// Пускает в таблицу сервер по тем же ролям (VIEWER_ROLE_CODES в work_schedule.py).
function canViewWorkSchedule() {
  return ["admin", "employee"].includes(appState.auth.roleCode);
}

function canAccessReportsWorkspace() {
  return appState.auth.roleCode === "admin";
}

// Сотрудник видит кассу только своих медцентров: сервер отдает ему только их (см. _cash_center_id).
function canAccessCashWorkspace() {
  return ["admin", "employee"].includes(appState.auth.roleCode);
}

// «Шаблоны» и «XML» — служебные разделы админа: сотрудник их не открывает. Файлы шаблонов
// и XML-выгрузки сервер закрывает так же.
const SERVICE_WORKSPACE_PAGES = ["templates", "xml"];

function canAccessServiceWorkspace() {
  return appState.auth.roleCode === "admin";
}

// «Бланки» открыты сотруднику. Очистка раздела только у админа (canClearBlanks в blanks-page.js),
// сервер проверяет то же, см. require_blank_clear_access.
function canAccessBlanksWorkspace() {
  return ["admin", "employee"].includes(appState.auth.roleCode);
}

// Удаление всех клиентов необратимо, поэтому кнопка есть только у админа;
// сервер проверяет то же, см. require_client_purge_access.
function canPurgeAllClients() {
  return appState.auth.roleCode === "admin";
}

const columnKeys = [
  "encounterDate",
  "fio",
  "birth",
  "registration",
  "category",
  "reference",
  "gynecologist",
  "stomatologist",
  "dermatologist",
  "neurologist",
  "surgeon",
  "otolaryngologist",
  "ophthalmologist",
  "therapist",
  "psychiatrist",
  "narcologist",
  "infectionist",
  "phthisiatrician",
  "uzist",
  "chairman",
  "glasses",
  "note",
  "position",
  "workPlace",
  "agent",
  "amount",
];

const doctorRoleByExcelColumn = {
  gynecologist: "gynecologist",
  stomatologist: "dentist",
  dermatologist: "dermatologist",
  neurologist: "neurologist",
  surgeon: "surgeon",
  otolaryngologist: "otolaryngologist",
  ophthalmologist: "ophthalmologist",
  therapist: "therapist",
  psychiatrist: "psychiatrist",
  narcologist: "psychiatrist-narcologist",
  infectionist: "infectionist",
  phthisiatrician: "phthisiatrist",
  uzist: "uzist",
  chairman: "chairman",
};

const DRIVER_SERVICE_LEGACY_IDS = new Set([8, 29]);
const TRACTOR_SERVICE_LEGACY_IDS = new Set([7]);
const GIMS_SERVICE_LEGACY_IDS = new Set([37]);
const LMK_SERVICE_LEGACY_IDS = new Set([18, 19, 42]);
const PROF_SERVICE_LEGACY_IDS = new Set([16]);
const CERTIFICATE_SERVICE_LEGACY_IDS = new Set([2, 3, 4, 5, 9, 10, 11, 12, 24, 30, 31, 32, 38, 40, 43]);
const SPORT_SERVICE_LEGACY_IDS = new Set([4, 5]);
const EKG_SERVICE_LEGACY_IDS = new Set([6, 20, 21, 27]);
const POOL_SERVICE_LEGACY_IDS = new Set([3]);
const SPORT_SERVICE_NAMES = new Set([
  "справка для участия в соревнованиях",
  "справка спорт + экг",
  "справка для спорта",
  "спортивная справка",
  "спорт",
]);
const CHAIRMAN_FORM_CONFIGS = {
  driver: {
    type: "driver",
    label: "Председатель: водительская комиссия",
    templateType: "driver",
    printTemplateType: "medical",
    printMode: "driver-flow",
    note: "Используется водительский шаблон и бланк водительской комиссии.",
  },
  tractor: {
    type: "tractor",
    label: "Председатель: тракторная/071У комиссия",
    templateType: "071",
    printMode: "document",
    note: "Подтягивается шаблон 071У или тракторной справки.",
  },
  gims: {
    type: "gims",
    label: "Председатель: ГИМС",
    templateType: "gims",
    printMode: "document",
    note: "Подтягивается шаблон ГИМС.",
  },
  lmk: {
    type: "lmk",
    label: "Председатель: ЛМК",
    templateType: "lmk",
    printMode: "document",
    note: "Подтягивается шаблон ЛМК.",
  },
  prof: {
    type: "prof",
    label: "Председатель: профосмотр 29Н",
    templateType: "prof",
    printMode: "document",
    note: "Подтягиваются шаблоны заключения 29Н и выписки.",
  },
  marine: {
    type: "marine",
    label: "Председатель: морская комиссия",
    templateType: "marine",
    printMode: "document",
    note: "Подтягивается морской сертификат.",
  },
  sport: {
    type: "sport",
    label: "Председатель: спортивная справка",
    templateType: "sport",
    printMode: "document",
    note: "Подтягивается спортивный шаблон.",
  },
  ekg: {
    type: "ekg",
    label: "ЭКГ",
    templateType: "ekg",
    printMode: "service-card",
    note: "Открывается отдельная карточка ЭКГ без водительских категорий.",
  },
  certificate086: {
    type: "certificate086",
    label: "Председатель: справка 086у",
    templateType: "086",
    printMode: "document",
    note: "Подтягивается шаблон справки 086у.",
  },
  certificate070: {
    type: "certificate070",
    label: "Председатель: справка 070у",
    templateType: "070",
    printMode: "document",
    note: "Подтягивается шаблон справки 070у.",
  },
  certificate072: {
    type: "certificate072",
    label: "Председатель: санаторно-курортная карта 072у",
    templateType: "072",
    printMode: "document",
    note: "Подтягивается шаблон 072у.",
  },
  certificate082: {
    type: "certificate082",
    label: "Председатель: справка 082у",
    templateType: "082",
    printMode: "document",
    note: "Подтягивается шаблон справки 082у.",
  },
  certificate095: {
    type: "certificate095",
    label: "Председатель: справка 095у",
    templateType: "095",
    printMode: "document",
    note: "Подтягивается шаблон справки 095у.",
  },
  semt196: {
    type: "semt196",
    label: "Председатель: справка СЭМД-196",
    templateType: "semt196",
    printMode: "document",
    note: "Подтягивается шаблон справки СЭМД-196.",
  },
  gsu: {
    type: "gsu",
    label: "Председатель: справка 001 ГСУ",
    templateType: "gsu",
    printMode: "document",
    note: "Подтягивается шаблон справки 001 ГСУ.",
  },
  gostaina: {
    type: "gostaina",
    label: "Председатель: справка гостайна",
    templateType: "gostaina",
    printMode: "document",
    note: "Подтягивается шаблон справки для гостайны.",
  },
  gto: {
    type: "gto",
    label: "Председатель: справка ГТО",
    templateType: "gto",
    printMode: "document",
    note: "Подтягивается шаблон справки ГТО.",
  },
  pool: {
    type: "pool",
    label: "Председатель: справка в бассейн",
    templateType: "pool",
    printMode: "document",
    note: "Подтягивается шаблон справки в бассейн.",
  },
  guard: {
    type: "guard",
    label: "Председатель: справка ЧОД/охрана",
    templateType: "guard",
    printMode: "document",
    note: "Подтягивается шаблон справки для охраны.",
  },
  psych342: {
    type: "psych342",
    label: "Председатель: справка 342н",
    templateType: "psych342",
    printMode: "document",
    note: "Подтягивается шаблон психиатрического освидетельствования 342н.",
  },
  certificate: {
    type: "certificate",
    label: "Председатель: справка",
    templateType: "medical",
    printMode: "document",
    note: "Шаблон подбирается по выбранной услуге.",
  },
  default: {
    type: "default",
    label: "Председатель комиссии",
    templateType: "driver",
    printMode: "driver-flow",
    note: "Если тип услуги не определен, используется общий сценарий председателя.",
  },
};
const DRIVER_BASE_CATEGORIES = new Set(["A", "B", "M", "A1", "B1"]);
const DRIVER_DEFAULT_CATEGORIES = ["B"];
const DRIVER_CATEGORY_OPTIONS = ["A", "B", "C", "D", "BE", "CE", "DE", "Tm", "Tb", "M", "A1", "B1", "C1", "D1", "C1E", "D1E"];
// У тракторной 071у свои категории — удостоверения тракториста-машиниста,
// а не водительского. При выборе услуги отмечены все.
const TRACTOR_CATEGORY_OPTIONS = ["AI", "AII", "AIII", "AIV", "B", "C", "D", "E", "F"];
const TRACTOR_DEFAULT_CATEGORIES = TRACTOR_CATEGORY_OPTIONS;
const DRIVER_CATEGORY_ADVANCED_ROLES = ["therapist", "ophthalmologist", "neurologist", "otolaryngologist", "chairman"];
const DRIVER_CATEGORY_BASE_ROLES = ["therapist", "ophthalmologist", "chairman"];
// На тракторную на любые категории идут терапевт, офтальмолог, психиатр и
// нарколог, на C, D и E к ним добавляются невролог и отоларинголог.
const TRACTOR_EXTENDED_CATEGORIES = new Set(["C", "D", "E"]);
const TRACTOR_CATEGORY_BASE_ROLES = ["therapist", "psychiatrist", "psychiatrist-narcologist", "ophthalmologist", "chairman"];
const TRACTOR_CATEGORY_ADVANCED_ROLES = [
  "therapist",
  "psychiatrist",
  "psychiatrist-narcologist",
  "ophthalmologist",
  "neurologist",
  "otolaryngologist",
  "chairman",
];
const OPERATOR_SERVICE_PRIORITY_BY_LEGACY_ID = new Map([
  [8, 1],
  [29, 2],
  [18, 3],
  [42, 4],
  [19, 5],
  [7, 6],
  [37, 7],
  [9, 8],
  [12, 9],
  [2, 10],
  [11, 11],
  [4, 12],
  [5, 13],
  [3, 14],
  [27, 15],
  [30, 16],
  [24, 17],
  [31, 18],
  [10, 19],
  [32, 20],
  [38, 21],
  [40, 22],
  [43, 23],
]);

function getOperatorServicePriority(service) {
  return OPERATOR_SERVICE_PRIORITY_BY_LEGACY_ID.get(Number(service?.legacySourceId)) || 1000;
}

function compareServicesForOperator(a, b) {
  const priorityDiff = getOperatorServicePriority(a) - getOperatorServicePriority(b);
  if (priorityDiff !== 0) return priorityDiff;
  if ((a.groupId || 0) !== (b.groupId || 0)) return (a.groupId || 0) - (b.groupId || 0);
  return (a.sortOrder || 0) - (b.sortOrder || 0);
}

function showToast(message, durationMs = 2400) {
  if (!toast) return;
  toast.textContent = repairDemoText(message);
  toast.classList.remove("hidden");
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => toast.classList.add("hidden"), durationMs);
}

// Если документ открыт вручную из-за сбоя печати, причина важнее общего «Документ открыт»:
// показываем её дольше и не даём перебить общим сообщением.
function showOpenedToast(documentItem, fallbackMessage, extra = "") {
  if (documentItem?.printReason) {
    showToast([documentItem.printReason, extra].filter(Boolean).join(" "), 6000);
    return;
  }
  showToast(fallbackMessage);
}

async function copyTextToClipboard(value, successMessage = "Скопировано") {
  const text = String(value || "").trim();
  if (!text) {
    showToast("Нечего копировать");
    return false;
  }

  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const textarea = document.createElement("textarea");
      textarea.value = text;
      textarea.setAttribute("readonly", "");
      textarea.style.position = "fixed";
      textarea.style.left = "-9999px";
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand("copy");
      textarea.remove();
    }
    showToast(successMessage);
    return true;
  } catch (error) {
    showToast("Не удалось скопировать");
    return false;
  }
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function displayTableValue(value, fallback = "—") {
  const text = value === null || value === undefined || value === "" ? fallback : String(value);
  return text;
}

function renderCopyableValue(value, label, options = {}) {
  const text = String(value || "").trim();
  const fallback = options.fallback || "не указано";
  const displayValue = text || fallback;
  const className = options.className || "copyable-value";
  const copyLabel = label || "значение";
  const title = text ? `Скопировать ${copyLabel}` : `${copyLabel} не указано`;
  const copyMessage = options.copyMessage || `${copyLabel} скопировано`;
  const keyboardAttrs = options.keyboard === false ? "" : ' tabindex="0" role="button"';
  return `
    <strong
      class="${className}${text ? "" : ` ${className}--empty`}"
      title="${escapeHtml(title)}"
      ${text ? `${keyboardAttrs} data-copy-value="${escapeHtml(text)}" data-copy-message="${escapeHtml(copyMessage)}"` : ""}
    >
      <span>${escapeHtml(displayValue)}</span>
      ${text ? '<i aria-hidden="true">коп.</i>' : ""}
    </strong>
  `;
}

// Ячейка строки таблицы клиентов копируется по одному щелчку и не выбирает строку
// (обработчик копирования останавливает всплытие клика).
function renderDashboardCopyCell(value, label, copyMessage) {
  return renderCopyableValue(value, label, {
    className: "copyable-table-value",
    fallback: "—",
    copyMessage,
    keyboard: false,
  });
}

function formatCertificate086SeriesForSex(options = {}) {
  const sexKey = options.sexKey || (options.client && getClientSexKey(options.client));
  if (sexKey === "female") return "086у (Ж)";
  if (sexKey === "male") return "086у (М)";
  return "086у";
}

function formatAdmissionServiceSeriesList(services, options = {}) {
  const serviceNames = Array.isArray(services)
    ? services.map((service) => String(service || "").trim()).filter(Boolean)
    : [];
  return serviceNames
    .map((name) => {
      const service =
        (typeof getServerServiceByName === "function" && getServerServiceByName(name)) ||
        (typeof structuredServices !== "undefined" &&
          Array.isArray(structuredServices) &&
          structuredServices.find((item) => item.name === name)) ||
        { name };
      // Столбец на главной различает справки СЭМД-196 с ФЛГ и без ФЛГ, как кнопки услуг.
      return buildServiceChipLabel(service, options);
    })
    .filter(Boolean)
    .join(", ");
}

function resolveAdmissionCategoryValue(categoryValue, services, options = {}) {
  const directValue = String(categoryValue || "").trim();
  const serviceNames = Array.isArray(services)
    ? services.map((service) => String(service || "").trim()).filter(Boolean)
    : [];
  if (hasGuardCertificateServiceName(serviceNames)) return "002 (чод)";
  if (directValue) return directValue;
  return formatAdmissionServiceSeriesList(serviceNames, options) || serviceNames.join(", ");
}

function resolveDashboardAdmissionCategoryValue(categoryValue, services, options = {}) {
  const directValue = String(categoryValue || "").trim();
  if (hasGuardCertificateServiceName(services) || directValue === "4026") {
    return "002 (чод)";
  }
  return resolveAdmissionCategoryValue(categoryValue, services, options);
}

function getVisitServiceNamesForDisplay(visit) {
  if (!visit) return [];

  const namesById = getSelectedVisitServiceIds(visit)
    .map((serviceId) => getServiceById(serviceId)?.name)
    .map((name) => String(name || "").trim())
    .filter(Boolean);
  if (namesById.length) return namesById;

  return Array.isArray(visit.serviceNames)
    ? visit.serviceNames.map((name) => String(name || "").trim()).filter(Boolean)
    : [];
}

function resolveDashboardAdmissionCategory(client, visit = null) {
  const clientServiceNames = getClientAdmissionServiceNames(client);
  if (!visit) return resolveDashboardAdmissionCategoryValue(client?.category, clientServiceNames, { client });

  const services = getServicesForVisit(visit);
  const serviceNames = normalizeAdmissionServiceNames(getVisitServiceNamesForDisplay(visit));
  if (hasGuardCertificateServiceName(serviceNames)) return "002 (чод)";
  const hasDriverService = services.some(isDriverService);
  if (hasDriverService) {
    const driverDetail = getDriverDetailFromVisit(visit);
    const driverCategories = normalizeDriverCategories(
      driverDetail.categories || visit.admissionCategory || client?.admissionCategory || client?.category,
    );
    return resolveDashboardAdmissionCategoryValue(driverCategories.join(", "), serviceNames, { client });
  }

  return resolveDashboardAdmissionCategoryValue("", serviceNames, { client }) ||
    resolveDashboardAdmissionCategoryValue(client?.category, clientServiceNames, { client });
}

function getCompletedDoctorRoleIdsForDashboardVisit(client, visit = null, status = null) {
  const completed = new Set();
  const addFromStatus = () => {
    (status?.completedDoctorRoleIds || [])
      .forEach((roleId) => completed.add(roleId));
  };

  if (!visit) {
    addFromStatus();
    return completed;
  }

  (Array.isArray(data.doctorExams) ? data.doctorExams : [])
    .filter(
      (exam) =>
        String(exam?.clientId) === String(client?.id) &&
        String(exam?.visitId) === String(visit.id) &&
        exam?.isCompleted,
    )
    .forEach((exam) => completed.add(exam.doctorRoleId));

  if (!visit.backendId || String(status?.encounterId || "") === String(visit.backendId)) {
    addFromStatus();
  }

  return completed;
}

function getExistingDoctorRoleIdsForDashboardVisit(client, visit = null, status = null) {
  const existing = new Set();
  const addFromStatus = () => {
    (status?.existingDoctorRoleIds || [])
      .forEach((roleId) => {
        const normalized = String(roleId || "").trim();
        if (normalized) existing.add(normalized);
      });
  };

  if (!visit) {
    addFromStatus();
    return existing;
  }

  (Array.isArray(data.doctorExams) ? data.doctorExams : [])
    .filter(
      (exam) =>
        String(exam?.clientId) === String(client?.id) &&
        String(exam?.visitId) === String(visit.id),
    )
    .forEach((exam) => {
      const normalized = String(exam?.doctorRoleId || "").trim();
      if (normalized) existing.add(normalized);
    });

  if (!visit.backendId || String(status?.encounterId || "") === String(visit.backendId)) {
    addFromStatus();
  }

  return existing;
}

// Отметка "очки" ставится председателем в его карточке: чекбокс "Очки"
// либо "очки/линзы" в показаниях к управлению.
const GLASSES_EXAM_FIELD_KEYS = ["hasGlasses", "indicationGlasses"];

function examFieldsHaveGlasses(fields) {
  if (!fields || typeof fields !== "object") return false;
  return GLASSES_EXAM_FIELD_KEYS.some((key) => Boolean(fields[key]));
}

function hasGlassesForDashboardVisit(client, visit = null, status = null) {
  if (visit) {
    const localMatch = (Array.isArray(data.doctorExams) ? data.doctorExams : []).some(
      (exam) =>
        String(exam?.clientId) === String(client?.id) &&
        String(exam?.visitId) === String(visit.id) &&
        examFieldsHaveGlasses(exam?.fields),
    );
    if (localMatch) return true;
    if (visit.backendId && String(status?.encounterId || "") !== String(visit.backendId)) {
      return false;
    }
  }
  return Boolean(status?.hasGlasses);
}

function getSuppressedDoctorRoleIdsForDashboardVisit(visit = null, status = null) {
  const suppressed = new Set();
  const addFromStatus = () => {
    (status?.suppressedDoctorRoleIds || [])
      .forEach((roleId) => {
        const normalized = String(roleId || "").trim();
        if (normalized) suppressed.add(normalized);
      });
  };

  if (visit) {
    getSuppressedDoctorRoleCodesForVisit(visit).forEach((roleId) => suppressed.add(roleId));
    if (!visit.backendId || String(status?.encounterId || "") === String(visit.backendId)) {
      addFromStatus();
    }
  } else {
    addFromStatus();
  }

  return suppressed;
}

const _repairDemoTextMap = {
    "Р вЂњР В»Р В°Р Р†Р Р…Р В°РЎРЏ": "Главная",
    "Р вЂ™РЎР‚Р В°РЎвЂЎР С‘": "Врачи",
    "Р Р€РЎРѓР В»РЎС“Р С–Р С‘": "Услуги",
    "Р вЂР В»Р В°Р Р…Р С”Р С‘": "Бланки",
    "Р РЃР В°Р В±Р В»Р С•Р Р…РЎвЂ№": "Шаблоны",
    "Р вЂ”Р В°Р С–РЎР‚РЎС“Р В·Р С”Р В° РЎРѓР С—РЎР‚Р В°Р Р†Р С”Р С‘": "Загрузка справки",
    "Р РЋР С•РЎвЂљРЎР‚РЎС“Р Т‘Р Р…Р С‘Р С”": "Сотрудник",
    "Р С™Р В°РЎРѓРЎРѓР В°": "Касса",
    "Р С›РЎвЂљРЎвЂЎР ВµРЎвЂљРЎвЂ№": "Отчеты",
    "РџСѓРЅРєС‚С‹ Р Р†РЎР‚Р ВµР Т‘Р Р…Р С•РЎРѓРЎвЂљР С‘": "Пункты вредности",
    "Р“РёРЅРµРєРѕР»РѕРі": "Гинеколог",
    "Р РЋРЎвЂљР С•Р СР В°РЎвЂљР С•Р В»Р С•Р С–": "Стоматолог",
    "Р вЂќР ВµРЎР‚Р СР В°РЎвЂљР С•Р В»Р С•Р С–": "Дерматолог",
    "Р СњР ВµР Р†РЎР‚Р С•Р В»Р С•Р С–": "Невролог",
    "Р ТђР С‘РЎР‚РЎС“РЎР‚Р С–": "Хирург",
    "Р С›РЎвЂљР С•Р В»Р В°РЎР‚Р С‘Р Р…Р С–Р С•Р В»Р С•Р С–": "Отоларинголог",
    "Р С›РЎвЂћРЎвЂљР В°Р В»РЎРЉР СР С•Р В»Р С•Р С–": "Офтальмолог",
    "Р СћР ВµРЎР‚Р В°Р С—Р ВµР Р†РЎвЂљ": "Терапевт",
    "Р СџРЎРѓР С‘РЎвЂ¦Р С‘Р В°РЎвЂљРЎР‚": "Психиатр",
    "Р ВР Р…РЎвЂћР ВµР С”РЎвЂ Р С‘Р С•Р Р…Р С‘РЎРѓРЎвЂљ": "Инфекционист",
    "Р В¤РЎвЂљР С‘Р В·Р С‘Р В°РЎвЂљРЎР‚": "Фтизиатр",
    "Р Р€Р В·Р С‘РЎРѓРЎвЂљ": "Узист",
    "Р СџРЎР‚Р ВµР Т‘РЎРѓР ВµР Т‘Р В°РЎвЂљР ВµР В»РЎРЉ": "Председатель",
    "Р В¤Р ВР С›": "ФИО",
    "Р вЂќР В°РЎвЂљР В° РЎР‚Р С•Р В¶Р Т‘Р ВµР Р…Р С‘РЎРЏ": "Дата рождения",
    "Р В Р ВµР С–Р С‘РЎРѓРЎвЂљРЎР‚Р В°РЎвЂ Р С‘РЎРЏ": "Регистрация",
    "Р С™Р В°РЎвЂљР ВµР С–Р С•РЎР‚Р С‘Р С‘ Рё РЎС“РЎРѓР В»Р С•Р Р†Р С‘РЎРЏ Р Т‘Р С•Р С—РЎС“РЎРѓР С”Р В°": "Категории и условия допуска",
    "Р СџРЎР‚Р С‘Р СР ВµРЎвЂЎР В°Р Р…Р С‘РЎРЏ": "Примечания",
    "Р вЂќР В°РЎвЂљР В° Р С•Р В±РЎР‚Р В°РЎвЂ°Р ВµР Р…Р С‘РЎРЏ": "Дата обращения",
    "Р СњР С•Р СР ВµРЎР‚ Р С”Р В°РЎР‚РЎвЂљРЎвЂ№": "Номер карты",
    "РћСЂРіР°РЅРёР·Р°С†РёСЏ": "Организация",
    "Р СљР С™Р вЂ10": "МКБ10",
    "Р В Р ВµР В°Р В»РЎРЉР Р…Р В°РЎРЏ Р Т‘Р В°РЎвЂљР В°": "Реальная дата",
    "Р С—Р С•Р С‘РЎРѓР С”": "поиск",
    "Р вЂќР С•Р В±Р В°Р Р†Р С‘РЎвЂљРЎРЉ": "Добавить",
    "Р ВР В·Р СР ВµР Р…Р С‘РЎвЂљРЎРЉ": "Изменить",
    "Р С›РЎвЂљР С”РЎР‚РЎвЂ№РЎвЂљРЎРЉ РЎвЂћР С•РЎР‚Р СРЎС“": "Открыть форму",
    "Р В¤Р С•РЎР‚Р СРЎвЂ№ Р Р…Р ВµРЎвЂљ": "Формы нет",
    "Р ВР Р…РЎвЂћР С•РЎР‚Р СР В°РЎвЂ Р С‘РЎРЏ Р С• РєР»РёРµРЅС‚Рµ": "Информация о клиенте",
    "Р С™Р В°РЎР‚РЎвЂљР С•РЎвЂЎР С”Р С‘ Р Р†РЎР‚Р В°РЎвЂЎР ВµР в„–": "Карточки врачей",
    "Р Р€РЎРѓР В»РЎС“Р С–Р С‘ РЅРµ Р Р†РЎвЂ№Р В±РЎР‚Р В°Р Р…РЎвЂ№": "Услуги не выбраны",
    "Р вЂ™Р С•Р В·Р СР С•Р В¶Р Р…РЎвЂ№Р Вµ Р Т‘РЎС“Р В±Р В»Р С‘": "Возможные дубли",
    "Р СџР С• РЎвЂљР ВµР С”РЎС“РЎвЂ°Р ВµР СРЎС“ РЎвЂћР С‘Р В»РЎРЉРЎвЂљРЎР‚РЎС“ РєР»РёРµРЅС‚РѕРІ РЅРµ Р Р…Р В°Р в„–Р Т‘Р ВµР Р…Р С•": "Введите фамилию, телефон, дату рождения или документ. Без поиска список не грузится специально, чтобы база работала быстро.",
    "Р вЂ™РЎвЂ№Р В±Р ВµРЎР‚Р С‘ РєР»РёРµРЅС‚Р° РёР· РЎРѓР С—Р С‘РЎРѓР С”Р В° РЎРѓР Р†Р ВµРЎР‚РЎвЂ¦РЎС“": "Сначала найди клиента через строку поиска. После выбора тут появятся карточка клиента, кнопка изменения, услуги и карточки врачей.",
    "в„–": "№",
    "В·": "·",
  };

const _repairDemoTextRegex = new RegExp(
  Object.keys(_repairDemoTextMap).map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"),
  "g",
);

function repairDemoText(value) {
  const str = String(value ?? "");
  if (!str) return str;
  return str.replace(_repairDemoTextRegex, (m) => _repairDemoTextMap[m] ?? m);
}

function decodeLatin1Utf8Mojibake(value) {
  const str = String(value ?? "");
  if (!str || Array.from(str).some((char) => char.charCodeAt(0) > 255)) return str;
  try {
    return decodeURIComponent(
      Array.from(str)
        .map((char) => `%${char.charCodeAt(0).toString(16).padStart(2, "0")}`)
        .join(""),
    );
  } catch (error) {
    return str;
  }
}

function normalizeSearchTextWithRepairs(value) {
  const raw = String(value ?? "");
  const decoded = decodeLatin1Utf8Mojibake(raw);
  return [raw, repairDemoText(raw), decoded, repairDemoText(decoded)]
    .join(" ")
    .toLowerCase();
}

function loadPersistedDemoState() {
  try {
    const raw = window.localStorage?.getItem(DEMO_STORAGE_KEY);
    const saved = raw ? JSON.parse(raw) : null;
    if (saved && typeof saved === "object" && Object.hasOwn(saved, "auth")) {
      delete saved.auth;
      window.localStorage?.setItem(DEMO_STORAGE_KEY, JSON.stringify(saved));
    }
    return saved;
  } catch (error) {
    console.warn("Не удалось прочитать сохранение демки", error);
    return null;
  }
}

// Сессия живет только в памяти открытой страницы: ни localStorage, ни
// sessionStorage. Браузер восстанавливает sessionStorage вместе с вкладками
// ("продолжить с того же места", Ctrl+Shift+T, перезапуск после перезагрузки
// Windows), поэтому закрытие браузера из программы не выводило. Отметка "вкладка
// жива" тоже не спасала: закрыть и тут же открыть браузер укладывается в те же
// секунды, что и обычная перезагрузка страницы, а отличить одно от другого
// браузер не дает. Теперь любая загрузка страницы начинается с экрана входа, а
// сохраненные данные и выбранный клиент остаются на месте.
function createEmptyAuth() {
  return {
    accessToken: "",
    userId: null,
    userName: "",
    roleCode: "",
    roleName: "",
    centerName: "",
    centerNames: [],
    allCenters: false,
  };
}

function clearPersistedAuth() {
  try {
    LEGACY_AUTH_STORAGE_KEYS.forEach((key) => {
      window.sessionStorage?.removeItem(key);
      window.localStorage?.removeItem(key);
    });
  } catch (error) {
    console.warn("Не удалось очистить сохраненную сессию", error);
  }
}

function resetAuthForNewPageLoad() {
  clearPersistedAuth();
  appState.auth = createEmptyAuth();
}

let lastAuthActivityAt = Date.now();

function markAuthActivity() {
  lastAuthActivityAt = Date.now();
}

// Простой считаем по часам, а не по тикам таймера: у спящего компьютера и у
// свернутой вкладки таймеры замирают, а время идет.
function startAuthIdleWatch() {
  ["pointerdown", "keydown", "wheel", "touchstart"].forEach((eventName) => {
    window.addEventListener(eventName, markAuthActivity, { capture: true, passive: true });
  });
  window.setInterval(() => {
    if (!appState.auth?.accessToken) {
      markAuthActivity();
      return;
    }
    if (Date.now() - lastAuthActivityAt < AUTH_IDLE_TIMEOUT_MS) return;
    signOutDemoStaff({ message: "Программа два часа была без работы. Войдите заново." });
  }, AUTH_IDLE_CHECK_INTERVAL_MS);
}

// Сервер отвечает 401, когда токен обесценен завершением всех сеансов. Без этой
// обработки сотрудник остался бы на рабочем экране и видел только ошибки запросов.
function handleSessionEndedByServer() {
  if (!appState.auth.accessToken) return;
  signOutDemoStaff({ message: "Сеанс завершен администратором. Войдите заново." });
}

function applyDefaultDoctorDirectory() {
  if (!data.doctorDirectory || typeof data.doctorDirectory !== "object") {
    data.doctorDirectory = {};
  }
  // Это врачи первого медцентра. Остальные заводят своих, и подставлять им
  // чужие ФИО нельзя — до ответа сервера у них пустой справочник.
  if (getWorkspaceCenterName() !== WORKSPACE_CENTER_NAMES[0]) return;
  Object.entries(DEFAULT_DOCTOR_DIRECTORY).forEach(([roleId, doctorName]) => {
    if (!String(data.doctorDirectory[roleId] || "").trim()) {
      data.doctorDirectory[roleId] = doctorName;
    }
  });
  // Кладём и в кэш по медцентрам: без backend оператор, переключившись в другой
  // центр и обратно, читал бы пустой кэш и потерял бы эти ФИО до ответа сервера.
  cacheDoctorDirectoryForCurrentCenter();
}

// Кэш справочника врачей на диске разложен по медцентрам.
function readCachedDoctorDirectory(centerName) {
  const cached = data.doctorDirectoryByCenter?.[centerName];
  return cached && typeof cached === "object" ? { ...cached } : {};
}

function cacheDoctorDirectoryForCurrentCenter() {
  if (!data.doctorDirectoryByCenter || typeof data.doctorDirectoryByCenter !== "object") {
    data.doctorDirectoryByCenter = {};
  }
  data.doctorDirectoryByCenter[getWorkspaceCenterName()] = { ...(data.doctorDirectory || {}) };
}

// Заменяет в сохранении прежние названия центров на нынешние. Без этого вкладка
// регистратора второго центра после обновления тихо переключилась бы на первый.
function renameLegacyCentersInSavedState(saved) {
  const renameCenter = (name) => (Object.hasOwn(LEGACY_CENTER_NAMES, name) ? LEGACY_CENTER_NAMES[name] : name);
  const renameCenterField = (record) => {
    if (record && typeof record === "object" && typeof record.center === "string") {
      record.center = renameCenter(record.center);
    }
  };

  if (saved.appState && typeof saved.appState === "object") {
    saved.appState.centerFilter = renameCenter(saved.appState.centerFilter);
  }
  [saved.createdClients, saved.visits].forEach((records) => {
    if (Array.isArray(records)) records.forEach(renameCenterField);
  });
  if (saved.clientOverrides && typeof saved.clientOverrides === "object") {
    Object.values(saved.clientOverrides).forEach(renameCenterField);
  }

  const directories = saved.doctorDirectoryByCenter;
  if (directories && typeof directories === "object") {
    Object.entries(LEGACY_CENTER_NAMES).forEach(([legacyName, name]) => {
      if (!Object.hasOwn(directories, legacyName)) return;
      if (!Object.hasOwn(directories, name)) directories[name] = directories[legacyName];
      delete directories[legacyName];
    });
  }
}

function applyPersistedDemoState() {
  resetAuthForNewPageLoad();

  const saved = loadPersistedDemoState();
  if (!saved || typeof saved !== "object") {
    appState.page = appState.auth.accessToken ? "dashboard" : "start";
    applyDefaultDoctorDirectory();
    return;
  }
  renameLegacyCentersInSavedState(saved);

  data.clientOverrides = saved.clientOverrides && typeof saved.clientOverrides === "object"
    ? saved.clientOverrides
    : {};
  data.doctorDirectoryByCenter =
    saved.doctorDirectoryByCenter && typeof saved.doctorDirectoryByCenter === "object"
      ? saved.doctorDirectoryByCenter
      : {};
  data.lastCreatedStaffUser = saved.lastCreatedStaffUser && typeof saved.lastCreatedStaffUser === "object"
    ? saved.lastCreatedStaffUser
    : null;

  Object.values(data.clientOverrides).forEach((clientPatch) => {
    const existing = data.clients.find((client) => String(client.id) === String(clientPatch.id));
    if (existing) Object.assign(existing, clientPatch);
  });

  if (Array.isArray(saved.createdClients)) {
    saved.createdClients
      .filter((client) => !data.clients.some((item) => String(item.id) === String(client.id)))
      .reverse()
      .forEach((client) => data.clients.unshift(client));
  }

  if (Array.isArray(saved.structuredServices) && Array.isArray(structuredServices)) {
    const normalizedSavedServices = saved.structuredServices.map((service) => ({
      ...service,
      doctorRoleIds: normalizeDoctorRoleIds(service.doctorRoleIds),
    }));
    structuredServices.splice(0, structuredServices.length, ...normalizedSavedServices);
    data.servicesDirty = true;
    refreshServiceCatalog();
  }

  if (Array.isArray(saved.mkb10History)) data.mkb10History = saved.mkb10History;
  if (Array.isArray(saved.visits)) {
    data.visits = saved.visits;
  }
  if (saved.activeVisitId) appState.activeVisitId = saved.activeVisitId;

  const savedAppState = saved.appState && typeof saved.appState === "object" ? saved.appState : {};
  if (!appState.auth.accessToken) {
    appState.page = "start";
  } else {
    appState.page = isRestorablePage(savedAppState.page) ? savedAppState.page : "dashboard";
  }
  if (savedAppState.selectedClientId !== undefined && savedAppState.selectedClientId !== null) {
    appState.selectedClientId = savedAppState.selectedClientId;
  }
  if (WORKSPACE_CENTER_NAMES.includes(savedAppState.centerFilter)) {
    appState.centerFilter = savedAppState.centerFilter;
  }
  // Только теперь известно, в каком медцентре работает оператор, — берём его
  // справочник врачей, а не первого попавшегося центра.
  data.doctorDirectory = readCachedDoctorDirectory(getWorkspaceCenterName());
  applyDefaultDoctorDirectory();
  appState.clientSearch = "";
  appState.clientPeriodFilterApplied = savedAppState.clientPeriodFilterApplied === true;
  if (appState.clientPeriodFilterApplied) {
    if (typeof savedAppState.clientEncounterDate === "string") appState.clientEncounterDate = savedAppState.clientEncounterDate;
    if (typeof savedAppState.clientEncounterDateFrom === "string") {
      appState.clientEncounterDateFrom = savedAppState.clientEncounterDateFrom;
    }
    if (typeof savedAppState.clientEncounterDateTo === "string") {
      appState.clientEncounterDateTo = savedAppState.clientEncounterDateTo;
    }
    if (appState.clientEncounterDate && !appState.clientEncounterDateFrom && !appState.clientEncounterDateTo) {
      appState.clientEncounterDateFrom = appState.clientEncounterDate;
      appState.clientEncounterDateTo = appState.clientEncounterDate;
    }
  } else {
    appState.clientEncounterDate = "";
    appState.clientEncounterDateFrom = "";
    appState.clientEncounterDateTo = "";
  }
  appState.clientServiceFilter = /^\d+$/.test(String(savedAppState.clientServiceFilter || ""))
    ? String(savedAppState.clientServiceFilter)
    : "";
  if (Number.isFinite(savedAppState.dashboardPage) && savedAppState.dashboardPage > 0) {
    appState.dashboardPage = savedAppState.dashboardPage;
  }
  if (typeof savedAppState.serviceGroupFilter === "string") appState.serviceGroupFilter = savedAppState.serviceGroupFilter;
  if (typeof savedAppState.visitServiceGroupFilter === "string") {
    appState.visitServiceGroupFilter = savedAppState.visitServiceGroupFilter;
  }
  if (typeof savedAppState.visitServiceSearch === "string") appState.visitServiceSearch = savedAppState.visitServiceSearch;
  if (typeof savedAppState.cashDateFrom === "string" && savedAppState.cashDateFrom) {
    appState.cashDateFrom = savedAppState.cashDateFrom;
  }
  if (typeof savedAppState.cashDateTo === "string" && savedAppState.cashDateTo) {
    appState.cashDateTo = savedAppState.cashDateTo;
  }
  if (typeof savedAppState.reportDateFrom === "string" && savedAppState.reportDateFrom) {
    appState.reportDateFrom = savedAppState.reportDateFrom;
  }
  if (typeof savedAppState.reportDateTo === "string" && savedAppState.reportDateTo) {
    appState.reportDateTo = savedAppState.reportDateTo;
  }
  if (typeof savedAppState.calendarFilter === "string" && savedAppState.calendarFilter) {
    appState.calendarFilter = savedAppState.calendarFilter;
  }
  if (typeof savedAppState.calendarServiceGroupFilter === "string") {
    appState.calendarServiceGroupFilter = savedAppState.calendarServiceGroupFilter;
  }
  if (typeof savedAppState.blanksTab === "string" && savedAppState.blanksTab) {
    appState.blanksTab = savedAppState.blanksTab;
  }
  if (typeof savedAppState.blanksFormOpen === "boolean") {
    appState.blanksFormOpen = savedAppState.blanksFormOpen;
  }
  if (typeof savedAppState.blanksFilterStatus === "string" && savedAppState.blanksFilterStatus) {
    appState.blanksFilterStatus = savedAppState.blanksFilterStatus;
  }
  if (typeof savedAppState.blanksFilterBatchId === "string" && savedAppState.blanksFilterBatchId) {
    appState.blanksFilterBatchId = savedAppState.blanksFilterBatchId;
  }
  if (typeof savedAppState.blanksFilterType === "string" && savedAppState.blanksFilterType) {
    appState.blanksFilterType = savedAppState.blanksFilterType;
  }
  if (Number.isFinite(savedAppState.blanksFormsPage) && savedAppState.blanksFormsPage > 0) {
    appState.blanksFormsPage = savedAppState.blanksFormsPage;
  }
  if (typeof savedAppState.blanksSearch === "string") {
    appState.blanksSearch = savedAppState.blanksSearch;
  }
  if (savedAppState.restoreInputId !== undefined) appState.restoreInputId = savedAppState.restoreInputId;
  if (savedAppState.selectedEncounterId !== undefined) appState.selectedEncounterId = savedAppState.selectedEncounterId;
  if (savedAppState.activeVisitId !== undefined) appState.activeVisitId = savedAppState.activeVisitId;
  appState.doctorExamModal = {
    isOpen: false,
    clientId: null,
    visitId: null,
    doctorRoleId: null,
  };
  applyDefaultDoctorDirectory();
}

function persistDemoState() {
  try {
    const selectedClient = getSelectedClient();
    const activeVisit = selectedClient ? getCurrentVisitForClient(selectedClient.id) : null;
    window.localStorage?.setItem(
      SELECTION_STORAGE_KEY,
      JSON.stringify({
        selectedClientId: selectedClient?.backendId || selectedClient?.id || null,
        activeEncounterId: activeVisit?.backendId || null,
        clientSearch: "",
        savedAt: new Date().toISOString(),
      }),
    );
  } catch (error) {
    console.warn("Failed to persist workplace selection", error);
  }
  try {
    const payload = {
      createdClients: data.clients.filter((client) => client.__demoCreated),
      clientOverrides: data.clientOverrides || {},
      doctorDirectoryByCenter: data.doctorDirectoryByCenter || {},
      visits: getPersistableVisits(),
      mkb10History: data.mkb10History || [],
      activeVisitId: appState.activeVisitId,
      lastCreatedStaffUser: data.lastCreatedStaffUser || null,
      appState: {
        page: appState.page,
        selectedClientId: appState.selectedClientId,
        centerFilter: appState.centerFilter,
        clientSearch: "",
        clientEncounterDate: appState.clientEncounterDate,
        clientEncounterDateFrom: appState.clientEncounterDateFrom,
        clientEncounterDateTo: appState.clientEncounterDateTo,
        clientPeriodFilterApplied: appState.clientPeriodFilterApplied,
        clientServiceFilter: appState.clientServiceFilter,
        dashboardPage: appState.dashboardPage,
        serviceGroupFilter: appState.serviceGroupFilter,
        visitServiceGroupFilter: appState.visitServiceGroupFilter,
        visitServiceSearch: appState.visitServiceSearch,
        cashDateFrom: appState.cashDateFrom,
        cashDateTo: appState.cashDateTo,
        reportDateFrom: appState.reportDateFrom,
        reportDateTo: appState.reportDateTo,
        calendarFilter: appState.calendarFilter,
        calendarServiceGroupFilter: appState.calendarServiceGroupFilter,
        blanksTab: appState.blanksTab,
        blanksFormOpen: appState.blanksFormOpen,
        blanksFilterStatus: appState.blanksFilterStatus,
        blanksFilterBatchId: appState.blanksFilterBatchId,
        blanksFilterType: appState.blanksFilterType,
        blanksFormsPage: appState.blanksFormsPage,
        blanksSearch: appState.blanksSearch,
        restoreInputId: appState.restoreInputId,
        selectedEncounterId: appState.selectedEncounterId,
        activeVisitId: appState.activeVisitId,
        doctorExamModal: appState.doctorExamModal,
      },
      structuredServices: data.servicesDirty ? structuredServices : undefined,
      savedAt: new Date().toISOString(),
    };

    try {
      window.localStorage?.setItem(DEMO_STORAGE_KEY, JSON.stringify(payload));
    } catch (error) {
      // Обращения и история МКБ занимают больше всего места: если лимит браузера
      // исчерпан, сохраняем хотя бы настройки рабочего места.
      console.warn("Не удалось сохранить демо-данные целиком", error);
      window.localStorage?.setItem(
        DEMO_STORAGE_KEY,
        JSON.stringify({ ...payload, visits: [], mkb10History: [] }),
      );
      showToast("Лимит браузера исчерпан: история обращений не сохраняется локально");
    }
  } catch (error) {
    console.warn("Не удалось сохранить демо-данные", error);
    showToast("Не удалось сохранить демо-данные: лимит браузера");
  }
}

function getPersistableVisits() {
  ensureVisitsStore();
  return data.visits.map((visit) => {
    const {
      __backendSyncPromise,
      __backendSyncing,
      ...persistableVisit
    } = visit;
    return persistableVisit;
  });
}

function markClientChanged(client, isCreated = false) {
  if (!client) return;
  if (isCreated) client.__demoCreated = true;
  data.clientOverrides = data.clientOverrides || {};
  data.clientOverrides[client.id] = { ...client };
  persistDemoState();
}

function refreshServiceCatalog() {
  // Старое сохранение браузера может вернуть СЭМД-196 в ВУ даже при исправленном API.
  structuredServices.forEach(normalizeSemd196ServiceGroup);
  data.serverServices.forEach(normalizeSemd196ServiceGroup);
  const source = data.serverServicesLoaded ? data.serverServices : [];
  data.serviceCatalog = source
    .filter((service) => service.isActive !== false)
    .slice()
    .map((service) => service.name);
}

function markServicesChanged() {
  data.servicesDirty = true;
  refreshServiceCatalog();
  persistDemoState();
}

function loadColumnWidths() {
  try {
    const raw = window.localStorage?.getItem(COLUMN_WIDTHS_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    window.__columnWidths = parsed && typeof parsed === "object" ? parsed : {};
  } catch (error) {
    console.warn("Не удалось прочитать ширину колонок", error);
    window.__columnWidths = {};
  }
}

function persistColumnWidths() {
  try {
    window.localStorage?.setItem(COLUMN_WIDTHS_STORAGE_KEY, JSON.stringify(window.__columnWidths || {}));
  } catch (error) {
    console.warn("Не удалось сохранить ширину колонок", error);
  }
}

function ensureVisitsStore() {
  if (!data.visits) data.visits = [];
  if (!data.documents) data.documents = [];
  if (!data.doctorExams) data.doctorExams = [];
}

function generateId(prefix = "id") {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 100000)}`;
}
function rememberMkb10Value(value) {
  const normalized = String(value || "").trim().toUpperCase();
  if (!normalized) return;

  if (!Array.isArray(data.mkb10History)) {
    data.mkb10History = [];
  }

  if (!data.mkb10History.includes(normalized)) {
    data.mkb10History.push(normalized);
    data.mkb10History.sort((a, b) => a.localeCompare(b, "ru"));
  }
}

function getDoctorTemplates() {
  return Array.isArray(window.doctorTemplates) ? window.doctorTemplates : [];
}

function getDoctorTemplate(doctorRoleId) {
  return getDoctorTemplates().find((item) => item.id === doctorRoleId) || null;
}

let _clientPoolCache = null;

function getClientIdentityKey(client) {
  const key = client?.backendId || client?.id;
  return key === undefined || key === null || key === "" ? "" : String(key);
}

function pinDashboardClient(client) {
  const key = getClientIdentityKey(client);
  if (!key) return;
  data.dashboardPinnedClientIds.add(key);
}

function clearDashboardPinnedClients() {
  data.dashboardPinnedClientIds.clear();
}

function getDashboardPinnedClients() {
  if (!data.dashboardPinnedClientIds.size) return [];
  const pinnedClients = [];
  const seen = new Set();
  [...(data.clients || []), ...(data.backendClients || [])].forEach((client) => {
    const key = getClientIdentityKey(client);
    if (!key || !data.dashboardPinnedClientIds.has(key) || seen.has(key)) return;
    seen.add(key);
    pinnedClients.push(client);
  });
  return pinnedClients;
}

function mergeDashboardPinnedClients(clients = []) {
  const seen = new Set(clients.map(getClientIdentityKey).filter(Boolean));
  const pinnedClients = getDashboardPinnedClients().filter((client) => {
    const key = getClientIdentityKey(client);
    return key && !seen.has(key);
  });
  return [...pinnedClients, ...clients];
}

function getClientPool() {
  if (_clientPoolCache) return _clientPoolCache;
  const sourceClients = [...(data.clients || []), ...(data.backendClients || [])];
  const uniqueClients = [];
  const seen = new Set();

  sourceClients.forEach((client) => {
    const key = String(client?.backendId || client?.id || "");
    if (!key || seen.has(key)) return;
    seen.add(key);
    uniqueClients.push(client);
  });

  _clientPoolCache = uniqueClients;
  return uniqueClients;
}

function invalidateClientPool() {
  _clientPoolCache = null;
}

function getSelectedClient() {
  return getClientPool().find((client) => String(client.id) === String(appState.selectedClientId)) || null;
}

function getServiceByName(name) {
  return data.serverServices.find((service) => service.name === name) || null;
}

function getServiceById(serviceId) {
  return data.serverServices.find((service) => String(service.backendId || service.id) === String(serviceId)) || null;
}

function getServiceToken(service) {
  return String(service?.backendId || service?.id || "");
}

function getSelectedVisitServiceIds(visit) {
  if (!visit) return [];
  if (Array.isArray(visit.serviceIds) && visit.serviceIds.length) {
    return Array.from(
      new Set(
        visit.serviceIds
          .map((id) => String(id))
          .filter(Boolean),
      ),
    );
  }
  return Array.from(
    new Set(
      (visit.serviceNames || [])
        .map((name) => getServerServiceByName(name))
        .filter(Boolean)
        .map((service) => getServiceToken(service))
        .filter(Boolean),
    ),
  );
}

function getVisitServiceDetails(visit) {
  if (!visit || !visit.serviceDetails || typeof visit.serviceDetails !== "object") return {};
  return visit.serviceDetails;
}

function getSortedServiceGroups() {
  return serviceGroups
    .filter((group) => group.isActive !== false)
    .slice()
    .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));
}

function getSortedServices() {
  const source = data.serverServicesLoaded ? data.serverServices : [];
  return source
    .filter((service) => service.isActive !== false)
    .slice();
}

function calculateVisitAmount(serviceNames = []) {
  return serviceNames.reduce((total, name) => total + Number(getServiceByName(name)?.price || 0), 0);
}

function calculateVisitAmountByIds(serviceIds = [], serviceDetails = {}) {
  return serviceIds.reduce((total, serviceId) => {
    const service = getServiceById(serviceId);
    const detail = serviceDetails[String(serviceId)] || {};
    const price = Number(detail.unitPrice ?? service?.price ?? 0);
    return total + price;
  }, 0);
}

// Цена услуги по «Услугам», без того, что оператор вписал в обращение. У водительской
// справки цена зависит от категорий, а при лишении прав это цена «Водительской после
// лишения» — те же правила, что подставляют цену в карточке клиента.
function getServiceCatalogPrice(service, detail = {}) {
  if (!service) return null;
  const normalizedName = String(service.name || "").trim().toLowerCase();
  const isRevocationService = typeof LICENSE_REVOCATION_SERVICE_NAMES !== "undefined"
    && LICENSE_REVOCATION_SERVICE_NAMES.includes(normalizedName);
  if (isDriverService(service) && !isRevocationService) {
    if (detail.licenseRevoked && typeof getLicenseRevocationPrice === "function") {
      return Number(getLicenseRevocationPrice());
    }
    const categories = normalizeDriverCategories(detail.categories || []);
    if (categories.length) return getDriverCategoryPrice(categories);
  }
  return Number(service.price || 0);
}

// Сумма обращения по прайсу. null — посчитать нельзя (услуги не загружены или
// какой-то услуги нет в справочнике), тогда сумму в журнале не подсвечиваем.
function calculateVisitCatalogAmount(serviceIds = [], serviceDetails = {}) {
  if (!serviceIds.length) return null;
  let total = 0;
  for (const serviceId of serviceIds) {
    const service = getServiceById(serviceId);
    if (!service) return null;
    total += getServiceCatalogPrice(service, serviceDetails[String(serviceId)] || {});
  }
  return roundMoney(total);
}

// Столбец «Сумма» журнала: сколько оператор указал в обращении. Красным, когда
// сумма не совпадает с ценой услуг по прайсу (например, водительская 4000 ₽, а
// оператор поставил 2000 ₽).
function getDashboardAmountMark(amount, catalogAmount) {
  if (amount === null || amount === undefined || amount === "") return null;
  const value = roundMoney(amount);
  if (!Number.isFinite(value)) return null;
  const mismatch = catalogAmount !== null && catalogAmount !== undefined
    && Math.abs(value - roundMoney(catalogAmount)) >= 0.01;
  return { value, catalogAmount: catalogAmount ?? null, mismatch };
}

function formatRubles(value) {
  return `${Number(value || 0).toLocaleString("ru-RU")} ₽`;
}

function renderDashboardAmountCell(mark) {
  if (!mark) return '<span class="dashboard-amount"></span>';
  const title = mark.mismatch
    ? `Указано ${formatRubles(mark.value)}, по прайсу ${formatRubles(mark.catalogAmount)}`
    : mark.catalogAmount !== null
      ? "Совпадает с ценой по прайсу"
      : "";
  return `<span class="dashboard-amount${mark.mismatch ? " dashboard-amount--mismatch" : ""}" title="${escapeHtml(title)}">${escapeHtml(formatRubles(mark.value))}</span>`;
}

function roundMoney(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function getVisitPaymentTotals(services = [], amount = 0, fallbackPaymentType = "") {
  const totals = services.reduce((result, service) => {
    const label = formatPaymentTypeLabel(service.paymentType);
    const value = Number(service.paidPrice || 0);
    if (label === "нал") {
      result.cash += value;
    } else {
      result.nonCash += value;
    }
    return result;
  }, { cash: 0, nonCash: 0 });

  const normalizedAmount = roundMoney(amount);
  const sourceTotal = roundMoney(totals.cash + totals.nonCash);
  if (Math.abs(sourceTotal - normalizedAmount) < 0.01) {
    return {
      cash: roundMoney(totals.cash),
      nonCash: roundMoney(totals.nonCash),
    };
  }

  if (sourceTotal > 0) {
    const cash = roundMoney((totals.cash / sourceTotal) * normalizedAmount);
    return {
      cash,
      nonCash: roundMoney(normalizedAmount - cash),
    };
  }

  return formatPaymentTypeLabel(fallbackPaymentType) === "нал"
    ? { cash: normalizedAmount, nonCash: 0 }
    : { cash: 0, nonCash: normalizedAmount };
}

function isDriverService(service) {
  const legacyId = Number(service?.legacySourceId ?? service?.legacy_source_id ?? service?.id);
  const normalizedName = String(service?.name || "").trim().toLowerCase();
  return (
    DRIVER_SERVICE_LEGACY_IDS.has(legacyId) ||
    normalizedName.includes("водител") ||
    normalizedName.includes("водительск") ||
    normalizedName.includes("водительского удостовер")
  );
}

function isTractorService(service) {
  return TRACTOR_SERVICE_LEGACY_IDS.has(Number(service?.legacySourceId ?? service?.id));
}

function isGimsService(service) {
  return GIMS_SERVICE_LEGACY_IDS.has(Number(service?.legacySourceId ?? service?.id));
}

function isLmkService(service) {
  return LMK_SERVICE_LEGACY_IDS.has(Number(service?.legacySourceId ?? service?.id));
}

function isProfService(service) {
  return PROF_SERVICE_LEGACY_IDS.has(Number(service?.legacySourceId));
}

function getServiceGroup(service) {
  return serviceGroups.find((group) => String(group.id) === String(service?.groupId || service?.category_id || ""));
}

function isCertificateService(service) {
  const legacyId = Number(service?.legacySourceId ?? service?.legacy_source_id ?? service?.id);
  const group = getServiceGroup(service);
  const groupCode = String(group?.code || "").trim().toLowerCase();
  const groupName = String(group?.name || "").trim().toLowerCase();
  const normalizedName = String(service?.name || "").trim().toLowerCase();
  return (
    CERTIFICATE_SERVICE_LEGACY_IDS.has(legacyId) ||
    groupCode === "legacy-group-7" ||
    groupName === "справки" ||
    normalizedName.includes("справк")
  );
}

function isCertificate086Service(service) {
  return Number(service?.legacySourceId ?? service?.legacy_source_id ?? service?.id) === 12;
}

function isSportService(service) {
  const legacyId = Number(service?.legacySourceId ?? service?.legacy_source_id);
  const normalizedName = String(service?.name || "").trim().toLowerCase();
  return SPORT_SERVICE_LEGACY_IDS.has(legacyId) || SPORT_SERVICE_NAMES.has(normalizedName);
}

function isStandaloneEkgService(service) {
  const legacyId = Number(service?.legacySourceId ?? service?.legacy_source_id);
  const normalizedName = String(service?.name || "").trim().toLowerCase();
  return (
    EKG_SERVICE_LEGACY_IDS.has(legacyId) ||
    (normalizedName.includes("экг") && !normalizedName.includes("спорт"))
  );
}

function isPoolService(service) {
  const legacyId = Number(service?.legacySourceId ?? service?.legacy_source_id ?? service?.id);
  const normalizedName = String(service?.name || "").trim().toLowerCase();
  return POOL_SERVICE_LEGACY_IDS.has(legacyId) || normalizedName.includes("басс");
}

function isChairmanMarkedService(service) {
  return Boolean(service);
}

function getServicesForVisit(visit) {
  return getSelectedVisitServiceIds(visit)
    .map((serviceId) => getServiceById(serviceId))
    .filter(Boolean);
}

function hasDriverAdmissionCategoriesForVisit(visit) {
  if (!visit) return false;
  const client = getClientPool().find((item) => String(item.id) === String(visit.clientId));
  const detail = getDriverDetailFromVisit(visit);
  const hasVisitSpecificServices = getSelectedVisitServiceIds(visit).length > 0 || (visit.serviceNames || []).length > 0;
  const values = [
    detail.categories,
    visit.admissionCategory,
    ...(hasVisitSpecificServices
      ? []
      : [client?.admissionCategory, client?.category, client?.rawApiClient?.admission_category]),
  ];
  return values.some((value) => normalizeDriverCategories(value).length > 0);
}

// Услуги обращения одной строкой: по ней председателю подбирается форма и окно печати.
function getChairmanVisitServiceText(visit) {
  const services = getServicesForVisit(visit);
  const client = visit ? getClientPool().find((item) => String(item.id) === String(visit.clientId)) : getSelectedClient();
  const rawClient = client?.rawApiClient || {};
  const visitServiceNames = Array.isArray(visit?.serviceNames) ? visit.serviceNames : [];
  const rawVisitServiceNames = Array.isArray(visit?.rawApiEncounter?.services) ? visit.rawApiEncounter.services : [];
  const hasVisitSpecificServices = services.length > 0 || visitServiceNames.length > 0 || rawVisitServiceNames.length > 0;
  const serviceText = normalizeSearchTextWithRepairs([
    ...visitServiceNames,
    ...(hasVisitSpecificServices || !Array.isArray(client?.services) ? [] : client.services),
    ...(hasVisitSpecificServices || !Array.isArray(rawClient?.services) ? [] : rawClient.services),
    ...(hasVisitSpecificServices || !Array.isArray(rawClient?.legacy_payload_json?.services) ? [] : rawClient.legacy_payload_json.services),
    ...services.map((service) => service.name),
    ...rawVisitServiceNames,
  ]
    .join(" "));
  return { services, serviceText };
}

function getChairmanFormTypeForVisit(visit) {
  const { services, serviceText } = getChairmanVisitServiceText(visit);

  if (services.some(isDriverService) || serviceText.includes("водител")) return "driver";
  if (services.some(isGimsService) || serviceText.includes("гимс")) return "gims";
  if (services.some(isLmkService) || serviceText.includes("лмк")) return "lmk";
  if (services.some(isProfService) || serviceText.includes("профосмотр") || serviceText.includes("29н")) return "prof";
  if (services.some((service) => isGuardCertificateServiceName(service?.name)) || isGuardCertificateServiceName(serviceText)) return "guard";
  if (services.some(isTractorService) || serviceText.includes("трактор") || serviceText.includes("071")) return "tractor";
  if (serviceText.includes("морск") || serviceText.includes("marine") || serviceText.includes("seafar")) return "marine";
  if (serviceText.includes("гто") || serviceText.includes("1144")) return "gto";
  if (serviceText.includes("басс")) return "pool";
  if (services.some(isSportService) || serviceText.includes("спорт")) return "sport";
  if (services.some(isStandaloneEkgService) || serviceText.includes("экг")) return "ekg";
  if (serviceText.includes("070") || serviceText.includes("путевк")) return "certificate070";
  if (serviceText.includes("072") || serviceText.includes("санатор")) return "certificate072";
  if (serviceText.includes("082") || serviceText.includes("границ")) return "certificate082";
  if (serviceText.includes("086")) return "certificate086";
  if (serviceText.includes("095")) return "certificate095";
  if (
    serviceText.includes("сэмд") ||
    serviceText.includes("сэнд") ||
    serviceText.includes("сэмт") ||
    serviceText.includes("semt") ||
    serviceText.includes("196")
  ) return "semt196";
  if (
    services.some((service) => Number(service?.legacySourceId ?? service?.legacy_source_id ?? service?.id) === 2) ||
    serviceText.includes("001") ||
    serviceText.includes("гсу") ||
    serviceText.includes("госслуж") ||
    /(^|\s)гс($|\s)/.test(serviceText)
  ) return "gsu";
  if (
    services.some((service) => Number(service?.legacySourceId ?? service?.legacy_source_id ?? service?.id) === 11) ||
    serviceText.includes("989") ||
    serviceText.includes("гостайн") ||
    serviceText.includes("гос.тайн") ||
    /(^|\s)гт($|\s)/.test(serviceText)
  ) return "gostaina";
  if (serviceText.includes("342") || serviceText.includes("псих. освид") || serviceText.includes("псих освид")) return "psych342";
  if (serviceText.includes("чод") || serviceText.includes("охран")) return "guard";
  if (services.some(isCertificateService)) return "certificate";
  if (hasDriverAdmissionCategoriesForVisit(visit)) return "driver";
  return "default";
}

// Названия услуг обращения ЛМК, каждое отдельно и в нижнем регистре.
function getChairmanLmkServiceNames(visit) {
  const { services } = getChairmanVisitServiceText(visit);
  const rawNames = [
    ...(Array.isArray(visit?.serviceNames) ? visit.serviceNames : []),
    ...(Array.isArray(visit?.rawApiEncounter?.services) ? visit.rawApiEncounter.services : []),
    ...services.map((service) => service?.name),
  ];
  return rawNames
    .map((name) => normalizeSearchTextWithRepairs(typeof name === "string" ? name : name?.name || ""))
    .filter((name) => name.includes("лмк"));
}

function isLmkCertificateServiceName(name) {
  return name.includes("справк");
}

// В обращении есть услуга «ЛМК справка»: справка печатается на чистом листе А4,
// номерной бланк ей не нужен.
function chairmanVisitHasLmkCertificate(visit) {
  const names = getChairmanLmkServiceNames(visit);
  if (names.length) return names.some(isLmkCertificateServiceName);
  // Услуги записаны только в карточке клиента: ищем по общей строке услуг.
  return /лмк[\s-]*справк|справк\S*\s+лмк/.test(getChairmanVisitServiceText(visit).serviceText);
}

// В обращении есть сама книжка ЛМК (ЛМК-Н, ЛМК-ПР, продление): она печатается
// на типографском бланке с номером. «Фото для ЛМК» книжкой не считается.
function chairmanVisitHasLmkBook(visit) {
  const names = getChairmanLmkServiceNames(visit);
  if (!names.length) return true;
  return names.some((name) => !isLmkCertificateServiceName(name) && !name.includes("фото"));
}

function getChairmanFormConfigForVisit(visit) {
  const type = getChairmanFormTypeForVisit(visit);
  return CHAIRMAN_FORM_CONFIGS[type] || CHAIRMAN_FORM_CONFIGS.default;
}

function getChairmanFormInfo(examOrVisit = null, client = null) {
  const visit = examOrVisit?.visitId
    ? data.visits.find((item) => String(item.id) === String(examOrVisit.visitId))
    : examOrVisit;
  const resolvedClient = client || (visit ? getClientPool().find((item) => String(item.id) === String(visit.clientId)) : getSelectedClient());
  const config = getChairmanFormConfigForVisit(visit);
  const printTemplateType = config.printTemplateType || config.templateType;
  const template = data.documentTemplatesLoaded ? pickDocumentTemplate(printTemplateType, visit, resolvedClient) : null;
  return {
    ...config,
    printTemplateType,
    template,
    templateId: template?.id || null,
    templateName: template?.name || template?.file_name || "",
  };
}

async function openChairmanTemplateFile(examId = null) {
  const exam = examId ? data.doctorExams.find((item) => String(item.id) === String(examId)) : null;
  const client = exam ? getClientPool().find((item) => String(item.id) === String(exam.clientId)) : getSelectedClient();
  if (!data.documentTemplatesLoaded) {
    await loadDocumentTemplatesFromBackend();
  }
  const info = getChairmanFormInfo(exam, client);
  if (!info.templateId) {
    showToast(`Не найден файловый шаблон для формы "${info.label}"`);
    return false;
  }
  try {
    return await openAuthorizedFileUrl(buildTemplateFileUrl(info.templateId, await resolveWorkspaceCenterId()));
  } catch (error) {
    showToast(humanizeApiError(error, "Не удалось открыть шаблон"));
    return false;
  }
}

// Оператор пишет категории и кириллицей («А, Б»), и латиницей. Список повторяет
// алиасы бэкенда (_driver_category_tokens), иначе экран и печать расходятся.
const DRIVER_CATEGORY_ALIASES = {
  "А": "A",
  "Б": "B",
  "В": "B",
  "С": "C",
  "Д": "D",
  "Е": "E",
  "ВЕ": "BE",
  "СЕ": "CE",
  "ДЕ": "DE",
  "1A": "A1",
  "1B": "B1",
  "1C": "C1",
  "1D": "D1",
  "1CE": "C1E",
  "1DE": "D1E",
};

// Открытая категория открывает и свою подкатегорию, и M: отметил оператор B —
// в справке появляются B, B1, M. CE и DE открывают C1E и D1E. Правило повторяет
// _driver_category_tokens.
const DRIVER_CATEGORY_IMPLIED = {
  A: ["A1", "M"],
  B: ["B1", "M"],
  C: ["C1", "M"],
  D: ["D1", "M"],
  CE: ["C1E"],
  DE: ["D1E"],
};

function normalizeDriverCategoryToken(token) {
  const upper = String(token || "").trim().toUpperCase();
  if (!upper) return "";
  const aliased = String(DRIVER_CATEGORY_ALIASES[upper] || upper).toUpperCase();
  return { TM: "Tm", TB: "Tb" }[aliased] || aliased;
}

function normalizeDriverCategories(categories) {
  const source = Array.isArray(categories)
    ? categories
    : String(categories || "")
        .split(/[\s,;/]+/)
        .map((item) => item.trim())
        .filter(Boolean);
  if (!source.length) return [];
  const expanded = new Set(source.map(normalizeDriverCategoryToken).filter(Boolean));
  if (expanded.has("E")) {
    expanded.add("BE");
    expanded.add("CE");
    expanded.add("DE");
  }
  Object.entries(DRIVER_CATEGORY_IMPLIED).forEach(([category, implied]) => {
    if (expanded.has(category)) implied.forEach((item) => expanded.add(item));
  });
  return DRIVER_CATEGORY_OPTIONS.filter((item) => expanded.has(item));
}

// Тракторные категории тоже набирают кириллицей и арабскими цифрами
// («А1», «В, С»). Правило повторяет tractor_category_tokens на бэкенде.
const TRACTOR_CATEGORY_LETTER_ALIASES = { "А": "A", "Б": "B", "В": "B", "С": "C", "Д": "D", "Е": "E", "Ф": "F" };
const TRACTOR_CATEGORY_ALIASES = { A1: "AI", A2: "AII", A3: "AIII", A4: "AIV" };

function normalizeTractorCategoryToken(token) {
  const latin = Array.from(String(token || "").trim().toUpperCase())
    .map((letter) => TRACTOR_CATEGORY_LETTER_ALIASES[letter] || letter)
    .join("");
  return TRACTOR_CATEGORY_ALIASES[latin] || latin;
}

function normalizeTractorCategories(categories) {
  const source = Array.isArray(categories) ? categories : String(categories || "").split(/[\s,;/]+/);
  const selected = new Set(source.map(normalizeTractorCategoryToken).filter(Boolean));
  return TRACTOR_CATEGORY_OPTIONS.filter((category) => selected.has(category));
}

// Цены водительской справки берутся из «Услуг»: базовые категории — услуга
// legacy 29, остальные — legacy 8. Если такой услуги нет в каталоге, остаются
// прежние 3500 и 4000.
const DRIVER_BASE_PRICE_LEGACY_ID = 29;
const DRIVER_ADVANCED_PRICE_LEGACY_ID = 8;

function getDriverCategoryPrice(categories = []) {
  const normalized = normalizeDriverCategories(categories);
  if (!normalized.length) return 0;
  const isBase = normalized.length > 0 && normalized.every((item) => DRIVER_BASE_CATEGORIES.has(item));
  const legacySourceId = isBase ? DRIVER_BASE_PRICE_LEGACY_ID : DRIVER_ADVANCED_PRICE_LEGACY_ID;
  const service = (data.serverServices || []).find((item) => Number(item.legacySourceId) === legacySourceId);
  const catalogPrice = Number(service?.price);
  if (service && Number.isFinite(catalogPrice)) return catalogPrice;
  return isBase ? 3500 : 4000;
}

// Цена по категориям — правило водительской справки. У тракторной своя цена
// в карточке услуги, её пересчитывать по категориям нельзя.
function getVisitDriverServicePrice(service, categories = []) {
  if (!service) return 0;
  return isDriverService(service) ? getDriverCategoryPrice(categories) : Number(service.price || 0);
}

function getDriverRoleCodes(categories = []) {
  const normalized = normalizeDriverCategories(categories);
  if (!normalized.length) return [];
  const extended = normalized.some((category) => ["C", "D", "CE", "DE", "C1", "D1", "C1E", "D1E", "Tm", "Tb"].includes(category));
  return extended ? DRIVER_CATEGORY_ADVANCED_ROLES : DRIVER_CATEGORY_BASE_ROLES;
}

function getTractorRoleCodes(categories = []) {
  const normalized = normalizeTractorCategories(categories);
  if (!normalized.length) return [];
  const extended = normalized.some((category) => TRACTOR_EXTENDED_CATEGORIES.has(category));
  return extended ? TRACTOR_CATEGORY_ADVANCED_ROLES : TRACTOR_CATEGORY_BASE_ROLES;
}

// Панель категорий общая для водительской и тракторной справки, а набор
// категорий, умолчание и врачи у каждой свои.
function getCertificateCategoryOptions(service) {
  return isTractorService(service) ? TRACTOR_CATEGORY_OPTIONS : DRIVER_CATEGORY_OPTIONS;
}

function getCertificateDefaultCategories(service) {
  return (isTractorService(service) ? TRACTOR_DEFAULT_CATEGORIES : DRIVER_DEFAULT_CATEGORIES).slice();
}

function normalizeCertificateCategories(service, categories) {
  return isTractorService(service) ? normalizeTractorCategories(categories) : normalizeDriverCategories(categories);
}

function getCertificateRoleCodes(service, categories = []) {
  return isTractorService(service) ? getTractorRoleCodes(categories) : getDriverRoleCodes(categories);
}

const DRIVER_INDICATION_FIELD_TO_LABEL = {
  indicationManual: "С ручным упр-ем",
  indicationAutomatic: "С автоматич. трансмиссией",
  indicationAcoustic: "Акустич. парковочная система",
  indicationGlasses: "ТС мед. изд. для коррекции зрения",
  indicationHearingAid: "ТС мед. изд. для компенсации потери слуха",
  indicationNoHiring: "Без найма",
  indicationOneYear: "На год",
};

const DRIVER_INDICATION_LABEL_TO_FIELD = Object.fromEntries(
  Object.entries(DRIVER_INDICATION_FIELD_TO_LABEL).map(([key, value]) => [value, key]),
);

const DRIVER_LIMITATION_FIELD_TO_LABEL = {
  restrictionAM: "AM",
  restrictionBBE: "B BE",
  restrictionCCE: "C CE",
  restrictionNoHands: "Без рук",
  restrictionNoLegs: "Без ног",
};

const DRIVER_LIMITATION_LABEL_TO_FIELD = Object.fromEntries(
  Object.entries(DRIVER_LIMITATION_FIELD_TO_LABEL).map(([key, value]) => [value, key]),
);
const DRIVER_LIMITATION_FIELD_ALIASES = {
  restrictionAM: ["Категории A, M, A1, B1"],
  restrictionBBE: ["Категории B, BE, B1", "BBE"],
  restrictionCCE: ["Категории C, CE, D, DE, Tm, Tb, C1, D1, C1E, D1E", "CCE"],
};

function hasDriverLimitationSelection(limitations, fieldKey) {
  const label = DRIVER_LIMITATION_FIELD_TO_LABEL[fieldKey];
  return limitations.includes(label) || (DRIVER_LIMITATION_FIELD_ALIASES[fieldKey] || []).some((alias) => limitations.includes(alias));
}

function collectChairmanDriverCategories(fields = {}) {
  const categories = [];
  if (fields.categoryA) categories.push("A");
  if (fields.categoryB) categories.push("B");
  if (fields.categoryC) categories.push("C");
  if (fields.categoryD) categories.push("D");
  const legacyE = Boolean(fields.categoryE) && !fields.categoryBE && !fields.categoryCE && !fields.categoryDE;
  if (fields.categoryBE || legacyE) categories.push("BE");
  if (fields.categoryCE || legacyE) categories.push("CE");
  if (fields.categoryDE || legacyE) categories.push("DE");
  if (fields.categoryTram) categories.push("Tm");
  if (fields.categoryTrolleybus) categories.push("Tb");
  if (fields.categoryM) categories.push("M");
  if (fields.categoryA1) categories.push("A1");
  if (fields.categoryB1) categories.push("B1");
  if (fields.categoryC1) categories.push("C1");
  if (fields.categoryD1) categories.push("D1");
  if (fields.categoryC1E) categories.push("C1E");
  if (fields.categoryD1E) categories.push("D1E");
  if (fields.categoryTractor) categories.push("tractor");
  if (fields.categoryBoat) categories.push("boat");
  if (fields.categorySailing) categories.push("sailing");
  return categories;
}

// Поля водительских категорий в карточке председателя.
const CHAIRMAN_DRIVER_CATEGORY_FIELD_KEYS = {
  A: "categoryA",
  B: "categoryB",
  C: "categoryC",
  D: "categoryD",
  M: "categoryM",
  A1: "categoryA1",
  B1: "categoryB1",
  C1: "categoryC1",
  D1: "categoryD1",
  CE: "categoryCE",
  DE: "categoryDE",
  C1E: "categoryC1E",
  D1E: "categoryD1E",
};

// Категория A/B/C/D открывает и свою подкатегорию, и M, CE и DE — C1E и D1E, как
// в карточке клиента и при печати. Возвращает поля, которые должны быть отмечены
// из-за уже отмеченных категорий: карточка председателя показывает то же, что
// напечатается. Старая галочка «E» без BE, CE и DE считается отметкой CE и DE.
function getChairmanImpliedCategoryFieldKeys(fields = {}) {
  const implied = new Set();
  const legacyE = Boolean(fields.categoryE) && !fields.categoryBE && !fields.categoryCE && !fields.categoryDE;
  Object.entries(DRIVER_CATEGORY_IMPLIED).forEach(([category, extraCategories]) => {
    const marked = fields[CHAIRMAN_DRIVER_CATEGORY_FIELD_KEYS[category]] || (legacyE && (category === "CE" || category === "DE"));
    if (!marked) return;
    extraCategories.forEach((extra) => implied.add(CHAIRMAN_DRIVER_CATEGORY_FIELD_KEYS[extra]));
  });
  return [...implied];
}

function collectChairmanDriverIndications(fields = {}) {
  return Object.entries(DRIVER_INDICATION_FIELD_TO_LABEL)
    .filter(([fieldKey]) => Boolean(fields[fieldKey]))
    .map(([, label]) => label);
}

function collectChairmanDriverLimitations(fields = {}) {
  return Object.entries(DRIVER_LIMITATION_FIELD_TO_LABEL)
    .filter(([fieldKey]) => Boolean(fields[fieldKey]))
    .map(([, label]) => label);
}

function mergeDriverDetailFlagsIntoChairmanFields(fields = {}, detail = {}) {
  const indications = Array.isArray(detail.indications) ? detail.indications : [];
  const limitations = Array.isArray(detail.limitations) ? detail.limitations : [];
  if (!indications.length && !limitations.length && !Object.hasOwn(detail, "licenseRevoked")) return fields;

  const merged = { ...fields };
  if (Object.hasOwn(detail, "licenseRevoked")) merged.licenseRevoked = Boolean(detail.licenseRevoked);
  Object.entries(DRIVER_INDICATION_FIELD_TO_LABEL).forEach(([field, label]) => {
    if (indications.includes(label)) merged[field] = true;
  });
  if (merged.indicationGlasses) merged.hasGlasses = true;
  if (merged.indicationHearingAid) merged.hasHearingAid = true;
  Object.keys(DRIVER_LIMITATION_FIELD_TO_LABEL).forEach((field) => {
    if (hasDriverLimitationSelection(limitations, field)) merged[field] = true;
  });
  return merged;
}

// В водительской карточке председателя нет колонки «Ограничения»: AM, B BE и
// C CE оператор отмечает в карточке клиента, и председатель берёт их оттуда как
// есть. Слияние выше только добавляет отметки клиента, поэтому без замены снятое
// оператором ограничение так и печаталось бы на обороте справки и уходило в МИАЦ.
const DRIVER_CLIENT_CARD_LIMITATION_FIELDS = ["restrictionAM", "restrictionBBE", "restrictionCCE"];

function carryDriverLimitationsFromDetail(fields = {}, detail = {}) {
  const limitations = detail.limitations;
  if (!Array.isArray(limitations)) return fields;
  const carried = Object.fromEntries(
    DRIVER_CLIENT_CARD_LIMITATION_FIELDS.map((field) => [field, hasDriverLimitationSelection(limitations, field)]),
  );
  return Object.entries(carried).every(([field, value]) => fields[field] === value) ? fields : { ...fields, ...carried };
}

function applyDriverSelectionsToChairmanFields(fields = {}, detail = {}, visit = null) {
  const sourceCategories = Array.isArray(detail.categories) ? detail.categories : [];
  const categories = normalizeDriverCategories(sourceCategories);
  const indications = Array.isArray(detail.indications) ? detail.indications : [];
  const limitations = Array.isArray(detail.limitations) ? detail.limitations : [];
  const hasCategoryOverrides = sourceCategories.length > 0;
  const hasIndicationOverrides = Array.isArray(detail.indications);
  const hasLimitationOverrides = Array.isArray(detail.limitations);
  const indicationFlag = (fieldKey, savedValue) =>
    Boolean(savedValue) ||
    (hasIndicationOverrides && indications.includes(DRIVER_INDICATION_FIELD_TO_LABEL[fieldKey]));
  const limitationFlag = (fieldKey, savedValue) =>
    Boolean(savedValue) ||
    (hasLimitationOverrides && hasDriverLimitationSelection(limitations, fieldKey));

  return {
    ...fields,
    ...(hasCategoryOverrides ? buildTractorCategoryChairmanFields(sourceCategories) : {}),
    serviceNames: Array.isArray(visit?.serviceNames) ? visit.serviceNames.join(", ") : (fields.serviceNames || ""),
    driverCategories: hasCategoryOverrides ? categories.join(", ") : (fields.driverCategories || ""),
    categoryA: hasCategoryOverrides ? categories.includes("A") : Boolean(fields.categoryA),
    categoryB: hasCategoryOverrides ? categories.includes("B") : Boolean(fields.categoryB),
    categoryC: hasCategoryOverrides ? categories.includes("C") : Boolean(fields.categoryC),
    categoryD: hasCategoryOverrides ? categories.includes("D") : Boolean(fields.categoryD),
    categoryBE: hasCategoryOverrides ? categories.includes("BE") : Boolean(fields.categoryBE || fields.categoryE),
    categoryCE: hasCategoryOverrides ? categories.includes("CE") : Boolean(fields.categoryCE || fields.categoryE),
    categoryDE: hasCategoryOverrides ? categories.includes("DE") : Boolean(fields.categoryDE || fields.categoryE),
    categoryTram: hasCategoryOverrides ? categories.includes("Tm") : Boolean(fields.categoryTram),
    categoryTrolleybus: hasCategoryOverrides ? categories.includes("Tb") : Boolean(fields.categoryTrolleybus),
    categoryM: hasCategoryOverrides ? categories.includes("M") : Boolean(fields.categoryM),
    categoryA1: hasCategoryOverrides ? categories.includes("A1") : Boolean(fields.categoryA1),
    categoryB1: hasCategoryOverrides ? categories.includes("B1") : Boolean(fields.categoryB1),
    categoryC1: hasCategoryOverrides ? categories.includes("C1") : Boolean(fields.categoryC1),
    categoryD1: hasCategoryOverrides ? categories.includes("D1") : Boolean(fields.categoryD1),
    categoryC1E: hasCategoryOverrides ? categories.includes("C1E") : Boolean(fields.categoryC1E),
    categoryD1E: hasCategoryOverrides ? categories.includes("D1E") : Boolean(fields.categoryD1E),
    categoryTractor: hasCategoryOverrides ? sourceCategories.includes("tractor") : Boolean(fields.categoryTractor),
    licenseRevoked: Object.hasOwn(detail, "licenseRevoked") ? Boolean(detail.licenseRevoked) : Boolean(fields.licenseRevoked),
    categoryBoat: hasCategoryOverrides ? (sourceCategories.includes("boat") || Boolean(detail.boatFit)) : Boolean(fields.categoryBoat),
    categorySailing: hasCategoryOverrides ? sourceCategories.includes("sailing") : Boolean(fields.categorySailing),
    // Показания и ограничения складываем, а не заменяем: председатель отмечает
    // их в своей карточке, оператор — в карточке клиента. Замена стирала отметку
    // председателя, пока он не закрыл карточку, и оборот печатал «Не Установлено».
    hasGlasses: indicationFlag("indicationGlasses", fields.hasGlasses || fields.indicationGlasses),
    hasHearingAid: indicationFlag("indicationHearingAid", fields.hasHearingAid || fields.indicationHearingAid),
    indicationManual: indicationFlag("indicationManual", fields.indicationManual),
    indicationAutomatic: indicationFlag("indicationAutomatic", fields.indicationAutomatic),
    indicationAcoustic: indicationFlag("indicationAcoustic", fields.indicationAcoustic),
    indicationGlasses: indicationFlag("indicationGlasses", fields.indicationGlasses),
    indicationHearingAid: indicationFlag("indicationHearingAid", fields.indicationHearingAid),
    indicationNoHiring: indicationFlag("indicationNoHiring", fields.indicationNoHiring),
    indicationOneYear: indicationFlag("indicationOneYear", fields.indicationOneYear),
    restrictionAM: limitationFlag("restrictionAM", fields.restrictionAM),
    restrictionBBE: limitationFlag("restrictionBBE", fields.restrictionBBE),
    restrictionCCE: limitationFlag("restrictionCCE", fields.restrictionCCE),
    restrictionNoHands: limitationFlag("restrictionNoHands", fields.restrictionNoHands),
    restrictionNoLegs: limitationFlag("restrictionNoLegs", fields.restrictionNoLegs),
    examDate: fields.examDate || visit?.visitDate || "",
  };
}

function getTractorCategoryFieldKey(category) {
  return `tractorCategory${category}`;
}

function buildTractorCategoryChairmanFields(categories = []) {
  const selected = normalizeTractorCategories(categories);
  return Object.fromEntries(
    TRACTOR_CATEGORY_OPTIONS.map((category) => [getTractorCategoryFieldKey(category), selected.includes(category)]),
  );
}

// Галочки категорий в карточке председателя тракторной справки. В карточке,
// сохранённой до тракторных категорий, их нет: B, C и D берём из её
// водительских галочек — по ним на лицевой стороне печатались невролог и ЛОР.
function getChairmanTractorCategories(fields = {}) {
  const hasTractorFields = TRACTOR_CATEGORY_OPTIONS.some((category) =>
    Object.hasOwn(fields, getTractorCategoryFieldKey(category)),
  );
  if (!hasTractorFields) return normalizeTractorCategories(collectChairmanDriverCategories(fields));
  return TRACTOR_CATEGORY_OPTIONS.filter((category) => Boolean(fields[getTractorCategoryFieldKey(category)]));
}

function getChairmanTractorCategoryChecks(fields = {}) {
  const selected = getChairmanTractorCategories(fields);
  return TRACTOR_CATEGORY_OPTIONS.map((category) => ({
    category,
    fieldKey: getTractorCategoryFieldKey(category),
    checked: selected.includes(category),
  }));
}

function getDriverDetailFromVisit(visit) {
  if (!visit) return {};
  const serviceDetails = getVisitServiceDetails(visit);
  const driverServiceId = getSelectedVisitServiceIds(visit).find((serviceId) => isDriverService(getServiceById(serviceId)) || isTractorService(getServiceById(serviceId)));
  const primaryDetail = driverServiceId ? (serviceDetails[String(driverServiceId)] ||= {}) : {};
  const details = Object.values(serviceDetails).filter((detail) => detail && typeof detail === "object");
  const driverDetails = details.filter((detail) =>
    (Array.isArray(detail.categories) ? detail.categories.length : String(detail.categories || "").trim()) ||
    Array.isArray(detail.indications) ||
    Array.isArray(detail.limitations) ||
    Object.hasOwn(detail, "boatFit") || Object.hasOwn(detail, "licenseRevoked"),
  );
  driverDetails.forEach((detail) => {
    if (detail === primaryDetail) return;
    if (!primaryDetail.categories && detail.categories) primaryDetail.categories = detail.categories;
    if (!Array.isArray(primaryDetail.indications) && Array.isArray(detail.indications)) primaryDetail.indications = detail.indications.slice();
    if (!Array.isArray(primaryDetail.limitations) && Array.isArray(detail.limitations)) primaryDetail.limitations = detail.limitations.slice();
    if (!Object.hasOwn(primaryDetail, "licenseRevoked") && Object.hasOwn(detail, "licenseRevoked")) primaryDetail.licenseRevoked = detail.licenseRevoked;
    if (!Object.hasOwn(primaryDetail, "boatFit") && Object.hasOwn(detail, "boatFit")) primaryDetail.boatFit = detail.boatFit;
  });
  if (driverServiceId) return primaryDetail;
  return driverDetails[0] || {};
}

// «Лишение прав» — одна отметка на обращение: оператор ставит её в карточке
// клиента, председатель — в своей, и обе пишут в данные обращения. Открытая
// карточка председателя показывает то, что записано там, иначе врач видел бы
// устаревшую отметку и при сохранении затирал бы свежую.
function carryLicenseRevocationFromVisit(fields = {}, visit = null) {
  if (!visit) return fields;
  const detail = getDriverDetailFromVisit(visit);
  if (!Object.hasOwn(detail, "licenseRevoked")) return fields;
  const revoked = Boolean(detail.licenseRevoked);
  return Boolean(fields.licenseRevoked) === revoked && Object.hasOwn(fields, "licenseRevoked")
    ? fields
    : { ...fields, licenseRevoked: revoked };
}

function getDoctorRoleCodeById(roleId) {
  return doctorRoles.find((role) => String(role.id) === String(roleId))?.code || null;
}

function getDoctorRoleCodeSetFromService(service, detail = {}, client = null) {
  if (!service) return new Set();
  // Врачей справки назначают её категории, а не список врачей услуги.
  // Тракторная 071у: терапевт, офтальмолог, психиатр и нарколог, на C, D и E
  // добавляются невролог с отоларингологом. Без выбора — все категории.
  if (isTractorService(service)) {
    return new Set([...getTractorRoleCodes(detail.categories || TRACTOR_DEFAULT_CATEGORIES), "chairman"]);
  }
  // Водительская: на А и В — только терапевт с офтальмологом, на С и D
  // добавляются невролог с отоларингологом.
  if (isDriverService(service)) {
    return new Set([...getDriverRoleCodes(normalizeDriverCategories(detail.categories || DRIVER_DEFAULT_CATEGORIES)), "chairman"]);
  }

  const roleCodes = (service.doctorRoleIds || [])
    .map((roleId) => getDoctorRoleCodeById(roleId))
    .filter(Boolean);

  if (getClientSexKey(client) === "male") {
    const gynecologistIndex = roleCodes.indexOf("gynecologist");
    if (gynecologistIndex >= 0) roleCodes.splice(gynecologistIndex, 1);
  }

  if (isChairmanMarkedService(service)) {
    roleCodes.push("chairman");
  }

  return new Set(roleCodes);
}

function isDoctorRoleVisibleForClient(roleCode, client) {
  return !(roleCode === "gynecologist" && getClientSexKey(client) === "male");
}

function getVisitClientForDoctorRules(visit, clientOverride = null) {
  const client = clientOverride || getClientPool().find((item) => String(item.id) === String(visit?.clientId)) || null;
  if (getClientSexKey(client) || !visit?.clientSex) return client;
  return { ...(client || {}), sex: visit.clientSex, gender: visit.clientSex };
}

function getRequiredDoctorRoleCountsForVisit(visit, clientOverride = null) {
  const serviceDetails = getVisitServiceDetails(visit);
  const client = getVisitClientForDoctorRules(visit, clientOverride);
  const suppressedRoles = getSuppressedDoctorRoleCodesForVisit(visit);
  const counts = new Map();
  getSelectedVisitServiceIds(visit).forEach((serviceId) => {
    const service = getServiceById(serviceId);
    const detail = serviceDetails[String(serviceId)] || {};
    getDoctorRoleCodeSetFromService(service, detail, client).forEach((code) => {
      if (suppressedRoles.has(code)) return;
      const current = counts.get(code) || 0;
      counts.set(code, code === "chairman" && isCertificateService(service) ? current + 1 : Math.max(current, 1));
    });
  });
  return counts;
}

function getRequiredDoctorRoleCountsForClient(client, currentVisit = null) {
  const counts = new Map(currentVisit ? getRequiredDoctorRoleCountsForVisit(currentVisit, client) : []);
  if (!client) return counts;

  getVisitsForClient(client.id).forEach((visit) => {
    if (currentVisit && String(visit.id) === String(currentVisit.id)) return;
    if (visit.status === "closed") return;
    const visitCounts = getRequiredDoctorRoleCountsForVisit(visit, client);
    const chairmanCount = Number(visitCounts.get("chairman") || 0);
    if (chairmanCount > 0) {
      counts.set("chairman", Number(counts.get("chairman") || 0) + chairmanCount);
    }
  });

  return counts;
}

function getRequiredDoctorRoleCodesForVisit(visit, clientOverride = null) {
  const serviceDetails = getVisitServiceDetails(visit);
  const client = getVisitClientForDoctorRules(visit, clientOverride);
  const suppressedRoles = getSuppressedDoctorRoleCodesForVisit(visit);
  const result = new Set();
  getSelectedVisitServiceIds(visit).forEach((serviceId) => {
    const service = getServiceById(serviceId);
    const detail = serviceDetails[String(serviceId)] || {};
    getDoctorRoleCodeSetFromService(service, detail, client).forEach((code) => {
      if (!suppressedRoles.has(code)) result.add(code);
    });
  });
  return Array.from(result);
}

function getSuppressedDoctorRoleCodesForVisit(visit) {
  return new Set(
    (Array.isArray(visit?.suppressedDoctorRoleIds) ? visit.suppressedDoctorRoleIds : [])
      .map((roleId) => String(roleId || "").trim())
      .filter(Boolean),
  );
}

function suppressDoctorRoleForVisit(visit, doctorRoleId) {
  const roleId = String(doctorRoleId || "").trim();
  if (!visit || !roleId) return;

  const suppressedRoles = getSuppressedDoctorRoleCodesForVisit(visit);
  suppressedRoles.add(roleId);
  visit.suppressedDoctorRoleIds = Array.from(suppressedRoles);
}

function restoreDoctorRoleForVisit(visit, doctorRoleId) {
  const roleId = String(doctorRoleId || "").trim();
  if (!visit || !roleId || !Array.isArray(visit.suppressedDoctorRoleIds)) return;

  visit.suppressedDoctorRoleIds = visit.suppressedDoctorRoleIds.filter(
    (value) => String(value || "").trim() !== roleId,
  );
  if (!visit.suppressedDoctorRoleIds.length) {
    delete visit.suppressedDoctorRoleIds;
  }
}

function getServerServiceByName(name) {
  return data.serverServices.find((service) => service.name === name) || null;
}

const RU_DATE_FORMAT_OPTIONS = {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  timeZone: "Europe/Moscow",
};

const RU_DATE_TIME_FORMAT_OPTIONS = {
  ...RU_DATE_FORMAT_OPTIONS,
  hour: "2-digit",
  minute: "2-digit",
};

const TIME_ZONE_AWARE_ISO_DATE_TIME_PATTERN =
  /^\d{4}-\d{2}-\d{2}[T\s]+\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i;

function parseTimeZoneAwareIsoDateTime(value) {
  if (!TIME_ZONE_AWARE_ISO_DATE_TIME_PATTERN.test(value)) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatDateTime(value = new Date()) {
  const text = typeof value === "string" ? value.trim() : "";
  const timeZoneAwareDate = parseTimeZoneAwareIsoDateTime(text);
  if (timeZoneAwareDate) {
    return timeZoneAwareDate.toLocaleString("ru-RU", RU_DATE_TIME_FORMAT_OPTIONS);
  }

  const isoDateTimeMatch = text.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T\s]+(\d{1,2}):(\d{2}))?/);
  if (isoDateTimeMatch) {
    const dateText = `${isoDateTimeMatch[3]}.${isoDateTimeMatch[2]}.${isoDateTimeMatch[1]}`;
    return isoDateTimeMatch[4] ? `${dateText}, ${isoDateTimeMatch[4].padStart(2, "0")}:${isoDateTimeMatch[5]}` : dateText;
  }

  const ruDateTimeMatch = text.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2})(?:[,\s]+(\d{1,2}):(\d{2}))?/);
  if (ruDateTimeMatch) {
    const year = ruDateTimeMatch[3].length === 2 ? `20${ruDateTimeMatch[3]}` : ruDateTimeMatch[3];
    const dateText = `${ruDateTimeMatch[1].padStart(2, "0")}.${ruDateTimeMatch[2].padStart(2, "0")}.${year}`;
    return ruDateTimeMatch[4] ? `${dateText}, ${ruDateTimeMatch[4].padStart(2, "0")}:${ruDateTimeMatch[5]}` : dateText;
  }

  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("ru-RU", RU_DATE_TIME_FORMAT_OPTIONS);
}

function extractDisplayTime(value) {
  const text = typeof value === "string" ? value.trim() : "";
  const timeZoneAwareDate = parseTimeZoneAwareIsoDateTime(text);
  if (timeZoneAwareDate) {
    return timeZoneAwareDate.toLocaleTimeString("ru-RU", {
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "Europe/Moscow",
    });
  }

  const isoDateTimeMatch = text.match(/^\d{4}-\d{2}-\d{2}[T\s]+(\d{1,2}):(\d{2})/);
  if (isoDateTimeMatch) return `${isoDateTimeMatch[1].padStart(2, "0")}:${isoDateTimeMatch[2]}`;

  const ruDateTimeMatch = text.match(/^\d{1,2}\.\d{1,2}\.(?:\d{4}|\d{2})[,\s]+(\d{1,2}):(\d{2})/);
  if (ruDateTimeMatch) return `${ruDateTimeMatch[1].padStart(2, "0")}:${ruDateTimeMatch[2]}`;

  if (/^\d{4}-\d{2}-\d{2}$/.test(text) || /^\d{1,2}\.\d{1,2}\.(?:\d{4}|\d{2})$/.test(text)) return "";

  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString("ru-RU", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Moscow",
  });
}

function formatDateTimeWithFallbackTime(value, fallbackTimeValue) {
  const formatted = formatDateTime(value);
  if (!formatted || /,\s*\d{2}:\d{2}$/.test(formatted)) return formatted;

  const fallbackTime = extractDisplayTime(fallbackTimeValue);
  return fallbackTime ? `${formatted}, ${fallbackTime}` : formatted;
}

function formatApiDate(value) {
  if (!value) return "";
  const text = String(value).trim();
  const isoDateMatch = text.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T\s].*)?$/);
  if (isoDateMatch) return `${isoDateMatch[3]}.${isoDateMatch[2]}.${isoDateMatch[1]}`;

  const ruDateMatch = text.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2})/);
  if (ruDateMatch) {
    const year = ruDateMatch[3].length === 2 ? `20${ruDateMatch[3]}` : ruDateMatch[3];
    return `${ruDateMatch[1].padStart(2, "0")}.${ruDateMatch[2].padStart(2, "0")}.${year}`;
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleDateString("ru-RU", RU_DATE_FORMAT_OPTIONS);
}

function joinClientName(client) {
  return [client?.last_name, client?.first_name, client?.middle_name].filter(Boolean).join(" ").trim();
}

function joinDocument(client) {
  const number = [client?.document_series, client?.document_number].filter(Boolean).join(" ").trim();
  return [client?.document_type, number].filter(Boolean).join(" ").trim();
}

function normalizeClientCenterIds(value) {
  if (!Array.isArray(value)) return undefined;
  return value.map(Number).filter((id) => Number.isFinite(id) && id > 0);
}

function mapApiClient(client) {
  const services = Array.isArray(client.services) ? client.services : [];
  const admissionServices = getClientAdmissionServiceNames(client);
  const encounterId = client.encounter_id ?? null;
  const encounterDateText = client.encounter_date || client.encounter_date_text || client.real_date_text || client.created_at || "";
  const encounterTimeSource = client.encounter_created_at || client.latest_encounter_created_at || client.created_at || "";
  const encounterDateTime = formatDateTimeWithFallbackTime(encounterDateText, encounterTimeSource);
  return {
    id: client.id,
    backendId: client.id,
    dashboardRowId: encounterId ? `encounter-${encounterId}` : `client-${client.id}`,
    encounterId,
    encounterStatus: client.encounter_status || "",
    patientNumber: client.patient_number,
    fullName: joinClientName(client) || `Пациент ${client.patient_number || client.id}`,
    birthDate: formatApiDate(client.birth_date),
    sex: client.sex || "",
    gender: client.sex || "",
    phone: client.phone || "",
    centerId: client.center_id ?? null,
    // Центры клиента (не центр обращения): в базах каких центров он лежит. Не
    // известны, пока клиент пришёл без этого поля, — тогда undefined.
    centerIds: normalizeClientCenterIds(client.client_center_ids ?? client.center_ids),
    // У строки без обращения центра нет. Раньше здесь подставлялся «Медцентр 1»,
    // и такой клиент пропадал из журнала всех остальных медцентров.
    center: client.center_name || client.center || "",
    document: joinDocument(client),
    documentType: client.document_type || "",
    documentSeries: client.document_series || "",
    documentNumber: client.document_number || "",
    citizenship: client.citizenship || "",
    arrivalCountry: client.arrival_country || "",
    documentIssuedBy: client.document_issued_by || client.legacy_payload_json?.WhoGive || client.legacy_payload_json?.["qdfMain.WhoGive"] || "",
    documentIssuedDate: formatApiDate(client.document_issued_date),
    snils: client.snils || "",
    email: client.email || "",
    // Примечание карточки клиента важнее комментария визита: иначе таблица показывала
    // чужой текст, когда у клиента уже было обращение.
    note: client.notes || (encounterId !== null ? client.comment || "" : ""),
    lastVisit: encounterDateTime,
    services,
    registration: client.registration_text || client.address_text || "",
    admissionCategory: client.admission_category || "",
    category: resolveAdmissionCategoryValue(client.admission_category, admissionServices, { client }),
    referenceNumber: client.reference_number || "",
    gynecologist: client.doctor_gynecologist || "",
    stomatologist: client.doctor_stomatologist || "",
    dermatologist: client.doctor_dermatologist || "",
    neurologist: client.doctor_neurologist || "",
    surgeon: client.doctor_surgeon || "",
    otolaryngologist: client.doctor_otolaryngologist || "",
    ophthalmologist: client.doctor_ophthalmologist || "",
    therapist: client.doctor_therapist || "",
    psychiatrist: client.doctor_psychiatrist || "",
    infectionist: client.doctor_infectionist || "",
    phthisiatrician: client.doctor_phthisiatrician || "",
    uzist: client.doctor_uzist || "",
    encounterDate: encounterDateTime,
    cardNumber: client.card_number || "",
    profession: client.profession || "",
    workPlace: client.work_place || "",
    agent: client.agent || client.legacy_payload_json?.agent || "",
    mkb10: client.mkb10 || "",
    realDate: client.real_date_text || "",
    createdAt: client.created_at || "",
    latestEncounterCreatedAt: encounterTimeSource || "",
    rawApiClient: client,
  };
}

const doctorRoleToClientFieldMap = {
  gynecologist: "gynecologist",
  dentist: "stomatologist",
  dermatologist: "dermatologist",
  neurologist: "neurologist",
  surgeon: "surgeon",
  otolaryngologist: "otolaryngologist",
  ophthalmologist: "ophthalmologist",
  therapist: "therapist",
  psychiatrist: "psychiatrist",
  infectionist: "infectionist",
  phthisiatrist: "phthisiatrician",
  uzist: "uzist",
  chairman: "chairman",
};

function getClientDoctorFieldKey(doctorRoleId) {
  return doctorRoleToClientFieldMap[String(doctorRoleId || "").trim()] || "";
}

function getClientDoctorFullName(client, doctorRoleId) {
  const fieldKey = getClientDoctorFieldKey(doctorRoleId);
  if (!client || !fieldKey) return "";

  const directValue = String(client[fieldKey] || "").trim();
  if (directValue) return directValue;

  const raw = client.rawApiClient || {};
  const rawFieldByKey = {
    gynecologist: "doctor_gynecologist",
    stomatologist: "doctor_stomatologist",
    dermatologist: "doctor_dermatologist",
    neurologist: "doctor_neurologist",
    surgeon: "doctor_surgeon",
    otolaryngologist: "doctor_otolaryngologist",
    ophthalmologist: "doctor_ophthalmologist",
    therapist: "doctor_therapist",
    psychiatrist: "doctor_psychiatrist",
    infectionist: "doctor_infectionist",
    phthisiatrician: "doctor_phthisiatrician",
    uzist: "doctor_uzist",
    chairman: "doctor_therapist",
  };
  return String(raw[rawFieldByKey[fieldKey]] || "").trim();
}

function syncCompletedDoctorMarksToClient(client, exams = []) {
  if (!client) return;

  const existing = Array.isArray(client.doctorExamHistory) ? client.doctorExamHistory : [];
  const nextItems = (Array.isArray(exams) ? exams : [])
    .filter((exam) => exam?.isCompleted)
    .map((exam) => ({
      doctorRoleId: String(exam.doctorRoleId || "").trim(),
      visitId: exam.visitId || null,
      backendEncounterId: exam.backendEncounterId || null,
    }))
    .filter((exam) => exam.doctorRoleId);

  const byKey = new Map();
  [...existing, ...nextItems].forEach((exam) => {
    const key = [
      exam.doctorRoleId,
      exam.backendEncounterId ? `backend-${exam.backendEncounterId}` : "",
      exam.visitId ? `visit-${exam.visitId}` : "",
    ].join(":");
    byKey.set(key, exam);
  });
  client.doctorExamHistory = Array.from(byKey.values());
}

function getClientRecordsForExam(exam) {
  const records = [];
  const seen = new Set();
  const clientId = String(exam?.clientId || "");

  [...(data.clients || []), ...(data.backendClients || [])].forEach((client) => {
    if (!client) return;
    const matches =
      String(client.id || "") === clientId ||
      String(client.backendId || "") === clientId;
    if (!matches || seen.has(client)) return;
    seen.add(client);
    records.push(client);
  });

  return records;
}

function isSameDoctorExamScope(entry, exam) {
  if (!entry || !exam) return false;

  const entryBackendEncounterId = String(entry.backendEncounterId || "");
  const examBackendEncounterId = String(exam.backendEncounterId || "");
  if (entryBackendEncounterId && examBackendEncounterId) {
    return entryBackendEncounterId === examBackendEncounterId;
  }

  const entryVisitId = String(entry.visitId || "");
  const examVisitId = String(exam.visitId || "");
  if (entryVisitId && examVisitId) {
    return entryVisitId === examVisitId;
  }

  return !entryBackendEncounterId && !entryVisitId;
}

function snapshotDoctorMarkCaches(exam) {
  return {
    dashboardDoctorStatuses: Object.fromEntries(
      Object.entries(data.dashboardDoctorStatuses || {}).map(([key, status]) => [
        key,
        {
          ...status,
          existingDoctorRoleIds: Array.isArray(status?.existingDoctorRoleIds)
            ? status.existingDoctorRoleIds.slice()
            : [],
          completedDoctorRoleIds: Array.isArray(status?.completedDoctorRoleIds)
            ? status.completedDoctorRoleIds.slice()
            : [],
          suppressedDoctorRoleIds: Array.isArray(status?.suppressedDoctorRoleIds)
            ? status.suppressedDoctorRoleIds.slice()
            : [],
        },
      ]),
    ),
    clientHistories: getClientRecordsForExam(exam).map((client) => ({
      client,
      hasHistory: Array.isArray(client.doctorExamHistory),
      history: Array.isArray(client.doctorExamHistory) ? client.doctorExamHistory.slice() : [],
    })),
  };
}

function restoreDoctorMarkCaches(snapshot) {
  if (!snapshot) return;

  data.dashboardDoctorStatuses = snapshot.dashboardDoctorStatuses || {};
  (snapshot.clientHistories || []).forEach(({ client, hasHistory, history }) => {
    if (!client) return;
    if (hasHistory) {
      client.doctorExamHistory = history.slice();
    } else {
      delete client.doctorExamHistory;
    }
  });
}

function removeDoctorMarkCachesForExam(exam) {
  if (!exam?.doctorRoleId) return;

  const roleId = String(exam.doctorRoleId);
  const clientRecords = getClientRecordsForExam(exam);
  const clientKeys = new Set([String(exam.clientId || "")]);
  clientRecords.forEach((client) => {
    if (client?.id) clientKeys.add(String(client.id));
    if (client?.backendId) clientKeys.add(String(client.backendId));
    if (!Array.isArray(client.doctorExamHistory)) return;
    client.doctorExamHistory = client.doctorExamHistory.filter(
      (entry) => String(entry?.doctorRoleId || "") !== roleId || !isSameDoctorExamScope(entry, exam),
    );
  });

  Object.entries(data.dashboardDoctorStatuses || {}).forEach(([key, status]) => {
    const clientMatches = clientKeys.has(String(key));
    const encounterMatches =
      !exam.backendEncounterId ||
      !status?.encounterId ||
      String(status.encounterId) === String(exam.backendEncounterId);

    if (!clientMatches || !encounterMatches) return;
    if (Array.isArray(status.existingDoctorRoleIds)) {
      status.existingDoctorRoleIds = status.existingDoctorRoleIds.filter(
        (existingRoleId) => String(existingRoleId) !== roleId,
      );
    }
    if (Array.isArray(status.completedDoctorRoleIds)) {
      status.completedDoctorRoleIds = status.completedDoctorRoleIds.filter(
        (completedRoleId) => String(completedRoleId) !== roleId,
      );
    }
  });
}

function suppressDashboardDoctorRoleForExam(exam) {
  if (!exam?.doctorRoleId) return;

  const roleId = String(exam.doctorRoleId);
  const clientRecords = getClientRecordsForExam(exam);
  const clientKeys = new Set([String(exam.clientId || "")]);
  clientRecords.forEach((client) => {
    if (client?.id) clientKeys.add(String(client.id));
    if (client?.backendId) clientKeys.add(String(client.backendId));
  });

  Object.entries(data.dashboardDoctorStatuses || {}).forEach(([key, status]) => {
    const clientMatches = clientKeys.has(String(key));
    const encounterMatches =
      !exam.backendEncounterId ||
      !status?.encounterId ||
      String(status.encounterId) === String(exam.backendEncounterId);

    if (!clientMatches || !encounterMatches) return;
    const suppressedRoles = new Set(
      (Array.isArray(status.suppressedDoctorRoleIds) ? status.suppressedDoctorRoleIds : [])
        .map((value) => String(value || "").trim())
        .filter(Boolean),
    );
    suppressedRoles.add(roleId);
    status.suppressedDoctorRoleIds = Array.from(suppressedRoles);
  });
}

function hasCompletedDoctorExamHistory(clientId, doctorRoleId, currentVisitId = null) {
  if (!clientId || !doctorRoleId) return false;
  const roleCode = String(doctorRoleId || "").trim();
  const client = getClientPool().find((item) => String(item.id) === String(clientId));
  const currentVisit = currentVisitId
    ? data.visits.find((item) => String(item.id) === String(currentVisitId))
    : getCurrentVisitForClient(clientId);
  const currentLocalVisitId = String(currentVisitId || currentVisit?.id || "");
  const currentBackendEncounterId = currentVisit?.backendId ? String(currentVisit.backendId) : "";

  const isOtherEncounter = (exam) => {
    if (currentBackendEncounterId && exam?.backendEncounterId) {
      return String(exam.backendEncounterId) !== currentBackendEncounterId;
    }
    return String(exam?.visitId || "") !== currentLocalVisitId;
  };

  return (Array.isArray(data.doctorExams) ? data.doctorExams : []).some(
    (exam) =>
      String(exam?.clientId) === String(clientId) &&
      String(exam?.doctorRoleId || "") === roleCode &&
      exam?.isCompleted &&
      isOtherEncounter(exam),
  ) || (Array.isArray(client?.doctorExamHistory) ? client.doctorExamHistory : []).some(
    (exam) => String(exam?.doctorRoleId || "") === roleCode && isOtherEncounter(exam),
  );
}

// Сохранённые осмотры остаются в истории. В журнале отмечаем специалистов,
// которые требуются по текущим категориям справки или другой услуге обращения.
function getCertificateExcludedDoctorRoles(visit, requiredDoctors) {
  const services = getServicesForVisit(visit);
  if (!services.some((service) => isDriverService(service) || isTractorService(service))) return new Set();
  return new Set(["neurologist", "otolaryngologist"].filter((role) => !requiredDoctors.has(role)));
}

function buildDoctorMark(roleCode, requiredDoctors, completedDoctors, suppressedDoctors = new Set(), existingDoctors = new Set()) {
  const requiredCount = requiredDoctors instanceof Map
    ? Number(requiredDoctors.get(roleCode) || 0)
    : requiredDoctors.has(roleCode)
      ? 1
      : 0;
  if (suppressedDoctors.has(roleCode)) {
    return { value: "", title: "", state: "empty" };
  }
  if (completedDoctors.has(roleCode)) {
    return { value: "✓", title: "Врач пройден в текущем обращении", state: "done" };
  }
  if (existingDoctors.has(roleCode)) {
    return { value: "✓", title: "Карточка врача добавлена в текущем обращении", state: "existing" };
  }
  if (requiredCount > 0) {
    const requiredTitle = requiredCount > 1
      ? `Требуется в текущем обращении: ${requiredCount}`
      : "Требуется в текущем обращении";
    return {
      value: "✓",
      title: requiredTitle,
      state: "required",
    };
  }
  return { value: "", title: "", state: "empty" };
}

function mapApiService(service) {
  return {
    id: service.id,
    backendId: service.id,
    legacySourceId: service.legacy_source_id,
    name: service.name,
    groupId: service.category_id,
    price: Number(service.price || 0),
    isActive: service.is_active,
    requiresSequence: Boolean(service.requires_sequence),
    recallAfterDays: service.recall_after_days || null,
    sortOrder: service.legacy_source_id || service.id,
    doctorRoleIds: normalizeDoctorRoleIds(service.doctor_role_ids),
  };
}

function mapApiServiceCategory(category) {
  return {
    id: category.id,
    code: category.code,
    name: category.name,
    sortOrder: category.sort_order || category.id,
    isActive: true,
  };
}

function mapApiDoctorRole(role) {
  return {
    id: role.id,
    code: role.code,
    name: role.name,
    fullName: role.full_name || "",
    sortOrder: role.sort_order || role.id,
    isActive: role.is_active !== false,
  };
}

function humanizeApiError(error, fallback = "Не удалось выполнить действие") {
  const message = error?.message || String(error || "");
  if (!message || message === "[object Object]") return fallback;
  if (message.includes("Failed to fetch")) return "Backend недоступен. Проверь, что сервер запущен.";
  if (message.includes("HTTP 409")) return "Похожая запись уже есть в базе.";
  try {
    const parsed = JSON.parse(message);
    if (typeof parsed?.detail === "string") {
      return parsed.detail;
    }
    if (Array.isArray(parsed?.detail) && parsed.detail.length) {
      const validationMessages = parsed.detail
        .map((item) => item?.msg)
        .filter(Boolean);
      if (validationMessages.length) {
        return validationMessages.join(". ");
      }
    }
  } catch {
  }
  return message;
}

const DEFAULT_API_REQUEST_TIMEOUT_MS = 60000;

async function apiRequest(path, options = {}) {
  const {
    timeoutMs = DEFAULT_API_REQUEST_TIMEOUT_MS,
    ...fetchOptions
  } = options;
  const optionHeaders = fetchOptions.headers || {};
  const authHeaders = getDemoAuthHeaders();
  let requestBody = fetchOptions.body;
  if (
    requestBody &&
    typeof requestBody !== "string" &&
    !(requestBody instanceof FormData) &&
    !(requestBody instanceof URLSearchParams) &&
    !(requestBody instanceof Blob)
  ) {
    requestBody = JSON.stringify(requestBody);
  }

  const timeoutController =
    !fetchOptions.signal && Number(timeoutMs) > 0 && typeof AbortController === "function"
      ? new AbortController()
      : null;
  const timeoutId = timeoutController
    ? window.setTimeout(() => timeoutController.abort(), Number(timeoutMs))
    : null;

  try {
    const response = await fetch(`${API_BASE_URL}${path}`, {
      ...fetchOptions,
      signal: fetchOptions.signal || timeoutController?.signal,
      headers: {
        ...(requestBody instanceof FormData ? {} : { "Content-Type": "application/json" }),
        ...authHeaders,
        ...optionHeaders,
      },
      body: requestBody,
    });

    if (!response.ok) {
      let detail = "";
      let errorBody = null;
      let errorText = "";
      try {
        errorText = await response.text();
      } catch {
        errorText = "";
      }
      try {
        errorBody = errorText ? JSON.parse(errorText) : null;
      } catch {
        errorBody = null;
      }
      if (errorBody?.detail?.message) {
        detail = errorBody.detail.message;
      } else if (typeof errorBody?.detail === "string") {
        detail = errorBody.detail;
      } else if (Array.isArray(errorBody?.detail)) {
        detail = JSON.stringify({ detail: errorBody.detail });
      } else if (errorBody?.detail && typeof errorBody.detail === "object") {
        detail = JSON.stringify(errorBody.detail);
      } else {
        detail = errorText;
      }
      if (response.status === 401 && !path.startsWith("/auth/login")) {
        window.setTimeout(handleSessionEndedByServer, 0);
      }
      const requestError = new Error(detail || `HTTP ${response.status}`);
      requestError.status = response.status;
      throw requestError;
    }

    if (response.status === 204) return null;
    return response.json();
  } catch (error) {
    if (error?.name === "AbortError" && timeoutController?.signal.aborted) {
      throw new Error(`Сервер не ответил за ${Math.round(Number(timeoutMs) / 1000)} сек.`);
    }
    throw error;
  } finally {
    if (timeoutId !== null) {
      window.clearTimeout(timeoutId);
    }
  }
}

function getDemoAuthHeaders() {
  return appState.auth?.accessToken
    ? { Authorization: `Bearer ${appState.auth.accessToken}` }
    : {};
}

async function getApiErrorMessage(response) {
  try {
    const errorBody = await response.json();
    if (errorBody?.detail?.message) return errorBody.detail.message;
    if (typeof errorBody?.detail === "string") return errorBody.detail;
    if (Array.isArray(errorBody?.detail)) return JSON.stringify({ detail: errorBody.detail });
    if (errorBody?.detail && typeof errorBody.detail === "object") return JSON.stringify(errorBody.detail);
  } catch {
    try {
      return await response.text();
    } catch {
      return "";
    }
  }
  return "";
}

async function fetchAuthorizedFileObjectUrl(url) {
  if (!appState.auth?.accessToken) {
    throw new Error("Чтобы открыть файл, войдите под учетной записью сотрудника.");
  }

  const response = await fetch(url, {
    headers: getDemoAuthHeaders(),
  });
  if (!response.ok) {
    // Файлы качаются мимо apiRequest, поэтому завершенный сеанс отслеживаем и здесь:
    // иначе сотрудник со старым токеном остался бы на рабочем экране с ошибкой.
    if (response.status === 401) {
      window.setTimeout(handleSessionEndedByServer, 0);
    }
    throw new Error((await getApiErrorMessage(response)) || `HTTP ${response.status}`);
  }

  return URL.createObjectURL(await response.blob());
}

async function downloadAuthorizedFileUrl(url, fileName = "") {
  if (!url) return false;
  let objectUrl = "";
  try {
    objectUrl = await fetchAuthorizedFileObjectUrl(url);
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = fileName || "";
    link.style.display = "none";
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
    return true;
  } catch (error) {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    throw error;
  }
}

async function openAuthorizedFileUrl(url, { print = false, targetWindow = null } = {}) {
  if (!url) return false;
  let objectUrl = "";
  try {
    objectUrl = await fetchAuthorizedFileObjectUrl(url);
    const fileWindow = targetWindow && !targetWindow.closed ? targetWindow : window.open(objectUrl, "_blank");
    if (!fileWindow) {
      URL.revokeObjectURL(objectUrl);
      return false;
    }
    if (targetWindow && !targetWindow.closed) {
      targetWindow.location.href = objectUrl;
    }

    if (print) {
      const requestPrint = () => {
        try {
          fileWindow.focus();
          fileWindow.print();
        } catch (error) {
          console.warn("Не удалось сразу вызвать окно печати", error);
        }
      };

      window.setTimeout(requestPrint, 1200);
      try {
        fileWindow.addEventListener("load", () => window.setTimeout(requestPrint, 150), { once: true });
      } catch (error) {
        console.warn("Не удалось подписаться на загрузку документа для печати", error);
      }
    }

    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
    return true;
  } catch (error) {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    throw error;
  }
}

function normalizeCenterLookupValue(value) {
  return String(value || "").trim().toLowerCase();
}

// Центры, в которых вошедший сотрудник может работать, основной первым. Пусто у
// админа (он видит все центры), у гостя и у того, чьих центров интерфейс не
// знает: им переключатель остаётся, как был.
function getAllowedCenterNames() {
  const { accessToken, allCenters, centerName, centerNames } = appState.auth;
  if (!accessToken || allCenters) return [];
  const known = [centerName, ...(centerNames || [])].filter((name) => WORKSPACE_CENTER_NAMES.includes(name));
  return [...new Set(known)];
}

// Единственный центр сотрудника, у которого выбирать не из чего: переключатель
// заперт. У сотрудника с несколькими центрами пусто — он переключается между ними.
function getPinnedCenterName() {
  const allowed = getAllowedCenterNames();
  return allowed.length === 1 ? allowed[0] : "";
}

// У каждого медцентра своя клиентская база. Сотрудник с несколькими центрами
// видит базы всех своих центров сразу, админ — базы всех медцентров, а гость и
// тот, чьих центров интерфейс не знает, — базу центра, выбранного в переключателе.
function getClientBaseCenterNames() {
  const { accessToken, allCenters } = appState.auth;
  if (accessToken && allCenters) return WORKSPACE_CENTER_NAMES.slice();
  const allowed = getAllowedCenterNames();
  return allowed.length ? allowed : [getWorkspaceCenterName()];
}

function getClientBaseCenterIds() {
  const names = getClientBaseCenterNames().map(normalizeCenterLookupValue);
  return (data.centers || [])
    .filter((center) => names.includes(normalizeCenterLookupValue(center?.name)))
    .map((center) => Number(center.id))
    .filter((id) => Number.isFinite(id) && id > 0);
}

// Центры, между которыми раскладывают клиента при заведении: у сотрудника с
// несколькими центрами его центры, у админа все. Остальным выбирать не из чего,
// клиент заводится в рабочий центр.
function getClientCenterChoiceNames() {
  const { accessToken, allCenters } = appState.auth;
  if (accessToken && allCenters) return WORKSPACE_CENTER_NAMES.slice();
  const allowed = getAllowedCenterNames();
  return allowed.length > 1 ? allowed : [];
}

// Центры, чей договор печатают клиенту отдельной кнопкой: договор у каждого
// центра свой («Договор Мед-Авто», «Договор Медилэнд»). Только у сотрудника с
// несколькими центрами и у админа: админ видит все центры, договор каждого у него
// под рукой. Сотрудник Медилэнда видит и договор Мед-Авто: так попросил заказчик.
function getContractCenterNames() {
  const { accessToken, allCenters } = appState.auth;
  if (accessToken && allCenters) return WORKSPACE_CENTER_NAMES.slice();
  const allowed = getAllowedCenterNames();
  const names = allowed.includes("Медилэнд") ? [...new Set([...allowed, "Мед-Авто"])] : allowed;
  return names.length > 1 ? names : [];
}

async function resolveCenterIdByName(centerName) {
  const centers = await ensureCentersLoaded();
  const wanted = normalizeCenterLookupValue(centerName);
  const center = (centers || []).find((item) => normalizeCenterLookupValue(item?.name) === wanted);
  if (!center?.id) throw new Error(`Не удалось найти медцентр «${centerName}»`);
  return Number(center.id);
}

// Кнопки печати договора из журнала и из обращения: одна, как была, или по
// кнопке на каждый центр сотрудника.
function renderPrintContractButtons({ id, enabled = true, title = "" } = {}) {
  const centerNames = getContractCenterNames();
  const disabledAttribute = enabled ? "" : "disabled";
  if (!centerNames.length) {
    const titleAttribute = title ? `title="${escapeHtml(title)}"` : "";
    return `<button class="primary-button" id="${id}" type="button" ${disabledAttribute} ${titleAttribute}>Печать договора</button>`;
  }
  return centerNames
    .map((centerName) => {
      const titleAttribute = title ? `title="${escapeHtml(`${title}: ${centerName}`)}"` : "";
      return `<button class="primary-button" type="button" data-print-contract-center="${escapeHtml(centerName)}" ${disabledAttribute} ${titleAttribute}>Договор ${escapeHtml(centerName)}</button>`;
    })
    .join("");
}

function renderGenerateContractButtons() {
  const centerNames = getContractCenterNames();
  if (!centerNames.length) return '<button class="primary-button" data-generate-document="contract">Договор</button>';
  return centerNames
    .map(
      (centerName) =>
        `<button class="primary-button" data-generate-document="contract" data-contract-center="${escapeHtml(centerName)}">Договор ${escapeHtml(centerName)}</button>`,
    )
    .join("");
}

function getWorkspaceCenterName() {
  const allowed = getAllowedCenterNames();
  if (allowed.length) {
    return allowed.includes(appState.centerFilter) ? appState.centerFilter : allowed[0];
  }
  return WORKSPACE_CENTER_NAMES.includes(appState.centerFilter)
    ? appState.centerFilter
    : WORKSPACE_CENTER_NAMES[0];
}

function getCenterNameForContext(centerId, visit = null, client = null) {
  const numericCenterId = Number(centerId || 0);
  const center = data.centers.find((item) => Number(item?.id) === numericCenterId);
  return String(center?.name || visit?.center || client?.center || getWorkspaceCenterName()).trim();
}

async function resolveWorkspaceCenterId() {
  const centerName = getWorkspaceCenterName();
  return resolveCenterIdForVisit({ center: centerName }, { center: centerName });
}

// Центр обращения клиента. Обращение добавляет клиента в свой центр, поэтому клиент, который
// лежит не в рабочем центре, получает обращение в одном из своих центров: иначе клиент,
// отмеченный только в Медилэнд, уходил бы в Мед-Авто с первой услугой. Рабочий центр берём,
// если клиент лежит и в нём.
async function resolveClientVisitCenterId(client) {
  const centers = await ensureCentersLoaded();
  const workspaceCenterId = await resolveWorkspaceCenterId();
  const clientCenterIds = (normalizeClientCenterIds(client?.centerIds) || []).filter((id) =>
    centers.some((center) => Number(center?.id) === id),
  );
  if (!clientCenterIds.length || clientCenterIds.includes(workspaceCenterId)) return workspaceCenterId;
  return clientCenterIds[0];
}

function renderPrintCenterContext(centerName) {
  const workspace = getWorkspaceCenterName();
  const encounterCenter = centerName || workspace;
  const mismatch = normalizeCenterLookupValue(encounterCenter) !== normalizeCenterLookupValue(workspace);
  return `<div class="driver-print-classic__center"><span>Медцентр обращения:</span><strong>${escapeHtml(encounterCenter)}</strong></div>${mismatch ? `<p class="muted">Рабочий медцентр: ${escapeHtml(workspace)}. Выбрано обращение другого медцентра — его бланки и шаблоны используются при печати. Для печати в ${escapeHtml(workspace)} выберите обращение этого центра.</p>` : ""}`;
}

async function ensureCentersLoaded() {
  if (data.centersLoaded) return data.centers;
  if (data.centersLoadingPromise) return data.centersLoadingPromise;

  data.centersLoadingPromise = (async () => {
    try {
      const centers = await apiRequest("/centers");
      data.centers = Array.isArray(centers) ? centers : [];
      data.centersLoaded = true;
      return data.centers;
    } finally {
      data.centersLoadingPromise = null;
    }
  })();

  return data.centersLoadingPromise;
}

async function resolveCenterIdForVisit(visit, client) {
  const centers = await ensureCentersLoaded();
  if (!Array.isArray(centers) || !centers.length) {
    throw new Error("Не удалось загрузить список центров");
  }

  // Идентификатор берём только у самого обращения. У клиента поле centerId
  // хранит центр строки журнала, то есть прошлого обращения, и новое обращение
  // из-за него уезжало бы в чужой медцентр.
  const explicitCenterId = Number(visit?.centerId || 0);
  if (explicitCenterId && centers.some((center) => Number(center?.id) === explicitCenterId)) {
    return explicitCenterId;
  }

  // Клиент лежит в известных центрах: обращение идёт в его центр, а не в рабочий центр,
  // записанный в названии нового обращения.
  if (Array.isArray(client?.centerIds) && client.centerIds.length) {
    return resolveClientVisitCenterId(client);
  }

  const candidateNames = [
    visit?.center,
    client?.center,
    getWorkspaceCenterName(),
  ]
    .map((value) => String(value || "").trim())
    .filter(Boolean);

  for (const candidate of candidateNames) {
    const normalizedCandidate = normalizeCenterLookupValue(candidate);
    const matchedCenter = centers.find((center) => {
      const name = normalizeCenterLookupValue(center?.name);
      const code = normalizeCenterLookupValue(center?.code);
      return normalizedCandidate === name || normalizedCandidate === code;
    });
    if (matchedCenter?.id) {
      return Number(matchedCenter.id);
    }
  }

  if (centers.length === 1 && centers[0]?.id) {
    return Number(centers[0].id);
  }

  throw new Error(`Не удалось определить центр для обращения: ${candidateNames.join(", ") || "центр не указан"}`);
}

// Токен выдает только сервер: в нем есть метка сеанса, без которой «Выйти у всех» не
// смогло бы обесценить чужие сеансы. Входа в обход сервера нет: прежний вход председателя
// без сервера убран вместе с его учетной записью.
async function loginDemoStaff(login, password) {
  const response = await apiRequest("/auth/login", {
    method: "POST",
    body: { login, password },
    headers: {},
  });

  const centerBeforeLogin = getWorkspaceCenterName();
  appState.auth = {
    accessToken: response.access_token || "",
    userId: Number(response.user_id) || null,
    userName: response.user_name || "",
    roleCode: response.role_code || "",
    roleName: response.role_name || "",
    centerName: response.center_name || "",
    centerNames: (response.centers || []).map((center) => center.name).filter(Boolean),
    allCenters: Boolean(response.all_centers),
  };
  // Сотрудник сразу оказывается в своём центре, а если выбранный раньше ему не
  // доступен — в основном: данные и справочник врачей прежнего выбора на экране
  // оставаться не должны.
  if (getWorkspaceCenterName() !== centerBeforeLogin) {
    switchWorkspaceCenter(getWorkspaceCenterName(), { announce: false });
  }
  persistDemoState();
  return response;
}

// Завершает сеансы всех сотрудников, включая того, кто нажал кнопку.
async function endAllDemoSessions() {
  const result = await apiRequest("/auth/logout-all", { method: "POST", headers: {} });
  const endedSessions = Number(result?.ended_sessions || 0);
  signOutDemoStaff({
    message: endedSessions
      ? `Сеансы завершены: ${endedSessions}. Все сотрудники войдут заново.`
      : "Все сеансы завершены. Сотрудники войдут заново.",
  });
}

// Один выход на всю программу: и для кнопки в шапке, и для кнопки на странице
// сотрудника, и для кнопки «Выйти у всех», и для автовыхода по простою.
function signOutDemoStaff({ message = "Вы вышли из программы" } = {}) {
  appState.auth = createEmptyAuth();
  clearPersistedAuth();
  // Клиенты вышедшего сотрудника не должны мелькнуть следующему.
  data.backendClients = [];
  data.backendClientsLoaded = false;
  invalidateClientPool();
  data.staffUsers = [];
  data.staffRoles = [];
  data.staffError = "";
  data.staffCreateError = "";
  data.staffListError = "";
  data.editingStaffCentersId = null;
  data.staffCentersError = "";
  data.editingStaffScheduleId = null;
  data.editingStaffEmailId = null;
  resetWorkSchedule();
  resetWorkStatus();
  resetAuditJournal();
  resetPrintAgents();
  data.notificationSettings = null;
  data.printSettings = null;
  data.notificationSettingsError = "";
  appState.page = "start";
  appState.doctorExamModal = {
    isOpen: false,
    clientId: null,
    visitId: null,
    doctorRoleId: null,
  };
  // Спортивная карточка и заглушка услуги живут в отдельном модуле и рисуются
  // поверх любой страницы. Без этого осмотр предыдущего пациента остался бы
  // висеть поверх экрана входа - с фамилией, диагнозом и кнопкой «Сохранить».
  window.closeServiceCardOverlays?.();
  loginModal?.classList.add("hidden");
  actionModal?.classList.add("hidden");
  renderApp();
  persistDemoState();
  showToast(message);
}

async function loadStaffWorkspace() {
  if (!canManageEmployeeWorkspace()) {
    data.staffUsers = [];
    data.staffRoles = [];
    data.staffError = "";
    data.staffLoading = false;
    renderApp();
    return;
  }

  data.staffLoading = true;
  data.staffError = "";
  data.staffListError = "";
  renderApp();

  try {
    const [roles, users] = await Promise.all([
      apiRequest("/staff/roles"),
      apiRequest("/staff"),
      ensureCentersLoaded(),
    ]);
    data.staffRoles = Array.isArray(roles) ? roles : [];
    data.staffUsers = Array.isArray(users) ? users : [];
  } catch (error) {
    data.staffError = humanizeApiError(error, "Не удалось загрузить сотрудников");
  } finally {
    data.staffLoading = false;
    renderApp();
  }
  await loadNotificationSettings();
  await loadPrintSettings();
  renderApp();
}

// Уведомления админам в ntfy: куда слать, задает админ в «Сотрудниках». Ошибка загрузки
// показывается в самом блоке и не мешает списку сотрудников.
async function loadNotificationSettings() {
  try {
    data.notificationSettings = await apiRequest("/notification-settings");
    data.notificationSettingsError = "";
  } catch (error) {
    data.notificationSettingsError = humanizeApiError(error, "Не удалось загрузить настройки уведомлений");
  }
  renderApp();
}

// Сохраняет настройки. Ошибку возвращает, а форма остается с вводом.
async function saveNotificationSettings(payload) {
  try {
    data.notificationSettings = await apiRequest("/notification-settings", {
      method: "PUT",
      body: JSON.stringify(payload),
      headers: {},
    });
    data.notificationSettingsError = "";
    renderApp();
    showToast(data.notificationSettings.source === "off" ? "Уведомления выключены" : "Настройки уведомлений сохранены");
    return "";
  } catch (error) {
    return humanizeApiError(error, "Не удалось сохранить настройки уведомлений");
  }
}

// Тестовое уведомление по сохраненным настройкам. Ошибку (например, отказ ntfy) возвращает.
async function sendTestNotification() {
  try {
    const result = await apiRequest("/notification-settings/test", { method: "POST", headers: {} });
    showToast(`Тестовое уведомление отправлено в топик ${result.topic}`, 4000);
    return "";
  } catch (error) {
    return humanizeApiError(error, "Не удалось отправить тестовое уведомление");
  }
}

function showNotificationSettingsError(form, message) {
  const note = form.querySelector("[data-notification-settings-error]");
  if (!note) return;
  note.textContent = message;
  note.classList.toggle("hidden", !message);
}

// Случайное имя топика: на ntfy.sh топик читает любой, кто знает имя, а в уведомлениях есть ФИО.
function generateNotificationTopic() {
  const bytes = new Uint8Array(12);
  window.crypto.getRandomValues(bytes);
  return `medcenter-${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

function renderNotificationSettingsCard() {
  const settings = data.notificationSettings;
  const status = !settings
    ? "Загружаем настройки..."
    : settings.source === "program"
      ? `Уведомления включены: топик <strong>${escapeHtml(settings.active_topic)}</strong> на ${escapeHtml(settings.active_url)}.`
      : settings.source === "server"
        ? `Сейчас действуют настройки сервера: топик <strong>${escapeHtml(settings.active_topic)}</strong>. Сохраните свои, чтобы заменить их.`
        : "Уведомления выключены: укажите топик и сохраните.";
  return `
    <section class="mini-card" id="notificationSettingsCard">
      <h3>Уведомления ntfy</h3>
      <div class="note">${status}</div>
      <form class="field-grid cols-2" id="notificationSettingsForm">
        <label class="field">
          <span>Сервер ntfy</span>
          <input name="ntfy_url" value="${escapeHtml(settings?.ntfy_url || "https://ntfy.sh")}" maxlength="255" placeholder="https://ntfy.sh" />
        </label>
        <label class="field">
          <span>Топик</span>
          <input name="ntfy_topic" value="${escapeHtml(settings?.ntfy_topic || "")}" maxlength="64" pattern="[A-Za-z0-9_\-]{1,64}" placeholder="medcenter-..." autocomplete="off" />
        </label>
        <label class="field">
          <span>Токен ${settings?.has_token ? "(задан)" : "(необязательно)"}</span>
          <input name="ntfy_token" type="password" value="" maxlength="255" placeholder="${settings?.has_token ? "оставьте пустым, чтобы не менять" : "tk_... для закрытого топика"}" autocomplete="new-password" />
        </label>
        <label class="field">
          <span>Убрать токен</span>
          <input name="clear_token" type="checkbox" ${settings?.has_token ? "" : "disabled"} />
        </label>
        <div class="employee-centers__hint field--wide">
          Уведомления о смене графика и времени работы, ФИО клиентов и удалениях приходят в приложение ntfy.
          Придумайте длинное случайное имя топика (кнопка ниже) и подпишитесь на него в приложении ntfy:
          на ntfy.sh топик может читать любой, кто знает имя. Пустой топик выключает уведомления из программы.
        </div>
        <div class="note employee-note employee-note--error field--wide ${data.notificationSettingsError ? "" : "hidden"}" data-notification-settings-error>${escapeHtml(data.notificationSettingsError)}</div>
        <div class="actions field--wide">
          <button class="primary-button" type="submit">Сохранить</button>
          <button class="ghost-button" type="button" id="notificationTopicGenerate">Придумать топик</button>
          <button class="ghost-button" type="button" id="notificationTestSend" title="Отправить тестовое уведомление по сохраненным настройкам" ${settings && settings.source !== "off" ? "" : "disabled"}>Проверить</button>
        </div>
      </form>
    </section>
  `;
}

// «Печать через PDF»: справки ГИМС и водительская на пробу, остальные документы Word и Excel.
// Выключить — документ снова печатается, как раньше (печатным агентом, в Word или Excel), без новой
// версии программы.
function renderPrintSettingsCard() {
  const settings = data.printSettings;
  const checked = (key) => (settings?.[key] ? "checked" : "");
  return `
    <section class="mini-card" id="printSettingsCard">
      <h3>Печать через PDF</h3>
      <div class="note">
        Договор всегда печатается через PDF. Включенный документ открывается PDF-ом поверх программы,
        в этой же вкладке, и сразу уходит в печать; выключенный печатается, как раньше.
      </div>
      <form class="field-grid cols-2" id="printSettingsForm">
        <label class="field">
          <span>Справка ГИМС через PDF</span>
          <input name="pdf_gims" type="checkbox" ${checked("pdf_gims")} ${settings ? "" : "disabled"} />
        </label>
        <label class="field">
          <span>Водительская справка (обе стороны) через PDF</span>
          <input name="pdf_driver" type="checkbox" ${checked("pdf_driver")} ${settings ? "" : "disabled"} />
        </label>
        <label class="field">
          <span>Остальные документы Word и Excel через PDF</span>
          <input name="pdf_other" type="checkbox" ${checked("pdf_other")} ${settings ? "" : "disabled"} />
        </label>
        <div class="employee-centers__hint field--wide">
          Первую справку через PDF напечатайте на обычном листе и приложите к бланку: поля должны попасть
          в свои строки. ${escapeHtml(PDF_BLANK_PRINT_HINT)}
        </div>
        <div class="note employee-note employee-note--error field--wide ${data.printSettingsError ? "" : "hidden"}" data-print-settings-error>${escapeHtml(data.printSettingsError || "")}</div>
        <div class="actions field--wide">
          <button class="primary-button" type="submit" ${settings ? "" : "disabled"}>Сохранить</button>
        </div>
      </form>
    </section>
  `;
}

async function createDemoStaffUser(payload) {
  data.staffCreateError = "";
  try {
    const createdUser = await apiRequest("/staff", {
      method: "POST",
      body: JSON.stringify(payload),
      headers: {},
    });
    data.lastCreatedStaffUser = createdUser;
    await loadStaffWorkspace();
    persistDemoState();
    showToast(`Сотрудник ${payload.full_name} создан`);
  } catch (error) {
    data.staffCreateError = humanizeApiError(error, "Не удалось создать сотрудника");
    renderApp();
  }
}

async function updateDemoStaffCenters(userId, centerIds) {
  data.staffCentersError = "";
  try {
    const updatedUser = await apiRequest(`/staff/${encodeURIComponent(userId)}/centers`, {
      method: "PUT",
      body: JSON.stringify({ center_ids: centerIds }),
      headers: {},
    });
    data.staffUsers = (data.staffUsers || []).map((user) => (Number(user.id) === Number(userId) ? updatedUser : user));
    data.editingStaffCentersId = null;
    persistDemoState();
    renderApp();
    showToast(`Медцентры сотрудника ${updatedUser.full_name || updatedUser.login || userId} сохранены`);
  } catch (error) {
    data.staffCentersError = humanizeApiError(error, "Не удалось сохранить медцентры");
    renderApp();
  }
}

// Сохраняет графики сотрудника по медцентрам и ставку целиком: пустой список снимает все графики.
// Ошибку возвращает, а не выводит через перерисовку: форма остается с тем, что ввел админ.
async function updateDemoStaffSchedule(userId, payload) {
  try {
    const updatedUser = await apiRequest(`/staff/${encodeURIComponent(userId)}/schedules`, {
      method: "PUT",
      body: JSON.stringify(payload),
      headers: {},
    });
    data.staffUsers = (data.staffUsers || []).map((user) => (Number(user.id) === Number(userId) ? updatedUser : user));
    data.editingStaffScheduleId = null;
    persistDemoState();
    renderApp();
    const name = updatedUser.full_name || updatedUser.login || userId;
    const hasSchedules = (payload.schedules || []).length > 0;
    showToast(hasSchedules ? `График сотрудника ${name} сохранен` : `График сотрудника ${name} снят`);
    return "";
  } catch (error) {
    return humanizeApiError(error, "Не удалось сохранить график");
  }
}

// Почта админа (контакт); пустая строка ее убирает. Уведомления идут в ntfy, не на почту. Ошибку возвращает, форма остается с вводом.
async function updateDemoStaffEmail(userId, email) {
  try {
    const updatedUser = await apiRequest(`/staff/${encodeURIComponent(userId)}/email`, {
      method: "PUT",
      body: JSON.stringify({ email: email || null }),
      headers: {},
    });
    data.staffUsers = (data.staffUsers || []).map((user) => (Number(user.id) === Number(userId) ? updatedUser : user));
    data.editingStaffEmailId = null;
    persistDemoState();
    renderApp();
    showToast(email ? "Почта сохранена" : "Почта убрана");
    return "";
  } catch (error) {
    return humanizeApiError(error, "Не удалось сохранить почту");
  }
}

async function deleteDemoStaffUser(userId, userName) {
  data.staffListError = "";
  try {
    await apiRequest(`/staff/${encodeURIComponent(userId)}`, {
      method: "DELETE",
      headers: {},
    });
    // Удаленная учетная запись пропадает из списка, даже если сервер оставил ее в базе ради истории.
    data.staffUsers = (data.staffUsers || []).filter((user) => Number(user.id) !== Number(userId));
    if (Number(data.lastCreatedStaffUser?.id) === Number(userId)) {
      data.lastCreatedStaffUser = null;
    }
    const message = `Сотрудник ${userName || userId} удален`;
    persistDemoState();
    renderApp();
    showToast(message);
  } catch (error) {
    data.staffListError = humanizeApiError(error, "Не удалось удалить сотрудника");
    renderApp();
  }
}

async function loadServicesFromBackend() {
  try {
    // Врачи у каждого медцентра свои, поэтому справочник запрашиваем с
    // идентификатором того центра, в котором сейчас работает оператор.
    const requestedCenterName = getWorkspaceCenterName();
    const requestedDirectoryRevision = doctorDirectoryRevision;
    let doctorDirectoryCenterId = null;
    try {
      doctorDirectoryCenterId = await resolveWorkspaceCenterId();
    } catch (centerError) {
      console.warn("Не удалось определить медцентр для справочника врачей", centerError);
    }
    const doctorRolesQuery = doctorDirectoryCenterId
      ? `/doctor-roles?center_id=${encodeURIComponent(doctorDirectoryCenterId)}`
      : "/doctor-roles";
    const [categories, roles, services] = await Promise.all([
      apiRequest("/service-categories"),
      apiRequest(doctorRolesQuery),
      apiRequest("/services"),
    ]);
    serviceGroups = Array.isArray(categories) ? categories.map(mapApiServiceCategory) : [];
    doctorRoles = Array.isArray(roles) ? roles.map(mapApiDoctorRole).filter((role) => !isExcludedDoctorRole(role)) : [];
    // Пока шёл запрос, оператор мог переключить медцентр. Ответ на прошлый центр
    // применять нельзя: иначе в новом центре оказались бы чужие врачи.
    if (
      getWorkspaceCenterName() === requestedCenterName &&
      doctorDirectoryRevision === requestedDirectoryRevision
    ) {
      data.doctorDirectory = Object.fromEntries(
        doctorRoles
          .filter((role) => String(role.code || "").trim() && String(role.fullName || "").trim())
          .map((role) => [role.code, String(role.fullName).trim()]),
      );
      data.doctorDirectoryCenterId = doctorDirectoryCenterId;
      data.doctorDirectoryLoaded = true;
      cacheDoctorDirectoryForCurrentCenter();
    }
    data.serverServices = Array.isArray(services) ? services.map(mapApiService).filter((service) => !isHiddenService(service)) : [];
    structuredServices = data.serverServices.slice();
    data.serverServicesLoaded = true;
    refreshServiceCatalog();
    renderApp();
  } catch (error) {
    data.serverServicesLoaded = Array.isArray(data.serverServices) && data.serverServices.length > 0;
    showToast(humanizeApiError(error, "Не удалось загрузить справочники с backend"));
    console.warn("Не удалось загрузить услуги с backend", error);
  }
}

// Файлы шаблонов у каждого медцентра свои, поэтому список просим для рабочего
// центра: от него зависит, есть ли у шаблона «клиентская версия».
async function loadDocumentTemplatesFromBackend() {
  const centerName = getWorkspaceCenterName();
  try {
    const centerId = await resolveWorkspaceCenterId().catch(() => null);
    const templates = await apiRequest(`/documents/templates${buildQuery({ center_id: centerId })}`);
    // Пока шёл запрос, центр могли переключить: список нового центра грузит
    // своя загрузка, а этот ответ уже чужой.
    if (getWorkspaceCenterName() !== centerName) return;
    data.documentTemplates = Array.isArray(templates) ? templates : [];
    data.documentTemplatesLoaded = true;
  } catch (error) {
    data.documentTemplates = [];
    data.documentTemplatesLoaded = false;
    console.warn("Не удалось загрузить шаблоны документов с backend", error);
  }
}

async function refreshDocumentTemplatesFromBackend() {
  const centerId = await resolveWorkspaceCenterId();
  const templates = await apiRequest(`/documents/templates/refresh${buildQuery({ center_id: centerId })}`, {
    method: "POST",
  });
  data.documentTemplates = Array.isArray(templates) ? templates : [];
  data.documentTemplatesLoaded = true;
  data.templateOperationStatus = "Список шаблонов перечитан из папки файлов.";
  renderApp();
}

async function replaceDocumentTemplateFile(templateId, file) {
  const formData = new FormData();
  formData.append("file", file);
  const centerId = await resolveWorkspaceCenterId();
  const template = await apiRequest(
    `/documents/templates/${encodeURIComponent(templateId)}/replace${buildQuery({ center_id: centerId })}`,
    {
      method: "POST",
      body: formData,
    },
  );
  data.documentTemplates = (data.documentTemplates || []).map((item) => (String(item.id) === String(template.id) ? template : item));
  data.templateOperationStatus = `Шаблон "${template.name || template.file_name}" обновлен для медцентра «${getWorkspaceCenterName()}».`;
  renderApp();
}

async function resetDocumentTemplateFile(templateId) {
  const centerId = await resolveWorkspaceCenterId();
  const template = await apiRequest(
    `/documents/templates/${encodeURIComponent(templateId)}/reset${buildQuery({ center_id: centerId })}`,
    {
      method: "POST",
    },
  );
  data.documentTemplates = (data.documentTemplates || []).map((item) => (String(item.id) === String(template.id) ? template : item));
  data.templateOperationStatus = `Для шаблона "${template.name || template.file_name}" в медцентре «${getWorkspaceCenterName()}» восстановлена встроенная версия.`;
  renderApp();
}

function getSelectedBackendClientId() {
  const client = getSelectedClient();
  return client?.backendId || client?.id || null;
}

function getSelectedBackendEncounterId() {
  const client = getSelectedClient();
  const visit = client ? getCurrentVisitForClient(client.id) : null;
  return visit?.backendId || null;
}

function buildQuery(params = {}) {
  const query = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== "") query.set(key, value);
  });
  const text = query.toString();
  return text ? `?${text}` : "";
}

function buildGeneratedDocumentUrl(fileName, { inline = false } = {}) {
  if (!fileName) return "";
  const query = inline ? "?inline=1" : "";
  return `${API_BASE_URL}/documents/generated/${encodeURIComponent(fileName)}${query}`;
}

function buildXmlExportArchiveUrl(exportDate) {
  return `${API_BASE_URL}/xml-exports/days/${encodeURIComponent(exportDate)}/archive`;
}

function resolveApiUrl(url) {
  if (!url) return "";
  try {
    return new URL(url).href;
  } catch {
    return new URL(url, API_BASE_URL).href;
  }
}

function isWordDocumentFile(fileName = "") {
  return String(fileName || "").toLowerCase().endsWith(".docx");
}

function isExcelDocumentFile(fileName = "") {
  const name = String(fileName || "").toLowerCase();
  return name.endsWith(".xls") || name.endsWith(".xlsx");
}

function isXmlGeneratedDocument(documentItem) {
  const type = String(documentItem?.type || documentItem?.templateType || "").toLowerCase();
  const fileName = String(documentItem?.fileName || documentItem?.file_name || "").toLowerCase();
  return type === "xml" || fileName.endsWith(".xml");
}

// Файл, который заменила повторная сборка дня: в списках он лишний шум.
function isSupersededXmlDocument(documentItem) {
  return String(documentItem?.fileDeleteReason || "") === "rebuilt";
}

const OFFICE_FILE_NAME_TRANSLIT = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z", и: "i", й: "y", к: "k", л: "l", м: "m",
  н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "h", ц: "ts", ч: "ch", ш: "sh", щ: "sch",
  ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya",
};

// Короткое латинское имя файла для ссылки в Word/Excel: «скк 070 новый формат_5_….xls» → «skk_070_novyy_format_5_….xls».
// Excel не открывает файл, если адрес длиннее ~218 символов, а русское имя в адресе
// раздувается в %D1%81… — каждая буква по 6 символов. Сервер выдаёт файл по токену, имя в адресе ему не важно.
function buildOfficeSafeFileName(fileName = "") {
  const name = String(fileName || "").split(/[\\/]/).pop();
  const dot = name.lastIndexOf(".");
  const extension = dot > 0 ? name.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, "") : "";
  const stem = (dot > 0 ? name.slice(0, dot) : name)
    .toLowerCase()
    .split("")
    .map((char) => OFFICE_FILE_NAME_TRANSLIT[char] ?? char)
    .join("")
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^[_-]+|[_-]+$/g, "")
    .slice(0, 60);
  return `${stem || "document"}${extension ? `.${extension}` : ""}`;
}

// Адрес временной ссылки для Word/Excel: последний сегмент пути заменяется латинским именем,
// а адрес кодируется один раз (раньше encodeURI кодировал уже закодированный %D0… повторно в %25D0…).
function buildOfficeFileUrl(fileUrl) {
  const text = String(fileUrl || "");
  let url;
  try {
    url = new URL(text);
  } catch {
    return encodeURI(text);
  }
  const segments = url.pathname.split("/");
  const last = segments.length - 1;
  if (segments[last] && /\/print-ticket\//.test(url.pathname)) {
    let decoded = segments[last];
    try {
      decoded = decodeURIComponent(decoded);
    } catch {
      // имя уже в виде как есть
    }
    segments[last] = buildOfficeSafeFileName(decoded);
    url.pathname = segments.join("/");
  }
  return url.href;
}

function buildWordProtocolUrl(fileUrl) {
  return `ms-word:ofv|u|${buildOfficeFileUrl(fileUrl)}`;
}

function buildExcelProtocolUrl(fileUrl) {
  return `ms-excel:ofv|u|${buildOfficeFileUrl(fileUrl)}`;
}

// Офисный файл открываем в самой программе по протоколу: печать тогда обычная, через Ctrl+P.
// Скачанный файл пришлось бы искать в загрузках и открывать вручную.
function getOfficeDocumentTarget(fileName = "", fileUrl = "") {
  if (isWordDocumentFile(fileName)) {
    return { appName: "Word", message: "Открываем справку в Microsoft Word.", url: buildWordProtocolUrl(fileUrl) };
  }
  if (isExcelDocumentFile(fileName)) {
    return { appName: "Excel", message: "Открываем документ в Microsoft Excel.", url: buildExcelProtocolUrl(fileUrl) };
  }
  return null;
}

function renderDocumentTargetWindow(targetWindow, options = {}) {
  if (!targetWindow || targetWindow.closed) return false;
  const {
    title = "Подготовка документа",
    message = "Документ формируется. Не закрывайте это окно.",
    fileUrl = "",
    officeAppName = "",
    officeUrl = "",
    error = false,
    autoCloseSeconds = 0,
  } = options;
  const actions =
    fileUrl || officeUrl
      ? `
        <div class="actions">
          ${officeUrl ? `<a class="primary" href="${escapeHtml(officeUrl)}">Открыть в Microsoft ${escapeHtml(officeAppName)}</a>` : ""}
          ${fileUrl ? `<a href="${escapeHtml(fileUrl)}">Скачать документ</a>` : ""}
        </div>
        ${officeUrl ? `<p class="hint">Если ${escapeHtml(officeAppName)} не открылся автоматически, нажмите кнопку выше.</p>` : ""}
        ${
          autoCloseSeconds > 0
            ? `<p class="hint" id="document-tab-autoclose">Эта вкладка закроется сама через ${autoCloseSeconds} с. <button type="button" id="document-tab-keep-open">Оставить открытой</button></p>`
            : ""
        }
      `
      : "";
  try {
    targetWindow.document.open();
    targetWindow.document.write(`<!doctype html>
<html lang="ru">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <style>
    :root { color-scheme: light; font-family: Inter, "Segoe UI", Arial, sans-serif; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f4f6f8; color: #17202a; }
    main { width: min(560px, calc(100% - 40px)); box-sizing: border-box; padding: 32px; border-radius: 18px; background: #fff; box-shadow: 0 18px 60px rgba(30, 47, 62, .14); }
    h1 { margin: 0 0 12px; font-size: 24px; }
    p { margin: 0; line-height: 1.5; color: ${error ? "#a61b1b" : "#52616f"}; }
    .actions { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 24px; }
    a { display: inline-flex; align-items: center; justify-content: center; min-height: 42px; padding: 0 18px; border: 1px solid #c8d1da; border-radius: 10px; color: #243746; text-decoration: none; font-weight: 600; }
    a.primary { border-color: #147d64; background: #147d64; color: #fff; }
    .hint { margin-top: 18px; font-size: 14px; color: #6f7d89; }
    .hint button { margin-left: 6px; padding: 4px 10px; border: 1px solid #c8d1da; border-radius: 8px; background: #fff; color: #243746; font: inherit; cursor: pointer; }
  </style>
</head>
<body>
  <main>
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(message)}</p>
    ${actions}
  </main>
</body>
</html>`);
    targetWindow.document.close();
    return true;
  } catch (error) {
    console.warn("Не удалось обновить окно документа", error);
    return false;
  }
}

function openDocumentTargetWindow(message = "Документ формируется. Не закрывайте это окно.") {
  const targetWindow = window.open("about:blank", "_blank");
  if (!targetWindow) {
    showToast("Браузер заблокировал окно документа");
    return null;
  }
  renderDocumentTargetWindow(targetWindow, { message });
  return targetWindow;
}

function showDocumentTargetError(targetWindow, message) {
  return renderDocumentTargetWindow(targetWindow, {
    title: "Не удалось открыть документ",
    message: message || "Повторите печать или скачайте документ из истории.",
    error: true,
  });
}

// Сколько живёт вкладка «Документ готов» после запуска Word/Excel. Документ уже открыт в программе,
// вкладка больше не нужна, а за день их набиралось по сотне. Запаса хватает, чтобы ответить на вопрос
// браузера «Открыть приложение Microsoft Word?», если галочка «Всегда разрешать» не стоит.
const OFFICE_DOCUMENT_TAB_CLOSE_SECONDS = 8;

// Закрывает вкладку документа через заданное время и возвращает сотрудника на рабочую вкладку.
// Кнопка «Оставить открытой» на самой вкладке отменяет закрытие.
function scheduleDocumentTargetWindowClose(targetWindow, seconds = OFFICE_DOCUMENT_TAB_CLOSE_SECONDS) {
  if (!targetWindow || targetWindow.closed) return null;
  let timerId = null;
  try {
    const keepOpenButton = targetWindow.document?.getElementById?.("document-tab-keep-open");
    keepOpenButton?.addEventListener("click", () => {
      window.clearTimeout(timerId);
      const notice = targetWindow.document.getElementById("document-tab-autoclose");
      if (notice) notice.textContent = "Вкладка останется открытой.";
    });
  } catch (error) {
    console.warn("Не удалось подключить кнопку «Оставить открытой»", error);
  }
  timerId = window.setTimeout(() => {
    if (targetWindow.closed) return;
    try {
      targetWindow.close();
      window.focus?.();
    } catch (error) {
      console.warn("Не удалось закрыть вкладку документа", error);
    }
  }, seconds * 1000);
  return timerId;
}

function openDocumentFileUrl(fileUrl, documentItem = null, targetWindow = null) {
  const fileName = documentItem?.fileName || documentItem?.file_name || fileUrl;
  const officeDocument = getOfficeDocumentTarget(fileName, fileUrl);
  const destinationUrl = officeDocument ? officeDocument.url : fileUrl;
  if (targetWindow && !targetWindow.closed) {
    if (officeDocument) {
      renderDocumentTargetWindow(targetWindow, {
        title: "Документ готов",
        message: officeDocument.message,
        fileUrl,
        officeAppName: officeDocument.appName,
        officeUrl: destinationUrl,
        autoCloseSeconds: OFFICE_DOCUMENT_TAB_CLOSE_SECONDS,
      });
    }
    targetWindow.location.href = destinationUrl;
    if (officeDocument) {
      scheduleDocumentTargetWindowClose(targetWindow);
    }
    return true;
  }
  window.location.href = destinationUrl;
  return true;
}

async function requestGeneratedDocumentPrintTicket(documentItem) {
  const fileName = documentItem?.fileName;
  if (!fileName) {
    throw new Error("Не найден файл документа для печати");
  }
  const ticket = await apiRequest(`/documents/generated/${encodeURIComponent(fileName)}/print-ticket`, {
    method: "POST",
  });
  return {
    ...ticket,
    file_url: resolveApiUrl(ticket?.file_url),
  };
}

const SILENT_PRINT_POLL_MS = 1500;
const SILENT_PRINT_WAIT_MS = 120000;

function waitForSilentPrint(ms) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function closeDocumentTargetWindow(targetWindow) {
  if (targetWindow && !targetWindow.closed) {
    targetWindow.close();
  }
}

// Тихая печать. Документ ставится в очередь печатного агента, выбранного на этом ПК («Печать на этом ПК»,
// print-agents.js), и печатается без окна выбора принтера. Задание получает только этот агент.
// Если агент не выбран, не в сети или не подтвердил прошлый документ, документ открывается, как раньше,
// и печатается вручную.
// Возвращает: "printed" — напечатано агентом; "opened" — открыт для ручной печати; "pending" — агент скачал
// документ, но не подтвердил печать: документ у принтера, второй раз не отправляем, проверяем принтер.
//
// Сервер не отдает агенту задание, которое тот не взял за 90 секунд или не скачал за 30 секунд после
// взятия. Программа ждет 120 секунд (SILENT_PRINT_WAIT_MS) — столько же, сколько сервер держит задание
// годным к печати. Поэтому документ, открытый вручную, агент уже не напечатает: ни позже, ни на чужом бланке.
async function printGeneratedDocumentDirectly(documentItem, options = {}) {
  const targetWindow = options.targetWindow || null;
  const fileName = documentItem?.fileName || documentItem?.file_name || "";
  const title = documentItem?.title || fileName || "документ";
  if (documentItem) documentItem.printReason = "";
  const openManually = async (message) => {
    if (message) {
      if (documentItem) documentItem.printReason = message;
      showToast(message, 6000);
    }
    await openGeneratedDocumentDirectly(documentItem, options);
    return "opened";
  };
  const printed = () => {
    closeDocumentTargetWindow(targetWindow);
    showToast(`Напечатано: ${title}`);
    return "printed";
  };
  const unconfirmed = () => {
    closeDocumentTargetWindow(targetWindow);
    showToast(
      `Агент не подтвердил печать «${title}»: документ у принтера и может выйти позже. Проверьте принтер и очередь печати Windows; второй раз не отправляйте.`,
      12000,
    );
    return "pending";
  };
  // Итог задания по его статусу; null — задание еще в работе.
  const settle = (current) => {
    if (current?.status === "done") return printed();
    // Агент скачал файл и пропал: документ мог напечататься, вручную его не открываем.
    if (current?.status === "failed" && current.result_unknown) return unconfirmed();
    if (current?.status === "failed") {
      return openManually(`Печать не удалась: ${current.error || "ошибка печатного агента"}. Документ открыт для ручной печати.`);
    }
    if (current?.status === "cancelled") {
      return openManually("Задание печати снято. Документ открыт для ручной печати.");
    }
    return null;
  };

  if (!fileName) {
    return openManually();
  }

  const printTarget = readPrintTarget();
  if (printTarget.mode === "manual") {
    return openManually();
  }
  if (printTarget.mode !== "agent") {
    return openManually("На этом ПК не выбран печатный агент: выберите его кнопкой с принтером в строке меню. Документ открыт для ручной печати.");
  }

  let job;
  try {
    job = await apiRequest("/print-jobs", {
      method: "POST",
      body: { file_name: fileName, copies: 1, agent_id: printTarget.agentId },
    });
  } catch (error) {
    // 409 — агент этого ПК не в сети, отозван, печатает другой медцентр или не подтвердил прошлый
    // документ. Причину называет сервер. Документ открываем вручную и говорим, почему.
    const reason = error?.status === 409 && error.message ? `${error.message}.` : "Не удалось отправить на печать.";
    return openManually(`${reason} Документ открыт для ручной печати.`);
  }

  showToast(`Отправили на печать: ${title}`);
  const deadline = Date.now() + SILENT_PRINT_WAIT_MS;
  while (Date.now() < deadline) {
    await waitForSilentPrint(SILENT_PRINT_POLL_MS);
    let current;
    try {
      current = await apiRequest(`/print-jobs/${job.id}`);
    } catch (error) {
      continue;
    }
    const outcome = settle(current);
    if (outcome) return outcome;
  }

  // Время вышло. Задание, файл которого агент не скачал, сервер уже снял: отмена это подтверждает.
  let finalJob = null;
  try {
    finalJob = await apiRequest(`/print-jobs/${job.id}/cancel`, { method: "POST" });
  } catch (error) {
    // 409 — агент уже скачал файл: документ у принтера, отменить нельзя. Другая ошибка — состояние
    // задания неизвестно. В обоих случаях второй раз документ не отправляем.
    finalJob = null;
  }
  if (finalJob?.status === "cancelled") {
    return openManually("Печатный агент не ответил. Документ открыт для ручной печати.");
  }
  return settle(finalJob) || unconfirmed();
}

function buildTemplateFileUrl(templateId, centerId = null) {
  return `${API_BASE_URL}/documents/templates/${encodeURIComponent(templateId)}/file${buildQuery({ center_id: centerId })}`;
}

function isContractDocument(documentItem) {
  const text = `${documentItem?.title || ""} ${documentItem?.fileName || ""} ${documentItem?.type || ""}`.toLowerCase();
  return text.includes("договор") || text.includes("contract");
}

async function openGeneratedDocumentInBrowser(documentItem) {
  const inlineUrl = buildGeneratedDocumentUrl(documentItem?.fileName, { inline: true });
  if (!inlineUrl) return false;
  await refreshPrintSettingsForDocument(documentItem);
  if (shouldPrintDocumentAsPdf(documentItem)) {
    try {
      return await openGeneratedDocumentPdfForPrint(documentItem);
    } catch (error) {
      const { what } = describePdfFallback(documentItem);
      console.warn(`Не удалось открыть PDF ${what}`, error);
      showToast(`PDF ${what} не открылся: ${humanizeApiError(error, "ошибка сервера")}.`, 10000);
    }
  }

  return openAuthorizedFileUrl(inlineUrl);
}

async function downloadGeneratedDocument(documentItem) {
  const fileName = documentItem?.fileName || documentItem?.file_name || "";
  if (!fileName) {
    throw new Error("Не найден файл документа для скачивания");
  }
  return downloadAuthorizedFileUrl(buildGeneratedDocumentUrl(fileName), fileName);
}

async function downloadXmlExportDayArchive(exportDate) {
  return downloadAuthorizedFileUrl(buildXmlExportArchiveUrl(exportDate), `xml-export-${exportDate}.zip`);
}

async function buildXmlExportDay(exportDate) {
  const result = await apiRequest(`/xml-exports/days/${encodeURIComponent(exportDate)}/build`, { method: "POST" });
  await loadWorkflowData();
  return result;
}

async function deleteXmlExportDay(exportDate) {
  await apiRequest(`/xml-exports/days/${encodeURIComponent(exportDate)}`, { method: "DELETE" });
  await loadWorkflowData();
}

async function deleteXmlGeneratedDocument(documentItem) {
  const documentId = documentItem?.backendId || documentItem?.id;
  if (!documentId || !isXmlGeneratedDocument(documentItem)) return;
  await apiRequest(`/xml-exports/documents/${encodeURIComponent(documentId)}`, { method: "DELETE" });
  await loadWorkflowData();
}

async function openGeneratedDocumentManually(documentItem, options = {}) {
  try {
    const ticket = await requestGeneratedDocumentPrintTicket(documentItem);
    const targetWindow = options.targetWindow;
    if (isWordDocumentFile(documentItem?.fileName || ticket.file_name || ticket.file_url)) {
      return openDocumentFileUrl(ticket.file_url, documentItem, targetWindow);
    }

    if (targetWindow && !targetWindow.closed) {
      targetWindow.location.href = ticket.file_url;
      return true;
    }
    const fileWindow = window.open(ticket.file_url, "_blank");
    if (fileWindow) {
      return true;
    }

    if (options.sameTabFallback !== false) {
      window.location.href = ticket.file_url;
      return true;
    }
  } catch (error) {
    console.warn("Не удалось открыть документ по временной ссылке", error);
  }
  return openGeneratedDocumentInBrowser(documentItem);
}

function buildGeneratedDocumentPdfUrl(fileName) {
  if (!fileName) return "";
  return `${API_BASE_URL}/documents/generated/${encodeURIComponent(fileName)}/pdf`;
}

// Справки, которые на пробу печатаются через PDF, по началу имени файла (имя шаблона). Включает
// их админ в «Сотрудниках» → «Печать через PDF»; выключенная справка печатается, как раньше.
const PDF_CERTIFICATE_FILE_PREFIXES = [
  ["pdf_gims", ["гимс (судна)"]],
  ["pdf_driver", ["водительская лицевая", "водительская обратн ст"]],
];

function getPdfCertificateSettingKey(fileName = "") {
  const baseName = String(fileName || "").split(/[\\/]/).pop().toLowerCase();
  if (!isExcelDocumentFile(baseName)) return "";
  const match = PDF_CERTIFICATE_FILE_PREFIXES.find(([, prefixes]) => prefixes.some((prefix) => baseName.startsWith(prefix)));
  return match ? match[0] : "";
}

// Документы Word и Excel, которые сервер переводит в PDF.
function isPdfConvertibleDocumentFile(fileName = "") {
  return isWordDocumentFile(fileName) || isExcelDocumentFile(fileName);
}

// Договор печатаем из браузера через PDF. На части ПК Word не открывается по ссылке
// ms-word: — договор падал в «Загрузки», и его искали и открывали вручную. PDF собирает
// сервер, браузер показывает его поверх программы и сразу открывает окно печати.
// Справки ГИМС и водительская — так же, если админ включил им печать через PDF.
// Остальные документы Word и Excel — тоже (с декабря 2026: в Word и Excel они открывались
// в новой вкладке, и вкладки копились). Админ выключает это переключателем «Остальные документы».
function shouldPrintDocumentAsPdf(documentItem) {
  const fileName = documentItem?.fileName || documentItem?.file_name || "";
  if (isWordDocumentFile(fileName) && isContractDocument(documentItem)) return true;
  const settingKey = getPdfCertificateSettingKey(fileName);
  if (settingKey) return Boolean(data.printSettings?.[settingKey]);
  if (!isPdfConvertibleDocumentFile(fileName)) return false;
  // Настройки не загрузились — остальные документы всё равно идут через PDF (по умолчанию включено).
  return data.printSettings?.pdf_other !== false;
}

function isPdfCertificateDocument(documentItem) {
  return Boolean(getPdfCertificateSettingKey(documentItem?.fileName || documentItem?.file_name || ""));
}

// Справка ложится на готовый бланк: браузер не должен ужимать лист «по размеру страницы».
const PDF_BLANK_PRINT_HINT = "В окне печати масштаб — «По умолчанию» (100%), не «По размеру страницы»: иначе поля съедут с бланка.";

// Подсказка про масштаб — для документов Excel: это бланки и листы с точной разметкой.
function getPdfPrintHint(documentItem) {
  const fileName = documentItem?.fileName || documentItem?.file_name || "";
  return isPdfCertificateDocument(documentItem) || isExcelDocumentFile(fileName) ? PDF_BLANK_PRINT_HINT : "";
}

// Что не открылось PDF-ом и куда открываем вместо него: для сообщения сотруднику.
function describePdfFallback(documentItem) {
  const fileName = documentItem?.fileName || documentItem?.file_name || "";
  if (isPdfCertificateDocument(documentItem)) {
    return { what: "справки", fallback: "Открываем справку, как раньше." };
  }
  if (isWordDocumentFile(fileName) && isContractDocument(documentItem)) {
    return { what: "договора", fallback: "Открываем договор в Word." };
  }
  return { what: "документа", fallback: "Открываем документ, как раньше." };
}

// Настройки печати через PDF читает любой сотрудник. Не загрузились — справки печатаются, как раньше.
async function loadPrintSettings() {
  try {
    data.printSettings = await apiRequest("/print-settings");
    data.printSettingsError = "";
  } catch (error) {
    data.printSettingsError = humanizeApiError(error, "Не удалось загрузить настройки печати");
  }
  return data.printSettings;
}

// Перед печатью документа берем свежие настройки: админ мог выключить PDF на другом ПК.
// Договор печатается через PDF всегда, ему настройки не нужны.
async function refreshPrintSettingsForDocument(documentItem) {
  const fileName = documentItem?.fileName || documentItem?.file_name || "";
  if (!isPdfConvertibleDocumentFile(fileName)) return;
  if (isWordDocumentFile(fileName) && isContractDocument(documentItem)) return;
  await loadPrintSettings();
}

async function savePrintSettings(payload) {
  try {
    data.printSettings = await apiRequest("/print-settings", {
      method: "PUT",
      body: JSON.stringify(payload),
      headers: {},
    });
    data.printSettingsError = "";
    renderApp();
    showToast("Настройки печати сохранены");
    return "";
  } catch (error) {
    return humanizeApiError(error, "Не удалось сохранить настройки печати");
  }
}

// PDF поверх программы: рамка на всю страницу с кнопками «Печать» и «Закрыть», печать сразу.
function openPdfPrintOverlay(title, objectUrl, hint = "") {
  document.getElementById("pdfPrintOverlay")?.querySelector("[data-pdf-overlay-close]")?.click();
  const overlay = document.createElement("div");
  overlay.id = "pdfPrintOverlay";
  overlay.setAttribute("style", "position:fixed;inset:0;z-index:10000;display:flex;flex-direction:column;background:#525659;");
  overlay.innerHTML = `
    <div style="display:flex;align-items:center;gap:12px;padding:8px 16px;background:#fff;color:#17202a;font-family:Inter,'Segoe UI',Arial,sans-serif;">
      <strong style="flex:1;font-size:15px;">${escapeHtml(title)}</strong>
      ${hint ? `<small style="flex:2;font-size:13px;color:#8a4b00;">${escapeHtml(hint)}</small>` : ""}
      <button type="button" class="primary-button" data-pdf-overlay-print>Печать</button>
      <button type="button" class="ghost-button" data-pdf-overlay-close>Закрыть</button>
    </div>
    <iframe title="${escapeHtml(title)}" src="${escapeHtml(objectUrl)}" style="flex:1;width:100%;border:0;"></iframe>
  `;
  document.body.appendChild(overlay);
  const frame = overlay.querySelector("iframe");
  const requestPrint = () => {
    try {
      frame.contentWindow.focus();
      frame.contentWindow.print();
    } catch (error) {
      console.warn("Не удалось открыть печать PDF", error);
    }
  };
  const close = () => {
    overlay.remove();
    document.removeEventListener("keydown", onKeydown);
    URL.revokeObjectURL(objectUrl);
  };
  const onKeydown = (event) => {
    if (event.key === "Escape") close();
  };
  frame.addEventListener("load", () => window.setTimeout(requestPrint, 300), { once: true });
  overlay.querySelector("[data-pdf-overlay-print]").addEventListener("click", requestPrint);
  overlay.querySelector("[data-pdf-overlay-close]").addEventListener("click", close);
  document.addEventListener("keydown", onKeydown);
  return true;
}

// Показывает PDF документа поверх программы, в этой же вкладке, и сразу вызывает печать.
// Вкладку документа, открытую заранее (пока документ собирался), закрываем: PDF ей не нужен,
// а вкладки «Документ формируется» копились за день десятками. Ошибку отдает наверх: тогда
// документ откроется, как раньше, в той же вкладке документа.
async function openGeneratedDocumentPdfForPrint(documentItem, targetWindow = null) {
  const fileName = documentItem?.fileName || documentItem?.file_name || "";
  const objectUrl = await fetchAuthorizedFileObjectUrl(buildGeneratedDocumentPdfUrl(fileName));
  if (targetWindow && !targetWindow.closed) {
    try {
      targetWindow.close();
    } catch (error) {
      console.warn("Не удалось закрыть вкладку документа", error);
    }
    window.focus?.();
  }
  return openPdfPrintOverlay(documentItem?.title || "Документ", objectUrl, getPdfPrintHint(documentItem));
}

async function openGeneratedDocumentDirectly(documentItem, options = {}) {
  const targetWindow = options.targetWindow || null;
  await refreshPrintSettingsForDocument(documentItem);
  if (shouldPrintDocumentAsPdf(documentItem)) {
    try {
      return await openGeneratedDocumentPdfForPrint(documentItem, targetWindow);
    } catch (error) {
      const { what, fallback } = describePdfFallback(documentItem);
      console.warn(`Не удалось открыть PDF ${what}, открываем документ, как раньше`, error);
      showToast(`PDF ${what} не открылся: ${humanizeApiError(error, "ошибка сервера")}. ${fallback}`, 10000);
    }
  }
  try {
    const ticket = await requestGeneratedDocumentPrintTicket(documentItem);
    return openDocumentFileUrl(ticket.file_url, documentItem, targetWindow);
  } catch (error) {
    console.warn("Не удалось открыть документ по временной ссылке, пробуем авторизованное открытие", error);
    try {
      const inlineUrl = buildGeneratedDocumentUrl(documentItem?.fileName, { inline: true });
      if (await openAuthorizedFileUrl(inlineUrl, { targetWindow })) {
        return true;
      }
    } catch (fallbackError) {
      console.warn("Не удалось открыть документ через авторизованную ссылку", fallbackError);
    }
    if (targetWindow && !targetWindow.closed) {
      showDocumentTargetError(targetWindow, humanizeApiError(error, "Не удалось открыть документ"));
    }
    throw error;
  }
}

function mapGeneratedDocument(item) {
  const template = data.documentTemplates.find((candidate) => String(candidate.id) === String(item.template_id));
  return {
    id: item.id,
    backendId: item.id,
    type: template?.template_type || "",
    templateType: template?.template_type || "",
    templateId: item.template_id,
    clientId: item.client_id,
    encounterId: item.encounter_id,
    title: template?.name || item.file_name || `Документ ${item.id}`,
    fileName: item.file_name,
    series: item.series || "",
    number: item.document_number || "",
    blankFormId: item.blank_form_id ?? null,
    blankNumber: item.blank_number_snapshot || "",
    cancelledAt: item.cancelled_at || null,
    cancelledReason: item.cancelled_reason || "",
    fileDeletedAt: item.file_deleted_at || null,
    fileDeleteReason: item.file_delete_reason || "",
    createdAt: item.generated_at,
    downloadUrl: buildGeneratedDocumentUrl(item.file_name),
  };
}

// Напечатанный в этой вкладке документ лежит ещё и в data.documents — копией
// ответа печати, из которой журнал берёт номер справки. Бланк потом могут
// списать («Нет» в окне результата печати) или освободить: сервер отменяет
// документ, а копия об этом не знала, и журнал показывал номер списанного
// бланка как выданный. Копия повторяет серверную версию того же документа.
function syncLocalDocumentsWithServer(serverDocuments) {
  const serverDocumentsById = new Map(
    serverDocuments
      .filter((documentItem) => documentItem.backendId)
      .map((documentItem) => [String(documentItem.backendId), documentItem]),
  );
  (data.documents || []).forEach((documentItem) => {
    const serverDocument = documentItem.backendId ? serverDocumentsById.get(String(documentItem.backendId)) : null;
    if (!serverDocument) return;
    documentItem.blankFormId = serverDocument.blankFormId;
    documentItem.blankNumber = serverDocument.blankNumber;
    documentItem.cancelledAt = serverDocument.cancelledAt;
    documentItem.cancelledReason = serverDocument.cancelledReason;
  });
}

// Освобождённый номер сервер снимает со всех документов бланка и отменяет их.
// Раздел «Бланки» после этого перечитывает только бланки, поэтому загруженные
// документы повторяют освобождение сами, иначе номер остаётся в журнале.
function releaseBlankInLoadedDocuments(blankFormId) {
  if (!blankFormId) return;
  const releasedAt = new Date().toISOString();
  [...(data.generatedDocuments || []), ...(data.documents || [])].forEach((documentItem) => {
    if (String(documentItem.blankFormId || "") !== String(blankFormId)) return;
    documentItem.blankFormId = null;
    documentItem.blankNumber = "";
    documentItem.cancelledAt = documentItem.cancelledAt || releasedAt;
  });
}

async function loadWorkflowData(options = {}) {
  const clientId = options.clientId ?? getSelectedBackendClientId();
  const encounterId = options.encounterId ?? getSelectedBackendEncounterId();
  const clientQuery = buildQuery({ client_id: clientId });
  const clientEncounterQuery = buildQuery({ client_id: clientId, encounter_id: encounterId });

  data.workflowDataLoading = true;
  data.workflowDataError = "";
  // quietStart: под открытой карточкой врача «загрузка» не видна, а лишняя
  // перерисовка всей страницы ей ни к чему.
  if (!options.quietStart) setTimeout(renderApp, 0);

  try {
    const [
      generatedDocuments,
      documentJournals,
      spoiledBlanks,
      patientConsents,
      medicalRecords,
      xmlExportDays,
    ] = await Promise.all([
      apiRequest(`/generated-documents${clientEncounterQuery}`),
      apiRequest(`/document-journals${clientQuery}`),
      apiRequest("/document-journals/spoiled-blanks"),
      apiRequest(`/patient-consents${clientEncounterQuery}`),
      apiRequest(`/medical-records${clientQuery}`),
      canAccessServiceWorkspace()
        ? apiRequest("/xml-exports/days").catch((error) => {
            console.warn("Failed to load XML export days", error);
            return [];
          })
        : Promise.resolve([]),
    ]);

    data.generatedDocuments = Array.isArray(generatedDocuments) ? generatedDocuments.map(mapGeneratedDocument) : [];
    syncLocalDocumentsWithServer(data.generatedDocuments);
    data.xmlExportDays = Array.isArray(xmlExportDays) ? xmlExportDays : [];
    data.documentJournals = Array.isArray(documentJournals) ? documentJournals : [];
    data.spoiledBlanks = Array.isArray(spoiledBlanks) ? spoiledBlanks : [];
    data.patientConsents = Array.isArray(patientConsents) ? patientConsents : [];
    data.medicalRecords = Array.isArray(medicalRecords) ? medicalRecords : [];

    const recordId = data.medicalRecords[0]?.id;
    data.medicalRecordEntries = recordId
      ? await apiRequest(`/medical-records/entries?medical_record_id=${encodeURIComponent(recordId)}`)
      : [];
    if (!Array.isArray(data.medicalRecordEntries)) data.medicalRecordEntries = [];
    data.workflowDataLoaded = true;
  } catch (error) {
    data.workflowDataError = humanizeApiError(error, "Не удалось загрузить журналы и карту пациента");
    console.warn("Failed to load workflow data", error);
  } finally {
    data.workflowDataLoading = false;
    renderApp();
  }
}

function parseRuDateToIso(value, fallback = "1900-01-01") {
  const text = String(value || "").trim();
  const match = text.match(/^(\d{2})\.(\d{2})\.(\d{4}|\d{2})(?:[\s,].*)?$/);
  if (match) {
    const year = match[3].length === 2 ? expandTwoDigitYear(match[3]) : match[3];
    const isoDate = `${year}-${match[2]}-${match[1]}`;
    return isValidIsoCalendarDate(isoDate) ? isoDate : fallback;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    return isValidIsoCalendarDate(text) ? text : fallback;
  }
  return fallback;
}

function isValidIsoCalendarDate(value) {
  const match = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1) return false;
  return day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function expandTwoDigitYear(value) {
  const year = Number(value);
  if (Number.isNaN(year)) return String(value);
  const currentYear = new Date().getFullYear();
  const currentCentury = Math.floor(currentYear / 100) * 100;
  const currentTwoDigitYear = currentYear % 100;
  return String((year <= currentTwoDigitYear + 20 ? currentCentury : currentCentury - 100) + year).padStart(4, "0");
}

function upsertClientInMemory(client) {
  if (!client) return null;
  const mappedClient = client.rawApiClient ? client : mapApiClient(client);
  if (mappedClient.rawApiClient && Object.hasOwn(mappedClient.rawApiClient, "legacy_payload_json")) {
    data.fullClientsById[String(mappedClient.backendId || mappedClient.id)] = mappedClient;
  }
  const mergeClient = (existing, incoming) => {
    const existingServices = Array.isArray(existing?.services) ? existing.services : [];
    const incomingServices = Array.isArray(incoming?.services) ? incoming.services : [];
    return {
      ...existing,
      ...incoming,
      services: incomingServices.length ? incomingServices : existingServices,
    };
  };
  const existingIndex = data.clients.findIndex(
    (item) =>
      String(item.backendId || item.id) === String(mappedClient.backendId || mappedClient.id) ||
      String(item.patientNumber || "") === String(mappedClient.patientNumber || ""),
  );
  if (existingIndex >= 0) {
    data.clients[existingIndex] = mergeClient(data.clients[existingIndex], mappedClient);
  } else {
    data.clients.unshift(mappedClient);
  }

  // Данные клиента получает каждая его строка журнала. Раньше они ложились
  // только в первую и затирали её обращение: у пары ВУ + 071у это строка 071у,
  // и после печати ВУ она показывала категории и бланк водительской справки,
  // а печать из неё открывала ВУ.
  let hasDashboardRow = false;
  data.backendClients.forEach((row, index) => {
    if (String(row.id) !== String(mappedClient.id)) return;
    hasDashboardRow = true;
    data.backendClients[index] = mergeClientIntoDashboardRow(row, mergeClient(row, mappedClient));
  });
  if (!hasDashboardRow) {
    data.backendClients.unshift(mappedClient);
  }
  // Таблица изменена на месте: следующее тихое обновление сверит ее с сервером заново.
  dashboardRowsSnapshot = { url: "", text: "" };

  invalidateClientPool();
  return mappedClient;
}

function showClientInDashboardResults(client, options = {}) {
  const mappedClient = upsertClientInMemory(client);
  if (!mappedClient) return null;
  if (options.pin !== false) {
    pinDashboardClient(mappedClient);
  }

  if (options.resetSearch) {
    appState.clientSearch = "";
    data.backendSearch = "";
  }
  appState.selectedClientId = mappedClient.id;
  appState.dashboardPage = 1;
  data.backendClientsLoaded = true;
  data.backendSearchLoading = false;
  data.backendSearchError = "";
  invalidateClientPool();
  renderApp();
  void loadDashboardDoctorStatuses(getVisibleDashboardClients(), { render: true });
  if (options.refresh !== false) {
    window.setTimeout(() => loadClientsFromBackend(appState.clientSearch), 0);
  }
  return mappedClient;
}

function getVisitTitle(visit) {
  if (!visit) return "Обращение не создано";
  return `Обращение от ${visit.visitDate || formatDateTime(visit.createdAt)}`;
}

function getDoctorRoleIdByLabel(label) {
  const normalized = String(label || "").trim().toLowerCase();

  const map = {
    "гинеколог": "gynecologist",
    "стоматолог": "dentist",
    "дерматолог": "dermatologist",
    "невролог": "neurologist",
    "хирург": "surgeon",
    "отоларинголог": "otolaryngologist",
    "офтальмолог": "ophthalmologist",
    "терапевт": "therapist",
    "психиатр-нарколог": "psychiatrist-narcologist",
    "нарколог": "psychiatrist-narcologist",
    "психиатр": "psychiatrist",
    "инфекционист": "infectionist",
    "фтизиатр": "phthisiatrist",
    "узист": "uzist",
    "председатель": "chairman",
  };

  return map[normalized] || null;
}

function getDoctorFullName(doctorRoleId) {
  return String(data.doctorDirectory?.[String(doctorRoleId || "").trim()] || "").trim();
}

// Пишет ФИО в справочник названного медцентра. Экран обновляется, только если
// оператор всё ещё в этом центре: ответ на запрос, отправленный до переключения,
// не должен подменить врачей нового центра.
function applyDoctorFullNameForCenter(centerName, doctorRoleId, value) {
  const roleId = String(doctorRoleId || "").trim();
  if (!roleId) return;
  const normalized = String(value || "").replace(/\s+/g, " ").trim();
  if (!data.doctorDirectoryByCenter || typeof data.doctorDirectoryByCenter !== "object") {
    data.doctorDirectoryByCenter = {};
  }
  const directory = { ...(data.doctorDirectoryByCenter[centerName] || {}) };
  if (normalized) {
    directory[roleId] = normalized;
  } else {
    delete directory[roleId];
  }
  data.doctorDirectoryByCenter[centerName] = directory;
  doctorDirectoryRevision += 1;
  if (getWorkspaceCenterName() === centerName) {
    data.doctorDirectory = { ...directory };
  }
}

function setDoctorFullName(doctorRoleId, value) {
  applyDoctorFullNameForCenter(getWorkspaceCenterName(), doctorRoleId, value);
}

async function saveDoctorFullName(doctorRoleId, value) {
  const roleId = String(doctorRoleId || "").trim();
  if (!roleId) return null;

  // Медцентр и введённое значение запоминаем до первого await: пока идёт запрос,
  // оператор может переключить центр, и ни тело запроса, ни ответ не должны
  // попасть в справочник соседнего медцентра.
  const centerName = getWorkspaceCenterName();
  const previousValue = getDoctorFullName(roleId);
  const submittedValue = String(value || "").replace(/\s+/g, " ").trim();
  applyDoctorFullNameForCenter(centerName, roleId, submittedValue);
  persistDemoState();

  try {
    const centerId = await resolveCenterIdForVisit({ center: centerName }, { center: centerName });
    const savedRole = await apiRequest(
      `/doctor-roles/${encodeURIComponent(roleId)}?center_id=${encodeURIComponent(centerId)}`,
      {
        method: "PUT",
        body: JSON.stringify({ full_name: submittedValue || null }),
      },
    );
    applyDoctorFullNameForCenter(centerName, roleId, savedRole.full_name || "");
    if (getWorkspaceCenterName() === centerName) {
      const role = doctorRoles.find((item) => String(item.code) === roleId);
      if (role) role.fullName = savedRole.full_name || "";
    }
    persistDemoState();
    return savedRole;
  } catch (error) {
    applyDoctorFullNameForCenter(centerName, roleId, previousValue);
    persistDemoState();
    throw error;
  }
}

function queueDoctorFullNameSave(doctorRoleId, value) {
  const roleId = String(doctorRoleId || "").trim();
  // Ключ с медцентром: одну и ту же специальность сохраняют в разных центрах, и
  // по ключу из одной роли сохранение второго центра вытесняло бы первое —
  // документ успел бы сформироваться до того, как ФИО доехало до сервера.
  const saveKey = `${getWorkspaceCenterName()}::${roleId}`;
  const savePromise = saveDoctorFullName(roleId, value);
  doctorDirectorySavePromises.set(saveKey, savePromise);
  savePromise.finally(() => {
    if (doctorDirectorySavePromises.get(saveKey) === savePromise) {
      doctorDirectorySavePromises.delete(saveKey);
    }
  });
  return savePromise;
}

async function waitForDoctorDirectorySaves() {
  await Promise.all(Array.from(doctorDirectorySavePromises.values()));
}

// ФИО врача в конкретном медцентре. Для чужого центра берём его кэш, а если
// кэша нет — возвращаем пусто: пусть подпись останется той, что уже сохранена в
// осмотре. Подписывать чужой осмотр врачом своего центра нельзя.
function getDoctorFullNameForCenter(centerName, doctorRoleId) {
  const roleId = String(doctorRoleId || "").trim();
  if (!roleId) return "";
  const name = String(centerName || "").trim();
  if (!name || name === getWorkspaceCenterName()) return getDoctorFullName(roleId);
  return String(data.doctorDirectoryByCenter?.[name]?.[roleId] || "").trim();
}

function getDoctorDisplayName(doctorRoleId) {
  const fullName = getDoctorFullName(doctorRoleId);
  if (fullName) return fullName;
  const template = getDoctorTemplate(doctorRoleId);
  if (template?.name) return template.name;

  const role = doctorRoles.find((item) => String(item.id) === String(doctorRoleId) || item.code === doctorRoleId);
  return role?.name || doctorRoleId;
}

function getDoctorSignatureName(doctorRoleId, client = null, fallbackName = "", centerName = "") {
  const roleId = String(doctorRoleId || "").trim();
  const normalizedFallback = String(fallbackName || "").trim();
  const template = getDoctorTemplate(roleId);
  const role = doctorRoles.find((item) => String(item.id) === roleId || item.code === roleId);
  const genericNames = new Set(
    [template?.name, role?.name, roleId, "Врач", "Председатель", "ПРЕДСЕДАТЕЛЬ"]
      .filter(Boolean)
      .map((value) => String(value).trim().toLowerCase()),
  );
  const directoryName = getDoctorFullNameForCenter(centerName, roleId);
  if (directoryName) return directoryName;

  if (normalizedFallback && !genericNames.has(normalizedFallback.toLowerCase())) {
    return normalizedFallback;
  }

  // Легаси-ФИО в карточке клиента приехали из старой базы одного медцентра —
  // первого. Для остальных центров это чужой врач: сервер такое имя не
  // перепишет (у центра нет своей записи), и им была бы подписана справка.
  const scopedCenterName = String(centerName || "").trim();
  if (!scopedCenterName || scopedCenterName === WORKSPACE_CENTER_NAMES[0]) {
    const clientDoctorName = getClientDoctorFullName(client, roleId);
    if (clientDoctorName) return clientDoctorName;
  }

  if (scopedCenterName) {
    // Подпись просили для конкретного медцентра, и ФИО у него не заведено.
    // getDoctorDisplayName снова заглянул бы в справочник рабочего центра, и
    // осмотр чужого центра получил бы нашего врача — поэтому подписываем
    // обобщённо, названием специальности.
    return template?.name || role?.name || roleId;
  }

  return getDoctorDisplayName(roleId, client);
}

function buildDoctorExamFields(template) {
  const result = {};

  (template?.fields || []).forEach((field) => {
    if (
      (field.type === "radio" || field.type === "select") &&
      field.defaultValue === undefined &&
      Array.isArray(field.options) &&
      field.options.length
    ) {
      result[field.key] = field.options[0];
    } else {
      result[field.key] = field.defaultValue ?? "";
    }
  });

  return result;
}

const CHAIRMAN_CERTIFICATE_DEFAULTS = {
  certificate086: {
    diagnosis:
      "патология органа зрения не выявлено, Патология ЛОР-органов не выявлено, рентгенологической симптоматики не выявлено, хирургической патологии не выявлено, По здоровью, По здоровью, по здоровью",
    clearDriverFields: true,
  },
  certificate095: {
    diagnosis:
      "патология органа зрения не выявлено, Патология ЛОР-органов не выявлено, рентгенологической симптоматики не выявлено, хирургической патологии не выявлено, По здоровью, По здоровью, по здоровью",
    clearDriverFields: true,
  },
  pool: {
    medicalRequirements: (client) => `${buildPoolAdmissionVerb(client)} к занятиям спортом и плаванию в бассейне.`,
    conclusionText: (client) => `${buildPoolAdmissionVerb(client)} к занятиям спортом и плаванию в бассейне.`,
    diagnosis:
      "патология органа зрения не выявлено, Патология ЛОР-органов не выявлено, очаговой инфильтративной симптоматики не выявлено, хирургической патологии не выявлено, По здоровью, По здоровью, Практически здоров",
    validity: "6 мес",
    clearDriverFields: true,
  },
};

const CHAIRMAN_DRIVER_FIELD_KEYS = [
  "driverCategories",
  "categoryA",
  "categoryB",
  "categoryC",
  "categoryD",
  "categoryBE",
  "categoryCE",
  "categoryDE",
  "categoryTram",
  "categoryTrolleybus",
  "categoryM",
  "categoryA1",
  "categoryB1",
  "categoryC1",
  "categoryD1",
  "categoryC1E",
  "categoryD1E",
  "categoryTractor",
  "categoryBoat",
  "categorySailing",
  "indicationManual",
  "indicationAutomatic",
  "indicationAcoustic",
  "indicationGlasses",
  "indicationHearingAid",
  "indicationNoHiring",
  "indicationOneYear",
  "restrictionAM",
  "restrictionBBE",
  "restrictionCCE",
  "restrictionNoHands",
  "restrictionNoLegs",
];

function getClientSexKey(client) {
  const sex = String(client?.sex || client?.rawApiClient?.sex || client?.gender || client?.rawApiClient?.gender || "").toLowerCase();
  if (/^(f|female|woman|ж|жен|женский)$/.test(sex) || sex.includes("жен")) return "female";
  if (/^(m|male|man|м|муж|мужской)$/.test(sex) || sex.includes("муж")) return "male";
  const patronymic = String(client?.fullName || "").trim().split(/\s+/)[2] || "";
  if (/(вна|чна|ична)$/i.test(patronymic)) return "female";
  if (/(вич|ич)$/i.test(patronymic)) return "male";
  return "";
}

function buildPoolAdmissionVerb(client) {
  const sex = getClientSexKey(client);
  if (sex === "female") return "Допущена";
  if (sex === "male") return "Допущен";
  return "Допущен(а)";
}

function extractRuDate(value) {
  return String(value ?? "").match(/\b\d{2}\.\d{2}\.(?:\d{4}|\d{2})\b/)?.[0] || "";
}

function extractDemoDate(value) {
  const text = String(value ?? "").trim();
  if (!text) return "";
  const ruDate = extractRuDate(text);
  if (ruDate) return ruDate;
  if (/^\d{4}-\d{2}-\d{2}(?:[T\s].*)?$/.test(text)) return formatApiDate(text);
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toLocaleDateString("ru-RU", RU_DATE_FORMAT_OPTIONS);
  }
  return "";
}

function getObjectValueByKey(source, key) {
  if (!source || typeof source !== "object") return "";
  if (Object.prototype.hasOwnProperty.call(source, key)) return source[key];
  const normalizedKey = String(key || "").trim().toLowerCase();
  if (!normalizedKey) return "";
  const matchedKey = Object.keys(source).find((sourceKey) => String(sourceKey || "").trim().toLowerCase() === normalizedKey);
  return matchedKey ? source[matchedKey] : "";
}

function firstFilledValueFromObjects(objects = [], keys = []) {
  for (const source of objects) {
    if (!source || typeof source !== "object") continue;
    for (const key of keys) {
      const value = getObjectValueByKey(source, key);
      if (String(value ?? "").trim()) return value;
    }
  }
  return "";
}

const CHAIRMAN_EKG_DATE_KEYS = [
  "ekgDate",
  "ekg_date",
  "ecgDate",
  "ecg_date",
  "ekg",
  "ecg",
  "EKG",
  "ECG",
  "DateEKG",
  "EKGDate",
  "ECGDate",
  "qdfMain.EKG",
  "qdfMain.EKGDate",
  "instrumental_study_date",
  "ЭКГ",
  "Дата ЭКГ",
  "instrumentalStudyDate",
];

const CHAIRMAN_FLUOROGRAPHY_DATE_KEYS = [
  "fluorographyDate",
  "fluorography_date",
  "fluorography",
  "fluoroDate",
  "fluoro_date",
  "fluoro",
  "flg",
  "flg_date",
  "FLG",
  "FLGDate",
  "DateFLG",
  "qdfMain.flg",
  "qdfMain.FLG",
  "qdfMain.Fluorography",
  "ФЛГ",
  "Флюорография",
  "Дата флюорографии",
];

function getChairmanInitialDate(client, visit, keys) {
  const raw = client?.rawApiClient || {};
  const legacy = raw.legacy_payload_json || client?.legacy_payload_json || {};
  const details = Object.values(getVisitServiceDetails(visit)).filter((detail) => detail && typeof detail === "object");
  return extractDemoDate(firstFilledValueFromObjects([client, raw, legacy, getDriverDetailFromVisit(visit), ...details], keys));
}

function todayRuDate() {
  return new Date().toLocaleDateString("ru-RU", RU_DATE_FORMAT_OPTIONS);
}

const CHAIRMAN_AUTO_EKG_CONCLUSION_PREFIX =
  "Ритм синусовый, ЧСС , нормальная электрическая позиция сердца, ЭКГ-комплексы без особенностей";
const GUARD_CHAIRMAN_AUTO_EKG_CONCLUSION_PREFIX =
  "Ритм синусовый, ЧСС, ЭОС нормальное положение, ЭКГ без особенностей";
const CHAIRMAN_AUTO_EKG_PREFIX = "Медицинский центр ООО «Мед-Авто»";
const LEGACY_CHAIRMAN_AUTO_EKG_PREFIX = 'Медицинский центр ООО "ЦМО "ЮЛМЕД"';

function buildChairmanAutoEkgConclusion(date, formType = "") {
  const finalDate = extractRuDate(date) || todayRuDate();
  if (formType === "guard") {
    return `${GUARD_CHAIRMAN_AUTO_EKG_CONCLUSION_PREFIX} от ${finalDate}`;
  }
  return `${CHAIRMAN_AUTO_EKG_CONCLUSION_PREFIX} от ${finalDate}`;
}

function buildChairmanAutoEkgText(date) {
  return `${CHAIRMAN_AUTO_EKG_PREFIX}, ЭКГ от ${extractRuDate(date) || todayRuDate()}`;
}

function buildChairmanAutoFluorographyText(date) {
  return `от ${extractRuDate(date) || todayRuDate()} ОГК б.п.`;
}

function isChairmanAutoEkgText(value) {
  const text = String(value ?? "").trim();
  if (!text.includes("ЭКГ от ")) return false;
  return [CHAIRMAN_AUTO_EKG_PREFIX, LEGACY_CHAIRMAN_AUTO_EKG_PREFIX].some((prefix) => text.startsWith(prefix));
}

function isChairmanAutoFluorographyText(value) {
  return /^от \d{2}\.\d{2}\.(?:\d{4}|\d{2}) ОГК б\.п\.$/.test(String(value ?? "").trim());
}

function isChairmanAutoEkgConclusionText(value, formType = "") {
  const text = String(value ?? "").trim();
  if (!text) return false;
  if (text.startsWith(`${CHAIRMAN_AUTO_EKG_CONCLUSION_PREFIX} от `)) return true;
  return formType === "guard" && text.startsWith(`${GUARD_CHAIRMAN_AUTO_EKG_CONCLUSION_PREFIX} от `);
}

function applyCertificateDefaultsToChairmanFields(fields = {}, visit = null) {
  const formType = getChairmanFormTypeForVisit(visit);
  const defaults = CHAIRMAN_CERTIFICATE_DEFAULTS[formType] || {};
  const usesDriverBaseDefaults = formType === "driver" || formType === "default";
  if (!CHAIRMAN_CERTIFICATE_DEFAULTS[formType] && formType !== "guard" && !usesDriverBaseDefaults) return fields;

  const result = { ...fields };
  const client = visit ? getClientPool().find((item) => String(item.id) === String(visit.clientId)) : getSelectedClient();
  const visitDate = extractRuDate(visit?.visitDate) || extractRuDate(visit?.createdAt) || todayRuDate();
  const currentEkgValue = String(result.ekg ?? "").trim();
  const storedAutoEkgDate = isChairmanAutoEkgText(currentEkgValue) ? extractRuDate(currentEkgValue) : "";
  const ekgDate = storedAutoEkgDate || getChairmanInitialDate(client, visit, CHAIRMAN_EKG_DATE_KEYS) || visitDate;
  const fluorographyDate = getChairmanInitialDate(client, visit, CHAIRMAN_FLUOROGRAPHY_DATE_KEYS) || visitDate;
  const resolveDefault = (value) => (typeof value === "function" ? value(client, visit, result) : value);
  const setIfBlank = (key, value) => {
    if (String(result[key] ?? "").trim()) return;
    result[key] = resolveDefault(value);
  };
  const setIfBlankOrAuto = (key, value, isAutoValue) => {
    const currentValue = String(result[key] ?? "").trim();
    if (currentValue && !isAutoValue(currentValue)) return;
    result[key] = resolveDefault(value);
  };

  if (defaults.clearDriverFields) {
    CHAIRMAN_DRIVER_FIELD_KEYS.forEach((key) => {
      result[key] = key === "driverCategories" ? "" : false;
    });
  }

  setIfBlank("examDate", visitDate);
  setIfBlankOrAuto("ekg", buildChairmanAutoEkgText(ekgDate), isChairmanAutoEkgText);
  if (formType === "guard" && String(result.ekgConclusion ?? "").trim().startsWith(`${CHAIRMAN_AUTO_EKG_CONCLUSION_PREFIX} от `)) {
    result.ekgConclusion = "";
  }
  setIfBlankOrAuto("ekgConclusion", buildChairmanAutoEkgConclusion(ekgDate, formType), (value) =>
    isChairmanAutoEkgConclusionText(value, formType),
  );
  setIfBlankOrAuto("fluorography", buildChairmanAutoFluorographyText(fluorographyDate), isChairmanAutoFluorographyText);
  if (defaults.medicalRequirements) setIfBlank("medicalRequirements", defaults.medicalRequirements);
  if (Object.prototype.hasOwnProperty.call(defaults, "diagnosis")) setIfBlank("diagnosis", defaults.diagnosis);
  if (defaults.conclusionText) setIfBlank("conclusionText", defaults.conclusionText);
  setIfBlank("conclusion", "Годен");
  setIfBlank("validity", defaults.validity || "1 год");
  setIfBlank("organ", "По возрасту");

  return result;
}

function getVisitsForClient(clientId) {
  ensureVisitsStore();
  return data.visits
    .filter((visit) => String(visit.clientId) === String(clientId))
    .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
}

function getCurrentVisitForClient(clientId) {
  ensureVisitsStore();
  const active = data.visits.find(
    (visit) => String(visit.id) === String(appState.activeVisitId) && String(visit.clientId) === String(clientId),
  );
  if (active) return active;
  return getVisitsForClient(clientId)[0] || null;
}

// За один день у клиента бывает несколько обращений: ВУ и 071у — это две строки
// журнала. Печатаем ту, что выбрал оператор: без неё «текущим» оказывается
// последнее заведённое обращение (071у), и водительская справка уходит в его
// строку. Договор так выбирает обращение с самого начала.
function getSelectedJournalVisitForClient(clientId) {
  return activateClientEncounter(clientId, appState.selectedEncounterId) || getCurrentVisitForClient(clientId);
}

// Услуги клиента, оформленные за один день в одном медцентре, — одна группа.
// У каждой услуги своё обращение и своя строка журнала, но карточка клиента
// показывает их вместе, а договор печатается один на всю группу. Так работает
// и ручное добавление, и загрузка клиентов из Excel.
function getVisitServiceGroup(visit) {
  if (!visit?.backendId) return [];
  const visitDate = parseRuDateToIso(visit.visitDate, "");
  return data.visits
    .filter(
      (item) =>
        item.backendId &&
        String(item.clientId) === String(visit.clientId) &&
        String(item.centerId ?? "") === String(visit.centerId ?? "") &&
        parseRuDateToIso(item.visitDate, "") === visitDate,
    )
    .sort((a, b) => Number(a.backendId) - Number(b.backendId));
}

async function loadClientServiceGroup(client, encounterId = null) {
  if (!client) return [];
  await loadEncountersForClient(client);
  const visit = activateClientEncounter(client.id, encounterId) || getCurrentVisitForClient(client.id);
  if (visit) appState.activeVisitId = visit.id;
  return getVisitServiceGroup(visit);
}

async function openClientModalWithServiceGroup(clientId, options = {}) {
  if (!window.openClientModal) return;
  const client = options.client || getClientPool().find((item) => String(item.id) === String(clientId)) || null;
  const serviceGroup = client ? await loadClientServiceGroup(client, appState.selectedEncounterId) : null;
  window.openClientModal(clientId, { ...options, serviceGroup });
}

function createVisitForClient(clientId, options = {}) {
  ensureVisitsStore();
  const client = getClientPool().find((item) => String(item.id) === String(clientId));
  if (!client) return null;

  const serviceNames = Array.isArray(options.serviceNames)
    ? options.serviceNames
    : Array.isArray(client.services)
      ? client.services.slice()
      : [];

  const visit = {
    id: generateId("visit"),
    clientId,
    createdAt: new Date().toISOString(),
    visitDate: formatDateTime(new Date()),
    serviceNames,
    serviceIds: Array.isArray(options.serviceIds) ? options.serviceIds.map((id) => String(id)) : [],
    serviceDetails: options.serviceDetails || {},
    clientSex: options.clientSex || getClientSexKey(client) || "",
    // Рабочий центр оператора. Если клиент лежит в других центрах, при сохранении обращение
    // уходит в его центр (см. resolveClientVisitCenterId), а не в рабочий.
    centerId: null,
    center: getWorkspaceCenterName(),
    paymentType: options.paymentType || "Наличные",
    amount: Number(options.amount ?? calculateVisitAmount(serviceNames)),
    comment: options.comment || "",
    examIds: [],
    documentIds: [],
    status: options.status || "draft",
  };

  data.visits.unshift(visit);
  appState.activeVisitId = visit.id;
  appState.visitServiceGroupFilter = "all";
  appState.visitServiceSearch = "";
  persistDemoState();
  ensureRequiredDoctorExamsForVisit(client, visit);
  if (options.syncBackend !== false) syncVisitToBackend(visit, client);

  return visit;
}

async function createVisitsForClientByServices(client, serviceDrafts = [], options = {}) {
  const drafts = Array.isArray(serviceDrafts) ? serviceDrafts.filter((item) => item?.serviceId) : [];
  if (!client || !drafts.length) return [];

  // Услугу, добавленную в карточку прошлого дня, заводим в тот же день и центр,
  // иначе она выпадет из карточки и из договора этого дня.
  const centerId = options.centerId || await resolveClientVisitCenterId(client);
  const encounterDate = options.encounterDate || getLocalDateInputValue();
  const savedItems = await apiRequest("/encounters/by-services", {
    method: "POST",
    body: JSON.stringify({
      center_id: centerId,
      client_id: Number(client.backendId || client.id),
      encounter_date: encounterDate,
      services: drafts.map((draft) => ({
        service_id: Number(draft.serviceId),
        unit_price: Number(draft.amount || 0),
        payment_type: draft.paymentType || "cash",
        comment: draft.comment || null,
        notes: JSON.stringify(draft.detail || {}),
      })),
    }),
  });

  if (!Array.isArray(savedItems) || savedItems.length !== drafts.length) {
    throw new Error("Backend вернул неполный список созданных обращений");
  }

  const visits = savedItems.map((savedItem, index) => {
    const draft = drafts[index];
    const visit = createVisitForClient(client.id, {
      serviceNames: [draft.serviceName],
      serviceIds: [String(draft.serviceId)],
      serviceDetails: { [String(draft.serviceId)]: { ...(draft.detail || {}) } },
      clientSex: draft.clientSex || getClientSexKey(client) || "",
      amount: Number(draft.amount || 0),
      paymentType: draft.paymentType || "cash",
      comment: draft.comment || "",
      syncBackend: false,
    });
    if (!visit) return null;
    visit.backendId = savedItem?.encounter?.id || null;
    // Центр запоминаем тот, что сохранил сервер: по нему идут бланки и шаблоны печати.
    visit.centerId = savedItem?.encounter?.center_id ?? null;
    visit.center = getCenterNameForContext(visit.centerId, null, client);
    visit.status = savedItem?.encounter?.status || "draft";
    visit.__backendServicesSaved = true;
    return visit;
  }).filter(Boolean);

  await Promise.all(visits.map((visit) => loadDoctorExamsForClient(client, visit)));

  const activeVisit = visits[0] || null;
  appState.activeVisitId = activeVisit?.id || null;
  appState.selectedEncounterId = activeVisit?.backendId || null;
  persistDemoState();
  return visits;
}

function createVisitForClientIfNeeded(clientId, options = {}) {
  const existing = getCurrentVisitForClient(clientId);
  if (!options.forceNew && existing && existing.status !== "closed") return existing;
  return createVisitForClient(clientId, options);
}

async function createVisitAndOpenEditor(selectedClient) {
  if (!selectedClient) {
    showToast("Сначала выбери клиента");
    return null;
  }

  const visit = createVisitForClient(selectedClient.id, {
    serviceNames: [],
    serviceIds: [],
    serviceDetails: {},
    amount: 0,
  });

  if (!visit) {
    showToast("Не удалось создать обращение");
    return null;
  }

  appState.selectedClientId = selectedClient.id;
  appState.activeVisitId = visit.id;
  appState.page = "chart";
  persistDemoState();
  renderApp();

  await syncVisitToBackend(visit, selectedClient);
  await loadClientWorkspace(selectedClient);
  renderApp();
  showToast("Обращение создано, выбери услуги");
  return visit;
}

function updateVisit(visitId, patch = {}) {
  ensureVisitsStore();
  const visit = data.visits.find((item) => String(item.id) === String(visitId));
  if (!visit) return null;

  Object.assign(visit, patch, {
    updatedAt: new Date().toISOString(),
  });

  persistDemoState();
  const client = getClientPool().find((item) => String(item.id) === String(visit.clientId));
  if (client) syncVisitToBackend(visit, client);
  return visit;
}

async function syncVisitToBackend(visit, client, options = {}) {
  if (!visit || !client) return null;
  if (visit.__backendSyncPromise) return visit.__backendSyncPromise;
  const clientId = client.backendId || client.id;
  if (!clientId) return null;
  const { syncRequiredDoctorExams = true } = options;

  visit.__backendSyncPromise = (async () => {
    visit.__backendSyncing = true;
    try {
      const centerId = await resolveCenterIdForVisit(visit, client);
      const payload = {
        center_id: centerId,
        client_id: Number(clientId),
        encounter_date: parseRuDateToIso(visit.visitDate, getLocalDateInputValue()),
        payment_type: visit.paymentType || "cash",
        total_amount: Number(visit.amount || calculateVisitAmountByIds(getSelectedVisitServiceIds(visit), getVisitServiceDetails(visit))),
        comment: visit.comment || "",
        suppressed_doctor_role_ids: Array.from(getSuppressedDoctorRoleCodesForVisit(visit)),
        status: visit.status || "draft",
      };

      const encounter = await apiRequest(visit.backendId ? `/encounters/${visit.backendId}` : "/encounters", {
        method: visit.backendId ? "PUT" : "POST",
        body: JSON.stringify(payload),
      });
      visit.backendId = encounter.id;
      visit.centerId = encounter.center_id ?? visit.centerId;
      visit.center = getCenterNameForContext(visit.centerId, visit, client);
      visit.status = encounter.status || visit.status || "draft";
      visit.suppressedDoctorRoleIds = normalizeDoctorRoleIds(encounter.suppressed_doctor_role_ids);

      const selectedServiceIds = data.serverServicesLoaded ? getSelectedVisitServiceIds(visit) : [];
      const serviceDetails = getVisitServiceDetails(visit);
      if (data.serverServicesLoaded && Array.isArray(selectedServiceIds)) {
        await apiRequest(`/encounter-services?encounter_id=${encodeURIComponent(visit.backendId)}`, {
          method: "DELETE",
        });
        for (const serviceId of selectedServiceIds) {
          const service = getServiceById(serviceId);
          if (!service?.backendId) continue;
          const detail = serviceDetails[String(serviceId)] || {};
          const unitPrice = Number(detail.unitPrice ?? service.price ?? 0);
          const notes = Object.keys(detail).length ? JSON.stringify(detail) : null;
          await apiRequest("/encounter-services", {
            method: "POST",
            body: JSON.stringify({
              encounter_id: visit.backendId,
              service_id: service.backendId,
              quantity: 1,
              unit_price: unitPrice,
              line_total: unitPrice,
              notes,
            }),
          });
        }
        visit.__backendServicesSaved = true;
      }

      if (syncRequiredDoctorExams) {
        await ensureRequiredDoctorExamsForVisit(client, visit, { syncToBackend: true });
      }
      persistDemoState();
      return visit;
    } catch (error) {
      console.warn("Не удалось сохранить обращение в backend", error);
      return null;
    } finally {
      visit.__backendSyncing = false;
      visit.__backendSyncPromise = null;
    }
  })();

  return visit.__backendSyncPromise;
}

function getServerServiceNameById(serviceId) {
  return data.serverServices.find((service) => String(service.backendId) === String(serviceId))?.name || "";
}

async function loadVisitServicesFromBackend(encounterId) {
  const items = await apiRequest(`/encounter-services?encounter_id=${encodeURIComponent(encounterId)}`);
  return (Array.isArray(items) ? items : [])
    .map((item) => {
      let detail = {};
      if (item.notes) {
        try {
          detail = JSON.parse(item.notes);
        } catch {
          detail = {};
        }
      }
      if (detail.unitPrice === undefined) detail.unitPrice = Number(item.unit_price || 0);
      return {
        serviceId: String(item.service_id),
        serviceName: getServerServiceNameById(item.service_id),
        detail,
      };
    })
    .filter((item) => item.serviceName);
}

window.syncVisitToBackend = syncVisitToBackend;

async function loadEncountersForClient(client) {
  if (!client?.backendId && !client?.id) return;
  const clientId = client.backendId || client.id;
  try {
    // Справочник центров нужен, чтобы подписать обращение его собственным
    // медцентром. Если он не загрузился, подпись возьмётся из запасных значений,
    // поэтому историю обращений из-за него ронять нельзя.
    try {
      await ensureCentersLoaded();
    } catch (centersError) {
      console.warn("Failed to load centers", centersError);
    }
    const encounters = await apiRequest(`/encounters?client_id=${encodeURIComponent(clientId)}`);
    const existingVisitsByBackendId = new Map(
      data.visits
        .filter((visit) => String(visit.clientId) === String(client.id) && visit.backendId)
        .map((visit) => [String(visit.backendId), visit]),
    );
    const encounterList = Array.isArray(encounters) ? encounters : [];
    // Услуги всех обращений запрашиваем разом, а не по очереди: у постоянного
    // клиента десятки обращений, и цепочка запросов держала открытие карточки
    // врача по нескольку секунд (декабрь 2026).
    const serviceItemsByEncounter = await Promise.all(
      encounterList.map((encounter) => loadVisitServicesFromBackend(encounter.id)),
    );
    const mappedVisits = [];
    for (const [encounterIndex, encounter] of encounterList.entries()) {
      const serviceItems = serviceItemsByEncounter[encounterIndex];
      const serviceNames = serviceItems.map((item) => item.serviceName);
      const serviceIds = serviceItems.map((item) => item.serviceId);
      const serviceDetails = serviceItems.reduce((result, item) => {
        result[item.serviceId] = item.detail || {};
        return result;
      }, {});
      const existingVisit = existingVisitsByBackendId.get(String(encounter.id));
      const suppressedDoctorRoleIds = normalizeDoctorRoleIds(
        encounter.suppressed_doctor_role_ids || existingVisit?.suppressedDoctorRoleIds || [],
      );
      mappedVisits.push({
        ...(existingVisit || {}),
        id: `encounter-${encounter.id}`,
        backendId: encounter.id,
        clientId: client.id,
        createdAt: encounter.encounter_date,
        visitDate: formatApiDate(encounter.encounter_date),
        serviceNames,
        serviceIds,
        serviceDetails,
        // Центр берём у самого обращения: клиент общий для всех медцентров, а
        // журнал и касса фильтруются именно по центру обращения.
        centerId: encounter.center_id ?? null,
        center: getCenterNameForContext(encounter.center_id, existingVisit, client),
        paymentType: encounter.payment_type || "cash",
        amount: Number(encounter.total_amount || 0),
        comment: encounter.comment || "",
        suppressedDoctorRoleIds,
        examIds: [],
        documentIds: [],
        status: encounter.status || "draft",
      });
    }

    data.visits = [
      ...mappedVisits,
      ...data.visits.filter((visit) => String(visit.clientId) !== String(client.id) || !visit.backendId),
    ];
    // Перезагрузка обращений не должна уводить работу на другую строку журнала:
    // выбранное обращение остаётся активным, и только без него берём первое.
    const selectedVisit = mappedVisits.find(
      (visit) => String(visit.backendId) === String(appState.selectedEncounterId || ""),
    );
    appState.activeVisitId = (selectedVisit || mappedVisits[0])?.id || null;
  } catch (error) {
    showToast("Не удалось загрузить историю обращений клиента");
    console.warn("Failed to load encounters", error);
  }
}

async function loadDoctorExamsForClient(client, visit = null) {
  if (!client?.backendId && !client?.id) return;
  const clientId = client.backendId || client.id;
  const encounterId = visit?.backendId || null;
  const query = encounterId
    ? `/doctor-exams?client_id=${encodeURIComponent(clientId)}&encounter_id=${encodeURIComponent(encounterId)}`
    : `/doctor-exams?client_id=${encodeURIComponent(clientId)}`;

  try {
    const exams = await apiRequest(query);
    const mapped = (Array.isArray(exams) ? exams : []).map((exam) => {
      // Осмотры грузятся и без явного обращения, а лежать они могут в разных
      // медцентрах: центр ищем у того обращения, к которому осмотр привязан.
      const examVisit =
        visit || data.visits.find((item) => String(item.backendId) === String(exam.encounter_id)) || null;
      return {
        id: `exam-${exam.id}`,
        backendId: exam.id,
        clientId: client.id,
        visitId: visit?.id || `encounter-${exam.encounter_id}`,
        backendEncounterId: exam.encounter_id || null,
        doctorRoleId: exam.doctor_role_id,
        doctorName: getDoctorSignatureName(exam.doctor_role_id, client, exam.doctor_name, examVisit?.center),
        status: exam.is_completed ? "completed" : "draft",
        isCompleted: Boolean(exam.is_completed),
        updatedAt: new Date().toISOString(),
        fields: exam.fields_json || {},
      };
    });

    const isInLoadedScope = (exam) =>
      String(exam.clientId) === String(client.id) && (!visit || String(exam.visitId) === String(visit.id));
    // Несохранённый ввод врача — черновик, который ещё не ушёл на сервер, или правка
    // сохранённого осмотра до «ОК» — загрузка не должна стирать: карточка, закрытая
    // без «ОК», иначе пустела при следующем открытии из главной таблицы.
    const unsavedExams = data.doctorExams.filter(
      (exam) => isInLoadedScope(exam) && (!exam.backendId || exam.hasUnsavedChanges),
    );
    const unsavedRoleIds = new Set(unsavedExams.map((exam) => exam.doctorRoleId));
    data.doctorExams = [
      ...data.doctorExams.filter((exam) => !isInLoadedScope(exam)),
      ...unsavedExams,
      ...mapped.filter((exam) => !unsavedRoleIds.has(exam.doctorRoleId)),
    ];
    syncCompletedDoctorMarksToClient(client, mapped);
  } catch (error) {
    showToast("Не удалось загрузить карточки врачей");
    console.warn("Failed to load doctor exams", error);
  }
}

function parseDashboardDoctorStatusServiceDetail(notes) {
  if (!notes) return {};
  try {
    const detail = JSON.parse(notes);
    return detail && typeof detail === "object" ? detail : {};
  } catch {
    return {};
  }
}

function mapDashboardDoctorStatus(status, previousStatus = null) {
  const services = Array.isArray(status?.services)
    ? status.services.map((service) => ({
        serviceId: String(service.service_id),
        detail: parseDashboardDoctorStatusServiceDetail(service.notes),
      }))
    : [];
  const suppressedDoctorRoleIds = Array.isArray(status?.suppressed_doctor_role_ids)
    ? status.suppressed_doctor_role_ids.slice()
    : Array.isArray(previousStatus?.suppressedDoctorRoleIds)
      ? previousStatus.suppressedDoctorRoleIds.slice()
      : [];
  return {
    clientId: status?.client_id,
    encounterId: status?.encounter_id || null,
    encounterStatus: status?.encounter_status || null,
    blankNumber: status?.blank_number || "",
    services,
    existingDoctorRoleIds: Array.isArray(status?.existing_doctor_role_ids)
      ? status.existing_doctor_role_ids.slice()
      : Array.isArray(previousStatus?.existingDoctorRoleIds)
        ? previousStatus.existingDoctorRoleIds.slice()
        : [],
    completedDoctorRoleIds: Array.isArray(status?.completed_doctor_role_ids)
      ? status.completed_doctor_role_ids.slice()
      : [],
    suppressedDoctorRoleIds,
    hasGlasses:
      typeof status?.has_glasses === "boolean"
        ? status.has_glasses
        : Boolean(previousStatus?.hasGlasses),
  };
}

function getDashboardDoctorStatusStorageKey(value) {
  const encounterId = value?.encounterId ?? value?.encounter_id ?? null;
  if (encounterId) return `encounter-${encounterId}`;
  const clientId = value?.clientId ?? value?.client_id ?? value?.backendId ?? value?.id ?? null;
  return clientId ? `client-${clientId}` : "";
}

function getDashboardDoctorStatus(client) {
  const key = getDashboardDoctorStatusStorageKey(client);
  return key ? data.dashboardDoctorStatuses[key] || null : null;
}

function getDashboardDoctorStatusVisit(client) {
  const status = getDashboardDoctorStatus(client);
  if (!status?.encounterId) return null;
  return {
    id: `dashboard-encounter-${status.encounterId}`,
    backendId: status.encounterId,
    clientId: client.id,
    serviceIds: status.services.map((service) => service.serviceId),
    serviceDetails: status.services.reduce((result, service) => {
      result[service.serviceId] = service.detail;
      return result;
    }, {}),
    suppressedDoctorRoleIds: Array.isArray(status.suppressedDoctorRoleIds)
      ? status.suppressedDoctorRoleIds.slice()
      : [],
    status: status.encounterStatus || "draft",
  };
}

// Обращение документа. У загруженного с сервера оно указано, а только что
// напечатанный знает лишь свою карточку обращения.
function getDocumentEncounterId(documentItem) {
  if (documentItem?.encounterId) return String(documentItem.encounterId);
  const visit = documentItem?.visitId
    ? data.visits.find((item) => String(item.id) === String(documentItem.visitId))
    : null;
  return visit?.backendId ? String(visit.backendId) : "";
}

// rowEncounterId — обращение строки журнала. У клиента с ВУ и 071у две строки,
// и бланк у каждой свой: строка обращения показывает только бланк этого
// обращения, иначе в строке 071у стоял номер водительской справки. Без него
// берём последний бланк клиента, как в амбулаторной карте.
function getDashboardBlankNumber(client, status = null, { rowEncounterId = null } = {}) {
  const statusBlankNumber = String(status?.blankNumber || "").trim();
  if (statusBlankNumber) return statusBlankNumber;

  const backendClientId = client?.backendId || client?.id;
  const encounterId = String(rowEncounterId || status?.encounterId || "");
  const documents = [...(data.generatedDocuments || []), ...(data.documents || [])]
    .filter((documentItem) => {
      const blankNumber = String(documentItem?.blankNumber || "").trim();
      if (!blankNumber || documentItem?.cancelledAt) return false;
      if (encounterId && getDocumentEncounterId(documentItem) === encounterId) return true;
      if (rowEncounterId) return false;
      return backendClientId && String(documentItem.clientId || "") === String(backendClientId);
    })
    .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));

  return String(documents[0]?.blankNumber || "").trim();
}

function getDashboardCertificateNumber(client, status = null, options = {}) {
  return getDashboardBlankNumber(client, status, options) || String(client?.referenceNumber || "").trim();
}

function areDashboardDoctorStatusesReady(clients) {
  return (Array.isArray(clients) ? clients : []).every((client) => {
    const key = getDashboardDoctorStatusStorageKey(client);
    return key && Object.hasOwn(data.dashboardDoctorStatuses, key);
  });
}

// quiet: фоновое обновление Главной — без перерисовки до ответа, без текста
// ошибки и с перерисовкой, только если отметки врачей изменились.
async function loadDashboardDoctorStatuses(clients, { render = true, quiet = false } = {}) {
  const items = Array.isArray(clients) ? clients.filter(Boolean) : [];
  const ids = Array.from(new Set(items.map((item) => item?.backendId || item?.id).filter(Boolean)));
  const encounterIds = Array.from(new Set(items.map((item) => item?.encounterId).filter(Boolean)));
  if (quiet) {
    if (!ids.length) return;
    const requestId = ++data.dashboardDoctorStatusesRequestId;
    try {
      const params = [
        ...ids.map((id) => `client_ids=${encodeURIComponent(id)}`),
        ...encounterIds.map((id) => `encounter_ids=${encodeURIComponent(id)}`),
      ].join("&");
      const statuses = await apiRequest(`/dashboard/client-doctor-statuses?${params}`);
      if (requestId !== data.dashboardDoctorStatusesRequestId) return;
      const nextStatuses = { ...data.dashboardDoctorStatuses };
      items.forEach((item) => {
        const key = getDashboardDoctorStatusStorageKey(item);
        if (!key) return;
        nextStatuses[key] = mapDashboardDoctorStatus(
          { client_id: item?.backendId || item?.id, encounter_id: item?.encounterId || null },
          nextStatuses[key],
        );
      });
      for (const status of Array.isArray(statuses) ? statuses : []) {
        const key = getDashboardDoctorStatusStorageKey(status);
        if (!key) continue;
        nextStatuses[key] = mapDashboardDoctorStatus(status, nextStatuses[key]);
      }
      if (JSON.stringify(nextStatuses) === JSON.stringify(data.dashboardDoctorStatuses)) return;
      data.dashboardDoctorStatuses = nextStatuses;
      data.dashboardDoctorStatusesError = "";
      if (canRefreshDashboardQuietly()) renderDashboardKeepingScroll();
    } catch (error) {
      console.warn("Quiet dashboard doctor statuses refresh failed", error);
    }
    return;
  }
  if (!ids.length) {
    data.dashboardDoctorStatusesLoading = false;
    data.dashboardDoctorStatusesError = "";
    if (render) renderApp();
    return;
  }

  const requestId = ++data.dashboardDoctorStatusesRequestId;
  data.dashboardDoctorStatusesLoading = true;
  data.dashboardDoctorStatusesError = "";
  if (render) renderApp();

  try {
    const params = [
      ...ids.map((id) => `client_ids=${encodeURIComponent(id)}`),
      ...encounterIds.map((id) => `encounter_ids=${encodeURIComponent(id)}`),
    ].join("&");
    const statuses = await apiRequest(`/dashboard/client-doctor-statuses?${params}`);
    if (requestId !== data.dashboardDoctorStatusesRequestId) return;

    const nextStatuses = { ...data.dashboardDoctorStatuses };
    items.forEach((item) => {
      const key = getDashboardDoctorStatusStorageKey(item);
      if (!key) return;
      nextStatuses[key] = mapDashboardDoctorStatus(
        { client_id: item?.backendId || item?.id, encounter_id: item?.encounterId || null },
        nextStatuses[key],
      );
    });
    for (const status of Array.isArray(statuses) ? statuses : []) {
      const key = getDashboardDoctorStatusStorageKey(status);
      if (!key) continue;
      nextStatuses[key] = mapDashboardDoctorStatus(status, nextStatuses[key]);
    }
    data.dashboardDoctorStatuses = nextStatuses;
  } catch (error) {
    if (requestId !== data.dashboardDoctorStatusesRequestId) return;
    data.dashboardDoctorStatusesError = humanizeApiError(error, "Не удалось загрузить отметки врачей");
    console.warn("Failed to load dashboard doctor statuses", error);
  } finally {
    if (requestId !== data.dashboardDoctorStatusesRequestId) return;
    data.dashboardDoctorStatusesLoading = false;
    if (render) renderApp();
  }
}

async function refreshDashboardDoctorStatusForExam(exam, options = {}) {
  const client = getClientPool().find((item) => String(item.id) === String(exam?.clientId));
  if (!client) return;
  const visit = data.visits.find((item) => String(item.id) === String(exam?.visitId));
  await loadDashboardDoctorStatuses([{ ...client, encounterId: visit?.backendId || exam?.backendEncounterId || null }], options);
}

function activateClientEncounter(clientId, encounterId) {
  if (!encounterId) return getCurrentVisitForClient(clientId);
  const visit = data.visits.find(
    (item) => String(item.clientId) === String(clientId) && String(item.backendId || "") === String(encounterId),
  );
  if (visit) appState.activeVisitId = visit.id;
  return visit || null;
}

// deferWorkflowData: журналы, согласия и карту пациента не ждём — их догружает
// возвращённая функция startWorkflowData. Так карточка врача из строки журнала
// открывается сразу после обращений и осмотров, а не после всех разделов.
async function loadClientWorkspace(client, { encounterId = null, deferWorkflowData = false } = {}) {
  if (!client) return null;
  data.medicalRecordEditMode = false;
  data.medicalRecordSaveError = "";
  await loadEncountersForClient(client);
  const visit = activateClientEncounter(client.id, encounterId) || getCurrentVisitForClient(client.id);
  appState.selectedEncounterId = visit?.backendId || encounterId || null;
  await loadDoctorExamsForClient(client, visit);
  const workflowOptions = {
    clientId: client.backendId || client.id,
    encounterId: visit?.backendId || null,
  };
  if (deferWorkflowData) {
    persistDemoState();
    return {
      visit,
      startWorkflowData: () => loadWorkflowData({ ...workflowOptions, quietStart: true }),
    };
  }
  await loadWorkflowData(workflowOptions);
  persistDemoState();
  renderApp();
  return { visit, startWorkflowData: null };
}

function mergeFullClientWithDashboardRow(client, fullClient) {
  const hasEncounter = client?.encounterId !== null && client?.encounterId !== undefined;
  return {
    ...client,
    ...fullClient,
    dashboardRowId: client?.dashboardRowId || fullClient?.dashboardRowId,
    encounterId: hasEncounter ? client.encounterId : fullClient?.encounterId ?? null,
    encounterStatus: hasEncounter ? client.encounterStatus : fullClient?.encounterStatus || "",
    centerId: client?.centerId ?? fullClient?.centerId ?? null,
    center: client?.center || fullClient?.center || "",
    services: hasEncounter && Array.isArray(client?.services) ? client.services.slice() : fullClient?.services || [],
    note: hasEncounter ? client?.note || "" : fullClient?.note || "",
    lastVisit: hasEncounter ? client?.lastVisit || "" : fullClient?.lastVisit || "",
    encounterDate: hasEncounter ? client?.encounterDate || "" : fullClient?.encounterDate || "",
    latestEncounterCreatedAt: hasEncounter
      ? client?.latestEncounterCreatedAt || ""
      : fullClient?.latestEncounterCreatedAt || "",
  };
}

// В журнале у клиента строка на каждое обращение: ВУ и 071у за один день — это
// две строки. Данные клиента ложатся в каждую, а обращение, услуги, центр и
// дату строка оставляет свои — и в своём ответе сервера тоже. Списки услуг
// клиента (services, legacy_payload_json) туда не переносим: «Категории»
// дописали бы строке 071у серию водительской справки.
function mergeClientIntoDashboardRow(row, client) {
  const nextRow = mergeFullClientWithDashboardRow(row, client);
  const hasEncounter = row?.encounterId !== null && row?.encounterId !== undefined;
  if (!hasEncounter || !row.rawApiClient) return nextRow;
  const { services, legacy_payload_json, ...clientFields } = client?.rawApiClient || {};
  return { ...nextRow, rawApiClient: { ...row.rawApiClient, ...clientFields } };
}

async function ensureFullClientLoaded(client) {
  if (!client) return null;
  if (client.rawApiClient && Object.hasOwn(client.rawApiClient, "legacy_payload_json")) return client;

  const clientId = client.backendId || client.id;
  const cacheKey = String(clientId);
  let fullClient = data.fullClientsById[cacheKey] || null;
  if (!fullClient) {
    const apiClient = await apiRequest(`/clients/${encodeURIComponent(clientId)}`);
    fullClient = mapApiClient(apiClient);
    data.fullClientsById[cacheKey] = fullClient;
  }
  return mergeFullClientWithDashboardRow(client, fullClient);
}

async function restoreWorkplaceSelection() {
  try {
    const raw = window.localStorage?.getItem(SELECTION_STORAGE_KEY);
    const saved = raw ? JSON.parse(raw) : null;
    if (!saved?.selectedClientId) return;

    const apiClient = await apiRequest(`/clients/${encodeURIComponent(saved.selectedClientId)}`);
    const client = upsertClientInMemory(apiClient);
    if (!client) return;

    appState.selectedClientId = client.id;
    appState.clientSearch = "";
    await loadClientWorkspace(client);

    if (saved.activeEncounterId) {
      const visit = data.visits.find((item) => String(item.backendId) === String(saved.activeEncounterId));
      if (visit) appState.activeVisitId = visit.id;
    }
    renderApp();
  } catch (error) {
    console.warn("Failed to restore workplace selection", error);
  }
}

function syncClientServicesFromVisit(client, visit) {
  if (!client || !visit) return;
  client.services = Array.isArray(visit.serviceNames) ? visit.serviceNames.slice() : [];
  markClientChanged(client, false);
}

function getOrCreateDraftVisit(clientId) {
  const current = getCurrentVisitForClient(clientId);
  if (current && current.status !== "closed") {
    appState.activeVisitId = current.id;
    return current;
  }

  return createVisitForClient(clientId);
}

function getDoctorExam(clientId, visitId, doctorRoleId) {
  ensureVisitsStore();

  return (
    data.doctorExams.find(
      (item) =>
        item.clientId === clientId &&
        item.visitId === visitId &&
        item.doctorRoleId === doctorRoleId,
    ) || null
  );
}

function getDoctorExamById(examId) {
  ensureVisitsStore();
  return data.doctorExams.find((item) => String(item.id) === String(examId)) || null;
}

function getOrCreateDoctorExam(clientId, visitId, doctorRoleId, options = {}) {
  ensureVisitsStore();

  const { restoreSuppressed = true } = options;
  const visit = data.visits.find((item) => String(item.id) === String(visitId));
  if (restoreSuppressed) {
    restoreDoctorRoleForVisit(visit, doctorRoleId);
  }

  let exam = getDoctorExam(clientId, visitId, doctorRoleId);
  if (exam) {
    if (doctorRoleId === "chairman") {
      let nextFields = carryLicenseRevocationFromVisit(
        applyCertificateDefaultsToChairmanFields(exam.fields || {}, visit),
        visit,
      );
      // Иначе сохранение карточки председателя вернуло бы клиенту снятое ограничение.
      if (visit && getChairmanFormConfigForVisit(visit).printMode === "driver-flow") {
        nextFields = carryDriverLimitationsFromDetail(nextFields, getDriverDetailFromVisit(visit));
      }
      if (JSON.stringify(nextFields) !== JSON.stringify(exam.fields || {})) {
        exam.fields = nextFields;
        exam.updatedAt = new Date().toISOString();
        persistDemoState();
      }
    }
    return exam;
  }

  const template = getDoctorTemplate(doctorRoleId);
  if (!template) {
    console.error("Не найден шаблон врача:", doctorRoleId);
    return null;
  }

  exam = {
    id: generateId("exam"),
    clientId,
    visitId,
    doctorRoleId,
    doctorName: getDoctorSignatureName(
      doctorRoleId,
      getClientPool().find((item) => String(item.id) === String(clientId)) || null,
      "",
      // Осмотр заводится на конкретное обращение: подпись берём у его медцентра,
      // иначе в карточке чужого центра оказался бы наш врач.
      data.visits.find((item) => String(item.id) === String(visitId))?.center,
    ),
    status: "draft",
    isCompleted: false,
    updatedAt: new Date().toISOString(),
    fields: buildDoctorExamFields(template),
  };

  if (doctorRoleId === "chairman") {
    if (visit) {
      exam.fields = applyDriverSelectionsToChairmanFields(exam.fields, getDriverDetailFromVisit(visit), visit);
      exam.fields = applyCertificateDefaultsToChairmanFields(exam.fields, visit);
    }
  }

  data.doctorExams.push(exam);

  if (visit && !visit.examIds.includes(exam.id)) {
    visit.examIds.push(exam.id);
  }

  persistDemoState();

  return exam;
}

async function ensureRequiredDoctorExamsForVisit(client, visit, { syncToBackend = false } = {}) {
  if (!client || !visit) return [];
  const requiredRoleCodes = getRequiredDoctorRoleCodesForVisit(visit, client);
  const createdOrExisting = [];

  requiredRoleCodes.forEach((doctorRoleId) => {
    const exam = getOrCreateDoctorExam(client.id, visit.id, doctorRoleId, { restoreSuppressed: false });
    if (!exam) return;

    if (!exam.isCompleted && exam.status !== "draft") {
      exam.status = "draft";
      exam.updatedAt = new Date().toISOString();
    }
    createdOrExisting.push(exam);
  });

  persistDemoState();

  if (syncToBackend && visit.backendId) {
    for (const exam of createdOrExisting) {
      await syncDoctorExamToBackend(exam);
    }
  }

  return createdOrExisting;
}

async function prepareVisitDoctorExamsForDocuments(client, visit, { visitSynced = false } = {}) {
  if (!client || !visit) return [];
  // Договор сохраняет обращение сам перед печатью: второй раз те же запросы не шлем.
  if (!visitSynced) {
    await syncVisitToBackend(visit, client, { syncRequiredDoctorExams: false });
  }
  const suppressedRoles = getSuppressedDoctorRoleCodesForVisit(visit);
  const exams = (Array.isArray(data.doctorExams) ? data.doctorExams : []).filter(
    (exam) =>
      String(exam.clientId) === String(client.id) &&
      String(exam.visitId) === String(visit.id) &&
      !suppressedRoles.has(String(exam.doctorRoleId || "").trim()),
  );
  const chairmanExam = exams.find((exam) => String(exam.doctorRoleId || "") === "chairman");
  const chairmanPrintMode = chairmanExam ? getChairmanFormInfo(visit, client).printMode : "";
  if (chairmanExam && (chairmanPrintMode === "driver-flow" || getChairmanFormInfo(visit, client).type === "tractor")) {
    const driverDetail = getDriverDetailFromVisit(visit);
    // Показания и ограничения оператор отмечает в карточке клиента. Сохранённую
    // карточку председателя нельзя переписывать целиком — его отметки останутся,
    // а отметки клиента к ним добавятся, иначе на обороте печатается «не
    // установлено» при заполненной карточке клиента. Ограничения водительской
    // справки председатель не отмечает: их берём из карточки клиента как есть.
    const mergedFields = chairmanExam.isCompleted
      ? mergeDriverDetailFlagsIntoChairmanFields(chairmanExam.fields || {}, driverDetail)
      : applyDriverSelectionsToChairmanFields(chairmanExam.fields || {}, driverDetail, visit);
    const nextFields = chairmanPrintMode === "driver-flow"
      ? carryDriverLimitationsFromDetail(mergedFields, driverDetail)
      : mergedFields;
    if (JSON.stringify(nextFields) !== JSON.stringify(chairmanExam.fields || {})) {
      chairmanExam.fields = nextFields;
      chairmanExam.updatedAt = new Date().toISOString();
      visit.chairmanFields = { ...nextFields };
      persistDemoState();
    }
  }
  for (const exam of exams) {
    await syncDoctorExamToBackend(exam);
  }
  return exams;
}

function openDoctorExamCard({ clientId, visitId, doctorRoleId }) {
  if (!clientId || !doctorRoleId) return;

  ensureVisitsStore();
  window.closeServiceCardOverlays?.();

  const finalVisitId = visitId || getOrCreateDraftVisit(clientId).id;
  const visit = data.visits.find((item) => String(item.id) === String(finalVisitId));
  const chairmanFormType = getChairmanFormTypeForVisit(visit);
  if (
    doctorRoleId === "chairman" &&
    chairmanFormType === "ekg" &&
    typeof window.openSportCard === "function"
  ) {
    const cardService = getServicesForVisit(visit).find((service) =>
      chairmanFormType === "ekg" ? isStandaloneEkgService(service) : isSportService(service)
    ) || { name: CHAIRMAN_FORM_CONFIGS[chairmanFormType]?.label || CHAIRMAN_FORM_CONFIGS.sport.label };
    appState.doctorExamModal = {
      isOpen: false,
      clientId: null,
      visitId: null,
      doctorRoleId: null,
    };
    appState.activeVisitId = finalVisitId;
    persistDemoState();
    window.openSportCard({
      clientId,
      visitId: finalVisitId,
      service: cardService,
      doctorRoleId: "chairman",
      isEkg: true,
    });
    return;
  }

  const exam = getOrCreateDoctorExam(clientId, finalVisitId, doctorRoleId);

  if (!exam) {
    showToast(`Для врача "${getDoctorDisplayName(doctorRoleId)}" пока нет шаблона`);
    return;
  }

  appState.doctorExamModal = {
    isOpen: true,
    clientId,
    visitId: finalVisitId,
    doctorRoleId,
  };
  appState.activeVisitId = finalVisitId;
  persistDemoState();

  renderApp();
}

function closeDoctorExamCard() {
  appState.doctorExamModal = {
    isOpen: false,
    clientId: null,
    visitId: null,
    doctorRoleId: null,
  };

  persistDemoState();
  renderApp();
}

function normalizeChairmanRecordValue(value) {
  const text = String(value ?? "").trim();
  return text || null;
}

function buildChairmanMedicalRecordNotes(fields = {}) {
  const notes = [
    ["medicalRequirements", "Пункты вредности"],
    ["ekg", "ЭКГ"],
    ["ekgConclusion", "Заключение ЭКГ"],
    ["fluorography", "Флюорография"],
    ["bloodSource", "Кровь - откуда данные"],
    ["conclusion", "Заключение председателя"],
    ["note", "Примечание"],
  ]
    .map(([key, label]) => {
      const value = normalizeChairmanRecordValue(fields[key]);
      return value ? `${label}: ${value}` : "";
    })
    .filter(Boolean);

  if (fields.vaccinationRefusal) notes.push("Подписан отказ от прививок");
  if (fields.needsKekReferral) notes.push("Нуждается в направлении на КЭК");
  if (fields.stampApplied) notes.push("Печать поставлена");

  return notes.join("\n");
}

function buildChairmanMedicalRecordData(fields = {}) {
  const recordNotes = buildChairmanMedicalRecordNotes(fields);
  return {
    bloodGroup: normalizeChairmanRecordValue(fields.bloodGroup),
    rhFactor: normalizeChairmanRecordValue(fields.rhesusFactor),
    diagnosis: normalizeChairmanRecordValue(fields.diagnosis),
    mkb10: normalizeChairmanRecordValue(fields.mkb10),
    recordNotes: recordNotes || null,
  };
}

function getCompletedChairmanExam(exams = []) {
  return (Array.isArray(exams) ? exams : []).find(
    (entry) => String(entry?.doctorRoleId || "") === "chairman" && entry?.isCompleted,
  ) || null;
}

async function syncChairmanExamToClientAndMedicalRecord(exam) {
  if (!exam || exam.doctorRoleId !== "chairman") return;

  const client = getClientPool().find((item) => String(item.id) === String(exam.clientId));
  if (!client) return;
  const raw = client.rawApiClient || {};
  const visit = data.visits.find((item) => String(item.id) === String(exam.visitId));
  const driverDetail = getDriverDetailFromVisit(visit);
  const fields = exam.fields || {};
  const chairmanFormInfo = getChairmanFormInfo(visit, client);
  const isDriverChairmanFlow = chairmanFormInfo.printMode === "driver-flow";
  const carriesLicenseRevocation = isDriverChairmanFlow || chairmanFormInfo.type === "tractor";

  const chairmanCategories = isDriverChairmanFlow ? collectChairmanDriverCategories(fields) : [];
  const admissionCategory = isDriverChairmanFlow
    ? String(fields.driverCategories || "").trim() || chairmanCategories.join(", ")
    : "";
  const indicationsList = isDriverChairmanFlow ? collectChairmanDriverIndications(fields) : [];
  const limitationsList = isDriverChairmanFlow ? collectChairmanDriverLimitations(fields) : [];
  const indicationsText = indicationsList.join(", ") || String(fields.diagnosis || raw.indications || "").trim() || null;
  const chairmanMedicalRecordData = buildChairmanMedicalRecordData(fields);

  if (carriesLicenseRevocation && visit) {
    if (isDriverChairmanFlow) {
      driverDetail.categories = chairmanCategories.slice();
      driverDetail.indications = indicationsList;
      driverDetail.limitations = limitationsList;
      driverDetail.boatFit = Boolean(fields.categoryBoat);
    }
    // Иначе при печати отметка из карточки клиента затёрла бы отметку председателя.
    driverDetail.licenseRevoked = Boolean(fields.licenseRevoked);
    if (visit.__backendSyncPromise) {
      await visit.__backendSyncPromise;
    }
    await syncVisitToBackend(visit, client);
  }

  const nextRaw = {
    ...raw,
    admission_category: admissionCategory || null,
    indications: indicationsText,
    mkb10: chairmanMedicalRecordData.mkb10 || String(raw.mkb10 || "").trim() || null,
  };

  client.category = resolveAdmissionCategoryValue(nextRaw.admission_category, client.services, { client });
  client.admissionCategory = nextRaw.admission_category || "";
  client.mkb10 = nextRaw.mkb10 || "";
  client.rawApiClient = nextRaw;

  const backendClientId = nextRaw.id || client.backendId || client.id;
  const currentRecord = (data.medicalRecords || []).find(
    (record) => String(record?.client_id) === String(backendClientId),
  ) || null;
  const recordDiagnosis = chairmanMedicalRecordData.diagnosis || indicationsText || currentRecord?.diagnosis || null;
  const recordMkb10 = chairmanMedicalRecordData.mkb10 || nextRaw.mkb10 || currentRecord?.mkb10 || null;
  const recordNotes = chairmanMedicalRecordData.recordNotes || currentRecord?.notes || null;

  if (currentRecord && String(currentRecord.client_id) === String(nextRaw.id || client.backendId || client.id)) {
    currentRecord.blood_group = chairmanMedicalRecordData.bloodGroup || currentRecord.blood_group || null;
    currentRecord.rh_factor = chairmanMedicalRecordData.rhFactor || currentRecord.rh_factor || null;
    currentRecord.dispensary_observation = indicationsText;
    currentRecord.diagnosis = recordDiagnosis;
    currentRecord.mkb10 = recordMkb10;
    currentRecord.notes = recordNotes;
  }

  if (!backendClientId) {
    persistDemoState();
    return;
  }

  const savedClient = await apiRequest(`/clients/${encodeURIComponent(backendClientId)}`, {
    method: "PUT",
    body: JSON.stringify({
      last_name: nextRaw.last_name || "Без фамилии",
      first_name: nextRaw.first_name || "Без имени",
      middle_name: nextRaw.middle_name || null,
      birth_date: nextRaw.birth_date || "1900-01-01",
      sex: nextRaw.sex || null,
      phone: nextRaw.phone || null,
      email: nextRaw.email || null,
      document_type: nextRaw.document_type || null,
      document_series: nextRaw.document_series || null,
      document_number: nextRaw.document_number || null,
      document_issued_by: nextRaw.document_issued_by || null,
      document_issued_date: nextRaw.document_issued_date || null,
      snils: nextRaw.snils || null,
      oms_policy: nextRaw.oms_policy || null,
      address_text: nextRaw.address_text || null,
      notes: nextRaw.notes || null,
      registration_text: nextRaw.registration_text || null,
      admission_category: nextRaw.admission_category || null,
      reference_number: nextRaw.reference_number || null,
      doctor_gynecologist: nextRaw.doctor_gynecologist || null,
      doctor_stomatologist: nextRaw.doctor_stomatologist || null,
      doctor_dermatologist: nextRaw.doctor_dermatologist || null,
      doctor_neurologist: nextRaw.doctor_neurologist || null,
      doctor_surgeon: nextRaw.doctor_surgeon || null,
      doctor_otolaryngologist: nextRaw.doctor_otolaryngologist || null,
      doctor_ophthalmologist: nextRaw.doctor_ophthalmologist || null,
      doctor_therapist: nextRaw.doctor_therapist || null,
      doctor_psychiatrist: nextRaw.doctor_psychiatrist || null,
      doctor_infectionist: nextRaw.doctor_infectionist || null,
      doctor_phthisiatrician: nextRaw.doctor_phthisiatrician || null,
      doctor_uzist: nextRaw.doctor_uzist || null,
      indications: nextRaw.indications || null,
      encounter_date_text: nextRaw.encounter_date_text || null,
      card_number: nextRaw.card_number || null,
      journal_number: nextRaw.journal_number || null,
      no_number: nextRaw.no_number || null,
      flg: nextRaw.flg || null,
      profession: nextRaw.profession || null,
      work_place: nextRaw.work_place || null,
      mkb10: nextRaw.mkb10 || null,
      real_date_text: nextRaw.real_date_text || null,
      legacy_payload_json: nextRaw.legacy_payload_json || null,
    }),
  });
  upsertClientInMemory(savedClient);

  const recordPayload = {
    ...(currentRecord || {}),
    client_id: backendClientId,
    center_id: currentRecord?.center_id ?? null,
    card_number: currentRecord?.card_number || nextRaw.card_number || null,
    opened_at: currentRecord?.opened_at || parseRuDateToIso(fields.examDate, "") || null,
    insurance_org: currentRecord?.insurance_org || null,
    oms_policy: currentRecord?.oms_policy || nextRaw.oms_policy || null,
    marital_status: currentRecord?.marital_status || null,
    education: currentRecord?.education || null,
    employment_status: currentRecord?.employment_status || null,
    work_place: currentRecord?.work_place || nextRaw.work_place || null,
    position: currentRecord?.position || null,
    disability: currentRecord?.disability || null,
    blood_group: chairmanMedicalRecordData.bloodGroup || currentRecord?.blood_group || null,
    rh_factor: chairmanMedicalRecordData.rhFactor || currentRecord?.rh_factor || null,
    allergies: currentRecord?.allergies || null,
    dispensary_observation: indicationsText || currentRecord?.dispensary_observation || null,
    health_group: currentRecord?.health_group || null,
    diagnosis: recordDiagnosis,
    mkb10: recordMkb10,
    notes: recordNotes,
  };

  const savedRecord = await apiRequest(
    currentRecord?.id ? `/medical-records/${encodeURIComponent(currentRecord.id)}` : "/medical-records",
    {
      method: currentRecord?.id ? "PUT" : "POST",
      body: JSON.stringify(recordPayload),
    },
  );
  data.medicalRecords = [savedRecord];

  persistDemoState();
}

async function saveDoctorExam(examId, updatedFields, options = {}) {
  ensureVisitsStore();

  const exam = findDoctorExamForDraft(examId, options.doctorRoleId);
  if (!exam) return false;
  if (exam.__saving) return false;
  exam.__saving = true;

  const previousFields = exam.fields || {};
  const previousUpdatedAt = exam.updatedAt;
  const previousIsCompleted = exam.isCompleted;
  const previousStatus = exam.status;
  exam.fields = {
    ...exam.fields,
    ...updatedFields,
  };
  const visit = data.visits.find((item) => String(item.id) === String(exam.visitId));
  const previousChairmanFields = exam.doctorRoleId === "chairman" && visit?.chairmanFields
    ? { ...visit.chairmanFields }
    : null;
  if (exam.doctorRoleId === "chairman" && visit) {
    visit.chairmanFields = { ...exam.fields };
  }
  exam.updatedAt = new Date().toISOString();
  exam.isCompleted = true;
  exam.status = "completed";
  rememberMkb10Value(exam.fields?.mkb10);
  persistDemoState();
  if (!appState.doctorExamModal?.isOpen) {
    renderApp();
  }
  try {
    if (exam.doctorRoleId === "chairman") {
      await syncDoctorExamToBackend(exam);
      const syncSecondaryChairmanData = async () => {
        try {
          await syncChairmanExamToClientAndMedicalRecord(exam);
        } catch (chairmanSyncError) {
          console.warn("Не удалось полностью досинхронизировать председателя", chairmanSyncError);
          showToast("Карточка председателя сохранена, но обращение/карта обновились не полностью");
        }
        await refreshDashboardDoctorStatusForExam(exam, { render: false });
      };
      if (options.waitForSecondarySync === false) {
        exam.__saving = false;
        void syncSecondaryChairmanData();
        return true;
      }
      await syncSecondaryChairmanData();
      exam.__saving = false;
      return true;
    }
    await syncDoctorExamToBackend(exam);
    await refreshDashboardDoctorStatusForExam(exam, { render: false });
    exam.__saving = false;
    return true;
  } catch (error) {
    exam.fields = previousFields;
    exam.updatedAt = previousUpdatedAt;
    exam.isCompleted = previousIsCompleted;
    exam.status = previousStatus;
    if (exam.doctorRoleId === "chairman" && visit) {
      if (previousChairmanFields) {
        visit.chairmanFields = previousChairmanFields;
      } else {
        delete visit.chairmanFields;
      }
    }
    exam.__saving = false;
    persistDemoState();
    if (!appState.doctorExamModal?.isOpen) {
      renderApp();
    }
    showToast("Не удалось сохранить карточку врача");
    console.warn("Не удалось сохранить карточку врача в backend", error);
    if (options.throwOnError) throw error;
    return false;
  }
}

// Идентификатор осмотра в открытой карточке устаревает, когда осмотры
// перезагружаются с сервера. Раньше черновик в этот момент было некуда
// записать, и все набранное молча пропадало при следующей перерисовке.
// Подстраховываемся поиском по открытой карточке, но только если это карточка
// того же врача, иначе данные попали бы в чужой осмотр.
function findDoctorExamForDraft(examId, doctorRoleId = "") {
  const byId = data.doctorExams.find((item) => String(item.id) === String(examId));
  if (byId) return byId;

  const modalState = appState.doctorExamModal;
  if (!modalState?.isOpen || !doctorRoleId) return null;
  if (String(modalState.doctorRoleId) !== String(doctorRoleId)) return null;

  return getDoctorExam(modalState.clientId, modalState.visitId, modalState.doctorRoleId);
}

function saveDoctorExamDraft(examId, updatedFields, options = {}) {
  ensureVisitsStore();

  const exam = findDoctorExamForDraft(examId, options.doctorRoleId);
  if (!exam) return false;

  exam.fields = {
    ...exam.fields,
    ...updatedFields,
  };
  // Ввод врача (а не перерисовка карточки) помечаем: до «ОК» такую правку не отдаём
  // загрузке осмотров с сервера.
  if (options.userInput) exam.hasUnsavedChanges = true;
  const visit = data.visits.find((item) => String(item.id) === String(exam.visitId));
  if (exam.doctorRoleId === "chairman" && visit) {
    visit.chairmanFields = { ...exam.fields };
  }
  exam.updatedAt = new Date().toISOString();
  rememberMkb10Value(exam.fields?.mkb10);
  persistDemoState();
  return true;
}

async function deleteDoctorExam(examId, options = {}) {
  ensureVisitsStore();

  const { renderOptimistic = false } = options;
  const examIndex = data.doctorExams.findIndex((item) => item.id === examId);
  if (examIndex < 0) return false;

  const [exam] = data.doctorExams.splice(examIndex, 1);
  const doctorMarkCacheSnapshot = snapshotDoctorMarkCaches(exam);
  const visit = data.visits.find((item) => String(item.id) === String(exam.visitId));
  if (visit) {
    visit.examIds = Array.isArray(visit.examIds)
      ? visit.examIds.filter((value) => String(value) !== String(exam.id))
      : [];
    suppressDoctorRoleForVisit(visit, exam.doctorRoleId);
  }
  removeDoctorMarkCachesForExam(exam);
  suppressDashboardDoctorRoleForExam(exam);

  persistDemoState();
  if (renderOptimistic) {
    renderApp();
  }

  if (!exam.backendId) {
    return true;
  }

  try {
    await apiRequest(`/doctor-exams/${encodeURIComponent(exam.backendId)}`, {
      method: "DELETE",
    });
    await refreshDashboardDoctorStatusForExam(exam, { render: false });
    return true;
  } catch (error) {
    data.doctorExams.splice(examIndex, 0, exam);
    if (visit) {
      visit.examIds = Array.isArray(visit.examIds) ? visit.examIds : [];
      if (!visit.examIds.includes(exam.id)) {
        visit.examIds.push(exam.id);
      }
      restoreDoctorRoleForVisit(visit, exam.doctorRoleId);
    }
    restoreDoctorMarkCaches(doctorMarkCacheSnapshot);
    persistDemoState();
    if (renderOptimistic) {
      renderApp();
    }
    showToast("Не удалось удалить карточку врача");
    console.warn("Не удалось удалить карточку врача в backend", error);
    return false;
  }
}

function closeActionModal() {
  actionModal?.classList.add("hidden");
}

function openCompletedDoctorExamActions({ selectedClient, activeVisit, doctorRoleId, currentExam }) {
  const doctorName = currentExam?.doctorName || getDoctorDisplayName(doctorRoleId, selectedClient);
  openActionModal(
    "Осмотр врача",
    `
      <div class="doctor-mark-action">
        <p>Карточка врача «${escapeHtml(doctorName)}» уже заполнена.</p>
        <div class="client-create-actions">
          <button type="button" class="primary-button" id="viewCompletedDoctorExam">Просмотреть</button>
          <button type="button" class="ghost-button danger-button" id="deleteCompletedDoctorExam">Удалить</button>
        </div>
      </div>
    `,
    "modal--doctor-mark-action",
  );

  document.getElementById("viewCompletedDoctorExam")?.addEventListener("click", () => {
    closeActionModal();
    openDoctorExamCard({
      clientId: selectedClient.id,
      visitId: activeVisit.id,
      doctorRoleId,
    });
  });

  document.getElementById("deleteCompletedDoctorExam")?.addEventListener("click", async () => {
    closeActionModal();
    const removed = await deleteDoctorExam(currentExam.id, { renderOptimistic: true });
    if (removed) {
      showToast(`Карточка врача "${doctorName}" удалена`);
      renderApp();
    }
  });
}

async function uncompleteDoctorExam(examId) {
  ensureVisitsStore();

  const exam = getDoctorExamById(examId);
  if (!exam) return false;

  const previousIsCompleted = exam.isCompleted;
  const previousStatus = exam.status;
  const previousUpdatedAt = exam.updatedAt;

  exam.isCompleted = false;
  exam.status = "draft";
  exam.updatedAt = new Date().toISOString();
  persistDemoState();

  if (!appState.doctorExamModal?.isOpen) {
    renderApp();
  }

  if (!exam.backendId) {
    return true;
  }

  try {
    const savedExam = await apiRequest(`/doctor-exams/${encodeURIComponent(exam.backendId)}`, {
      method: "PUT",
      body: JSON.stringify({
        is_completed: false,
      }),
    });

    exam.isCompleted = Boolean(savedExam.is_completed);
    exam.status = exam.isCompleted ? "completed" : "draft";
    exam.updatedAt = savedExam.updated_at || new Date().toISOString();
    await refreshDashboardDoctorStatusForExam(exam, { render: false });
    persistDemoState();
    if (!appState.doctorExamModal?.isOpen) {
      renderApp();
    }
    return true;
  } catch (error) {
    exam.isCompleted = previousIsCompleted;
    exam.status = previousStatus;
    exam.updatedAt = previousUpdatedAt;
    persistDemoState();
    if (!appState.doctorExamModal?.isOpen) {
      renderApp();
    }
    showToast("Не удалось снять отметку врача");
    console.warn("Не удалось снять отметку врача в backend", error);
    return false;
  }
}

async function syncDoctorExamToBackend(exam) {
  const client = getClientPool().find((item) => String(item.id) === String(exam.clientId));
  const visit = data.visits.find((item) => String(item.id) === String(exam.visitId));
  const clientId = client?.backendId || client?.id;
  if (!clientId) {
    throw new Error("Cannot sync doctor exam without client id");
  }

  if (visit && !visit.backendId) {
    await syncVisitToBackend(visit, client);
  }
  const savedExam = await apiRequest("/doctor-exams", {
    method: "POST",
    body: JSON.stringify({
      client_id: Number(clientId),
      encounter_id: visit?.backendId ? Number(visit.backendId) : null,
      doctor_role_id: exam.doctorRoleId,
      doctor_name: getDoctorSignatureName(exam.doctorRoleId, client, exam.doctorName, visit?.center),
      fields_json: exam.fields || {},
      is_completed: Boolean(exam.isCompleted),
    }),
  });
  exam.backendId = savedExam.id;
  exam.backendEncounterId = savedExam.encounter_id || visit?.backendId || null;
  exam.updatedAt = savedExam.completed_at || savedExam.updated_at || new Date().toISOString();
  exam.doctorName = getDoctorSignatureName(exam.doctorRoleId, client, savedExam.doctor_name, visit?.center);
  exam.fields = savedExam.fields_json || exam.fields || {};
  exam.isCompleted = Boolean(savedExam.is_completed);
  exam.status = exam.isCompleted ? "completed" : "draft";
  exam.hasUnsavedChanges = false;
  if (exam.doctorRoleId === "chairman" && visit) {
    visit.chairmanFields = { ...exam.fields };
  }
  if (exam.isCompleted && client) {
    syncCompletedDoctorMarksToClient(client, [exam]);
  }
  persistDemoState();
  return savedExam;
}

function getDoctorExamStatus(clientId, doctorRoleId) {
  if (!clientId || !doctorRoleId) return "empty";

  const visit = getCurrentVisitForClient(clientId);
  if (!visit) return "empty";
  const client = getClientPool().find((item) => String(item.id) === String(clientId)) || null;
  const exam = getDoctorExam(clientId, visit.id, doctorRoleId);

  if (!exam) {
    const isRequired = getRequiredDoctorRoleCodesForVisit(visit, client).includes(doctorRoleId);
    const hasHistory = hasCompletedDoctorExamHistory(clientId, doctorRoleId, visit.id);
    if (isRequired && hasHistory) return "draft-history";
    if (isRequired) return "draft";
    if (hasHistory) return "history";
    return "empty";
  }
  if (exam.isCompleted) return "completed";
  return hasCompletedDoctorExamHistory(clientId, doctorRoleId, visit.id) ? "draft-history" : "draft";
}

function getDoctorExamStatusTitle(status) {
  if (status === "completed") return "Врач пройден в текущем обращении";
  if (status === "draft-history") return "Требуется в текущем обращении; есть прошлый осмотр в другом обращении";
  if (status === "draft") return "Требуется в текущем обращении";
  if (status === "history") return "Есть прошлый осмотр в другом обращении";
  return "";
}

function matchesCenter(center) {
  if (appState.centerFilter === "all") return true;
  // База клиентов общая для всех медцентров: к центру привязано обращение, а не
  // клиент. Строку без центра прячем только по фильтру «все», иначе регистратор
  // второго или третьего медцентра не нашёл бы ни одного заведённого клиента.
  const centerName = String(center || "").trim();
  if (!centerName) return true;
  return centerName === getWorkspaceCenterName();
}

function normalizeEncounterDateFilterValue(value) {
  const text = String(value || "").trim();
  if (!text) return "";

  const isoMatch = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoMatch) return `${isoMatch[3]}.${isoMatch[2]}.${isoMatch[1].slice(-2)}`;

  const ruMatch = text.match(/^(\d{2})\.(\d{2})\.(\d{4}|\d{2})(?:[,\s]+\d{1,2}:\d{2})?/);
  if (ruMatch) return `${ruMatch[1]}.${ruMatch[2]}.${ruMatch[3].slice(-2)}`;

  const parsed = new Date(text);
  if (Number.isNaN(parsed.getTime())) return text;
  return parsed.toLocaleDateString("ru-RU", RU_DATE_FORMAT_OPTIONS);
}

function isCompleteEncounterDateFilter(value) {
  const text = String(value || "").trim();
  return !text || /^\d{4}-\d{2}-\d{2}$/.test(text) || /^\d{2}\.\d{2}\.(?:\d{4}|\d{2})$/.test(text);
}

function matchesEncounterDate(client) {
  if (!isCompleteEncounterDateFilter(appState.clientEncounterDate)) return true;
  const filterDate = normalizeEncounterDateFilterValue(appState.clientEncounterDate);
  if (!filterDate) return true;
  const clientDate = normalizeEncounterDateFilterValue(client?.encounterDate || client?.lastVisit || client?.rawApiClient?.encounter_date_text);
  return clientDate === filterDate;
}

// Строка журнала видна, если её обращение сделано в центре из базы сотрудника;
// строка клиента без обращений видна всегда: сервер уже отобрал клиентов по центрам.
function matchesClientBase(center) {
  if (appState.centerFilter === "all") return true;
  const centerName = String(center || "").trim();
  if (!centerName) return true;
  return getClientBaseCenterNames().includes(centerName);
}

function filteredClients() {
  return data.backendClients.filter((client) => matchesClientBase(client.center));
}

function getDashboardClientPage() {
  const allClients = data.backendClientsLoaded ? filteredClients() : [];
  const totalPages = Math.max(1, Math.ceil(allClients.length / DASHBOARD_PAGE_SIZE));
  const currentPage = Math.min(Math.max(1, appState.dashboardPage || 1), totalPages);
  const pageStartIndex = (currentPage - 1) * DASHBOARD_PAGE_SIZE;
  return {
    allClients,
    currentPage,
    currentClients: allClients.slice(pageStartIndex, pageStartIndex + DASHBOARD_PAGE_SIZE),
    pageStartIndex,
    totalPages,
  };
}

function getVisibleDashboardClients() {
  return getDashboardClientPage().currentClients;
}

function getSelectedDashboardRow(clients = getVisibleDashboardClients()) {
  const rows = Array.isArray(clients) ? clients : [];
  const selectedClientId = appState.selectedClientId;
  if (!selectedClientId) return null;
  return rows.find(
    (client) =>
      String(client.id) === String(selectedClientId) &&
      (!appState.selectedEncounterId || String(client.encounterId || "") === String(appState.selectedEncounterId)),
  ) || null;
}

function getNewEncounterTargetClient() {
  const visibleClients = getVisibleDashboardClients();
  const selectedRow = getSelectedDashboardRow(visibleClients);
  let targetRow = selectedRow;

  if (!targetRow && appState.clientSearch.trim()) {
    const uniqueClientIds = Array.from(new Set(visibleClients.map((client) => String(client.id)).filter(Boolean)));
    if (uniqueClientIds.length === 1) {
      targetRow = visibleClients.find((client) => String(client.id) === uniqueClientIds[0]) || null;
    }
  }

  if (!targetRow && !appState.clientSearch.trim()) {
    targetRow = getSelectedClient();
  }
  if (!targetRow) return null;

  return getClientPool().find((client) => String(client.id) === String(targetRow.id)) || targetRow;
}

function getDashboardEncounterDateRange() {
  if (appState.clientPeriodFilterApplied !== true) return { encounterDateFrom: "", encounterDateTo: "" };
  const legacyEncounterDate = parseRuDateToIso(appState.clientEncounterDate, "");
  return {
    encounterDateFrom: parseRuDateToIso(appState.clientEncounterDateFrom || legacyEncounterDate, ""),
    encounterDateTo: parseRuDateToIso(appState.clientEncounterDateTo || legacyEncounterDate, ""),
  };
}

function getDashboardServiceFilterId() {
  const value = String(appState.clientServiceFilter || "").trim();
  return /^\d+$/.test(value) ? value : "";
}

// Список услуг для фильтра журнала: все услуги каталога по алфавиту, включая
// отключённые — у старых обращений они остаются. Выбранная услуга, которой ещё
// нет в загруженном каталоге, держится в списке, чтобы выбор не пропадал.
// Одноимённые услуги (водительская «Медицинская комиссия» за 3500 и 4000 ₽)
// подписаны ценой, иначе в списке не отличить одну от другой.
function renderDashboardServiceFilterOptions() {
  const selectedId = getDashboardServiceFilterId();
  const seen = new Set();
  const services = (Array.isArray(data.serverServices) ? data.serverServices : [])
    .map((service) => ({
      id: getServiceToken(service),
      name: String(service?.name || "").trim(),
      price: Number(service?.price),
      isActive: service?.isActive !== false,
    }))
    .filter((service) => /^\d+$/.test(service.id) && service.name && !seen.has(service.id) && seen.add(service.id))
    .sort((left, right) => left.name.localeCompare(right.name, "ru")
      || (Number.isFinite(left.price) ? left.price : 0) - (Number.isFinite(right.price) ? right.price : 0));
  const nameCounts = new Map();
  services.forEach((service) => {
    const key = service.name.toLocaleLowerCase("ru");
    nameCounts.set(key, (nameCounts.get(key) || 0) + 1);
  });
  const options = [`<option value="">Все услуги</option>`];
  if (selectedId && !seen.has(selectedId)) {
    options.push(`<option value="${escapeHtml(selectedId)}" selected>Услуга №${escapeHtml(selectedId)}</option>`);
  }
  services.forEach((service) => {
    const isDuplicateName = nameCounts.get(service.name.toLocaleLowerCase("ru")) > 1;
    const name = isDuplicateName && Number.isFinite(service.price)
      ? `${service.name} — ${service.price.toLocaleString("ru-RU")} ₽`
      : service.name;
    const label = service.isActive ? name : `${name} (отключена)`;
    options.push(
      `<option value="${escapeHtml(service.id)}"${service.id === selectedId ? " selected" : ""}>${escapeHtml(label)}</option>`,
    );
  });
  return options.join("");
}

// Фильтр по услуге стоит в заголовке столбца «Категории и условия допуска»:
// там видно, какая услуга у человека (ЛМК, справка водителя и т. д.).
function renderDashboardServiceFilter() {
  const active = Boolean(getDashboardServiceFilterId());
  return `
    <select
      id="clientServiceFilterSelect"
      class="journal-service-filter${active ? " journal-service-filter--active" : ""}"
      aria-label="Фильтр по услуге"
      title="Показать только обращения с этой услугой, например только ЛМК"
    >
      ${renderDashboardServiceFilterOptions()}
    </select>
  `;
}

function buildDashboardEncounterRowsUrl(search, { encounterDateFrom = "", encounterDateTo = "" } = {}) {
  const params = new URLSearchParams({ limit: String(DASHBOARD_CLIENT_LOAD_LIMIT) });
  if (search) params.set("search", search);
  if (encounterDateFrom) params.set("encounter_date_from", encounterDateFrom);
  if (encounterDateTo) params.set("encounter_date_to", encounterDateTo);
  const serviceFilterId = getDashboardServiceFilterId();
  if (serviceFilterId) params.append("service_ids", serviceFilterId);
  getClientBaseCenterIds().forEach((centerId) => params.append("center_ids", String(centerId)));
  return `${API_BASE_URL}/dashboard/encounter-rows?${params.toString()}`;
}

async function loadClientsFromBackend(searchValue) {
  const search = String(searchValue || "").trim();
  const { encounterDateFrom, encounterDateTo } = getDashboardEncounterDateRange();
  const requestId = ++clientSearchRequestId;
  clientSearchAbortController?.abort();
  const abortController = new AbortController();
  clientSearchAbortController = abortController;

  data.backendSearchLoading = true;
  data.backendSearchError = "";
  setTimeout(renderApp, 0);

  try {
    // Список центров нужен, чтобы попросить у сервера клиентов только своих центров.
    await ensureCentersLoaded().catch(() => []);
    if (requestId !== clientSearchRequestId) return;
    const url = buildDashboardEncounterRowsUrl(search, { encounterDateFrom, encounterDateTo });
    const response = await fetch(url, { headers: getDemoAuthHeaders(), signal: abortController.signal });
    if (response.status === 401) window.setTimeout(handleSessionEndedByServer, 0);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const responseText = await response.text();
    const clients = JSON.parse(responseText);
    if (requestId !== clientSearchRequestId) return;
    dashboardRowsSnapshot = { url, text: responseText };

    const mappedClients = Array.isArray(clients) ? clients.map(mapApiClient) : [];
    data.backendClients = mergeDashboardPinnedClients(mappedClients);
    data.backendClientsLoaded = true;
    invalidateClientPool();
    data.backendSearch = search;
    data.backendSearchLoading = false;
    renderApp();
    void loadDashboardDoctorStatuses(getVisibleDashboardClients());
  } catch (error) {
    if (error?.name === "AbortError") return;
    if (requestId !== clientSearchRequestId) return;
    data.backendClients = [];
    data.backendClientsLoaded = false;
    invalidateClientPool();
    data.backendSearch = search;
    data.backendSearchError = `Backend недоступен: ${API_BASE_URL}`;
    data.backendSearchError = humanizeApiError(error, `Backend недоступен: ${API_BASE_URL}`);
    console.error("Client search API error:", error);
  } finally {
    if (requestId !== clientSearchRequestId) return;
    if (clientSearchAbortController === abortController) clientSearchAbortController = null;
    data.backendSearchLoading = false;
    renderApp();
  }
}

function scheduleClientSearch(searchValue, { render = true, clearPinned = true } = {}) {
  window.clearTimeout(clientSearchTimer);
  clientSearchAbortController?.abort();
  if (clearPinned) clearDashboardPinnedClients();
  data.backendSearchLoading = true;
  data.backendSearchError = "";
  if (render) renderApp();
  clientSearchTimer = window.setTimeout(() => {
    loadClientsFromBackend(searchValue);
  }, 250);
}

// Главную обновляем сами: оператор заводит людей на одном компьютере, а врач
// на другом не видел их, пока не перезагрузит программу (декабрь 2026).
// Раз в несколько секунд тихо спрашиваем сервер тот же список, что на экране,
// и перерисовываем таблицу только если он изменился. Пока сотрудник что-то
// делает на Главной (печатает, щелкает, выделяет текст, открыто окно),
// обновление ждет: перерисовка сбила бы ему ввод или двойной щелчок.
// Настройки и состояние — в начале файла, рядом с остальными переменными поиска.

function markDashboardUserAction() {
  dashboardLastUserActionAt = Date.now();
}

function canRefreshDashboardQuietly() {
  if (!appState.auth?.accessToken) return false;
  if (appState.page !== "dashboard") return false;
  if (typeof document !== "undefined" && document.visibilityState === "hidden") return false;
  if (!data.backendClientsLoaded || data.backendSearchLoading || clientSearchAbortController) return false;
  if (isDashboardOverlayOpen()) return false;
  if (Date.now() - dashboardLastUserActionAt < DASHBOARD_AUTO_REFRESH_USER_IDLE_MS) return false;
  const active = document.activeElement;
  const isEditable = active && (/^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName) || active.isContentEditable);
  if (isEditable && contentRoot?.contains(active)) {
    // Поиск держит фокус всегда, его перерисовка не мешает, если введенный
    // текст уже ушел в запрос. Любое другое поле (даты периода) — ждем.
    if (active.id !== "clientSearchInput") return false;
    if (String(active.value || "").trim() !== String(appState.clientSearch || "").trim()) return false;
  }
  const selection = window.getSelection?.();
  if (selection && !selection.isCollapsed && contentRoot?.contains(selection.anchorNode)) return false;
  return true;
}

function renderDashboardKeepingScroll() {
  const tableScroll = contentRoot?.querySelector("[data-dashboard-table-scroll]");
  const scrollLeft = tableScroll ? tableScroll.scrollLeft : 0;
  const scrollTop = tableScroll ? tableScroll.scrollTop : 0;
  const windowScrollY = window.scrollY;
  renderApp();
  const nextTableScroll = contentRoot?.querySelector("[data-dashboard-table-scroll]");
  const nextHeadScroll = contentRoot?.querySelector("[data-dashboard-head-scroll]");
  if (nextTableScroll) {
    nextTableScroll.scrollLeft = scrollLeft;
    nextTableScroll.scrollTop = scrollTop;
  }
  if (nextHeadScroll) nextHeadScroll.scrollLeft = scrollLeft;
  if (window.scrollY !== windowScrollY) window.scrollTo({ top: windowScrollY, behavior: "auto" });
}

async function refreshDashboardQuietly() {
  if (dashboardAutoRefreshRunning || !canRefreshDashboardQuietly()) return;
  dashboardAutoRefreshRunning = true;
  const requestIdAtStart = clientSearchRequestId;
  const search = String(appState.clientSearch || "").trim();
  try {
    const url = buildDashboardEncounterRowsUrl(search, getDashboardEncounterDateRange());
    const response = await fetch(url, { headers: getDemoAuthHeaders() });
    if (response.status === 401) {
      window.setTimeout(handleSessionEndedByServer, 0);
      return;
    }
    if (!response.ok) return;
    const text = await response.text();
    // Пока шел запрос, сотрудник мог начать поиск или уйти с Главной.
    if (requestIdAtStart !== clientSearchRequestId || !canRefreshDashboardQuietly()) return;
    if (dashboardRowsSnapshot.url === url && dashboardRowsSnapshot.text === text) {
      await loadDashboardDoctorStatuses(getVisibleDashboardClients(), { quiet: true });
      return;
    }
    const clients = JSON.parse(text);
    dashboardRowsSnapshot = { url, text };
    data.backendClients = mergeDashboardPinnedClients(Array.isArray(clients) ? clients.map(mapApiClient) : []);
    invalidateClientPool();
    renderDashboardKeepingScroll();
    await loadDashboardDoctorStatuses(getVisibleDashboardClients(), { quiet: true });
  } catch (error) {
    // Сеть моргнула — попробуем на следующем такте, на экране ничего не меняем.
    console.warn("Dashboard auto refresh failed", error);
  } finally {
    dashboardAutoRefreshRunning = false;
  }
}

function startDashboardAutoRefresh() {
  ["pointerdown", "keydown", "wheel", "touchstart"].forEach((eventName) => {
    window.addEventListener(eventName, markDashboardUserAction, { capture: true, passive: true });
  });
  window.setInterval(() => void refreshDashboardQuietly(), DASHBOARD_AUTO_REFRESH_INTERVAL_MS);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void refreshDashboardQuietly();
  });
}

function formatClientSearchInputValue(value = "") {
  return String(value || "").replace(/[^\s-]+/gu, (part) => {
    const [first = "", ...rest] = Array.from(part);
    return first.toLocaleUpperCase("ru-RU") + rest.join("").toLocaleLowerCase("ru-RU");
  });
}

function resetDashboardClientSelection() {
  window.clearTimeout(clientSearchTimer);
  clientSearchAbortController?.abort();
  clientSearchRequestId += 1;
  appState.clientSearch = "";
  appState.clientEncounterDate = "";
  appState.clientEncounterDateFrom = "";
  appState.clientEncounterDateTo = "";
  appState.clientPeriodFilterApplied = false;
  appState.clientServiceFilter = "";
  appState.dashboardPage = 1;
  appState.selectedClientId = null;
  appState.selectedEncounterId = null;
  appState.activeVisitId = null;
  data.backendSearch = "";
  data.backendSearchError = "";
  data.backendSearchLoading = false;
  persistDemoState();
  scheduleClientSearch("");
}

function normalizeSearchValue(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^\dа-яёa-z]+/gi, " ")
    .trim();
}

function buildClientSearchHaystack(client) {
  return normalizeSearchValue([
    client?.patientNumber,
    client?.fullName,
    client?.birthDate,
    client?.registration,
    client?.category,
    client?.referenceNumber,
    client?.profession,
    client?.workPlace,
    client?.agent,
    client?.note,
    client?.phone,
    client?.document,
    client?.snils,
    client?.cardNumber,
    client?.encounterDate,
    Array.isArray(client?.services) ? client.services.join(" ") : "",
  ].join(" "));
}

function findDuplicateCandidates(searchValue) {
  const normalizedSearch = normalizeSearchValue(searchValue);
  if (normalizedSearch.length < 2) return [];

  const searchParts = normalizedSearch.split(/\s+/).filter(Boolean);
  if (searchParts.length < 2) return [];

  // Дубли ищем по всей базе: один и тот же человек может прийти в разные
  // медцентры, и фильтр по текущему центру прятал бы такую карточку.
  return getClientPool()
    .map((client) => {
      const haystack = normalizeSearchValue(client.fullName);
      const score = searchParts.reduce((total, part) => total + (haystack.includes(part) ? 1 : 0), 0);
      return { client, score };
    })
    .filter((item) => item.score === searchParts.length)
    .sort((a, b) => b.score - a.score || (a.client.patientNumber ?? a.client.id) - (b.client.patientNumber ?? b.client.id))
    .slice(0, 5)
    .map((item) => item.client);
}

function rerenderAndRestoreInput(inputId, value, caretPosition) {
  appState.restoreInputId = inputId;
  renderApp();
  const input = document.getElementById(inputId);
  if (!input) {
    appState.restoreInputId = null;
    return;
  }
  input.focus();
  const safePos = Math.min(caretPosition, value.length);
  input.setSelectionRange(safePos, safePos);
  appState.restoreInputId = null;
}

function loadPageData(page) {
  if (page === "employee" && canManageEmployeeWorkspace() && !data.staffLoading) {
    loadStaffWorkspace();
  }
  if (page === "schedule" && canViewWorkSchedule() && !wsState.loading) {
    loadWorkSchedule();
  }
  if (page === "status") {
    loadWorkStatus();
  }
  if (page === "calendar" && !data.recallItemsLoaded && !data.recallItemsLoading) {
    loadRecallCalendar();
  }
  if (page === "reports" && canAccessReportsWorkspace() && !data.reportLoading) {
    loadReportsSummary();
  }
  if (page === "journal" && canViewAuditJournal() && !ajState.loading) {
    loadAuditJournal();
  }
  if (page === "agents" && canManagePrintAgents() && !paState.loading) {
    loadPrintAgents();
  }
  if (page === "cash" && canAccessCashWorkspace() && !data.cashLoading) {
    loadCashReport();
  }
  if ((page === "chart" || page === "xml" || page === "documents") && !data.workflowDataLoading) {
    loadWorkflowData();
  }
  if (page === "blanks" && typeof window.loadBlanksData === "function" && !data.blanksLoading) {
    window.loadBlanksData();
  }
}

function renderNav() {
  if (!navRoot) return;
  if (!appState.auth.accessToken) {
    navRoot.innerHTML = "";
    return;
  }
  const visibleNavItems = navItems.filter((item) => {
    if (item.id === "reports") return canAccessReportsWorkspace();
    if (item.id === "journal") return canViewAuditJournal();
    if (item.id === "agents") return canManagePrintAgents();
    if (item.id === "schedule") return canViewWorkSchedule();
    if (item.id === "cash") return canAccessCashWorkspace();
    if (item.id === "blanks") return canAccessBlanksWorkspace();
    if (SERVICE_WORKSPACE_PAGES.includes(item.id)) return canAccessServiceWorkspace();
    return true;
  });

  navRoot.innerHTML = repairDemoText(`
    <div class="nav-group">
      ${visibleNavItems
        .map(
          (item) => `
            <button
              class="${appState.page === item.id ? "active" : ""}"
              data-page="${item.id}"
              data-toast="${item.toast || ""}"
              title="${escapeHtml(item.label)}"
              aria-label="${escapeHtml(item.label)}"
            >
              ${escapeHtml(item.label)}
            </button>
          `,
        )
        .join("")}
    </div>
  `);

  navRoot.querySelectorAll("button").forEach((button) => {
    button.addEventListener("click", () => {
      const page = button.dataset.page;
      if (!page) return;
      if (page === "dashboard") {
        resetDashboardClientSelection();
      }
      if (page === "cash" && !canAccessCashWorkspace()) {
        showToast("Касса доступна админу и сотруднику");
        return;
      }
      if (page === "cash") {
        resetCashPeriodToToday();
        data.cashRequestKey = "";
      }
      if (page === "reports" && !canAccessReportsWorkspace()) {
        showToast("Отчеты доступны только админу");
        return;
      }
      if (page === "journal" && !canViewAuditJournal()) {
        showToast("Журнал доступен только админу");
        return;
      }
      if (page === "agents" && !canManagePrintAgents()) {
        showToast("Печатные агенты доступны только админу");
        return;
      }
      if (page === "chart") {
        openAmbulatoryCardForCurrentClient();
        if (button.dataset.toast) showToast(button.dataset.toast);
        return;
      }
      appState.page = page;
      persistDemoState();
      setTimeout(renderApp, 0);
      loadPageData(page);
      window.scrollTo({ top: 0, behavior: "auto" });
      if (button.dataset.toast) showToast(button.dataset.toast);
    });
  });
}

function buildExcelRows(clients) {
  const registrations = [
    "Гор. Валдай, Ул. Строителей, 10 корп.- кв.-",
    "ЗАТО Озерный, Ул. Киевская, 2А корп.- кв.69",
    "СПб, Пр-Кт Героев, 24 корп.2 кв.313",
    "СПб, - корп.- кв.-",
    "Гор. Чебаркуль, Ул. Каширина, 15 корп.- кв.12",
    "Гор. Кизел, Ул. Пролетарская, 76 корп.- кв.3",
    "Гор. Самара, Ул. Управленческий, Краснолинск",
  ];

  const categories = ["ABC п8", "BC", "ЛМК", "ABCDE п8", "В", "B в9", "BCD"];
  const notes = [
    "ви )",
    "ви )",
    "3. новая наталья пеперони )",
    "вячеслав ) трактор уточ пропис",
    "победа ) уточнить категории",
    "военком ) ТРАКТОР",
    "людмила ) УТОЧ КАТ ДАТУ УЛ",
  ];
  const organizations = ["-", "-", 'ООО "РАДУГА-2"', "-", "-", "-", "Самозанятый"];

  return clients.map((client) => {
    const status = getDashboardDoctorStatus(client);
    const fallbackServiceIds = (Array.isArray(client.services) ? client.services : [])
      .map((name) => getServerServiceByName(name))
      .filter(Boolean)
      .map((service) => getServiceToken(service))
      .filter(Boolean);
    const localVisit = client.encounterId
      ? data.visits.find(
          (visit) => String(visit.clientId) === String(client.id) && String(visit.backendId || "") === String(client.encounterId),
        ) || null
      : getCurrentVisitForClient(client.id);
    const currentVisit = localVisit || getDashboardDoctorStatusVisit(client) || (
      fallbackServiceIds.length
        ? {
            id: `dashboard-client-services-${client.id}`,
            clientId: client.id,
            serviceIds: fallbackServiceIds,
            serviceDetails: {},
            status: "draft",
          }
        : null
    );
    const requiredDoctors = currentVisit ? getRequiredDoctorRoleCountsForVisit(currentVisit, client) : new Map();
    const completedDoctors = getCompletedDoctorRoleIdsForDashboardVisit(client, currentVisit, status);
    const existingDoctors = getExistingDoctorRoleIdsForDashboardVisit(client, currentVisit, status);
    const suppressedDoctors = new Set([
      ...getSuppressedDoctorRoleIdsForDashboardVisit(currentVisit, status),
      ...getCertificateExcludedDoctorRoles(currentVisit, requiredDoctors),
    ]);
    const markDoctor = (roleCode) =>
      isDoctorRoleVisibleForClient(roleCode, client)
        ? buildDoctorMark(roleCode, requiredDoctors, completedDoctors, suppressedDoctors, existingDoctors)
        : { value: "", title: "", state: "empty" };

    return {
      id: client.id,
      encounterId: client.encounterId || currentVisit?.backendId || null,
      // Сотрудник с несколькими центрами видит в таблице базы всех своих центров:
      // подпись говорит, в каком центре сделано обращение этой строки.
      centerLabel: getClientBaseCenterNames().length > 1 ? client.center || "" : "",
      rowId: client.dashboardRowId || (client.encounterId ? `encounter-${client.encounterId}` : `client-${client.id}`),
      patientNumber: client.patientNumber ?? client.id,
      fullName: client.fullName,
      birthDate: client.birthDate,
      registration: client.registration || client.document || "",
      category: resolveDashboardAdmissionCategory(client, currentVisit),
      referenceNumber: getDashboardCertificateNumber(client, status, { rowEncounterId: client.encounterId }),
      gynecologist: markDoctor("gynecologist"),
      stomatologist: markDoctor("dentist"),
      dermatologist: markDoctor("dermatologist"),
      neurologist: markDoctor("neurologist"),
      surgeon: markDoctor("surgeon"),
      otolaryngologist: markDoctor("otolaryngologist"),
      ophthalmologist: markDoctor("ophthalmologist"),
      therapist: markDoctor("therapist"),
      psychiatrist: markDoctor("psychiatrist"),
      narcologist: markDoctor("psychiatrist-narcologist"),
      infectionist: markDoctor("infectionist"),
      phthisiatrician: markDoctor("phthisiatrist"),
      uzist: markDoctor("uzist"),
      chairman: markDoctor("chairman"),
      glasses: hasGlassesForDashboardVisit(client, currentVisit, status)
        ? { value: "✓", title: "Председатель отметил очки/линзы", state: "done" }
        : { value: "", title: "", state: "empty" },
      stamp: "",
      note: client.note || "",
      encounterDate: client.encounterDate || "",
      position: client.profession || "",
      workPlace: client.workPlace || "",
      agent: client.agent || "",
      amount: getDashboardRowAmountMark(client, localVisit, currentVisit),
    };
  });
}

// Сумма строки журнала. Своё обращение в памяти свежее строки с сервера (оператор
// мог только что поменять сумму). Цену по прайсу считаем только по настоящему
// обращению: у запасного набора услуг клиента нет категорий справки.
function getDashboardRowAmountMark(client, localVisit, currentVisit) {
  if (!client.encounterId && !localVisit) return null;
  const amount = localVisit ? localVisit.amount : client.rawApiClient?.total_amount;
  const pricedVisit = localVisit || (currentVisit?.backendId ? currentVisit : null);
  const catalogAmount = pricedVisit && data.serverServicesLoaded
    ? calculateVisitCatalogAmount(getSelectedVisitServiceIds(pricedVisit), getVisitServiceDetails(pricedVisit))
    : null;
  return getDashboardAmountMark(amount, catalogAmount);
}

function renderDoctorButton(label, selectedClient) {
  const doctorRoleId = getDoctorRoleIdByLabel(label);
  const status = selectedClient && doctorRoleId
    ? getDoctorExamStatus(selectedClient.id, doctorRoleId)
    : "empty";
  const title = getDoctorExamStatusTitle(status);

  return `
    <span class="doctor-pill-wrap">
      <button
        class="doctor-pill"
        title="${escapeHtml(title)}"
        data-doctor-label="${escapeHtml(label)}"
        data-doctor-role-id="${escapeHtml(doctorRoleId || "")}"
      >
        ${label}
      </button>
    </span>
  `;
}

function renderExcelDoctorCell(row, key) {
  const doctorRoleId = doctorRoleByExcelColumn[key] || "";
  const mark = row[key];
  const value = typeof mark === "object" && mark !== null ? mark.value || "" : mark || "";
  const title = typeof mark === "object" && mark !== null ? mark.title || "" : "";
  return `<span class="excel-doctor-mark" title="${escapeHtml(title)}" data-row-doctor-role-id="${escapeHtml(doctorRoleId)}">${escapeHtml(value)}</span>`;
}

// Информационная отметка без привязки к карточке врача (столбец "Очки").
function renderExcelMarkCell(mark) {
  const value = mark?.value || "";
  const title = mark?.title || "";
  return `<span class="excel-doctor-mark" title="${escapeHtml(title)}">${escapeHtml(value)}</span>`;
}

function renderExcelActionCell(value, actionId) {
  return `<span>${escapeHtml(value || "")}</span>`;
}

function collectChairmanModalFormValues(form) {
  const values = {};
  if (!form) return values;

  form.querySelectorAll("[name]").forEach((field) => {
    const key = field.name;
    if (!key) return;
    if (field.type === "checkbox") {
      values[key] = Boolean(field.checked);
      return;
    }
    if (field.type === "radio") {
      if (field.checked) {
        values[key] = field.value;
      } else if (!(key in values)) {
        values[key] = "";
      }
      return;
    }
    values[key] = field.value;
    if (key === "medicalRequirements") {
      window.rememberChairmanMedicalRequirement?.(field.value);
    }
  });

  return values;
}

function getClientDocumentHistory(clientId) {
  const visitIds = getVisitsForClient(clientId).map((visit) => String(visit.id));
  const localDocuments = data.documents
    .filter((item) => visitIds.includes(String(item.visitId)))
    .map((item) => ({ ...item, source: "local" }));
  const backendClientId = getClientPool().find((client) => String(client.id) === String(clientId))?.backendId || clientId;
  const backendDocuments = (data.generatedDocuments || [])
    .filter((item) => String(item.clientId) === String(backendClientId))
    .map((item) => ({ ...item, source: "backend" }));
  const seen = new Set();
  return [...backendDocuments, ...localDocuments]
    .filter((item) => {
      const key = item.backendId ? `backend-${item.backendId}` : `local-${item.id}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
}

function getClientDoctorExamHistory(clientId) {
  return data.doctorExams
    .filter((item) => String(item.clientId) === String(clientId))
    .slice()
    .sort((a, b) => new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0));
}

function getClientRecallHistory(clientId) {
  const source = data.recallItemsLoaded ? data.recallItems : buildLocalRecallItems();
  return source
    .filter((item) => String(item.client_id) === String(clientId))
    .slice()
    .sort((a, b) => new Date(a.planned_date || 0) - new Date(b.planned_date || 0));
}

function renderAmbulatoryCardPage() {
  const selectedClient = getSelectedClient();
  if (!selectedClient) {
    return `
      <section class="card">
        <p class="muted">Сначала выбери клиента на главной странице. После этого здесь появится его полная карта: данные, обращения, врачи, документы и сроки.</p>
      </section>
    `;
  }

  const visits = getVisitsForClient(selectedClient.id);
  const documents = getClientDocumentHistory(selectedClient.id);
  const exams = getClientDoctorExamHistory(selectedClient.id);
  const recalls = getClientRecallHistory(selectedClient.id);
  const completedExams = exams.filter((item) => item.isCompleted);
  const activeVisit = getCurrentVisitForClient(selectedClient.id);

  return `
    <section class="chart-page">
      <div class="chart-page__header">
        <div>
          <p class="muted">Полная карточка клиента по текущей базе: данные, история обращений, осмотры, документы и сроки.</p>
        </div>
        <div class="chart-page__actions">
          <button class="ghost-button" id="chartBackToDashboard">На главную</button>
          <button class="primary-button" id="chartEditClientButton">Изменить клиента</button>
        </div>
      </div>

      <div class="cards-grid chart-summary-grid">
        <article class="summary-card">
          <div class="summary-card__label">Клиент</div>
          <div class="summary-card__value">${escapeHtml(selectedClient.patientNumber ?? selectedClient.id)}</div>
          <div class="summary-card__meta">${escapeHtml(selectedClient.fullName)}</div>
        </article>
        <article class="summary-card">
          <div class="summary-card__label">Обращения</div>
          <div class="summary-card__value">${visits.length}</div>
          <div class="summary-card__meta">${activeVisit ? `Активное: ${escapeHtml(activeVisit.visitDate || "")}` : "Пока без активного обращения"}</div>
        </article>
        <article class="summary-card">
          <div class="summary-card__label">Осмотры врачей</div>
          <div class="summary-card__value">${completedExams.length}</div>
          <div class="summary-card__meta">${exams.length ? `Всего карточек: ${exams.length}` : "Осмотры еще не заполнялись"}</div>
        </article>
      </div>

      ${renderWorkflowLoadState()}
      ${renderMedicalRecordBackendBlock(selectedClient, exams)}
      ${renderVisitPanel(selectedClient)}

      <div class="two-col chart-main-grid">
        <article class="card chart-profile-card">
          <h3>Паспортная часть</h3>
          <div class="chart-fields">
            <div><span>ФИО</span><strong>${escapeHtml(selectedClient.fullName || "не указано")}</strong></div>
            <div><span>Дата рождения</span><strong>${escapeHtml(selectedClient.birthDate || "не указана")}</strong></div>
            <div><span>Телефон</span><strong>${escapeHtml(selectedClient.phone || "не указан")}</strong></div>
            <div><span>Документ</span><strong>${escapeHtml(selectedClient.document || "не указан")}</strong></div>
            <div><span>СНИЛС</span><strong>${escapeHtml(selectedClient.snils || "не указан")}</strong></div>
            <div><span>Центр</span><strong>${escapeHtml(selectedClient.center || getWorkspaceCenterName())}</strong></div>
            <div><span>Регистрация</span>${renderCopyableValue(selectedClient.registration, "регистрацию", { fallback: "не указана", copyMessage: "Регистрация скопирована" })}</div>
            <div><span>Должность</span><strong>${escapeHtml(selectedClient.profession || "не указана")}</strong></div>
            <div><span>Место работы</span><strong>${escapeHtml(selectedClient.workPlace || "не указано")}</strong></div>
            <div><span>Агент</span><strong>${escapeHtml(selectedClient.agent || "не указан")}</strong></div>
            <div><span>Категория</span><strong>${escapeHtml(selectedClient.category || "не указана")}</strong></div>
            <div><span>№ карты</span><strong>${escapeHtml(selectedClient.cardNumber || "не указан")}</strong></div>
            <div><span>№ справки</span><strong>${escapeHtml(getDashboardCertificateNumber(selectedClient) || "не указан")}</strong></div>
            <div><span>МКБ-10</span><strong>${escapeHtml(selectedClient.mkb10 || "не указан")}</strong></div>
          </div>
          ${
            selectedClient.note
              ? `<div class="chart-note"><span>Комментарий</span><p>${escapeHtml(selectedClient.note)}</p></div>`
              : ""
          }
        </article>

        <article class="card chart-profile-card">
          <h3>Сроки и напоминания</h3>
          ${
            recalls.length
              ? `
                <div class="chart-list">
                  ${recalls
                    .map((item) => {
                      const meta = getCalendarStatusMeta(item);
                      return `
                        <div class="chart-list__row">
                          <div>
                            <strong>${escapeHtml(item.service_name)}</strong>
                            <small>${escapeHtml(formatCalendarDate(item.planned_date))}</small>
                          </div>
                          <span class="calendar-status calendar-status--${meta.className}">${meta.label}</span>
                        </div>
                      `;
                    })
                    .join("")}
                </div>
              `
              : `<p class="muted">По клиенту пока нет сроков для обзвона.</p>`
          }
        </article>
      </div>

      <article class="card">
        <h3>История обращений</h3>
        ${
          visits.length
            ? `
              <div class="chart-list">
                ${visits
                  .map(
                    (visit) => `
                      <div class="chart-list__row chart-list__row--visit">
                        <div>
                          <strong>${escapeHtml(getVisitTitle(visit))}</strong>
                          <small>${escapeHtml((visit.serviceNames || []).join(", ") || "услуги не выбраны")}</small>
                          ${visit.comment ? `<small>${escapeHtml(visit.comment)}</small>` : ""}
                        </div>
                        <div class="chart-visit-meta">
                          <span>${escapeHtml(visit.paymentType || "не указано")}</span>
                          <strong>${Number(visit.amount || 0).toLocaleString("ru-RU")} ₽</strong>
                        </div>
                      </div>
                    `,
                  )
                  .join("")}
              </div>
            `
            : `<p class="muted">Обращений по клиенту пока нет.</p>`
        }
      </article>

      <div class="two-col chart-main-grid">
        <article class="card">
          <h3>Осмотры врачей</h3>
          ${
            exams.length
              ? `
                <div class="chart-list">
                  ${exams
                    .map(
                      (exam) => `
                        <div class="chart-list__row">
                          <div>
                            <strong>${escapeHtml(getDoctorDisplayName(exam.doctorRoleId))}</strong>
                            <small>${escapeHtml(formatDateTime(exam.updatedAt))}</small>
                          </div>
                          <span class="calendar-status calendar-status--${exam.isCompleted ? "done" : "planned"}">
                            ${exam.isCompleted ? "Заполнено" : "Черновик"}
                          </span>
                        </div>
                      `,
                    )
                    .join("")}
                </div>
              `
              : `<p class="muted">Карточки врачей еще не заполнялись.</p>`
          }
        </article>

        <article class="card">
          <h3>Документы</h3>
          ${
            documents.length
              ? `
                <div class="chart-list">
                  ${documents
                    .map(
                      (item) => `
                        <div class="chart-list__row">
                          <div>
                            <strong>${escapeHtml(item.fileName || item.title || item.type || "Документ")}</strong>
                            <small>${escapeHtml(formatDateTime(item.createdAt))}</small>
                            ${item.blankNumber ? `<small class="blank-badge">№ бланка: ${escapeHtml(item.blankNumber)}</small>` : ""}
                          </div>
                          <button class="ghost-button" data-open-document-id="${escapeHtml(item.id)}">Открыть</button>
                        </div>
                      `,
                    )
                    .join("")}
                </div>
              `
              : `<p class="muted">По клиенту пока нет сформированных документов.</p>`
          }
        </article>
      </div>
    </section>
  `;
}

function renderDashboardTableSkeleton(rowCount = 8) {
  return Array.from(
    { length: rowCount },
    () => `
      <div class="sketch-table__grid sketch-table__grid--row sketch-table__grid--skeleton" aria-hidden="true">
        ${columnKeys.map(() => '<span><i class="dashboard-table-skeleton-bar"></i></span>').join("")}
      </div>
    `,
  ).join("");
}

function renderSketchHome() {
  const {
    allClients,
    currentPage,
    currentClients,
    pageStartIndex,
    totalPages,
  } = getDashboardClientPage();
  const selectedDashboardRow = getSelectedDashboardRow(currentClients);
  const selectedClient = getSelectedClient() || selectedDashboardRow;
  const newEncounterTarget = getNewEncounterTargetClient();
  const duplicateCandidates = findDuplicateCandidates(appState.clientSearch).filter((client) => client.id !== selectedClient?.id);
  const hasSelectedClient = Boolean(selectedClient);
  const doctorButtons = [
    "Гинеколог",
    "Стоматолог",
    "Дерматолог",
    "Невролог",
    "Хирург",
    "Отоларинголог",
    "Офтальмолог",
    "Терапевт",
    "Психиатр",
    "Нарколог",
    "Инфекционист",
    "Фтизиатр",
    "Узист",
    "Председатель",
  ];
  const excelColumns = [
    "Дата обращения",
    "ФИО",
    "Дата рождения",
    "Регистрация",
    "Категории и условия допуска",
    "№ справки",
    "Гинеколог",
    "Стоматолог",
    "Дерматолог",
    "Невролог",
    "Хирург",
    "Отоларинголог",
    "Офтальмолог",
    "Терапевт",
    "Психиатр",
    "Нарколог",
    "Инфекционист",
    "Фтизиатр",
    "Узист",
    "Председатель",
    "Очки",
    "Примечания",
    "Должность",
    "Место работы",
    "Агент",
    "Сумма",
  ];
  const tableLoading =
    data.backendSearchLoading ||
    (!data.backendClientsLoaded && !data.backendSearchError);
  const tableError = data.backendSearchError;
  const excelRows = tableLoading || tableError ? [] : buildExcelRows(currentClients);
  const pageNumbers = [];
  const pageWindowStart = Math.max(1, currentPage - 2);
  const pageWindowEnd = Math.min(totalPages, pageWindowStart + 4);
  for (let pageNumber = Math.max(1, pageWindowEnd - 4); pageNumber <= pageWindowEnd; pageNumber += 1) {
    pageNumbers.push(pageNumber);
  }
  const dashboardTableHead = `
    <div class="sketch-table__grid sketch-table__grid--head">
      ${excelColumns
        .map(
          (column, index) => `
            <span class="sketch-head-cell sketch-head-cell--resizable${columnKeys[index] === "category" ? " sketch-head-cell--service-filter" : ""}">
              <span>${column}</span>
              ${columnKeys[index] === "category" ? renderDashboardServiceFilter() : ""}
              <button class="col-resize-handle" data-resize-col="${columnKeys[index]}" aria-label="Изменить ширину столбца ${column}"></button>
            </span>
          `,
        )
        .join("")}
    </div>
  `;

  return `
    <section class="sketch-layout">
      <div class="sketch-main sketch-main--full">
        <article class="sketch-panel sketch-panel--dashboard">
          <div class="dashboard-doctors-sticky">
            <div class="sketch-doctors sketch-doctors--top">
              ${doctorButtons.map((label) => renderDoctorButton(label, selectedClient)).join("")}
            </div>
          </div>

          <div class="dashboard-sticky-controls">
            <div class="sketch-toolbar">
              <label class="field sketch-search">
                <span></span>
                <input id="clientSearchInput" value="${escapeHtml(appState.clientSearch)}" placeholder="ФИО, номер справки, место работы, агент" autocapitalize="words" />
              </label>
              <div class="sketch-toolbar__actions">
                <button class="ghost-button" id="refreshDashboardButton" type="button" title="Загрузить свежий список: новые клиенты и отметки врачей. Список и так обновляется сам каждые несколько секунд">Обновить</button>
                <button class="primary-button" id="addClientButton" type="button" title="Создать новую карточку пациента">Новый клиент</button>
                ${renderPrintContractButtons({
                  id: "printSelectedClientContractButton",
                  enabled: hasSelectedClient,
                  title: hasSelectedClient ? "Распечатать договор для выбранного клиента" : "Сначала выберите клиента в таблице",
                })}
                <button
                  class="secondary-button dashboard-new-visit-button"
                  id="createVisitFromDashboardButton"
                  type="button"
                  ${newEncounterTarget ? "" : "disabled"}
                  title="${newEncounterTarget ? "Создать отдельное обращение на каждую выбранную услугу" : "Найдите одного клиента или выберите его в таблице"}"
                >
                  Новое обращение
                </button>
              </div>
              <div class="client-period-filter">
                <label>
                  <span>С даты</span>
                  <input id="clientEncounterDateFromInput" type="date" value="${escapeHtml(parseRuDateToIso(appState.clientEncounterDateFrom || appState.clientEncounterDate, ""))}" />
                </label>
                <label>
                  <span>По дату</span>
                  <input id="clientEncounterDateToInput" type="date" value="${escapeHtml(parseRuDateToIso(appState.clientEncounterDateTo || appState.clientEncounterDate, ""))}" />
                </label>
                <button class="primary-button" id="applyClientPeriodFilterButton" type="button">Показать</button>
                <button class="ghost-button" id="clearClientPeriodFilterButton" type="button">Сброс</button>
              </div>
              <div class="sketch-toolbar__meta">
                ${
                  tableLoading
                    ? "Загрузка данных..."
                    : allClients.length
                    ? `Показано ${pageStartIndex + 1}-${pageStartIndex + currentClients.length} из ${allClients.length}`
                    : "Клиенты не найдены"
                }
              </div>
            </div>

            <div class="dashboard-table-head-scroll" data-dashboard-head-scroll>
              ${dashboardTableHead}
            </div>
          </div>

          ${data.backendSearchLoading ? '<div class="muted" style="margin: 0 0 8px;">Идет поиск в PostgreSQL...</div>' : ""}
          ${data.backendSearchError ? `<div class="empty" style="margin: 0 0 8px;">${escapeHtml(data.backendSearchError)}</div>` : ""}

          ${
            duplicateCandidates.length
              ? `
                <div class="duplicate-panel">
                  <div class="duplicate-panel__title">Возможные дубли</div>
                  <div class="duplicate-panel__list">
                    ${duplicateCandidates
                      .map(
                        (client) => `
                          <button class="duplicate-card" data-client-id="${client.id}">
                            <strong>${escapeHtml(client.fullName)}</strong>
                            <span>${escapeHtml(client.birthDate)} · ${escapeHtml(client.phone)} · ${escapeHtml(client.document)}</span>
                          </button>
                        `,
                      )
                      .join("")}
                  </div>
                </div>
              `
              : ""
          }

          <div class="sketch-table sketch-table--excel" data-dashboard-table-scroll>
            ${
              tableLoading
                ? renderDashboardTableSkeleton()
                : tableError
                  ? '<div class="empty">Данные таблицы временно недоступны</div>'
                  : excelRows.length
                ? excelRows
                    .map(
                      (row) => `
                        <button type="button" class="sketch-table__grid sketch-table__grid--row ${selectedClient && String(selectedClient.id) === String(row.id) && String(appState.selectedEncounterId || "") === String(row.encounterId || "") ? "sketch-table__grid--active" : ""}" data-client-id="${row.id}" data-encounter-id="${row.encounterId || ""}" data-dashboard-row-id="${escapeHtml(row.rowId)}" title="Один щелчок — выбрать обращение, двойной — изменить клиента">
                          <span>${escapeHtml(row.encounterDate)}${row.centerLabel ? `<small class="sketch-table__center">${escapeHtml(row.centerLabel)}</small>` : ""}</span>
                          <span class="sketch-table__fio">${renderDashboardCopyCell(row.fullName, "ФИО", "ФИО скопировано")}</span>
                          <span>${renderDashboardCopyCell(row.birthDate, "дату рождения", "Дата рождения скопирована")}</span>
                          <span>${renderDashboardCopyCell(row.registration, "адрес", "Адрес скопирован")}</span>
                          <span title="${escapeHtml(row.category || "не указана")}">${escapeHtml(displayTableValue(row.category))}</span>
                          <span>${renderDashboardCopyCell(row.referenceNumber, "номер справки", "Номер справки скопирован")}</span>
                          ${renderExcelDoctorCell(row, "gynecologist")}
                          ${renderExcelDoctorCell(row, "stomatologist")}
                          ${renderExcelDoctorCell(row, "dermatologist")}
                          ${renderExcelDoctorCell(row, "neurologist")}
                          ${renderExcelDoctorCell(row, "surgeon")}
                          ${renderExcelDoctorCell(row, "otolaryngologist")}
                          ${renderExcelDoctorCell(row, "ophthalmologist")}
                          ${renderExcelDoctorCell(row, "therapist")}
                          ${renderExcelDoctorCell(row, "psychiatrist")}
                          ${renderExcelDoctorCell(row, "narcologist")}
                          ${renderExcelDoctorCell(row, "infectionist")}
                          ${renderExcelDoctorCell(row, "phthisiatrician")}
                          ${renderExcelDoctorCell(row, "uzist")}
                          ${renderExcelDoctorCell(row, "chairman")}
                          ${renderExcelMarkCell(row.glasses)}
                          <span>${escapeHtml(row.note)}</span>
                          <span>${renderDashboardCopyCell(row.position, "должность", "Должность скопирована")}</span>
                          <span>${renderDashboardCopyCell(row.workPlace, "место работы", "Место работы скопировано")}</span>
                          <span>${escapeHtml(row.agent)}</span>
                          ${renderDashboardAmountCell(row.amount)}
                        </button>
                      `,
                    )
                    .join("")
                : '<div class="empty">По текущему фильтру клиентов не найдено</div>'
            }
          </div>

          ${
            allClients.length
              ? `
                <div class="table-pagination">
                  <button class="ghost-button table-pagination__button" data-dashboard-page="${Math.max(1, currentPage - 1)}" ${currentPage === 1 ? "disabled" : ""}>Назад</button>
                  <div class="table-pagination__pages">
                    ${pageNumbers
                      .map(
                        (pageNumber) => `
                          <button
                            class="table-pagination__page ${pageNumber === currentPage ? "table-pagination__page--active" : ""}"
                            data-dashboard-page="${pageNumber}"
                          >
                            ${pageNumber}
                          </button>
                        `,
                      )
                      .join("")}
                  </div>
                  <button class="ghost-button table-pagination__button" data-dashboard-page="${Math.min(totalPages, currentPage + 1)}" ${currentPage === totalPages ? "disabled" : ""}>Вперед</button>
                </div>
              `
              : ""
          }
        </article>
      </div>
    </section>
  `;
}

async function fileToBase64(file) {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = "";
  for (let index = 0; index < bytes.length; index += chunkSize) {
    const chunk = bytes.subarray(index, index + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return window.btoa(binary);
}

function resetClientImportState() {
  data.importPreview = null;
  data.importError = "";
  data.importSuccess = "";
}

async function previewClientImport() {
  if (!data.importFileBase64 || !data.importFileName) {
    showToast("Сначала выбери заполненный Excel-файл");
    return;
  }

  data.importLoading = true;
  data.importError = "";
  data.importSuccess = "";
  renderApp();
  try {
    // Обращения из файла заводятся в том медцентре, где сейчас работает
    // оператор: без этого загрузка третьего центра уехала бы в первый.
    const centerId = await resolveWorkspaceCenterId();
    data.importPreview = await apiRequest("/imports/clients-excel/preview", {
      method: "POST",
      body: JSON.stringify({
        file_name: data.importFileName,
        file_content_base64: data.importFileBase64,
        center_id: centerId,
      }),
    });
  } catch (error) {
    data.importError = humanizeApiError(error, "Не удалось разобрать Excel-файл");
  } finally {
    data.importLoading = false;
    renderApp();
  }
}

async function commitClientImport() {
  if (!data.importFileBase64 || !data.importFileName) {
    showToast("Сначала выбери заполненный Excel-файл");
    return;
  }

  data.importLoading = true;
  data.importError = "";
  data.importSuccess = "";
  renderApp();
  try {
    const centerId = await resolveWorkspaceCenterId();
    const result = await apiRequest("/imports/clients-excel/commit", {
      method: "POST",
      body: JSON.stringify({
        file_name: data.importFileName,
        file_content_base64: data.importFileBase64,
        center_id: centerId,
      }),
    });
    const warningRows = result.service_warning_rows || 0;
    data.importSuccess =
      `Импорт завершен. Создано клиентов: ${result.created}. Обновлено: ${result.updated}. Создано обращений: ${result.encounters_created || 0}.` +
      (warningRows ? ` Строк с нераспознанной услугой: ${warningRows} — назначь услугу вручную.` : "");
    data.importPreview = null;
    scheduleClientSearch(appState.clientSearch || "");
  } catch (error) {
    data.importError = humanizeApiError(error, "Не удалось загрузить клиентов");
  } finally {
    data.importLoading = false;
    renderApp();
  }
}

const CLIENTS_PURGE_CONFIRM_WORDS = "УДАЛИТЬ ВСЕХ";

async function purgeAllClients() {
  if (data.clientsPurging) return;
  let preview;
  try {
    preview = await apiRequest("/clients/purge-all/preview");
  } catch (error) {
    showToast(humanizeApiError(error, "Не удалось посчитать клиентов"));
    return;
  }
  const answer = window.prompt(
    "Удалить ВСЕХ клиентов всех медцентров?\n\n" +
      `Будут удалены клиенты (${Number(preview?.clients || 0)}), визиты (${Number(preview?.encounters || 0)}) ` +
      `и документы (${Number(preview?.documents || 0)}), а также оплаты, медкарты, журналы и файлы документов. ` +
      "Выданные номерные бланки останутся израсходованными, но без клиента. Нумерация пациентов начнётся с 1. " +
      "Вернуть удалённое нельзя.\n\n" +
      `Чтобы подтвердить, введите ${CLIENTS_PURGE_CONFIRM_WORDS}`,
    "",
  );
  if (answer === null) return;
  if (answer.trim().replace(/\s+/g, " ").toUpperCase() !== CLIENTS_PURGE_CONFIRM_WORDS) {
    showToast(`Удаление отменено: не введено ${CLIENTS_PURGE_CONFIRM_WORDS}`);
    return;
  }

  data.clientsPurging = true;
  renderApp();
  let result;
  try {
    result = await apiRequest("/clients/purge-all", { method: "POST" });
  } catch (error) {
    data.clientsPurging = false;
    renderApp();
    showToast(humanizeApiError(error, "Не удалось удалить клиентов"));
    return;
  }
  // Карточки, визиты и выбранный клиент в памяти и в localStorage больше не существуют:
  // проще всего начать с чистой страницы.
  try {
    window.localStorage?.removeItem(SELECTION_STORAGE_KEY);
  } catch {
    // Хранилище браузера может быть недоступно; выбор клиента просто не восстановится.
  }
  window.alert(
    `Клиенты удалены: ${Number(result?.clients_deleted || 0)}, визитов ${Number(result?.encounters_deleted || 0)}, ` +
      `документов ${Number(result?.documents_deleted || 0)}. Страница обновится.`,
  );
  window.location.reload();
}

function renderClientImportPage() {
  const preview = data.importPreview;
  return `
    <section class="import-page">
      <article class="card">
        <div class="import-page__header">
          <div>
            <h3>Загрузка клиентов</h3>
            <p class="muted">Скачай шаблон, отправь его заводу для заполнения, потом загрузи готовый Excel сюда.</p>
          </div>
          <a
            class="primary-button"
            href="./client-import-template.xlsx?v=20260922-import-template-borders-v1"
            download="Шаблон для загрузки клиентов.xlsx"
          >Скачать шаблон Excel</a>
        </div>

        <div class="import-help">
          <div>
            <strong>Как это работает</strong>
            <ol>
              <li>Скачать шаблон и отправить заводу.</li>
              <li>Завод заполняет жёлтые колонки: фамилию, имя и дату рождения.</li>
              <li>Выбрать заполненный файл ниже.</li>
              <li>Сначала посмотреть предпросмотр, потом загрузить в базу.</li>
              <li>Проверить услуги: из колонки «Тип документа» подставятся только однозначные.</li>
            </ol>
          </div>
          <div>
            <strong>Что загрузчик умеет</strong>
            <ul>
              <li>создавать новых клиентов;</li>
              <li>обновлять существующих по СНИЛС, документу или ФИО + дате рождения;</li>
              <li>при обновлении заполнять только те поля, что есть в файле — паспорт и адрес в карточке не стираются;</li>
              <li>собирать адрес регистрации из колонок «область / город / улица / дом / корпус / квартира»;</li>
              <li>переносить должность, вредные производственные факторы и дату ФЛГ;</li>
              <li>поддерживает файлы <code>.xlsx</code> и <code>.xls</code>.</li>
            </ul>
          </div>
        </div>

        <div class="import-upload-box">
          <label class="field field--wide">
            <span>Заполненный файл</span>
            <input id="clientImportFileInput" type="file" accept=".xlsx,.xls" />
          </label>
          <div class="import-upload-box__actions">
            <button class="ghost-button" id="previewClientImportButton" ${data.importLoading ? "disabled" : ""}>Предпросмотр</button>
            <button class="primary-button" id="commitClientImportButton" ${data.importLoading ? "disabled" : ""}>Загрузить в базу</button>
          </div>
          <div class="muted">${escapeHtml(data.importFileName || "Файл еще не выбран")}</div>
        </div>

        ${data.importLoading ? '<p class="muted">Идет обработка файла...</p>' : ""}
        ${data.importError ? `<div class="empty">${escapeHtml(data.importError)}</div>` : ""}
        ${data.importSuccess ? `<div class="import-success">${escapeHtml(data.importSuccess)}</div>` : ""}

        ${
          canPurgeAllClients()
            ? `
        <div class="import-upload-box">
          <div class="field field--wide">
            <strong>Удалить всех клиентов</strong>
            <span class="muted">Все клиенты всех медцентров вместе с визитами, документами, оплатами и медкартами. Вернуть нельзя.</span>
          </div>
          <div class="import-upload-box__actions">
            <button class="ghost-button danger-button" id="purgeAllClientsButton" ${data.clientsPurging ? "disabled" : ""}>${
              data.clientsPurging ? "Удаление..." : "Удалить всех клиентов"
            }</button>
          </div>
        </div>`
            : ""
        }
      </article>

      ${
        preview
          ? `
            <article class="card">
              <h3>Предпросмотр загрузки</h3>
              <div class="cards-grid import-stats-grid">
                <div class="summary-card">
                  <div class="summary-card__label">Строк в файле</div>
                  <div class="summary-card__value">${preview.parsed_rows}</div>
                </div>
                <div class="summary-card">
                  <div class="summary-card__label">Будет создано</div>
                  <div class="summary-card__value">${preview.created_candidates}</div>
                </div>
                <div class="summary-card">
                  <div class="summary-card__label">Будет обновлено</div>
                  <div class="summary-card__value">${preview.update_candidates}</div>
                </div>
                <div class="summary-card">
                  <div class="summary-card__label">Обращений с услугой</div>
                  <div class="summary-card__value">${preview.service_rows || 0}</div>
                </div>
              </div>

              ${
                (preview.service_warnings || []).length
                  ? `<div class="empty">
                      <strong>Услуги из файла не распознаны (${preview.service_warning_rows || preview.service_warnings.length})</strong>
                      <ul>${preview.service_warnings.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>
                      ${
                        (preview.service_warning_rows || 0) > preview.service_warnings.length
                          ? `<small>Показаны первые ${preview.service_warnings.length}.</small>`
                          : ""
                      }
                    </div>`
                  : ""
              }

              <div class="import-preview-list">
                ${preview.preview_rows
                  .map(
                    (row) => `
                      <div class="import-preview-row">
                        <div>
                          <strong>${escapeHtml(row.full_name)}</strong>
                          <small>Строка ${row.row_number}${row.birth_date ? ` В· ${escapeHtml(row.birth_date)}` : ""}</small>
                          ${
                            row.service_name
                              ? `<small>Услуга: ${escapeHtml(row.service_name)}${row.encounter_date ? ` · ${escapeHtml(row.encounter_date)}` : ""}</small>`
                              : ""
                          }
                        </div>
                        ${row.agent ? `<small>Агент: ${escapeHtml(row.agent)}</small>` : ""}
                        <div class="import-preview-row__meta">
                          <span class="calendar-status calendar-status--${row.status === "create" ? "planned" : "done"}">
                            ${row.status === "create" ? "Создание" : "Обновление"}
                          </span>
                          ${row.match_reason ? `<small>${escapeHtml(row.match_reason)}</small>` : ""}
                        </div>
                      </div>
                    `,
                  )
                  .join("")}
              </div>
            </article>
          `
          : ""
      }
    </section>
  `;
}

function renderStubPage(title) {
  return `
    <section class="card">
      <h3>${title}</h3>
      <p class="muted">Этот экран пока оставлен как заглушка в демке. Основная рабочая настройка сейчас идет на главной странице.</p>
    </section>
  `;
}

function formatStaffCenterLabel(user) {
  if (user?.all_centers) return "все медцентры";
  const names = (user?.centers || []).map((center) => center.name).filter(Boolean);
  if (names.length) return names.join(", ");
  return user?.center_name || "медцентр не указан";
}

// Рабочие центры, которые можно выдать сотруднику: только те, что есть в
// переключателе программы.
function getAssignableCenters() {
  return (data.centers || []).filter((center) => WORKSPACE_CENTER_NAMES.includes(center.name));
}

function renderStaffCenterCheckboxes(checkedIds = []) {
  const checked = new Set(checkedIds.map(Number));
  return getAssignableCenters()
    .map(
      (center) => `
        <label class="employee-centers__option">
          <input type="checkbox" name="center_ids" value="${escapeHtml(center.id)}" ${checked.has(Number(center.id)) ? "checked" : ""} />
          <span>${escapeHtml(center.name)}</span>
        </label>`,
    )
    .join("");
}

// Порядок для сервера: первый центр основной, с него сотрудник начинает работу.
// У существующего сотрудника основной остаётся прежним, пока его не сняли.
function orderStaffCenterIds(checkedIds, mainCenterId = null) {
  const ids = checkedIds.map(Number).filter(Boolean);
  const main = ids.includes(Number(mainCenterId)) ? [Number(mainCenterId)] : [];
  return [...main, ...ids.filter((id) => !main.includes(id))];
}

function formatStaffTime(value) {
  return String(value || "").slice(0, 5);
}

// Медцентры, отмеченные в форме создания: в них и задают графики. Для админа центров нет.
function checkedStaffCenters(form) {
  if (form.elements.role_code?.value === "admin") return [];
  const checked = new Set(Array.from(form.querySelectorAll('input[name="center_ids"]:checked')).map((box) => Number(box.value)));
  return getAssignableCenters().filter((center) => checked.has(Number(center.id)));
}

// Значения полей графика по медцентрам и общая ставка. Из формы их собирает collectStaffScheduleValues.
function collectStaffScheduleValues(form, centers = []) {
  const byCenter = {};
  for (const center of centers) {
    const names = staffScheduleNames(center.id);
    byCenter[center.id] = {
      pattern: form.elements[names.pattern]?.value || "",
      start: form.elements[names.start]?.value || "",
      end: form.elements[names.end]?.value || "",
    };
  }
  return { byCenter, rate: form.elements.hourly_rate?.value || "" };
}

// Графики: в медцентрах, где поля заполнены, и ставка. Пустой медцентр графика не имеет; заполнен частично —
// сообщаем, чего не хватает. Ничего не заполнено — графиков нет, сохранение их снимает.
function readStaffSchedulesFromValues(centers, values) {
  const schedules = [];
  for (const center of centers) {
    const entry = values.byCenter?.[center.id] || {};
    const pattern = String(entry.pattern || "").trim();
    const start = String(entry.start || "").trim();
    const end = String(entry.end || "").trim();
    if (!pattern && !start && !end) continue;
    if (!pattern) return { error: `${center.name}: выберите смену: 2/2, 3/3, 4/4, 5/2 или 6/1.` };
    if (!start || !end) return { error: `${center.name}: укажите, со скольки и до скольки работает сотрудник.` };
    schedules.push({ center_id: Number(center.id), pattern, shift_start: start, shift_end: end });
  }
  const rawRate = String(values.rate || "").trim().replace(",", ".");
  let hourlyRate = null;
  if (rawRate) {
    if (!/^\d+(\.\d{1,2})?$/.test(rawRate)) {
      return { error: "Ставка — число рублей за час, не больше двух знаков после запятой." };
    }
    hourlyRate = Number(rawRate);
  }
  return { schedules, hourly_rate: hourlyRate };
}

// Сводка по полям, пока их заполняют: строка на медцентр и ставка.
function describeStaffScheduleValues(centers, values) {
  const lines = [];
  for (const center of centers) {
    const entry = values.byCenter?.[center.id] || {};
    const pattern = String(entry.pattern || "").trim();
    const start = String(entry.start || "").trim();
    const end = String(entry.end || "").trim();
    if (!pattern && !start && !end) continue;
    lines.push(`${center.name}: ${pattern || "смена не выбрана"} · ${start && end ? `${start}–${end}` : "время не задано"}`);
  }
  const rate = String(values.rate || "").trim();
  if (rate) lines.push(`${rate.replace(",", ".")} ₽/ч`);
  return lines.length ? lines.join("; ") : "График не задан";
}

// Сводка для формы создания: только медцентры, отмеченные выше.
function describeStaffScheduleDraft(form) {
  const centers = checkedStaffCenters(form);
  return describeStaffScheduleValues(centers, collectStaffScheduleValues(form, centers));
}

// Читает графики из формы: для создания — отмеченные медцентры, для изменения — медцентры сотрудника.
function readStaffScheduleFromForm(form, centers = []) {
  return readStaffSchedulesFromValues(centers, collectStaffScheduleValues(form, centers));
}

// Панель графика открывается сама, если при отправке в ней что-то не так.
function showStaffScheduleError(message) {
  document.getElementById("employeeSchedule")?.classList.remove("hidden");
  document.getElementById("employeeScheduleToggle")?.setAttribute("aria-expanded", "true");
  const note = document.getElementById("employeeScheduleError");
  if (note) {
    note.textContent = message;
    note.classList.remove("hidden");
  }
}

// Имена полей графика одного медцентра: у каждого медцентра свои поля, в одной форме их несколько.
function staffScheduleNames(centerId) {
  return {
    pattern: `schedule_pattern_${centerId}`,
    start: `schedule_start_${centerId}`,
    end: `schedule_end_${centerId}`,
  };
}

// График в одном медцентре: смена и время «со скольки – до скольки». Выключенный блок — медцентр,
// который в форме не отмечен: заполнить его нельзя, пока он не отмечен.
function renderStaffCenterScheduleBlock(center, schedule = null, disabled = false) {
  const names = staffScheduleNames(center.id);
  const pattern = schedule?.pattern || "";
  const start = schedule ? formatStaffTime(schedule.shift_start) : "";
  const end = schedule ? formatStaffTime(schedule.shift_end) : "";
  return `
    <fieldset class="employee-schedule__center" data-schedule-center="${escapeHtml(center.id)}" ${disabled ? "disabled" : ""}>
      <legend>${escapeHtml(center.name)}</legend>
      <div class="employee-schedule__patterns" role="radiogroup" aria-label="Смена: ${escapeHtml(center.name)}">
        ${["2/2", "3/3", "4/4", "5/2", "6/1"]
          .map(
            (value) => `
              <label class="employee-schedule__pattern">
                <input type="radio" name="${names.pattern}" value="${value}" ${value === pattern ? "checked" : ""} />
                <span>${value}</span>
              </label>`,
          )
          .join("")}
      </div>
      <div class="employee-schedule__times">
        <label class="field">
          <span>Со скольки</span>
          <input type="time" name="${names.start}" value="${escapeHtml(start)}" />
        </label>
        <label class="field">
          <span>До скольки</span>
          <input type="time" name="${names.end}" value="${escapeHtml(end)}" />
        </label>
      </div>
    </fieldset>
  `;
}

// Поля графика: блок на каждый медцентр и одна ставка на учетную запись.
// centers — медцентры для блоков; schedules — графики из GET /staff; enabledIds — медцентры с открытыми полями
// (null — все открыты).
function renderStaffScheduleFields(centers = [], schedules = [], hourlyRate = null, enabledIds = null) {
  const byCenter = new Map((schedules || []).map((item) => [Number(item.center_id), item]));
  const enabled = enabledIds ? new Set(enabledIds.map(Number)) : null;
  const blocks = (centers || [])
    .map((center) =>
      renderStaffCenterScheduleBlock(
        center,
        byCenter.get(Number(center.id)) || null,
        enabled ? !enabled.has(Number(center.id)) : false,
      ),
    )
    .join("");
  const rate = hourlyRate != null ? String(Number(hourlyRate)) : "";
  return `
    <div class="employee-schedule__centers">
      ${blocks || `<div class="employee-schedule__hint">Сначала отметьте медцентры, в которых работает сотрудник.</div>`}
    </div>
    <label class="field employee-schedule__rate">
      <span>Ставка, ₽ в час (одна на сотрудника)</span>
      <input type="text" name="hourly_rate" inputmode="decimal" placeholder="например, 350" value="${escapeHtml(rate)}" />
    </label>
    <div class="employee-schedule__hint">Смену выбирают вручную. Время может идти через полночь, например с 20:00 до 08:00.</div>
  `;
}

// Панель графика у уже созданного сотрудника: блок на каждый его медцентр с текущими значениями.
// Пустые поля медцентра при сохранении снимают его график; пустая ставка ее убирает.
function renderStaffScheduleEditForm(user) {
  return `
    <form class="employee-schedule-edit" data-staff-schedule-form="${escapeHtml(user.id)}">
      <fieldset class="employee-schedule">
        <legend>График работы по медцентрам</legend>
        ${renderStaffScheduleFields(user.centers || [], user.schedules || [], user.hourly_rate)}
        <div class="employee-schedule__hint">Если смена и время в медцентре пустые, его график снимается.</div>
        <div class="note employee-note employee-note--error hidden" data-staff-schedule-error></div>
        <div class="actions">
          <button class="primary-button" type="submit">Сохранить график</button>
          <button class="ghost-button" type="button" data-clear-staff-schedule>Очистить график</button>
          <button class="ghost-button" type="button" data-cancel-staff-schedule>Отмена</button>
        </div>
      </fieldset>
    </form>
  `;
}

// Очищает поля графика во всех блоках медцентров и ставку в любой форме, где они есть.
function clearStaffScheduleFields(form) {
  form.querySelectorAll('input[type="radio"][name^="schedule_pattern_"]').forEach((radio) => {
    radio.checked = false;
  });
  form.querySelectorAll('input[type="time"][name^="schedule_"]').forEach((input) => {
    input.value = "";
  });
  form.querySelectorAll('input[name="hourly_rate"]').forEach((input) => {
    input.value = "";
  });
}

function showStaffScheduleEditError(form, message) {
  const note = form.querySelector("[data-staff-schedule-error]");
  if (!note) return;
  note.textContent = message;
  note.classList.remove("hidden");
}

// Почта админа: форма открывается кнопкой «Почта» в его строке.
function renderStaffEmailEditForm(user) {
  return `
    <form class="employee-centers-edit" data-staff-email-form="${escapeHtml(user.id)}">
      <label class="employee-email">
        <span>Почта</span>
        <input type="email" name="email" value="${escapeHtml(user.email || "")}" maxlength="255" placeholder="name@example.com" />
      </label>
      <div class="employee-centers__hint">Пустое поле убирает почту. Уведомления об изменениях приходят в ntfy, а не на почту.</div>
      <div class="note employee-note employee-note--error hidden" data-staff-email-error></div>
      <div class="actions">
        <button class="primary-button" type="submit">Сохранить</button>
        <button class="ghost-button" type="button" data-cancel-staff-email>Отмена</button>
      </div>
    </form>
  `;
}

function showStaffEmailEditError(form, message) {
  const note = form.querySelector("[data-staff-email-error]");
  if (!note) return;
  note.textContent = message;
  note.classList.remove("hidden");
}

function renderEmployeePage() {
  const canManageStaff = canManageEmployeeWorkspace();
  const canEndAllSessions = appState.auth.roleCode === "admin";
  const userName = appState.auth.userName || "Не авторизован";
  const roleName = appState.auth.roleName || "Нет роли";

  return `
    <section class="card">
      <div class="employee-grid">
        <div class="summary-card">
          <div class="summary-card__label">Текущий пользователь</div>
          <div class="summary-card__value">${escapeHtml(userName)}</div>
          <div class="summary-card__meta">${escapeHtml(roleName)}</div>
        </div>
        <div class="summary-card">
          <div class="summary-card__label">Распределение ролей</div>
          <div class="summary-card__value">Только админ</div>
          <div class="summary-card__meta">Учетные записи и отчеты доступны только админу, касса — админу и сотруднику</div>
        </div>
      </div>

      <div class="actions">
        <button class="primary-button" id="openEmployeeLogin">${appState.auth.accessToken ? "Сменить пользователя" : "Войти по логину"}</button>
        <button class="ghost-button" id="refreshEmployeeStaff" ${canManageStaff ? "" : "disabled"}>Обновить список</button>
        <button class="ghost-button" id="employeeSignOut" ${appState.auth.accessToken ? "" : "disabled"}>Выйти</button>
        ${
          canEndAllSessions
            ? `<button class="ghost-button danger-button" id="employeeSignOutEveryone" ${appState.auth.accessToken ? "" : "disabled"}>Выйти у всех</button>`
            : ""
        }
      </div>

      ${data.staffError ? `<div class="note employee-note employee-note--error">${escapeHtml(data.staffError)}</div>` : ""}

      ${
        canManageStaff
          ? `
            <div class="employee-card-grid">
              <section class="mini-card">
                <h3>Роли</h3>
                <div class="table">
                  ${
                    (data.staffRoles || []).map((role) => `
                      <div class="table-row">
                        <div class="table-row__title">${escapeHtml(role.name || role.code)}</div>
                        <div class="table-row__meta">${escapeHtml(role.description || role.code || "")}</div>
                      </div>
                    `).join("") || `<div class="empty">Роли пока не загружены.</div>`
                  }
                </div>
              </section>
              <section class="mini-card">
                <h3>Создать сотрудника</h3>
                <form class="field-grid cols-2" id="employeeCreateForm">
                  <label class="field">
                    <span>ФИО</span>
                    <input name="full_name" placeholder="Например, Иванов Иван Иванович" required />
                  </label>
                  <label class="field">
                    <span>Логин</span>
                    <input name="login" placeholder="ivanov" required />
                  </label>
                  <label class="field">
                    <span>Пароль</span>
                    <input name="password" value="temp12345" required />
                  </label>
                  <label class="field">
                    <span>Роль</span>
                    <select name="role_code">
                      ${(data.staffRoles || []).map((role) => `<option value="${escapeHtml(role.code)}">${escapeHtml(role.name)}</option>`).join("")}
                    </select>
                  </label>
                  <div class="employee-centers-row field--wide">
                    <fieldset class="employee-centers" id="employeeCenterField">
                      <legend>Медцентры, в которых работает</legend>
                      <div class="employee-centers__list">${renderStaffCenterCheckboxes()}</div>
                      <div class="employee-centers__hint">Можно отметить несколько. Начинает работу сотрудник с первого отмеченного центра.</div>
                    </fieldset>
                    <div class="employee-schedule-toggle">
                      <button class="ghost-button" type="button" id="employeeScheduleToggle" aria-expanded="false" aria-controls="employeeSchedule">График</button>
                      <div class="employee-schedule-toggle__summary" id="employeeScheduleSummary">График не задан</div>
                    </div>
                  </div>
                  <fieldset class="employee-schedule field--wide hidden" id="employeeSchedule">
                    <legend>График работы</legend>
                    ${renderStaffScheduleFields(getAssignableCenters(), [], null, [])}
                    <div class="note employee-note employee-note--error hidden" id="employeeScheduleError"></div>
                    <div class="actions">
                      <button class="ghost-button" type="button" id="employeeScheduleClear">Очистить график</button>
                    </div>
                  </fieldset>
                  <div class="employee-centers field--wide hidden" id="employeeAllCentersNote">
                    <div class="note">Админ видит все медцентры и переключается между ними.</div>
                  </div>
                  <label class="field field--wide">
                    <span>Email</span>
                    <input name="email" placeholder="optional@example.com" />
                  </label>
                  ${data.staffCreateError ? `<div class="note employee-note employee-note--error field--wide">${escapeHtml(data.staffCreateError)}</div>` : ""}
                  <div class="actions field--wide">
                    <button class="primary-button" type="submit">Создать учетную запись</button>
                  </div>
                </form>
              </section>
              <section class="mini-card">
                <h3>Учетные записи</h3>
                ${
                  data.lastCreatedStaffUser
                    ? `
                      <div class="note">
                        Последний созданный сотрудник:
                        <strong>${escapeHtml(data.lastCreatedStaffUser.full_name || data.lastCreatedStaffUser.login || "Сотрудник")}</strong>
                        · логин <strong>${escapeHtml(data.lastCreatedStaffUser.login || "")}</strong>
                        · роль <strong>${escapeHtml(data.lastCreatedStaffUser.role?.name || data.lastCreatedStaffUser.role?.code || "")}</strong>
                        · <strong>${escapeHtml(formatStaffCenterLabel(data.lastCreatedStaffUser))}</strong>
                      </div>
                    `
                    : ""
                }
                ${
                  data.staffListError ? `<div class="note employee-note employee-note--error">${escapeHtml(data.staffListError)}</div>` : ""
                }
                ${
                  data.staffLoading
                    ? `<div class="empty">Загружаем сотрудников...</div>`
                    : `
                      <div class="table">
                        ${
                          (data.staffUsers || []).map((user) => `
                            <div class="table-row">
                              <div class="table-row__top">
                                <div class="table-row__title">${escapeHtml(user.full_name || user.login)}</div>
                                <div class="actions">
                                  <span class="status ${user.is_active ? "ok" : "warn"}">${user.is_active ? "Активен" : "Отключен"}</span>
                                  <button class="ghost-button" type="button" data-edit-staff-schedule="${escapeHtml(user.id)}">График</button>
                                  ${user.role?.code === "admin" ? `<button class="ghost-button" type="button" data-edit-staff-email="${escapeHtml(user.id)}" title="Почта админа">Почта</button>` : ""}
                                  ${user.all_centers ? "" : `<button class="ghost-button" type="button" data-edit-staff-centers="${escapeHtml(user.id)}">Центры</button>`}
                                  ${user.is_active && Number(user.id) !== Number(appState.auth.userId) ? `<button class="ghost-button" type="button" data-delete-staff-user="${escapeHtml(user.id)}" data-delete-staff-name="${escapeHtml(user.full_name || user.login || "сотрудник")}">Удалить</button>` : ""}
                                </div>
                              </div>
                              <div class="table-row__meta">${escapeHtml(user.login)} · ${escapeHtml(user.role?.name || "Без роли")} · ${escapeHtml(formatStaffCenterLabel(user))}</div>
                              ${user.role?.code === "admin" ? `<div class="table-row__meta">Почта: ${escapeHtml(user.email || "не указана")}</div>` : ""}
                              ${
                                Number(data.editingStaffCentersId) === Number(user.id)
                                  ? `
                                    <form class="employee-centers-edit" data-staff-centers-form="${escapeHtml(user.id)}" data-staff-main-center="${escapeHtml(user.center_id || "")}">
                                      <div class="employee-centers__list">${renderStaffCenterCheckboxes((user.centers || []).map((center) => center.id))}</div>
                                      <div class="employee-centers__hint">После сохранения сотрудник войдёт в программу заново, чтобы изменения вступили в силу.</div>
                                      ${data.staffCentersError ? `<div class="note employee-note employee-note--error">${escapeHtml(data.staffCentersError)}</div>` : ""}
                                      <div class="actions">
                                        <button class="primary-button" type="submit">Сохранить</button>
                                        <button class="ghost-button" type="button" data-cancel-staff-centers>Отмена</button>
                                      </div>
                                    </form>
                                  `
                                  : ""
                              }
                              ${
                                Number(data.editingStaffScheduleId) === Number(user.id)
                                  ? renderStaffScheduleEditForm(user)
                                  : ""
                              }
                              ${
                                Number(data.editingStaffEmailId) === Number(user.id)
                                  ? renderStaffEmailEditForm(user)
                                  : ""
                              }
                            </div>
                          `).join("") || `<div class="empty">Сотрудники пока не найдены.</div>`
                        }
                      </div>
                    `
                }
              </section>
              ${renderNotificationSettingsCard()}
              ${renderPrintSettingsCard()}
            </div>
          `
          : appState.auth.accessToken
            ? `
              <div class="note">
                Вы вошли как <strong>${escapeHtml(roleName)}</strong>. Учетные записи сотрудников и отчеты
                доступны только админу.
              </div>
            `
          : `
            <div class="note">
              Чтобы открыть контур сотрудников, нажмите <strong>Войти по логину</strong>.
              Роли и список учетных записей увидит только админ.
            </div>
          `
      }
    </section>
  `;
}

function formatPaymentTypeLabel(value) {
  const normalized = String(value || "").trim().toLowerCase();
  const map = {
    cash: "нал",
    card: "безнал",
    invoice: "безнал",
    "наличные": "нал",
    "карта": "безнал",
    "безнал": "безнал",
    "организация": "безнал",
  };
  return map[normalized] || value || "не указано";
}

function normalizeCashFilterDate(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  const date = parseCalendarDate(text);
  if (!date) return "";
  return getLocalDateInputValue(date);
}

function resetCashPeriodToToday() {
  const today = getLocalDateInputValue();
  appState.cashDateFrom = today;
  appState.cashDateTo = today;
}

function isVisitInCashPeriod(visit) {
  const visitDate = parseCalendarDate(visit?.visitDate || visit?.createdAt);
  if (!visitDate) return false;
  visitDate.setHours(0, 0, 0, 0);

  let dateFrom = normalizeCashFilterDate(appState.cashDateFrom);
  let dateTo = normalizeCashFilterDate(appState.cashDateTo);
  if (dateFrom && dateTo && dateFrom > dateTo) {
    [dateFrom, dateTo] = [dateTo, dateFrom];
  }

  if (dateFrom) {
    const fromDate = new Date(`${dateFrom}T00:00:00`);
    fromDate.setHours(0, 0, 0, 0);
    if (visitDate < fromDate) return false;
  }

  if (dateTo) {
    const toDate = new Date(`${dateTo}T00:00:00`);
    toDate.setHours(0, 0, 0, 0);
    if (visitDate > toDate) return false;
  }

  return true;
}

function getCashVisitRows() {
  ensureVisitsStore();
  return data.visits
    .slice()
    .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0))
    .filter((visit) => isVisitInCashPeriod(visit))
    .filter((visit) => {
      const client = getClientPool().find((item) => String(item.id) === String(visit.clientId));
      return matchesCenter(visit.center || client?.center);
    })
    .map((visit) => {
      const client = getClientPool().find((item) => String(item.id) === String(visit.clientId));
      const serviceDetails = getVisitServiceDetails(visit);
      const serviceIds = getSelectedVisitServiceIds(visit);
      const services = serviceIds.length
        ? serviceIds.map((serviceId) => {
            const service = getServiceById(serviceId);
            const detail = serviceDetails[String(serviceId)] || {};
            const basePrice = Number(service?.price || 0);
            const paidPrice = Number(detail.unitPrice ?? basePrice);
            return {
              name: service?.name || detail.name || "Услуга",
              basePrice,
              paidPrice,
              discount: Math.max(0, basePrice - paidPrice),
              paymentType: detail.paymentType || visit.paymentType || "",
              comment: detail.comment || "",
            };
          })
        : (visit.serviceNames || []).map((name) => {
            const service = getServiceByName(name);
            const basePrice = Number(service?.price || 0);
            return {
              name,
              basePrice,
              paidPrice: basePrice,
              discount: 0,
              paymentType: visit.paymentType || "",
              comment: "",
            };
          });
      const calculatedAmount = calculateVisitAmountByIds(serviceIds, serviceDetails);
      const amount = Number(visit.amount ?? calculatedAmount);
      const paymentTotals = getVisitPaymentTotals(services, amount, visit.paymentType);
      const paymentLabels = Array.from(new Set(
        services
          .map((service) => formatPaymentTypeLabel(service.paymentType))
          .filter(Boolean),
      ));
      const paymentLabel = paymentLabels.length === 1
        ? paymentLabels[0]
        : paymentLabels.length > 1
          ? "смешанная"
          : formatPaymentTypeLabel(visit.paymentType);
      return {
        visit,
        client,
        services,
        amount,
        discount: services.reduce((sum, service) => sum + service.discount, 0),
        cashAmount: paymentTotals.cash,
        nonCashAmount: paymentTotals.nonCash,
        paymentLabel,
      };
    });
}

function getCashReportPeriod() {
  let dateFrom = normalizeCashFilterDate(appState.cashDateFrom) || getLocalDateInputValue();
  let dateTo = normalizeCashFilterDate(appState.cashDateTo) || dateFrom;
  if (dateFrom && dateTo && dateFrom > dateTo) {
    [dateFrom, dateTo] = [dateTo, dateFrom];
  }
  return { dateFrom, dateTo };
}

function buildCashReportRequestKey(dateFrom, dateTo, centerId) {
  return `${dateFrom}:${dateTo}:${centerId || "all"}`;
}

function mapBackendCashRow(row) {
  const services = Array.isArray(row?.services)
    ? row.services.map((service) => ({
        name: service.name || "Услуга",
        basePrice: Number(service.base_price || 0),
        paidPrice: Number(service.paid_price || 0),
        discount: Number(service.discount || 0),
        paymentType: row.payment_type || "",
        comment: service.comment || "",
      }))
    : [];
  const amount = Number(row?.amount || 0);
  const paymentTotals = getVisitPaymentTotals(services, amount, row?.payment_type || "");
  const paymentLabel = formatPaymentTypeLabel(row?.payment_type);
  const visitDate = row?.encounter_date ? formatApiDate(row.encounter_date) : formatApiDate(row?.payment_date);
  return {
    visit: {
      id: `payment-${row.payment_id}`,
      backendId: row.encounter_id,
      clientId: row.client_id,
      visitDate,
      createdAt: row.encounter_created_at || row.payment_date,
      paymentType: row.payment_type || "",
      amount,
      comment: row.comment || "",
      center: row.center_name || getWorkspaceCenterName(),
    },
    client: {
      id: row.client_id,
      fullName: row.client_full_name || "Клиент не найден",
      patientNumber: row.patient_number,
      center: row.center_name || getWorkspaceCenterName(),
    },
    services,
    amount,
    discount: Number(row?.discount || 0),
    cashAmount: paymentTotals.cash,
    nonCashAmount: paymentTotals.nonCash,
    paymentLabel,
  };
}

function getBackendCashRows() {
  return Array.isArray(data.cashRows) ? data.cashRows.map(mapBackendCashRow) : [];
}

async function loadCashReport() {
  if (!canAccessCashWorkspace()) {
    data.cashLoading = false;
    data.cashRows = [];
    return;
  }
  const { dateFrom, dateTo } = getCashReportPeriod();
  const requestId = ++data.cashRequestId;
  data.cashLoading = true;
  data.cashError = "";
  renderApp();
  try {
    let centerId = null;
    try {
      centerId = await resolveWorkspaceCenterId();
    } catch (error) {
      console.warn("Не удалось определить медцентр для кассы", error);
    }
    const requestKey = buildCashReportRequestKey(dateFrom, dateTo, centerId);
    const params = new URLSearchParams({ date_from: dateFrom, date_to: dateTo });
    if (centerId) params.set("center_id", String(centerId));
    const rows = await apiRequest(`/payments/cash-report?${params.toString()}`);
    if (requestId !== data.cashRequestId) return;
    data.cashRows = Array.isArray(rows) ? rows : [];
    data.cashRequestKey = requestKey;
  } catch (error) {
    if (requestId !== data.cashRequestId) return;
    data.cashRows = [];
    data.cashError = humanizeApiError(error, "Не удалось загрузить кассу из базы");
  } finally {
    if (requestId !== data.cashRequestId) return;
    data.cashLoading = false;
    renderApp();
  }
}

function ensureCashReportLoaded() {
  const { dateFrom, dateTo } = getCashReportPeriod();
  const knownCenter = data.centers.find((center) => center?.name === getWorkspaceCenterName());
  const requestKey = buildCashReportRequestKey(dateFrom, dateTo, knownCenter?.id || "pending");
  if (data.cashLoading) return;
  if (data.cashRequestKey && data.cashRequestKey === requestKey) return;
  window.setTimeout(loadCashReport, 0);
}

function formatCashReportDate(value) {
  return value ? formatApiDate(value) : "";
}

function formatCashReportMoney(value) {
  return `${Number(value || 0).toLocaleString("ru-RU")} ₽`;
}

function renderCashReportPrintHtml(rows) {
  const centerName = getWorkspaceCenterName();
  const { dateFrom, dateTo } = getCashReportPeriod();
  const total = rows.reduce((sum, row) => sum + row.amount, 0);
  const discountTotal = rows.reduce((sum, row) => sum + row.discount, 0);
  const cashTotal = rows.reduce((sum, row) => sum + row.cashAmount, 0);
  const nonCashTotal = rows.reduce((sum, row) => sum + row.nonCashAmount, 0);
  const periodLabel = dateFrom === dateTo
    ? formatCashReportDate(dateFrom)
    : `${formatCashReportDate(dateFrom)} - ${formatCashReportDate(dateTo)}`;
  const printedAt = formatDateTime(new Date());
  const reportRows = rows.length
    ? rows
        .map((row, index) => {
          const visit = row.visit;
          const client = row.client;
          const services = row.services.length
            ? row.services.map((service) => service.name).join(", ")
            : "Услуги не выбраны";
          return `
            <tr>
              <td>${index + 1}</td>
              <td>${escapeHtml(visit.visitDate || formatDateTime(visit.createdAt))}</td>
              <td>${escapeHtml(client?.fullName || "Клиент не найден")}</td>
              <td>${escapeHtml(services)}</td>
              <td>${escapeHtml(row.paymentLabel)}</td>
              <td class="number">${formatCashReportMoney(row.cashAmount)}</td>
              <td class="number">${formatCashReportMoney(row.nonCashAmount)}</td>
              <td class="number">${formatCashReportMoney(row.discount)}</td>
              <td class="number">${formatCashReportMoney(row.amount)}</td>
            </tr>
          `;
        })
        .join("")
    : `
        <tr>
          <td colspan="9" class="empty">Оплат за выбранный период нет</td>
        </tr>
      `;

  return `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8" />
  <title>Отчет кассы за ${escapeHtml(periodLabel)}</title>
  <style>
    * {
      box-sizing: border-box;
    }

    body {
      margin: 0;
      padding: 28px;
      color: #111827;
      font-family: "Arial Cyr", Arial, sans-serif;
      font-size: 12px;
      line-height: 1.35;
    }

    h1 {
      margin: 0 0 4px;
      font-size: 22px;
    }

    .meta {
      margin-bottom: 18px;
      color: #4b5563;
    }

    .summary {
      display: grid;
      grid-template-columns: repeat(5, 1fr);
      gap: 8px;
      margin-bottom: 18px;
    }

    .summary div {
      min-height: 58px;
      padding: 8px;
      border: 1px solid #d1d5db;
      border-radius: 6px;
    }

    .summary span {
      display: block;
      margin-bottom: 6px;
      color: #4b5563;
      font-size: 10px;
      text-transform: uppercase;
    }

    .summary strong {
      font-size: 15px;
    }

    table {
      width: 100%;
      border-collapse: collapse;
    }

    th,
    td {
      padding: 7px 6px;
      border: 1px solid #d1d5db;
      vertical-align: top;
      text-align: left;
    }

    th {
      background: #f3f4f6;
      font-size: 10px;
      text-transform: uppercase;
    }

    .number {
      white-space: nowrap;
      text-align: right;
    }

    .empty {
      padding: 18px;
      color: #6b7280;
      text-align: center;
    }

    .signatures {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 28px;
      margin-top: 34px;
    }

    .signature-line {
      padding-top: 24px;
      border-top: 1px solid #111827;
      color: #4b5563;
    }

    @page {
      size: A4 landscape;
      margin: 12mm;
    }

    @media print {
      body {
        padding: 0;
      }
    }
  </style>
</head>
<body>
  <h1>Отчет кассы</h1>
  <div class="meta">Медцентр: ${escapeHtml(centerName)} · Период: ${escapeHtml(periodLabel)} · Сформировано: ${escapeHtml(printedAt)}</div>

  <section class="summary">
    <div><span>Обращений</span><strong>${rows.length.toLocaleString("ru-RU")}</strong></div>
    <div><span>Итого</span><strong>${formatCashReportMoney(total)}</strong></div>
    <div><span>Наличные</span><strong>${formatCashReportMoney(cashTotal)}</strong></div>
    <div><span>Безнал</span><strong>${formatCashReportMoney(nonCashTotal)}</strong></div>
    <div><span>Скидки</span><strong>${formatCashReportMoney(discountTotal)}</strong></div>
  </section>

  <table>
    <thead>
      <tr>
        <th>№</th>
        <th>Дата</th>
        <th>Клиент</th>
        <th>Услуги</th>
        <th>Оплата</th>
        <th>Нал</th>
        <th>Безнал</th>
        <th>Скидка</th>
        <th>Итого</th>
      </tr>
    </thead>
    <tbody>${reportRows}</tbody>
  </table>

  <section class="signatures">
    <div class="signature-line">Кассир</div>
    <div class="signature-line">Ответственный</div>
  </section>
</body>
</html>`;
}

function printCashReport() {
  const rows = getBackendCashRows();
  const printWindow = window.open("about:blank", "_blank");
  if (!printWindow) {
    showToast("Браузер заблокировал окно печати");
    return;
  }

  printWindow.document.open();
  printWindow.document.write(renderCashReportPrintHtml(rows));
  printWindow.document.close();
  printWindow.focus();
  window.setTimeout(() => {
    try {
      printWindow.print();
    } catch (error) {
      console.warn("Не удалось открыть печать отчета кассы", error);
    }
  }, 250);
}

function renderCashPage() {
  ensureCashReportLoaded();
  const rows = getBackendCashRows();
  const centerName = getWorkspaceCenterName();
  const total = rows.reduce((sum, row) => sum + row.amount, 0);
  const discountTotal = rows.reduce((sum, row) => sum + row.discount, 0);
  const cashTotal = rows.reduce((sum, row) => sum + row.cashAmount, 0);
  const nonCashTotal = rows.reduce((sum, row) => sum + row.nonCashAmount, 0);
  const { dateFrom, dateTo } = getCashReportPeriod();

  return `
    <section class="cash-page">
      <div class="card cash-toolbar">
        <div>
          <p class="blanks-page__center">${escapeHtml(centerName)}</p>
          <p class="muted">По умолчанию показана текущая смена за сегодня. Период можно выбрать вручную.</p>
        </div>
        <div class="cash-toolbar__filters">
          <label class="field">
            <span>С даты</span>
            <input id="cashDateFrom" type="date" value="${escapeHtml(dateFrom)}" />
          </label>
          <label class="field">
            <span>По дату</span>
            <input id="cashDateTo" type="date" value="${escapeHtml(dateTo)}" />
          </label>
          <button type="button" class="ghost-button" id="cashPeriodTodayButton">Сегодня</button>
          <button type="button" class="primary-button" id="cashPrintReportButton">Печать отчета</button>
        </div>
      </div>
      <div class="cash-summary">
        <article class="summary-card">
          <div class="summary-card__label">Итого за смену</div>
          <div class="summary-card__value">${total.toLocaleString("ru-RU")} ₽</div>
          <div class="summary-card__meta">${rows.length ? `Обращений: ${rows.length}` : "Пока нет оплат"}</div>
        </article>
        <article class="summary-card">
          <div class="summary-card__label">Наличные</div>
          <div class="summary-card__value">${cashTotal.toLocaleString("ru-RU")} ₽</div>
          <div class="summary-card__meta">по выбранному типу оплаты</div>
        </article>
        <article class="summary-card">
          <div class="summary-card__label">Безнал</div>
          <div class="summary-card__value">${nonCashTotal.toLocaleString("ru-RU")} ₽</div>
          <div class="summary-card__meta">все кроме наличных</div>
        </article>
        <article class="summary-card">
          <div class="summary-card__label">Скидки</div>
          <div class="summary-card__value">${discountTotal.toLocaleString("ru-RU")} ₽</div>
          <div class="summary-card__meta">разница с прайсом</div>
        </article>
      </div>

      ${data.cashLoading ? `<article class="card"><p class="muted">Загружаю кассу из базы...</p></article>` : ""}
      ${data.cashError ? `<article class="card"><p class="muted">${escapeHtml(data.cashError)}</p></article>` : ""}

      <div class="cash-list">
        ${
          rows.length
            ? rows
                .map((row) => {
                  const visit = row.visit;
                  const client = row.client;
                  const visitComment = visit.comment || "";
                  return `
                    <article class="cash-row">
                      <div class="cash-row__head">
                        <div>
                          <strong>${escapeHtml(client?.fullName || "Клиент не найден")}</strong>
                          <span>${escapeHtml(visit.visitDate || formatDateTime(visit.createdAt))}</span>
                        </div>
                        <div class="cash-row__total">
                          <span>${escapeHtml(row.paymentLabel)}</span>
                          <strong>${row.amount.toLocaleString("ru-RU")} ₽</strong>
                        </div>
                      </div>
                      <div class="cash-services">
                        ${
                          row.services.length
                            ? row.services
                                .map(
                                  (service) => `
                                    <div class="cash-service-line">
                                      <span>${escapeHtml(service.name)}</span>
                                      <small>Прайс: ${service.basePrice.toLocaleString("ru-RU")} ₽</small>
                                      <small>Оплачено: ${service.paidPrice.toLocaleString("ru-RU")} ₽</small>
                                      <small class="${service.discount ? "cash-service-line__discount" : ""}">${service.discount ? `Скидка: ${service.discount.toLocaleString("ru-RU")} ₽` : "Без скидки"}</small>
                                      <small>${escapeHtml(formatPaymentTypeLabel(service.paymentType))}</small>
                                      <em>${escapeHtml(service.comment || visitComment || "комментария нет")}</em>
                                    </div>
                                  `,
                                )
                                .join("")
                            : `<div class="muted">Услуги не выбраны</div>`
                        }
                      </div>
                      ${
                        visitComment
                          ? `<div class="cash-row__comment">Комментарий: ${escapeHtml(visitComment)}</div>`
                          : ""
                      }
                    </article>
                  `;
                })
                .join("")
            : `<article class="card"><p class="muted">Оплат пока нет. Создай клиента, выбери услуги, при необходимости измени цену и нажми ОК.</p></article>`
        }
      </div>
    </section>
  `;
}

function renderReportsPage() {
  const normalizedFrom = normalizeCashFilterDate(appState.reportDateFrom) || getLocalDateInputValue();
  const normalizedTo = normalizeCashFilterDate(appState.reportDateTo) || normalizedFrom;
  const report = data.reportSummary;
  const totals = report?.totals || {
    clients_count: 0,
    documents_count: 0,
    services_count: 0,
    revenue: 0,
  };

  return `
    <section class="cash-page">
      <div class="card cash-toolbar">
        <div>
          <p class="muted">Сводка по центрам за день или период: клиенты, документы, услуги и выручка.</p>
        </div>
        <div class="cash-toolbar__filters">
          <label class="field">
            <span>С даты</span>
            <input id="reportDateFrom" type="date" value="${escapeHtml(normalizedFrom)}" />
          </label>
          <label class="field">
            <span>По дату</span>
            <input id="reportDateTo" type="date" value="${escapeHtml(normalizedTo)}" />
          </label>
          <button type="button" class="ghost-button" id="reportPeriodTodayButton">Сегодня</button>
        </div>
      </div>

      ${data.reportError ? `<div class="card"><p class="muted">${escapeHtml(data.reportError)}</p></div>` : ""}

      <div class="cash-summary">
        <article class="summary-card">
          <div class="summary-card__label">Клиенты</div>
          <div class="summary-card__value">${Number(totals.clients_count || 0).toLocaleString("ru-RU")}</div>
          <div class="summary-card__meta">уникальные по обращениям за период</div>
        </article>
        <article class="summary-card">
          <div class="summary-card__label">Документы</div>
          <div class="summary-card__value">${Number(totals.documents_count || 0).toLocaleString("ru-RU")}</div>
          <div class="summary-card__meta">сформированные через backend</div>
        </article>
        <article class="summary-card">
          <div class="summary-card__label">Услуги</div>
          <div class="summary-card__value">${Number(totals.services_count || 0).toLocaleString("ru-RU")}</div>
          <div class="summary-card__meta">сумма количеств по обращениям</div>
        </article>
        <article class="summary-card">
          <div class="summary-card__label">Выручка</div>
          <div class="summary-card__value">${Number(totals.revenue || 0).toLocaleString("ru-RU")} ₽</div>
          <div class="summary-card__meta">${report ? `${escapeHtml(report.date_from)} - ${escapeHtml(report.date_to)}` : "период загрузки"}</div>
        </article>
      </div>

      ${
        data.reportLoading
          ? `<div class="card"><p class="muted">Загружаю отчет по центрам...</p></div>`
          : `
            <div class="card">
              <div class="data-table">
                <table>
                  <thead>
                    <tr>
                      <th>Центр</th>
                      <th>Код</th>
                      <th>Клиенты</th>
                      <th>Документы</th>
                      <th>Услуги</th>
                      <th>Выручка</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${
                      Array.isArray(report?.centers) && report.centers.length
                        ? report.centers
                            .map(
                              (center) => `
                                <tr>
                                  <td>${escapeHtml(center.center_name || "Без названия")}</td>
                                  <td>${escapeHtml(center.center_code || "")}</td>
                                  <td>${Number(center.clients_count || 0).toLocaleString("ru-RU")}</td>
                                  <td>${Number(center.documents_count || 0).toLocaleString("ru-RU")}</td>
                                  <td>${Number(center.services_count || 0).toLocaleString("ru-RU")}</td>
                                  <td>${Number(center.revenue || 0).toLocaleString("ru-RU")} ₽</td>
                                </tr>
                              `,
                            )
                            .join("")
                        : `<tr><td colspan="6" class="muted">За выбранный период данных по центрам пока нет.</td></tr>`
                    }
                  </tbody>
                </table>
              </div>
            </div>
          `
      }
    </section>
  `;
}

function renderDoctorsPage() {
  const templates = getDoctorTemplates();
  const roles = [
    ["Гинеколог", "gynecologist"],
    ["Стоматолог", "dentist"],
    ["Дерматолог", "dermatologist"],
    ["Невролог", "neurologist"],
    ["Хирург", "surgeon"],
    ["Отоларинголог", "otolaryngologist"],
    ["Офтальмолог", "ophthalmologist"],
    ["Терапевт", "therapist"],
    ["Психиатр", "psychiatrist"],
    ["Психиатр-нарколог", "psychiatrist-narcologist"],
    ["Инфекционист", "infectionist"],
    ["Фтизиатр", "phthisiatrist"],
    ["Узист", "uzist"],
    ["Председатель", "chairman"],
  ];

  return `
    <section class="card">
      <h3>Врачи медцентра — ${escapeHtml(getWorkspaceCenterName())}</h3>
      <p class="muted">ФИО сохраняется только для этого медцентра. У остальных медцентров свои врачи — переключи медцентр вверху, чтобы завести их.</p>
      <p class="muted">Карточки врачей подключены. Чтобы открыть осмотр, вернись на главную, найди клиента и нажми нужного врача.</p>
      <div class="cards-grid">
        ${roles
          .map(([label, id]) => {
            const template = templates.find((item) => item.id === id);
            const doctorFullName = getDoctorFullName(id);
            return `
              <article class="mini-card">
                <strong>${label}</strong>
                <label class="doctor-card__field">
                  <span class="doctor-card__caption">ФИО врача</span>
                  <input
                    class="doctor-card__input"
                    type="text"
                    value="${escapeHtml(doctorFullName)}"
                    placeholder="Введите ФИО врача"
                    data-doctor-name-input="${escapeHtml(id)}"
                  />
                  <small class="muted" data-doctor-name-status="${escapeHtml(id)}"></small>
                </label>
                <span>${template ? `Форма: ${escapeHtml(template.name)}` : "Форма пока не найдена"}</span>
                ${
                  template
                    ? `<button class="ghost-button" data-template-preview-role-id="${escapeHtml(id)}">Открыть форму</button>`
                    : `<button class="ghost-button" disabled>Формы нет</button>`
                }
              </article>
            `;
          })
          .join("")}
      </div>
    </section>
  `;
}

function renderVisitServicePicker(activeVisit) {
  const selectedSet = new Set(activeVisit?.serviceNames || []);
  const selectedIds = new Set(getSelectedVisitServiceIds(activeVisit));
  const serviceDetails = getVisitServiceDetails(activeVisit);
  const currentGroup = appState.visitServiceGroupFilter || "all";
  const search = String(appState.visitServiceSearch || "").trim().toLowerCase();
  const groups = getSortedServiceGroups();
  const visibleServices = getSortedServices()
    .filter((service) => currentGroup === "all" || String(service.groupId) === String(currentGroup))
    .filter((service) => {
      if (!search) return true;
      return [service.name, service.notes, service.price].join(" ").toLowerCase().includes(search);
    });
  const selectedDriverService = getSelectedVisitServiceIds(activeVisit)
    .map((id) => getServiceById(id))
    .find((service) => isDriverService(service) || isTractorService(service));
  const selectedDriverId = selectedDriverService ? getServiceToken(selectedDriverService) : null;
  const driverDetail = selectedDriverId ? serviceDetails[selectedDriverId] || {} : {};
  // Категории клиента водительские, тракторной они не подходят.
  const driverCategories = isTractorService(selectedDriverService)
    ? normalizeTractorCategories(driverDetail.categories || TRACTOR_DEFAULT_CATEGORIES)
    : normalizeDriverCategories(driverDetail.categories || activeVisit?.admissionCategory || getSelectedClient()?.admissionCategory || getSelectedClient()?.category);
  const driverPrice = Number(driverDetail.unitPrice ?? getVisitDriverServicePrice(selectedDriverService, driverCategories));

  return `
    <div class="operator-services">
      <div class="operator-services__top">
        <strong>Услуги в обращении</strong>
        <input id="visitServiceSearchInput" value="${escapeHtml(appState.visitServiceSearch || "")}" placeholder="найти услугу" />
      </div>

      <div class="operator-service-groups">
        <button class="${currentGroup === "all" ? "active" : ""}" data-visit-service-group="all">Все</button>
        ${groups
          .map(
            (group) => `
              <button class="${String(currentGroup) === String(group.id) ? "active" : ""}" data-visit-service-group="${group.id}">
                ${escapeHtml(group.name)}
              </button>
            `,
          )
          .join("")}
      </div>

      <div class="operator-service-list">
        ${
          visibleServices.length
            ? visibleServices
                .map(
                  (service) => `
                    <label class="${
                      selectedIds.has(getServiceToken(service)) || selectedSet.has(service.name)
                        ? "client-service-chip client-service-chip--active operator-service-chip"
                        : "client-service-chip operator-service-chip"
                    }">
                      <input
                        type="checkbox"
                        name="visitService"
                        value="${escapeHtml(getServiceToken(service))}"
                        data-service-name="${escapeHtml(service.name)}"
                        ${selectedIds.has(getServiceToken(service)) || selectedSet.has(service.name) ? "checked" : ""}
                      />
                      <span>${escapeHtml(service.name)}</span>
                      <strong>${Number(service.price || 0).toLocaleString("ru-RU")} ₽</strong>
                      ${
                        selectedIds.has(getServiceToken(service)) || selectedSet.has(service.name)
                          ? '<span class="client-service-chip__remove" aria-hidden="true">×</span>'
                          : ""
                      }
                    </label>
                  `,
                )
                .join("")
            : `<div class="muted">Услуги не найдены</div>`
        }
      </div>

      ${
        selectedDriverService
          ? `
            <div class="driver-category-panel" data-category-service-id="${escapeHtml(selectedDriverId)}">
              <div class="driver-category-panel__head">
                <strong>Категории ${isTractorService(selectedDriverService) ? "тракторной" : "водительской"} справки</strong>
                <span>по ним назначаются врачи и считается цена</span>
              </div>
              <div class="driver-category-grid">
                ${getCertificateCategoryOptions(selectedDriverService).map(
                  (category) => `
                    <label class="driver-category-chip">
                      <input type="checkbox" name="driverCategory" value="${category}" ${driverCategories.includes(category) ? "checked" : ""} />
                      <span>${category}</span>
                    </label>
                  `,
                ).join("")}
              </div>
              <div class="driver-category-price">
                <label>
                  <span>Цена</span>
                  <input name="driverPrice" inputmode="numeric" value="${driverPrice}" />
                </label>
                <div>
                  <span>Назначатся</span>
                  <strong>${getCertificateRoleCodes(selectedDriverService, driverCategories).map((code) => escapeHtml(getDoctorDisplayName(code))).join(", ")}</strong>
                </div>
              </div>
            </div>
          `
          : ""
      }
    </div>
  `;
}

function renderOperatorVisitForm(selectedClient, activeVisit) {
  const activePaymentType = formatPaymentTypeLabel(activeVisit.paymentType || "Наличные") === "нал" ? "Наличные" : "Безнал";

  return `
    <form class="operator-visit-form" id="operatorVisitForm" data-visit-id="${escapeHtml(activeVisit.id)}">
      <div class="operator-visit-form__title">
        <strong>Оформление обращения</strong>
        <span>оператор меняет услуги, оплату, сумму и комментарий прямо здесь</span>
      </div>

      <div class="encounter-grid">
        <label>
          <span>Дата</span>
          <input name="visitDate" value="${escapeHtml(activeVisit.visitDate || formatDateTime(activeVisit.createdAt))}" />
        </label>
        <label>
          <span>Центр</span>
          <input name="center" value="${escapeHtml(activeVisit.center || selectedClient.center || getWorkspaceCenterName())}" readonly />
        </label>
        <label>
          <span>Оплата</span>
          <select name="paymentType">
            ${["Наличные", "Безнал"]
              .map((item) => `<option ${item === activePaymentType ? "selected" : ""}>${item}</option>`)
              .join("")}
          </select>
        </label>
        <label>
          <span>Сумма</span>
          <input name="amount" inputmode="numeric" value="${Number(activeVisit.amount || 0)}" />
        </label>
      </div>

      ${renderVisitServicePicker(activeVisit)}

      <label class="operator-comment">
        <span>Комментарий</span>
        <textarea name="comment" rows="2" placeholder="например: уточнить категорию, организация, особенности оплаты">${escapeHtml(activeVisit.comment || "")}</textarea>
      </label>

      <div class="operator-visit-summary">
        <div>
          <span>Выбрано услуг</span>
          <strong>${(activeVisit.serviceNames || []).length}</strong>
        </div>
        <div>
          <span>Расчет по прайсу</span>
          <strong>${calculateVisitAmountByIds(getSelectedVisitServiceIds(activeVisit), getVisitServiceDetails(activeVisit)).toLocaleString("ru-RU")} ₽</strong>
        </div>
        <div>
          <span>Статус</span>
          <strong>${activeVisit.status === "closed" ? "Завершено" : "В работе"}</strong>
        </div>
      </div>

      <div class="operator-visit-actions">
        <button type="button" class="ghost-button" id="recalculateVisitAmountButton">Пересчитать сумму</button>
        <button type="submit" class="primary-button">Сохранить обращение</button>
        ${renderPrintContractButtons({ id: "printVisitContractButton" })}
        <button type="button" class="ghost-button" id="openVisitDocumentsButton">Документы</button>
        <button type="button" class="ghost-button" id="closeVisitButton">Завершить</button>
      </div>
    </form>
  `;
}

function renderVisitPanel(selectedClient) {
  if (!selectedClient) return "";

  const visits = getVisitsForClient(selectedClient.id);
  const activeVisit = getCurrentVisitForClient(selectedClient.id);

  return `
    <div class="encounter-panel">
      <div class="encounter-panel__head">
        <div>
          <strong>Обращение</strong>
          <span>${activeVisit ? escapeHtml(getVisitTitle(activeVisit)) : "для клиента пока не создано"}</span>
        </div>
        <button class="primary-button" id="createVisitButton">Новое обращение</button>
      </div>

      ${
        activeVisit
          ? renderOperatorVisitForm(selectedClient, activeVisit)
          : `<p class="muted" style="margin:8px 0 0 0;">Создай обращение, чтобы привязать к нему услуги, врачей и документы.</p>`
      }

      ${
        visits.length > 1
          ? `
            <div class="encounter-history">
              <strong>История обращений</strong>
              ${visits
                .slice(0, 5)
                .map(
                  (visit) => `
                    <button class="${visit.id === activeVisit?.id ? "active" : ""}" data-select-visit-id="${escapeHtml(visit.id)}">
                      ${escapeHtml(visit.visitDate || formatDateTime(visit.createdAt))} · ${Number(visit.amount || 0).toLocaleString("ru-RU")} ₽
                    </button>
                  `,
                )
                .join("")}
            </div>
          `
          : ""
      }
    </div>
  `;
}

function renderTemplatesPage() {
  const doctorTemplates = getDoctorTemplates();
  // Печать берёт шаблоны из того же списка, поэтому лишние строки прячем здесь,
  // а не выключаем в каталоге — иначе XML-выгрузки останутся без шаблона.
  const documentTemplates = (Array.isArray(data.documentTemplates) ? data.documentTemplates : []).filter(
    (template) => template.listed_on_templates_page !== false,
  );
  const canManageTemplates = appState.auth.roleCode === "admin";
  const templateCenterName = getWorkspaceCenterName();
  const templateCenterNote = getPinnedCenterName()
    ? "У каждого медцентра свои файлы шаблонов: загруженный здесь файл печатается только в этом центре."
    : "У каждого медцентра свои файлы шаблонов: загруженный здесь файл печатается только в выбранном центре. Чтобы править шаблоны другого центра, переключите медцентр вверху.";

  return `
    <section class="card">
      <div class="template-page-head">
        <p class="muted"><strong>Шаблоны медцентра «${escapeHtml(templateCenterName)}».</strong> ${templateCenterNote} ${canManageTemplates ? "Скачивайте актуальный файл или заменяйте его новым файлом того же типа." : "Файлы доступны для скачивания. Изменять их могут председатель и администратор."} У шаблонов с отметкой «Свободный макет» разрешено переносить поля и блоки, вставлять строки и столбцы, менять оформление, изображения и область печати. Метки полей вида «[ФИО]» переносите вместе с ячейкой: удалять, переименовывать и набирать их заново нельзя. В узких клетках (например, в квадратиках полиса) метка обрезается — кликните по ячейке, чтобы прочитать её целиком в строке формул.</p>
        ${canManageTemplates ? '<button class="primary-button" type="button" data-refresh-document-templates>Обновить список</button>' : ""}
      </div>
      ${data.templateOperationStatus ? `<div class="template-status">${escapeHtml(data.templateOperationStatus)}</div>` : ""}
      <div class="data-table">
        ${
          documentTemplates.length
            ? `<table>
                <thead>
                  <tr>
                    <th>Шаблон</th>
                    <th>Файл</th>
                    <th>Тип</th>
                    <th>Бланк</th>
                    <th></th>
                    ${canManageTemplates ? "<th></th>" : ""}
                  </tr>
                </thead>
                <tbody>
                  ${documentTemplates
                    .map(
                      (template) => `
                        <tr>
                          <td>${escapeHtml(template.name || template.file_name || `Шаблон ${template.id}`)}</td>
                          <td>${escapeHtml(template.file_name || "—")}</td>
                          <td>${escapeHtml((template.template_type || "—").toUpperCase())}${template.supports_layout_editing ? " · Свободный макет" : ""}${template.has_override ? " · клиентская версия" : ""}</td>
                          <td>${template.requires_numbered_blank ? "Номерной" : "Обычный"}</td>
                          <td><button class="ghost-button" type="button" data-download-document-template="${escapeHtml(template.id)}">Скачать</button></td>
                          ${canManageTemplates ? `<td><button class="ghost-button" type="button" data-replace-document-template="${escapeHtml(template.id)}">Обновить</button>${template.has_override ? `<button class="ghost-button" type="button" data-reset-document-template="${escapeHtml(template.id)}">Вернуть исходный</button>` : ""}</td>` : ""}
                        </tr>
                      `,
                    )
                    .join("")}
                </tbody>
              </table>`
            : `<div class="empty-state">Файловые шаблоны еще не загружены с backend.</div>`
        }
      </div>
      <input class="hidden" id="documentTemplateUploadInput" type="file" accept=".docx,.xml,.xls,.xlsx" />
    </section>

    <section class="card">
      <h3>Шаблоны врачей</h3>
      <p class="muted">Подключено шаблонов врачей: ${doctorTemplates.length}. Эти шаблоны используются при открытии карточки врача на главной.</p>
      <div class="cards-grid">
        ${doctorTemplates
          .map(
            (template) => `
              <article class="mini-card">
                <strong>${escapeHtml(template.name || template.id)}</strong>
                <span>Полей: ${Array.isArray(template.fields) ? template.fields.length : 0}</span>
              </article>
            `,
          )
          .join("")}
      </div>
    </section>
  `;
}

function renderWorkflowLoadState() {
  if (data.workflowDataLoading) {
    return `<section class="card"><p class="muted">Загружаю карту, журналы и бланки из базы...</p></section>`;
  }
  if (data.workflowDataError) {
    return `<section class="card"><p class="muted">${escapeHtml(data.workflowDataError)}</p></section>`;
  }
  return "";
}

function normalizeSheetValue(value, fallback = "—") {
  const text = String(value ?? "").trim();
  return text || fallback;
}

function denormalizeSheetValue(value) {
  const text = String(value ?? "").trim();
  return text === "—" ? "" : text;
}

function splitFullName(value) {
  const parts = String(value || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  return {
    lastName: parts[0] || "",
    firstName: parts[1] || "",
    middleName: parts.slice(2).join(" ") || "",
  };
}

function splitClientDocumentParts(client) {
  const raw = client?.rawApiClient || {};
  const series = String(raw.document_series || "").trim();
  const number = String(raw.document_number || "").trim();
  const type = String(raw.document_type || "").trim();

  if (series || number || type) {
    return {
      type: type || "Паспорт РФ",
      series: series || "—",
      number: number || "—",
    };
  }

  const source = String(client?.document || "").trim();
  const digits = source.match(/\d+/g) || [];
  return {
    type: source.replace(/[\d\s]+/g, " ").trim() || "Паспорт РФ",
    series: digits.slice(0, 2).join(" ") || "—",
    number: digits.slice(2).join("") || "—",
  };
}

function splitOmsPolicy(value) {
  const digits = String(value || "").replace(/\D+/g, "");
  if (!digits) return { series: "—", number: "—" };
  if (digits.length <= 6) return { series: digits, number: "—" };
  return { series: digits.slice(0, 6), number: digits.slice(6) };
}

function splitClientAddressParts(client) {
  const raw = client?.rawApiClient || {};
  const source = String(raw.registration_text || raw.address_text || client?.registration || "").trim();
  const parts = source
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  const isCountryPart = (part) => /^(россия|рф|российская федерация)$/i.test(String(part || "").replace(/\./g, "").trim());
  const hasSubjectMarker = (part) => /обл\.?|область|край|респ\.?|республика|автоном|ао\b|округ|санкт-петербург|спб|москва|севастополь/i.test(part);
  const hasDistrictMarker = (part) => /(?<!микро)район|р-н/i.test(part);
  const hasCityMarker = (part) => /(^|\s)(г\.|гор\.|город)\s*|санкт-петербург|спб|москва|севастополь/i.test(part);
  const hasStreetMarker = (part) => /(^|\s)(ул\.|улица|пр-?кт|просп\.?|проспект|пер\.|переулок|наб\.|шоссе|б-р|бул\.?|бульвар|мкр\.?|микрорайон)\s*/i.test(part);
  const hasHouseMarker = (part) => /(^|\s)(д\.|дом)\s*/i.test(part);
  const hasBuildingMarker = (part) => /корпус|корп\.?|к\.\s*/i.test(part);
  const hasFlatMarker = (part) => /(^|\s)(кв\.|квартира)\s*/i.test(part);
  const stripMarker = (part, pattern) => String(part || "").replace(pattern, "").trim();

  let subjectPart = "";
  let districtPart = "";
  let cityPart = "";
  let streetPart = "";
  let housePart = "";
  let buildingPart = "";
  let flatPart = "";

  if (parts.length && isCountryPart(parts[0])) {
    // Пустой район или корпус сдвигает части, поэтому по местам их не раскладываем:
    // разбор общий с карточкой клиента (client-modal.js).
    const parsed = window.parseClientAddressSuggestion?.(source);
    if (parsed) {
      subjectPart = parsed.subject || "";
      districtPart = parsed.district || "";
      cityPart = parsed.city || "";
      streetPart = parsed.street || "";
      housePart = parsed.house || "";
      buildingPart = parsed.building || "";
      flatPart = parsed.flat || "";
    } else {
      subjectPart = parts[1] || "";
      districtPart = parts[2] || "";
      cityPart = parts[3] || "";
      streetPart = parts[4] || "";
      housePart = parts[5] || "";
      buildingPart = parts[6] || "";
      flatPart = parts[7] || "";
    }
  } else {
    subjectPart = parts.find(hasSubjectMarker) || "";
    districtPart = parts.find(hasDistrictMarker) || "";
    cityPart = parts.find(hasCityMarker) || parts.find((part) => part && part !== subjectPart && part !== districtPart && !hasStreetMarker(part) && !hasHouseMarker(part)) || "";
    streetPart = parts.find(hasStreetMarker) || "";
    housePart = parts.find(hasHouseMarker) || "";
    buildingPart = parts.find(hasBuildingMarker) || "";
    flatPart = parts.find(hasFlatMarker) || "";
  }

  const houseFull = [housePart, buildingPart, flatPart]
    .map((part) => String(part || "").trim())
    .filter(Boolean)
    .join(", ");

  return {
    full: normalizeSheetValue(source),
    subject: normalizeSheetValue(subjectPart || "Российская Федерация"),
    district: normalizeSheetValue(districtPart),
    city: normalizeSheetValue(cityPart),
    locality: normalizeSheetValue(parts.find((part) => /пос\.|село|деревня|насел/i.test(part)) || cityPart),
    street: normalizeSheetValue(streetPart),
    house: normalizeSheetValue(
      stripMarker(houseFull, /(^|\s)(д\.|дом|корпус|корп\.?|к\.|кв\.|квартира)\s*/gi),
    ),
  };
}

function formatClientSexForSheet(client) {
  const raw = String(client?.rawApiClient?.sex || "").trim().toLowerCase();
  if (["m", "male", "м", "мужской"].includes(raw)) return "мужской";
  if (["f", "female", "ж", "женский"].includes(raw)) return "женский";
  return "—";
}

function formatMedicalRecordSexForApi(value) {
  const raw = String(value || "").trim().toLowerCase();
  if (!raw) return null;
  if (["f", "female", "ж", "жен", "женский"].includes(raw)) return "F";
  if (["m", "male", "м", "муж", "мужской"].includes(raw)) return "M";
  return null;
}

function getMedicalRecordTextValue(formData, name) {
  const value = String(formData.get(name) || "").trim();
  return value || null;
}

function buildMedicalRecordDraft(selectedClient, record = {}, entries = []) {
  const raw = selectedClient?.rawApiClient || {};
  const documentParts = splitClientDocumentParts(selectedClient);
  const omsParts = splitOmsPolicy(record.oms_policy || raw.oms_policy || "");
  const address = splitClientAddressParts(selectedClient);
  const sourceEntries = buildAmbulatorySheetEntries(entries, getClientDoctorExamHistory(selectedClient?.id), selectedClient).slice(0, 6);

  while (sourceEntries.length < 6) {
    sourceEntries.push({
      id: `draft-${sourceEntries.length}`,
      source: "draft",
      backendId: null,
      doctorRoleId: "",
      doctorName: "",
      entryDate: "",
      complaints: "",
      anamnesis: "",
      objective: "",
      diagnosis: "",
      mkb10: "",
      conclusion: "",
    });
  }

  return {
    fullName: selectedClient?.fullName || "",
    sex: denormalizeSheetValue(formatClientSexForSheet(selectedClient)),
    birthDate: selectedClient?.birthDate || "",
    phone: selectedClient?.phone || "",
    snils: selectedClient?.snils || "",
    openedAt: formatApiDate(record.opened_at) || "",
    cardNumber: record.card_number || selectedClient?.cardNumber || raw.card_number || "",
    addressSubject: denormalizeSheetValue(address.subject),
    addressDistrict: denormalizeSheetValue(address.district),
    addressCity: denormalizeSheetValue(address.city),
    addressLocality: denormalizeSheetValue(address.locality),
    addressStreet: denormalizeSheetValue(address.street),
    addressHouse: denormalizeSheetValue(address.house),
    omsPolicySeries: denormalizeSheetValue(omsParts.series),
    omsPolicyNumber: denormalizeSheetValue(omsParts.number),
    insuranceOrg: record.insurance_org || raw.legacy_payload_json?.insurance_org || "",
    documentType: denormalizeSheetValue(documentParts.type),
    documentSeries: denormalizeSheetValue(documentParts.series),
    documentNumber: denormalizeSheetValue(documentParts.number),
    dispensaryObservation: record.dispensary_observation || raw.indications || "",
    maritalStatus: record.marital_status || "",
    education: record.education || "",
    employmentStatus: record.employment_status || "",
    disability: record.disability || "",
    workPlace: record.work_place || "",
    position: record.position || "",
    diagnosis: record.diagnosis || raw.indications || selectedClient?.mkb10 || "",
    mkb10: record.mkb10 || raw.mkb10 || selectedClient?.mkb10 || "",
    bloodGroup: record.blood_group || "",
    rhFactor: record.rh_factor || "",
    allergies: record.allergies || "",
    healthGroup: record.health_group || "",
    recordNotes: record.notes || "",
    entries: sourceEntries.map((entry) => ({
      backendId: entry.source === "backend" ? entry.backendId : null,
      doctorRoleId: entry.doctorRoleId || "",
      doctorName: denormalizeSheetValue(entry.doctorName),
      entryDate: denormalizeSheetValue(entry.entryDate),
      complaints: denormalizeSheetValue(entry.complaints),
      anamnesis: denormalizeSheetValue(entry.anamnesis),
      objective: denormalizeSheetValue(entry.objective),
      diagnosis: denormalizeSheetValue(entry.diagnosis),
      mkb10: denormalizeSheetValue(entry.mkb10),
      conclusion: denormalizeSheetValue(entry.conclusion),
    })),
  };
}

function renderMedicalRecordControl(name, value, options = {}) {
  const normalizedValue = String(value ?? "");
  const placeholder = options.placeholder || "";
  const rows = options.rows || 3;
  const type = options.type || "text";
  const className = options.className ? ` ${options.className}` : "";

  if (!data.medicalRecordEditMode) {
    return options.multiline
      ? `<p>${escapeHtml(normalizeSheetValue(normalizedValue))}</p>`
      : `<strong>${escapeHtml(normalizeSheetValue(normalizedValue))}</strong>`;
  }

  if (options.multiline) {
    return `<textarea name="${escapeHtml(name)}" rows="${rows}" class="ambulatory-sheet__control ambulatory-sheet__control--textarea${className}" placeholder="${escapeHtml(placeholder)}">${escapeHtml(normalizedValue)}</textarea>`;
  }

  if (options.type === "select") {
    const choices = Array.isArray(options.choices) ? options.choices : [];
    return `
      <select name="${escapeHtml(name)}" class="ambulatory-sheet__control${className}">
        ${choices
          .map(
            (choice) => `
              <option value="${escapeHtml(choice.value)}" ${String(choice.value) === normalizedValue ? "selected" : ""}>
                ${escapeHtml(choice.label)}
              </option>
            `,
          )
          .join("")}
      </select>
    `;
  }

  return `<input name="${escapeHtml(name)}" type="${escapeHtml(type)}" class="ambulatory-sheet__control${className}" value="${escapeHtml(normalizedValue)}" placeholder="${escapeHtml(placeholder)}" ${options.dateMask ? "data-date-mask" : ""} />`;
}

function renderMedicalRecordTableCell(name, value, options = {}) {
  if (!data.medicalRecordEditMode) {
    return `<div>${escapeHtml(normalizeSheetValue(value))}</div>`;
  }
  return `
    <div class="ambulatory-sheet__table-cell-edit">
      ${renderMedicalRecordControl(name, value, { ...options, multiline: options.multiline })}
    </div>
  `;
}

function getExamFieldValue(exam, keys) {
  const fields = exam?.fields || {};
  return keys.map((key) => String(fields[key] || "").trim()).find(Boolean) || "";
}

function getVisitForDoctorExam(exam) {
  if (!exam?.visitId) return null;
  return data.visits.find((visit) => String(visit.id) === String(exam.visitId)) || null;
}

function shouldShowDoctorExamInAmbulatorySheet(exam, selectedClient = null) {
  if (!exam) return false;
  if (exam.isCompleted) return true;
  const visit = getVisitForDoctorExam(exam);
  if (!visit || visit.status === "closed") return false;
  if (selectedClient && String(visit.clientId) !== String(selectedClient.id)) return false;
  return getRequiredDoctorRoleCodesForVisit(visit, selectedClient).includes(exam.doctorRoleId);
}

// Обращение записи амбулаторного листа: нужно, чтобы подписать её врачом того
// медцентра, где приём и был, а не того, в котором сейчас работает оператор.
function getVisitForMedicalRecordEntry(entry) {
  const encounterId = entry?.encounter_id;
  if (!encounterId) return null;
  return data.visits.find((item) => String(item.backendId) === String(encounterId)) || null;
}

function buildAmbulatorySheetEntries(entries, exams, selectedClient = null) {
  const backendEntries = (Array.isArray(entries) ? entries : []).map((entry) => ({
    id: `record-${entry.id}`,
    source: "backend",
    backendId: entry.id,
    doctorRoleId: entry.doctor_role_id || "",
    doctorName:
      getDoctorSignatureName(
        entry.doctor_role_id,
        selectedClient,
        entry.doctor_name,
        getVisitForMedicalRecordEntry(entry)?.center,
      ) || "Врач",
    entryDate: formatApiDate(entry.entry_date) || "—",
    complaints: normalizeSheetValue(entry.complaints),
    anamnesis: normalizeSheetValue(entry.anamnesis),
    objective: normalizeSheetValue(entry.objective_data),
    diagnosis: normalizeSheetValue(entry.diagnosis),
    mkb10: normalizeSheetValue(entry.mkb10),
    conclusion: normalizeSheetValue(entry.conclusion),
  }));

  const knownBackendKeys = new Set(
    backendEntries.map((entry) => `${entry.doctorName}|${entry.entryDate}|${entry.diagnosis}`),
  );

  const localEntries = (Array.isArray(exams) ? exams : [])
    .filter((exam) => shouldShowDoctorExamInAmbulatorySheet(exam, selectedClient))
    .map((exam) => ({
      id: exam.id,
      source: "exam",
      backendId: null,
      doctorRoleId: exam.doctorRoleId || "",
      doctorName:
        getDoctorSignatureName(
          exam.doctorRoleId,
          selectedClient,
          exam.doctorName,
          getVisitForDoctorExam(exam)?.center,
        ) || "Врач",
      entryDate: formatApiDate(exam.isCompleted ? exam.updatedAt : getVisitForDoctorExam(exam)?.visitDate || exam.updatedAt) || "-",
      complaints: normalizeSheetValue(getExamFieldValue(exam, ["complaints", "complaintsPreset"])),
      anamnesis: normalizeSheetValue(getExamFieldValue(exam, ["anamnesis", "epidAnamnesis", "allergyAnamnesis"])),
      objective: normalizeSheetValue(
        getExamFieldValue(exam, [
          "objective",
          "objectiveData",
          "state",
          "visualFields",
          "visualFieldsRight",
          "visualFieldsLeft",
          "ocularFundus",
          "studyName",
          "conclusion",
        ]),
      ),
      diagnosis: normalizeSheetValue(getExamFieldValue(exam, ["diagnosis"])),
      mkb10: normalizeSheetValue(getExamFieldValue(exam, ["mkb10"])),
      conclusion: normalizeSheetValue(getExamFieldValue(exam, ["conclusion", "recommendation", "note"])),
    }))
    .filter((entry) => !knownBackendKeys.has(`${entry.doctorName}|${entry.entryDate}|${entry.diagnosis}`));

  return [...backendEntries, ...localEntries];
}

function renderMedicalRecordBackendBlock(selectedClient, exams = []) {
  const record = data.medicalRecords?.[0] || {};
  if (!selectedClient && !Object.keys(record).length) {
    return `
      <article class="card">
        <h3>Медицинская карта 025/у</h3>
        <p class="muted">По выбранному клиенту пока нет данных для амбулаторной карты. После выбора пациента и загрузки данных здесь появится форма 025/у.</p>
      </article>
    `;
  }

  const draft = buildMedicalRecordDraft(selectedClient, record, data.medicalRecordEntries);
  const entries = buildAmbulatorySheetEntries(data.medicalRecordEntries, exams, selectedClient);
  const chairmanExam = getCompletedChairmanExam(exams);
  const chairmanMedicalRecordData = buildChairmanMedicalRecordData(chairmanExam?.fields || {});
  const primaryEntries = entries.slice(0, 3);
  const secondaryEntries = entries.slice(3, 6);
  const entriesHeight = getMedicalRecordPanelHeight();
  const cardNumber = draft.cardNumber;
  const openedAt = draft.openedAt;
  const diagnosis = chairmanMedicalRecordData.diagnosis || draft.diagnosis;
  const mkb10 = chairmanMedicalRecordData.mkb10 || draft.mkb10;
  const bloodGroup = chairmanMedicalRecordData.bloodGroup || draft.bloodGroup;
  const rhFactor = chairmanMedicalRecordData.rhFactor || draft.rhFactor;
  const jobLine = [draft.workPlace, draft.position].map((item) => String(item || "").trim()).filter(Boolean).join(", ");
  const clinicName = normalizeSheetValue(selectedClient?.center || getWorkspaceCenterName());
  const clinicDetails = [
    selectedClient?.registration,
    selectedClient?.phone ? `тел. ${selectedClient.phone}` : "",
  ]
    .map((item) => String(item || "").trim())
    .filter(Boolean)
    .join(", ");
  const healthGroup = draft.healthGroup;
  const serviceDiagnosis = draft.dispensaryObservation || diagnosis;
  // Председателя подписываем врачом того медцентра, где велось само заключение.
  const chairmanName = normalizeSheetValue(
    getDoctorSignatureName(
      "chairman",
      selectedClient,
      chairmanExam?.doctorName || "",
      getVisitForDoctorExam(chairmanExam)?.center,
    ),
  );
  const visibleEntries = data.medicalRecordEditMode ? draft.entries : entries;
  const memberNames = normalizeSheetValue(visibleEntries.map((entry) => entry.doctorName).slice(0, 4).join(", "));
  const commissionDate = (data.medicalRecordEditMode ? draft.entries : primaryEntries)[0]?.entryDate || openedAt;
  const commissionText =
    chairmanMedicalRecordData.recordNotes ||
    draft.recordNotes ||
    "В соответствии с постановлением Совета Министров - Правительства Российской Федерации медицинских противопоказаний не выявлено.";
  const stampStatus = (Array.isArray(exams) ? exams : []).some(
    (entry) => String(entry?.doctorRoleId || "") === "chairman" && entry?.isCompleted && entry?.fields?.stampApplied,
  )
    ? "Поставлена"
    : "Не указана";

  const renderDoctorEntryCards = (entryList, offset = 0) =>
    entryList.length
      ? entryList
          .map((entry, index) => {
            const entryIndex = offset + index;
            if (!data.medicalRecordEditMode) {
              return `
                <article class="ambulatory-entry" data-ambulatory-entry-id="${escapeHtml(entry.id)}">
                  <div class="ambulatory-entry__head">
                    <div class="ambulatory-entry__line"><span>Врач (специальность)</span><strong>${escapeHtml(entry.doctorName)}</strong></div>
                    <div class="ambulatory-entry__line"><span>Дата осмотра</span><strong>${escapeHtml(entry.entryDate)}</strong></div>
                  </div>
                  <div class="ambulatory-entry__row"><span>Жалобы пациента</span><p>${escapeHtml(entry.complaints)}</p></div>
                  <div class="ambulatory-entry__row"><span>Анамнез заболевания, жизни</span><p>${escapeHtml(entry.anamnesis)}</p></div>
                  <div class="ambulatory-entry__row"><span>Объективные данные</span><p>${escapeHtml(entry.objective)}</p></div>
                  <div class="ambulatory-entry__footer">
                    <div class="ambulatory-entry__line ambulatory-entry__line--wide"><span>Диагноз основного заболевания</span><strong>${escapeHtml(entry.diagnosis)}</strong></div>
                  </div>
                </article>
              `;
            }

            return `
              <article class="ambulatory-entry" data-ambulatory-entry-editor="${entryIndex}">
                <input type="hidden" name="entryBackendId_${entryIndex}" value="${escapeHtml(entry.backendId || "")}" />
                <input type="hidden" name="entryDoctorRoleId_${entryIndex}" value="${escapeHtml(entry.doctorRoleId || "")}" />
                <div class="ambulatory-entry__head">
                  <div class="ambulatory-entry__line">
                    <span>Врач (специальность)</span>
                    ${renderMedicalRecordControl(`entryDoctorName_${entryIndex}`, entry.doctorName, { placeholder: "Например, Терапевт" })}
                  </div>
                  <div class="ambulatory-entry__line">
                    <span>Дата осмотра</span>
                    ${renderMedicalRecordControl(`entryDate_${entryIndex}`, entry.entryDate, { dateMask: true, placeholder: "дд.мм.гггг" })}
                  </div>
                </div>
                <div class="ambulatory-entry__row">
                  <span>Жалобы пациента</span>
                  ${renderMedicalRecordControl(`entryComplaints_${entryIndex}`, entry.complaints, { multiline: true, rows: 3 })}
                </div>
                <div class="ambulatory-entry__row">
                  <span>Анамнез заболевания, жизни</span>
                  ${renderMedicalRecordControl(`entryAnamnesis_${entryIndex}`, entry.anamnesis, { multiline: true, rows: 3 })}
                </div>
                <div class="ambulatory-entry__row">
                  <span>Объективные данные</span>
                  ${renderMedicalRecordControl(`entryObjective_${entryIndex}`, entry.objective, { multiline: true, rows: 3 })}
                </div>
                <div class="ambulatory-entry__footer">
                  <div class="ambulatory-entry__line">
                    <span>Диагноз основного заболевания</span>
                    ${renderMedicalRecordControl(`entryDiagnosis_${entryIndex}`, entry.diagnosis)}
                  </div>
                  <div class="ambulatory-entry__line">
                    <span>Код по МКБ-10</span>
                    ${renderMedicalRecordControl(`entryMkb10_${entryIndex}`, entry.mkb10)}
                  </div>
                  <div class="ambulatory-entry__line ambulatory-entry__line--wide">
                    <span>Заключение / рекомендации</span>
                    ${renderMedicalRecordControl(`entryConclusion_${entryIndex}`, entry.conclusion, { multiline: true, rows: 2 })}
                  </div>
                </div>
              </article>
            `;
          })
          .join("")
      : `
          <article class="ambulatory-entry ambulatory-entry--blank">
            <div class="ambulatory-entry__head">
              <div class="ambulatory-entry__line"><span>Врач (специальность)</span><strong>-</strong></div>
              <div class="ambulatory-entry__line"><span>Дата осмотра</span><strong>-</strong></div>
            </div>
            <div class="ambulatory-entry__row"><span>Жалобы пациента</span><p>-</p></div>
            <div class="ambulatory-entry__row"><span>Анамнез заболевания, жизни</span><p>-</p></div>
            <div class="ambulatory-entry__row"><span>Объективные данные</span><p>-</p></div>
            <div class="ambulatory-entry__footer">
              <div class="ambulatory-entry__line ambulatory-entry__line--wide"><span>Диагноз основного заболевания</span><strong>-</strong></div>
            </div>
          </article>
        `;

  return `
    <form class="ambulatory-sheet card" id="ambulatoryCardForm">
      <div class="ambulatory-sheet__topline">
        <span>В соответствии с постановлением Совета Министров - Правительства Российской Федерации</span>
        <span>Код формы по ОКУД ________</span>
        <span>Учетная форма № 025/у</span>
      </div>

      <div class="ambulatory-sheet__toolbar">
        <div class="ambulatory-sheet__toolbar-text">
          <strong>Форма 025/у</strong>
          <span>${data.medicalRecordEditMode ? "Изменения сохраняются прямо в карту пациента." : "Данные подтягиваются из клиента, осмотров и медицинской карты."}</span>
        </div>
        <div class="chart-page__actions">
          ${
            data.medicalRecordEditMode
              ? `
                <button type="button" class="ghost-button" id="cancelMedicalRecordEditButton">Отмена</button>
                <button type="submit" class="primary-button" id="saveMedicalRecordButton">${data.medicalRecordSaving ? "Сохранение..." : "Сохранить"}</button>
              `
              : `<button type="button" class="primary-button" id="editMedicalRecordButton">Редактировать в карте</button>`
          }
        </div>
      </div>
      ${
        data.medicalRecordSaveError
          ? `<div class="empty" style="margin-top:12px;">${escapeHtml(data.medicalRecordSaveError)}</div>`
          : ""
      }

      <div class="ambulatory-sheet__header">
        <div class="ambulatory-sheet__clinic">
          <strong>${escapeHtml(clinicName)}</strong>
          <span>${escapeHtml(normalizeSheetValue(clinicDetails))}</span>
        </div>
        <div class="ambulatory-sheet__title">
          <div>МЕДИЦИНСКАЯ КАРТА</div>
          <div>ПАЦИЕНТА, ПОЛУЧАЮЩЕГО МЕДИЦИНСКУЮ ПОМОЩЬ</div>
          <div>
            В АМБУЛАТОРНЫХ УСЛОВИЯХ №
            ${
              data.medicalRecordEditMode
                ? renderMedicalRecordControl("cardNumber", cardNumber, { className: " ambulatory-sheet__control--inline" })
                : escapeHtml(normalizeSheetValue(cardNumber))
            }
          </div>
          <div class="ambulatory-sheet__subtitle">Утверждена приказом Минздрава России</div>
        </div>
      </div>

      <div class="ambulatory-sheet__grid">
        <div class="ambulatory-sheet__line ambulatory-sheet__line--wide"><span>1. Дата заполнения медицинской карты</span>${renderMedicalRecordControl("openedAt", openedAt, { dateMask: true, placeholder: "дд.мм.гггг" })}</div>
        <div class="ambulatory-sheet__line ambulatory-sheet__line--wide"><span>2. Фамилия, имя, отчество</span>${renderMedicalRecordControl("fullName", draft.fullName, { placeholder: "Фамилия Имя Отчество" })}</div>
        <div class="ambulatory-sheet__line"><span>3. Пол</span>${renderMedicalRecordControl("sex", draft.sex, { type: "select", choices: [{ value: "", label: "—" }, { value: "мужской", label: "мужской" }, { value: "женский", label: "женский" }] })}</div>
        <div class="ambulatory-sheet__line"><span>4. Дата рождения</span>${renderMedicalRecordControl("birthDate", draft.birthDate, { dateMask: true, placeholder: "дд.мм.гггг" })}</div>
        <div class="ambulatory-sheet__line ambulatory-sheet__line--wide"><span>5. Место регистрации: субъект Российской Федерации</span>${renderMedicalRecordControl("addressSubject", draft.addressSubject)}</div>
        <div class="ambulatory-sheet__line"><span>район</span>${renderMedicalRecordControl("addressDistrict", draft.addressDistrict)}</div>
        <div class="ambulatory-sheet__line"><span>город</span>${renderMedicalRecordControl("addressCity", draft.addressCity)}</div>
        <div class="ambulatory-sheet__line"><span>населенный пункт</span>${renderMedicalRecordControl("addressLocality", draft.addressLocality)}</div>
        <div class="ambulatory-sheet__line"><span>улица</span>${renderMedicalRecordControl("addressStreet", draft.addressStreet)}</div>
        <div class="ambulatory-sheet__line"><span>тел.</span>${renderMedicalRecordControl("phone", draft.phone)}</div>
        <div class="ambulatory-sheet__line ambulatory-sheet__line--wide"><span>дом / кв.</span>${renderMedicalRecordControl("addressHouse", draft.addressHouse)}</div>
        <div class="ambulatory-sheet__line"><span>6. Местность: городская - 1, сельская - 2</span><strong>1</strong></div>
        <div class="ambulatory-sheet__line"><span>7. Полис ОМС: серия</span>${renderMedicalRecordControl("omsPolicySeries", draft.omsPolicySeries)}</div>
        <div class="ambulatory-sheet__line"><span>№</span>${renderMedicalRecordControl("omsPolicyNumber", draft.omsPolicyNumber)}</div>
        <div class="ambulatory-sheet__line"><span>8. СНИЛС</span>${renderMedicalRecordControl("snils", draft.snils)}</div>
        <div class="ambulatory-sheet__line ambulatory-sheet__line--wide"><span>9. Наименование страховой медицинской организации</span>${renderMedicalRecordControl("insuranceOrg", draft.insuranceOrg)}</div>
        <div class="ambulatory-sheet__line"><span>10. Код категории льготы</span><strong>-</strong></div>
        <div class="ambulatory-sheet__line"><span>11. Документ</span>${renderMedicalRecordControl("documentType", draft.documentType)}</div>
        <div class="ambulatory-sheet__line"><span>серия</span>${renderMedicalRecordControl("documentSeries", draft.documentSeries)}</div>
        <div class="ambulatory-sheet__line"><span>№</span>${renderMedicalRecordControl("documentNumber", draft.documentNumber)}</div>
      </div>

      <div class="ambulatory-sheet__section">
        <div class="ambulatory-sheet__section-title">12. Заболевания, по поводу которых осуществляется диспансерное наблюдение</div>
        <div class="ambulatory-sheet__table ambulatory-sheet__table--dispensary">
          <div>Дата начала диспансерного наблюдения</div>
          <div>Дата прекращения диспансерного наблюдения</div>
          <div>Диагноз</div>
          <div>Код по МКБ-10</div>
          <div>Врач</div>
          ${renderMedicalRecordTableCell("dispensaryStartAt", draft.dispensaryObservation ? openedAt : "", { dateMask: true })}
          ${renderMedicalRecordTableCell("dispensaryEndAt", "")}
          ${renderMedicalRecordTableCell("dispensaryObservation", serviceDiagnosis)}
          ${renderMedicalRecordTableCell("mkb10", mkb10)}
          <div>${escapeHtml(normalizeSheetValue(selectedClient?.therapist || "Терапевт"))}</div>
        </div>
      </div>

      <div class="ambulatory-sheet__grid ambulatory-sheet__grid--compact">
        <div class="ambulatory-sheet__line ambulatory-sheet__line--wide"><span>13. Семейное положение</span>${renderMedicalRecordControl("maritalStatus", draft.maritalStatus)}</div>
        <div class="ambulatory-sheet__line"><span>14. Образование</span>${renderMedicalRecordControl("education", draft.education)}</div>
        <div class="ambulatory-sheet__line"><span>15. Занятость</span>${renderMedicalRecordControl("employmentStatus", draft.employmentStatus)}</div>
        <div class="ambulatory-sheet__line ambulatory-sheet__line--wide"><span>16. Инвалидность (первичная, повторная, группа, дата)</span>${renderMedicalRecordControl("disability", draft.disability)}</div>
        <div class="ambulatory-sheet__line"><span>17. Место работы</span>${renderMedicalRecordControl("workPlace", draft.workPlace)}</div>
        <div class="ambulatory-sheet__line"><span>Должность</span>${renderMedicalRecordControl("position", draft.position)}</div>
        <div class="ambulatory-sheet__line"><span>18. Изменение места работы</span><strong>-</strong></div>
        <div class="ambulatory-sheet__line"><span>19. Изменение места регистрации</span><strong>-</strong></div>
      </div>

      <div class="ambulatory-sheet__section">
        <div class="ambulatory-sheet__section-title">20. Лист записи заключительных (уточненных) диагнозов</div>
        <div class="ambulatory-sheet__table ambulatory-sheet__table--diagnosis">
          <div>Дата (число, месяц, год)</div>
          <div>Заключительные (уточненные) диагнозы</div>
          <div>Установленные впервые или повторно</div>
          <div>Врач</div>
          ${renderMedicalRecordTableCell("openedAtDiagnosis", openedAt, { dateMask: true })}
          ${renderMedicalRecordTableCell("diagnosis", diagnosis)}
          <div>установлен</div>
          <div>${escapeHtml(normalizeSheetValue(selectedClient?.therapist || "Терапевт"))}</div>
        </div>
      </div>

      <div class="ambulatory-sheet__grid ambulatory-sheet__grid--compact">
        <div class="ambulatory-sheet__line"><span>21. Группа крови</span>${renderMedicalRecordControl("bloodGroup", bloodGroup)}</div>
        <div class="ambulatory-sheet__line"><span>22. Rh-фактор</span>${renderMedicalRecordControl("rhFactor", rhFactor)}</div>
        <div class="ambulatory-sheet__line ambulatory-sheet__line--wide"><span>23. Аллергические реакции</span>${renderMedicalRecordControl("allergies", draft.allergies, { multiline: true, rows: 2 })}</div>
      </div>

      <div class="ambulatory-sheet__section">
        <div class="ambulatory-sheet__single-field"><span>Диагноз основного заболевания</span>${renderMedicalRecordControl("diagnosisMain", diagnosis, { multiline: data.medicalRecordEditMode, rows: 2 })}</div>
      </div>

      <div class="ambulatory-sheet__factors">
        <div class="ambulatory-sheet__factors-head">Осложнения</div>
        <div class="ambulatory-sheet__factors-head">Сопутствующие заболевания</div>
        <div class="ambulatory-sheet__factors-head">Код по МКБ-10</div>
        <div class="ambulatory-sheet__factors-head">Внешняя причина при травмах (отравлениях)</div>
        <div class="ambulatory-sheet__factors-head">Группа здоровья / диспансерное наблюдение</div>
        <div>-</div>
        <div>-</div>
        <div>${data.medicalRecordEditMode ? renderMedicalRecordControl("mkb10Factors", mkb10) : escapeHtml(normalizeSheetValue(mkb10))}</div>
        <div>-</div>
        <div>${data.medicalRecordEditMode ? renderMedicalRecordControl("healthGroup", healthGroup) : escapeHtml(normalizeSheetValue(healthGroup))}</div>
      </div>

      <div class="ambulatory-sheet__section">
        <div class="ambulatory-sheet__section-title">24. Записи врачей-специалистов</div>
        <div class="ambulatory-sheet__entries" data-medical-record-panel style="height:${entriesHeight}px;">
          ${renderDoctorEntryCards(data.medicalRecordEditMode ? draft.entries.slice(0, 3) : primaryEntries, 0)}
        </div>
        <button type="button" class="chart-record-resizer" data-medical-record-resize aria-label="Изменить высоту блока записей врачей"></button>
      </div>

      <div class="ambulatory-sheet__factors ambulatory-sheet__factors--secondary">
        <div class="ambulatory-sheet__factors-head">Осложнения</div>
        <div class="ambulatory-sheet__factors-head">Сопутствующие заболевания</div>
        <div class="ambulatory-sheet__factors-head">Код по МКБ-10</div>
        <div class="ambulatory-sheet__factors-head">Внешняя причина при травмах (отравлениях)</div>
        <div class="ambulatory-sheet__factors-head">Группа здоровья / диспансерное наблюдение</div>
        <div>-</div>
        <div>-</div>
        <div>${data.medicalRecordEditMode ? renderMedicalRecordControl("mkb10Secondary", mkb10) : escapeHtml(normalizeSheetValue(mkb10))}</div>
        <div>-</div>
        <div>${data.medicalRecordEditMode ? renderMedicalRecordControl("healthGroupSecondary", healthGroup) : escapeHtml(normalizeSheetValue(healthGroup))}</div>
      </div>

      <div class="ambulatory-sheet__section">
        <div class="ambulatory-sheet__section-title">28. Заключение врачебной комиссии</div>
        <div class="ambulatory-sheet__commission">
          <div class="ambulatory-sheet__commission-grid">
            <div class="ambulatory-sheet__line"><span>Врач</span><strong>${escapeHtml(chairmanName)}</strong></div>
            <div class="ambulatory-sheet__line"><span>Дата</span><strong>${escapeHtml(commissionDate)}</strong></div>
          </div>
          <div class="ambulatory-sheet__line ambulatory-sheet__line--wide"><span>Проведенное обследование и лечение</span>${renderMedicalRecordControl("recordNotes", chairmanMedicalRecordData.recordNotes || draft.recordNotes, { multiline: true, rows: 3 })}</div>
          <div class="ambulatory-sheet__commission-grid ambulatory-sheet__commission-grid--triple">
            <div class="ambulatory-sheet__line"><span>Флюорография</span><strong>-</strong></div>
            <div class="ambulatory-sheet__line"><span>Диагноз основного заболевания</span>${renderMedicalRecordControl("diagnosisCommission", diagnosis)}</div>
            <div class="ambulatory-sheet__line"><span>Код по МКБ-10</span>${renderMedicalRecordControl("mkb10Commission", mkb10)}</div>
          </div>
          <div class="ambulatory-sheet__footer-note">${escapeHtml(commissionText)}</div>
          <div class="ambulatory-sheet__signature-table">
            <div class="ambulatory-sheet__signature-label">Председатель</div>
            <div class="ambulatory-sheet__signature-sign">(подпись)</div>
            <div class="ambulatory-sheet__signature-name">${escapeHtml(chairmanName)}</div>
            <div class="ambulatory-sheet__signature-label">Члены комиссии</div>
            <div class="ambulatory-sheet__signature-sign">(подпись)</div>
            <div class="ambulatory-sheet__signature-name">${escapeHtml(memberNames)}</div>
          </div>
          <div class="ambulatory-sheet__stamp-line"><span>Печать</span><strong>${escapeHtml(stampStatus)}</strong></div>
        </div>
      </div>

      <div class="ambulatory-sheet__section">
        <div class="ambulatory-sheet__section-title">24. Записи врачей-специалистов</div>
        <div class="ambulatory-sheet__entries ambulatory-sheet__entries--secondary">
          ${renderDoctorEntryCards(data.medicalRecordEditMode ? draft.entries.slice(3, 6) : secondaryEntries, 3)}
        </div>
      </div>
    </form>
  `;
}

async function saveMedicalRecordForm() {
  if (!data.medicalRecordEditMode) return;

  const selectedClient = getSelectedClient();
  const raw = selectedClient?.rawApiClient || {};
  const backendClientId = raw.id || selectedClient?.backendId || selectedClient?.id;
  const form = document.getElementById("ambulatoryCardForm");
  if (!selectedClient || !backendClientId || !form || !window.apiRequest) {
    data.medicalRecordSaveError = "Не удалось определить пациента для сохранения карты";
    renderApp();
    return;
  }

  const formData = new FormData(form);
  const pickValue = (...names) =>
    names.map((name) => getMedicalRecordTextValue(formData, name)).find((value) => value !== null) || null;
  const fullName = splitFullName(formData.get("fullName"));
  const addressText = [
    formData.get("addressSubject"),
    formData.get("addressDistrict"),
    formData.get("addressCity"),
    formData.get("addressLocality"),
    formData.get("addressStreet"),
    formData.get("addressHouse"),
  ]
    .map((value) => String(value || "").trim())
    .filter(Boolean)
    .join(", ");
  const omsPolicy = [formData.get("omsPolicySeries"), formData.get("omsPolicyNumber")]
    .map((value) => String(value || "").trim())
    .filter(Boolean)
    .join(" ");

  const saveButton = document.getElementById("saveMedicalRecordButton");
  if (saveButton) {
    saveButton.disabled = true;
    saveButton.textContent = "Сохранение...";
  }

  try {
    const savedClient = await apiRequest(`/clients/${encodeURIComponent(backendClientId)}`, {
      method: "PUT",
      body: JSON.stringify({
        last_name: fullName.lastName || raw.last_name || "Без фамилии",
        first_name: fullName.firstName || raw.first_name || "Без имени",
        middle_name: fullName.middleName || raw.middle_name || null,
        birth_date: parseRuDateToIso(formData.get("birthDate"), "") || raw.birth_date || "1900-01-01",
        sex: formatMedicalRecordSexForApi(formData.get("sex")) ?? raw.sex ?? null,
        phone: getMedicalRecordTextValue(formData, "phone"),
        email: raw.email || null,
        document_type: getMedicalRecordTextValue(formData, "documentType"),
        document_series: getMedicalRecordTextValue(formData, "documentSeries"),
        document_number: getMedicalRecordTextValue(formData, "documentNumber"),
        document_issued_by: raw.document_issued_by || null,
        document_issued_date: raw.document_issued_date || null,
        snils: getMedicalRecordTextValue(formData, "snils"),
        oms_policy: omsPolicy || null,
        address_text: addressText || null,
        notes: raw.notes || selectedClient.note || null,
        registration_text: addressText || null,
        admission_category: raw.admission_category || null,
        reference_number: raw.reference_number || selectedClient.referenceNumber || null,
        doctor_gynecologist: raw.doctor_gynecologist || null,
        doctor_stomatologist: raw.doctor_stomatologist || null,
        doctor_dermatologist: raw.doctor_dermatologist || null,
        doctor_neurologist: raw.doctor_neurologist || null,
        doctor_surgeon: raw.doctor_surgeon || null,
        doctor_otolaryngologist: raw.doctor_otolaryngologist || null,
        doctor_ophthalmologist: raw.doctor_ophthalmologist || null,
        doctor_therapist: raw.doctor_therapist || null,
        doctor_psychiatrist: raw.doctor_psychiatrist || null,
        doctor_infectionist: raw.doctor_infectionist || null,
        doctor_phthisiatrician: raw.doctor_phthisiatrician || null,
        doctor_uzist: raw.doctor_uzist || null,
        indications: pickValue("dispensaryObservation", "diagnosisMain", "diagnosis"),
        encounter_date_text: raw.encounter_date_text || null,
        card_number: getMedicalRecordTextValue(formData, "cardNumber"),
        journal_number: raw.journal_number || null,
        no_number: raw.no_number || null,
        flg: raw.flg || null,
        profession: getMedicalRecordTextValue(formData, "position"),
        work_place: getMedicalRecordTextValue(formData, "workPlace"),
        mkb10: pickValue("mkb10", "mkb10Factors", "mkb10Commission"),
        real_date_text: raw.real_date_text || null,
        legacy_payload_json: raw.legacy_payload_json || null,
      }),
    });

    const mappedClient = savedClient ? upsertClientInMemory(savedClient) : selectedClient;
    const currentRecord = data.medicalRecords?.[0];
    const medicalRecordPayload = {
      client_id: backendClientId,
      center_id: currentRecord?.center_id ?? null,
      card_number: getMedicalRecordTextValue(formData, "cardNumber"),
      opened_at: parseRuDateToIso(formData.get("openedAt"), "") || null,
      insurance_org: getMedicalRecordTextValue(formData, "insuranceOrg"),
      oms_policy: omsPolicy || null,
      marital_status: getMedicalRecordTextValue(formData, "maritalStatus"),
      education: getMedicalRecordTextValue(formData, "education"),
      employment_status: getMedicalRecordTextValue(formData, "employmentStatus"),
      work_place: getMedicalRecordTextValue(formData, "workPlace"),
      position: getMedicalRecordTextValue(formData, "position"),
      disability: getMedicalRecordTextValue(formData, "disability"),
      blood_group: getMedicalRecordTextValue(formData, "bloodGroup"),
      rh_factor: getMedicalRecordTextValue(formData, "rhFactor"),
      allergies: getMedicalRecordTextValue(formData, "allergies"),
      dispensary_observation: pickValue("dispensaryObservation", "diagnosisMain", "diagnosis"),
      health_group: pickValue("healthGroup", "healthGroupSecondary"),
      diagnosis: pickValue("diagnosisMain", "diagnosisCommission", "diagnosis"),
      mkb10: pickValue("mkb10", "mkb10Factors", "mkb10Commission"),
      notes: getMedicalRecordTextValue(formData, "recordNotes"),
    };

    const savedRecord = await apiRequest(
      currentRecord?.id ? `/medical-records/${encodeURIComponent(currentRecord.id)}` : "/medical-records",
      {
        method: currentRecord?.id ? "PUT" : "POST",
        body: JSON.stringify(medicalRecordPayload),
      },
    );

    const entryRequests = [];
    for (let index = 0; index < 6; index += 1) {
      const doctorName = getMedicalRecordTextValue(formData, `entryDoctorName_${index}`);
      const entryDateValue = String(formData.get(`entryDate_${index}`) || "").trim();
      const complaints = getMedicalRecordTextValue(formData, `entryComplaints_${index}`);
      const anamnesis = getMedicalRecordTextValue(formData, `entryAnamnesis_${index}`);
      const objectiveData = getMedicalRecordTextValue(formData, `entryObjective_${index}`);
      const diagnosis = getMedicalRecordTextValue(formData, `entryDiagnosis_${index}`);
      const mkb10 = getMedicalRecordTextValue(formData, `entryMkb10_${index}`);
      const conclusion = getMedicalRecordTextValue(formData, `entryConclusion_${index}`);
      const doctorRoleId = getMedicalRecordTextValue(formData, `entryDoctorRoleId_${index}`);
      const backendEntryId = getMedicalRecordTextValue(formData, `entryBackendId_${index}`);
      const hasContent = [doctorName, entryDateValue, complaints, anamnesis, objectiveData, diagnosis, mkb10, conclusion].some(Boolean);
      if (!hasContent) continue;

      const payload = {
        medical_record_id: savedRecord.id,
        encounter_id: null,
        doctor_exam_id: null,
        entry_date: parseRuDateToIso(entryDateValue, "") || null,
        doctor_role_id: doctorRoleId,
        doctor_name: doctorName,
        complaints,
        anamnesis,
        objective_data: objectiveData,
        diagnosis,
        mkb10,
        recommendations: conclusion,
        conclusion,
      };

      entryRequests.push(
        apiRequest(
          backendEntryId ? `/medical-records/entries/${encodeURIComponent(backendEntryId)}` : "/medical-records/entries",
          {
            method: backendEntryId ? "PUT" : "POST",
            body: JSON.stringify(payload),
          },
        ),
      );
    }

    if (entryRequests.length) {
      await Promise.all(entryRequests);
    }

    data.medicalRecordEditMode = false;
    data.medicalRecordSaveError = "";
    await loadClientWorkspace(mappedClient || selectedClient);
    renderApp();
    showToast("Амбулаторная карта обновлена");
  } catch (error) {
    data.medicalRecordSaveError = humanizeApiError(error, "Не удалось сохранить амбулаторную карту");
    renderApp();
  } finally {
    if (saveButton) {
      saveButton.disabled = false;
      saveButton.textContent = "Сохранить";
    }
  }
}

async function openAmbulatoryCardForCurrentClient() {
  const selectedClient = getSelectedClient();
  appState.page = "chart";
  persistDemoState();
  renderApp();

  if (selectedClient) {
    await loadClientWorkspace(selectedClient);
  } else if (!data.workflowDataLoading) {
    await loadWorkflowData();
  }

  window.scrollTo({ top: 0, behavior: "auto" });
}

function renderGeneratedDocumentsTable(items = data.generatedDocuments) {
  const documents = Array.isArray(items) ? items : [];
  return `
    <article class="card">
      <h3>Выданные документы</h3>
      ${
        documents.length
          ? `
            <div class="chart-list">
              ${documents
                .map(
                  (item) => {
                    const isDeleted = Boolean(item.fileDeletedAt);
                    const canDeleteXml = !isDeleted && item.backendId && isXmlGeneratedDocument(item);
                    return `
                      <div class="chart-list__row">
                        <div>
                          <strong>${escapeHtml(item.title || item.fileName || "Документ")}</strong>
                          <small>${escapeHtml(formatDateTime(item.createdAt))}</small>
                          <small>${escapeHtml([item.series, item.number].filter(Boolean).join(" ") || item.fileName || "")}</small>
                          ${item.blankNumber ? `<small class="blank-badge">№ бланка: ${escapeHtml(item.blankNumber)}</small>` : ""}
                          ${isDeleted ? `<small class="blank-badge">XML-файл удален${item.fileDeleteReason ? `: ${escapeHtml(item.fileDeleteReason)}` : ""}</small>` : ""}
                        </div>
                        <div class="document-actions">
                          ${isDeleted ? "" : `<button class="ghost-button" data-open-document-id="${escapeHtml(item.id)}">Открыть</button>`}
                          ${canDeleteXml ? `<button class="ghost-button danger-button" data-delete-xml-document-id="${escapeHtml(item.id)}">Удалить XML</button>` : ""}
                        </div>
                      </div>
                    `;
                  },
                )
                .join("")}
            </div>
          `
          : `<p class="muted">Пока нет документов, выданных через backend. Сформируй договор, справку или XML по обращению.</p>`
      }
    </article>
  `;
}

function renderXmlExportDaysPanel() {
  const days = Array.isArray(data.xmlExportDays) ? data.xmlExportDays : [];
  return `
    <article class="card">
      <h3>XML-выгрузка за день</h3>
      ${
        days.length
          ? `
            <div class="chart-list">
              ${days
                .map((day) => {
                  const exportDate = day.date || "";
                  const availableCount = Number(day.available_count || 0);
                  const totalCount = Number(day.total_count || 0);
                  const deletedCount = Number(day.deleted_count || 0);
                  const blankCount = Number(day.blank_count || 0);
                  return `
                    <div class="chart-list__row">
                      <div>
                        <strong>${escapeHtml(formatApiDate(exportDate) || exportDate)}</strong>
                        <small>${escapeHtml(`Выдано бланков: ${blankCount} · XML: ${availableCount} доступно из ${totalCount}`)}</small>
                        ${deletedCount ? `<small class="blank-badge">Удалено: ${escapeHtml(deletedCount)}</small>` : ""}
                      </div>
                      <div class="document-actions">
                        ${
                          blankCount
                            ? `<button class="primary-button" data-build-xml-export-day="${escapeHtml(exportDate)}">Сформировать файл</button>`
                            : ""
                        }
                        ${
                          availableCount
                            ? `<button class="ghost-button" data-download-xml-export-day="${escapeHtml(exportDate)}">Скачать ZIP</button>
                               <button class="ghost-button danger-button" data-delete-xml-export-day="${escapeHtml(exportDate)}">Удалить день</button>`
                            : `<span class="calendar-status calendar-status--done">${blankCount ? "XML ещё не сформирован" : "Файлы удалены"}</span>`
                        }
                      </div>
                    </div>
                  `;
                })
                .join("")}
            </div>
          `
          : `<p class="muted">XML-файлы за дни пока не сформированы.</p>`
      }
    </article>
  `;
}

function renderXmlPage() {
  const xmlDocuments = (data.generatedDocuments || []).filter(
    (item) => isXmlGeneratedDocument(item) && !isSupersededXmlDocument(item),
  );
  return `
    ${renderWorkflowLoadState()}
    <section class="card">
      <h3>XML</h3>
      <p class="muted">Дневные XML-пачки для ручной загрузки на госсайт. «Сформировать файл» собирает XML заново по текущим данным клиентов с выданными за этот день бланками ВУ, ЧОД и ГИМС и сразу отдаёт ZIP: после правки данных и повторной печати справки достаточно нажать кнопку ещё раз.</p>
    </section>
    ${renderXmlExportDaysPanel()}
    ${renderGeneratedDocumentsTable(xmlDocuments)}
  `;
}

function renderDocumentJournalsTable() {
  const journals = Array.isArray(data.documentJournals) ? data.documentJournals : [];
  return `
    <article class="card">
      <h3>Журналы выдачи</h3>
      ${
        journals.length
          ? `
            <div class="chart-list">
              ${journals
                .map(
                  (item) => `
                    <div class="chart-list__row">
                      <div>
                        <strong>${escapeHtml(item.journal_name || item.journal_code)}</strong>
                        <small>${escapeHtml(formatApiDate(item.issued_at))}</small>
                        <small>${escapeHtml([item.series, item.number].filter(Boolean).join(" ") || item.result_text || "")}</small>
                      </div>
                      <span class="calendar-status calendar-status--planned">${escapeHtml(item.journal_code)}</span>
                    </div>
                  `,
                )
                .join("")}
            </div>
          `
          : `<p class="muted">Записей в журналах пока нет. Для водительской справки после генерации создается запись в журнале 344.</p>`
      }
    </article>
  `;
}

function renderSpoiledBlanksTable() {
  const blanks = Array.isArray(data.spoiledBlanks) ? data.spoiledBlanks : [];
  return `
    <article class="card">
      <h3>Испорченные бланки</h3>
      ${
        blanks.length
          ? `
            <div class="chart-list">
              ${blanks
                .map(
                  (item) => `
                    <div class="chart-list__row">
                      <div>
                        <strong>${escapeHtml([item.series, item.number].filter(Boolean).join(" ") || item.number)}</strong>
                        <small>${escapeHtml(formatApiDate(item.spoiled_at))}</small>
                        <small>${escapeHtml(item.reason || "Причина не указана")}</small>
                      </div>
                    </div>
                  `,
                )
                .join("")}
            </div>
          `
          : `<p class="muted">Испорченных бланков пока нет.</p>`
      }
    </article>
  `;
}

function renderPatientConsentsTable() {
  const consents = Array.isArray(data.patientConsents) ? data.patientConsents : [];
  return `
    <article class="card">
      <h3>Согласия пациента</h3>
      ${
        consents.length
          ? `
            <div class="chart-list">
              ${consents
                .map(
                  (item) => `
                    <div class="chart-list__row">
                      <div>
                        <strong>${escapeHtml(item.title || item.consent_type)}</strong>
                        <small>${escapeHtml(formatApiDate(item.signed_at))}</small>
                        ${item.representative_name ? `<small>${escapeHtml(item.representative_name)}</small>` : ""}
                      </div>
                    </div>
                  `,
                )
                .join("")}
            </div>
          `
          : `<p class="muted">Согласий пока нет. Таблица уже есть в базе, интерфейс покажет историю, когда документы начнут сохраняться как согласия.</p>`
      }
    </article>
  `;
}

function renderBlanksPage() {
  // blanks-page.js подключается после app.js и перезаписывает window.renderBlanksPage:
  // до этого момента там лежит эта же функция, поэтому сравниваем ссылки.
  const blanksModuleRenderer = window.renderBlanksPage;
  if (typeof blanksModuleRenderer === "function" && blanksModuleRenderer !== renderBlanksPage) {
    return blanksModuleRenderer();
  }
  return `
    <section class="card">
      <h3>Учёт номерных бланков</h3>
      <p class="muted">Загрузка модуля бланков...</p>
    </section>
  `;
}

function renderDocumentsPageLegacy() {
  const selectedClient = getSelectedClient();
  const activeVisit = selectedClient ? getCurrentVisitForClient(selectedClient.id) : null;
  const visitDocuments = activeVisit ? getDocumentsForVisit(activeVisit.id) : [];

  return `
    ${renderBlanksPage()}
    <section class="card">
      <h3>Документы по обращению</h3>
      ${
        selectedClient && activeVisit
          ? `
            <p class="muted">Клиент: ${escapeHtml(selectedClient.fullName)}. ${escapeHtml(getVisitTitle(activeVisit))}</p>
            <div class="document-actions">
              ${renderGenerateContractButtons()}
              <button class="primary-button" data-generate-document="medical">Медицинская справка</button>
              <button class="ghost-button" data-generate-document="driver">Водительская справка</button>
              <button class="ghost-button" data-generate-document="xml">XML-заготовка</button>
            </div>
          `
          : `<p class="muted">Сначала на главной найди клиента и создай обращение. После этого здесь появится генерация документов по выбранному обращению.</p>`
      }
    </section>
  `;
}

function buildDemoDocumentLegacy(type) {
  const client = getSelectedClient();
  const visit = client ? getCurrentVisitForClient(client.id) : null;
  if (!client || !visit) return "";

  const services = (visit.serviceNames || client.services || []).join(", ") || "услуги не выбраны";
  const amount = Number(visit.amount || 0).toLocaleString("ru-RU");

  if (type === "xml") {
    return `<Visit><Client>${escapeHtml(client.fullName)}</Client><BirthDate>${escapeHtml(client.birthDate)}</BirthDate><Date>${escapeHtml(visit.visitDate)}</Date><Services>${escapeHtml(services)}</Services><Amount>${amount}</Amount></Visit>`;
  }

  const title = type === "driver" ? "Водительская справка" : "Медицинская справка";
  return [
    title,
    "",
    `Клиент: ${client.fullName}`,
    `Дата рождения: ${client.birthDate}`,
    `Документ: ${client.document}`,
    `Обращение: ${visit.visitDate}`,
    `Услуги: ${services}`,
    `Сумма: ${amount} ₽`,
    "",
    "Это демо-предпросмотр. Реальная DOCX/XML-генерация будет выполняться backend-модулем документов.",
  ].join("\n");
}

function openDemoDocumentLegacy(type) {
  const content = buildDemoDocument(type);
  if (!content) {
    showToast("Сначала выбери клиента и обращение");
    return;
  }

  openActionModal(
    "Предпросмотр документа",
    `
      <pre class="document-preview">${escapeHtml(content)}</pre>
      <div class="client-create-actions">
        <button type="button" class="primary-button" id="closeDocumentPreview">ОК</button>
      </div>
    `,
  );

  document.getElementById("closeDocumentPreview")?.addEventListener("click", () => {
    actionModal.classList.add("hidden");
  });
}

function buildDemoDocument(type) {
  const client = getSelectedClient();
  const visit = client ? getCurrentVisitForClient(client.id) : null;
  if (!client || !visit) return "";

  const services = (visit.serviceNames || client.services || []).join(", ") || "услуги не выбраны";
  const amount = Number(visit.amount || 0).toLocaleString("ru-RU");
  const comment = visit.comment ? `Комментарий: ${visit.comment}` : "Комментарий: не указан";

  if (type === "xml") {
    return [
      `<?xml version="1.0" encoding="UTF-8"?>`,
      `<Visit>`,
      `  <Client>${escapeHtml(client.fullName)}</Client>`,
      `  <PatientNumber>${escapeHtml(client.patientNumber ?? client.id)}</PatientNumber>`,
      `  <BirthDate>${escapeHtml(client.birthDate)}</BirthDate>`,
      `  <Document>${escapeHtml(client.document)}</Document>`,
      `  <VisitDate>${escapeHtml(visit.visitDate)}</VisitDate>`,
      `  <Center>${escapeHtml(visit.center || client.center || "")}</Center>`,
      `  <PaymentType>${escapeHtml(visit.paymentType || "")}</PaymentType>`,
      `  <Services>${escapeHtml(services)}</Services>`,
      `  <Amount>${amount}</Amount>`,
      `  <Comment>${escapeHtml(visit.comment || "")}</Comment>`,
      `</Visit>`,
    ].join("\n");
  }

  const title = getDocumentTitle(type).toUpperCase();
  return [
    title,
    "",
    `Пациент: ${client.fullName}`,
    `Дата рождения: ${client.birthDate}`,
    `Телефон: ${client.phone || "не указан"}`,
    `Документ: ${client.document || "не указан"}`,
    `СНИЛС: ${client.snils || "не указан"}`,
    "",
    `Обращение: ${visit.visitDate}`,
    `Центр: ${visit.center || client.center || "не указан"}`,
    `Услуги: ${services}`,
    `Оплата: ${visit.paymentType || "не указана"}`,
    `Сумма: ${amount} ₽`,
    comment,
    "",
    "Заключение: по результатам оформления данные подготовлены для печатной формы.",
    "",
    "М.П.                         Подпись __________________",
  ].join("\n");
}

function getDocumentTitle(type) {
  if (type === "contract") return "Договор на оказание платных медицинских услуг";
  if (type === "driver") return "Водительская справка";
  if (type === "xml") return "XML-файл по обращению";
  if (type === "lmk_title") return "Личная медицинская книжка";
  if (type === "lmk") return "Печать справки";
  if (type === "prof") return "Заключение 29Н";
  if (type === "prof_ambulatory") return "Амбулаторная карта";
  return "Медицинская справка";
}

function getDocumentsForVisit(visitId) {
  ensureVisitsStore();
  const visit = data.visits.find((item) => String(item.id) === String(visitId));
  const encounterId = visit?.backendId ? String(visit.backendId) : null;
  const localDocuments = (data.documents || [])
    .filter((documentItem) => String(documentItem.visitId) === String(visitId))
    .map((documentItem) => ({ ...documentItem, __source: "local" }));
  const backendDocuments = encounterId
    ? (data.generatedDocuments || [])
        .filter((documentItem) => String(documentItem.encounterId || "") === encounterId)
        .map((documentItem) => ({ ...documentItem, __source: "backend" }))
    : [];
  const seen = new Set();

  return [...backendDocuments, ...localDocuments]
    .filter((documentItem) => {
      const key = documentItem.backendId ? `backend-${documentItem.backendId}` : `local-${documentItem.id}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
}

function pickDocumentTemplate(type, visit = null, client = null) {
  const templates = Array.isArray(data.documentTemplates) ? data.documentTemplates : [];
  if (!templates.length) return null;

  const normalizedType = String(type || "").toLowerCase();
  const serviceText = (visit?.serviceNames || []).join(" ").toLowerCase();
  const usableTemplates = templates.filter((template) => !String(template.file_name || template.name || "").includes("_5.docx"));
  const getTemplateFieldTexts = (template) =>
    [template.name, template.code, template.file_name, repairDemoText(template.name || ""), repairDemoText(template.code || ""), repairDemoText(template.file_name || "")]
      .map((value) => String(value || "").toLowerCase())
      .filter(Boolean);
  const normalizeTemplateKey = (value) =>
    String(value || "")
      .toLowerCase()
      .replace(/\.(docx|xml|xlsx|xls)$/i, "")
      .replace(/ё/g, "е")
      .replace(/[c]/g, "с")
      .replace(/[a]/g, "а")
      .replace(/[e]/g, "е")
      .replace(/[o]/g, "о")
      .replace(/[p]/g, "р")
      .replace(/[x]/g, "х")
      .replace(/[b]/g, "в")
      .replace(/[h]/g, "н")
      .replace(/[k]/g, "к")
      .replace(/[m]/g, "м")
      .replace(/[t]/g, "т")
      .replace(/[y]/g, "у")
      .replace(/[._()[\]{}!"'`«»№,:;]+/g, " ")
      .replace(/[-–—+/\\]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  const getTemplateKeys = (template) => getTemplateFieldTexts(template).map(normalizeTemplateKey).filter(Boolean);
  const matchesAny = (template, keywords) => {
    const text = getTemplateFieldTexts(template).join(" ");
    return keywords.some((keyword) => text.includes(keyword));
  };
  const docxTemplates = usableTemplates.filter((template) => template.template_type === "docx");
  const xlsTemplates = usableTemplates
    .filter((template) => ["xlsx", "xls"].includes(template.template_type))
    .sort((left, right) => (right.template_type === "xlsx") - (left.template_type === "xlsx"));
  const xmlTemplates = usableTemplates.filter((template) => template.template_type === "xml");
  const findDocx = (keywords) => docxTemplates.find((template) => matchesAny(template, keywords)) || null;
  const findXls = (keywords) => xlsTemplates.find((template) => matchesAny(template, keywords)) || null;
  const findXml = (keywords) => xmlTemplates.find((template) => matchesAny(template, keywords)) || null;
  const findTemplateByPreferredKeys = (templateList, preferredKeys) => {
    const keys = preferredKeys.map(normalizeTemplateKey).filter(Boolean);
    for (const key of keys) {
      const found = templateList.find((template) => getTemplateKeys(template).some((templateKey) => templateKey === key));
      if (found) return found;
    }
    return null;
  };
  const findTemplateSafely = (templateList, preferredKeys, fallbackKeywords = [], excludedKeywords = []) =>
    findTemplateByPreferredKeys(templateList, preferredKeys) ||
    templateList.find(
      (template) =>
        fallbackKeywords.length &&
        matchesAny(template, fallbackKeywords) &&
        !excludedKeywords.some((keyword) => matchesAny(template, [keyword])),
    ) ||
    null;
  const findDocxSafely = (preferredKeys, fallbackKeywords = [], excludedKeywords = []) =>
    findTemplateSafely(docxTemplates, preferredKeys, fallbackKeywords, excludedKeywords);
  const findNewXls = (preferredKeys) =>
    findTemplateSafely(xlsTemplates, preferredKeys, [], []);
  const findChodXlsTemplate = () => findTemplateSafely(xlsTemplates, [], ["чод"], []);
  const findStandaloneEkgTemplate = () => findDocxSafely(["экг_шаблон", "экг шаблон"], ["экг"], ["спорт"]);
  const getClientSexKey = () => {
    const sex = String(client?.sex || client?.rawApiClient?.sex || client?.gender || client?.rawApiClient?.gender || "").toLowerCase();
    if (/^(f|female|woman|ж|жен|женский)$/.test(sex) || sex.includes("жен")) return "female";
    if (/^(m|male|man|м|муж|мужской)$/.test(sex) || sex.includes("муж")) return "male";
    const patronymic = String(client?.fullName || "").trim().split(/\s+/)[2] || "";
    if (/(вна|чна|ична)$/i.test(patronymic)) return "female";
    if (/(вич|ич)$/i.test(patronymic)) return "male";
    return "";
  };
  const find086Template = () => {
    const sex = getClientSexKey();
    if (sex === "male") {
      return findDocxSafely(["086у.муж_шаблон_2", "086у муж шаблон 2", "086у.муж_шаблон", "086у муж шаблон"], ["086у.муж", "086у муж"], ["жен"]);
    }
    if (sex === "female") {
      return findDocxSafely(["086у.жен_шаблон", "086у жен шаблон", "086у.жен_шаблон_2", "086у жен шаблон 2"], ["086у.жен", "086у жен"], ["муж"]);
    }
    return findDocxSafely(["086у.муж_шаблон_2", "086у.жен_шаблон"], ["086"], []);
  };
  // Бумажная копия СЭМД-196 собрана из тех же бланков 086у, поэтому бланк
  // выбирается по полу так же: у женщин в справке есть строка гинеколога.
  const findSemd196Template = () => {
    const sex = getClientSexKey();
    if (sex === "male") return findDocxSafely(["сэмд-196.муж_шаблон"], ["сэмд-196.муж"], ["жен"]);
    if (sex === "female") return findDocxSafely(["сэмд-196.жен_шаблон"], ["сэмд-196.жен"], ["муж"]);
    return findDocxSafely(["сэмд-196.муж_шаблон", "сэмд-196.жен_шаблон"], ["сэмд"], []);
  };
  const findAmbulatoryExtractTemplate = () =>
    findTemplateSafely(
      xlsTemplates,
      ["выписка из амб карты профа", "выписка из амб карты", "амб карты профа"],
      ["выписка", "амб"],
      [],
    );

  const findProfAmbulatoryTemplate = () =>
    xlsTemplates.find((template) => {
      const key = getTemplateKeys(template).join(" ");
      return (
        key.includes("\u0430\u043c\u0431") &&
        (key.includes("\u043f\u0440\u043e\u0444\u043e\u0441\u043c\u043e\u0442\u0440") || key.includes("\u043a\u0430\u0440\u0442")) &&
        !key.includes("\u0432\u044b\u043f\u0438\u0441\u043a")
      );
    }) || null;

  if (normalizedType === "medical") {
    return findDocxSafely(
      [
        "C\u043f\u0440\u0430\u0432\u043a\u0430_\u043c\u0435\u0434. \u043e\u0441\u043c\u043e\u0442\u0440_\u0448\u0430\u0431\u043b\u043e\u043d",
        "\u0421\u043f\u0440\u0430\u0432\u043a\u0430_\u043c\u0435\u0434. \u043e\u0441\u043c\u043e\u0442\u0440_\u0448\u0430\u0431\u043b\u043e\u043d",
        "\u0421\u043f\u0440\u0430\u0432\u043a\u0430 \u0448\u0430\u0431\u043b\u043e\u043d",
      ],
      ["\u043c\u0435\u0434. \u043e\u0441\u043c\u043e\u0442\u0440", "\u043c\u0435\u0434\u0438\u0446\u0438\u043d\u0441\u043a\u0430\u044f \u043a\u043e\u043c\u0438\u0441\u0441\u0438\u044f"],
      ["086", "095", "070", "072", "082", "13082", "13098", "\u0431\u0430\u0441\u0441\u0435\u0439\u043d", "\u0441\u043f\u043e\u0440\u0442", "\u0433\u0442\u043e"],
    );
  }

  if (normalizedType === "contract") {
    return findDocxSafely(["договор_шаблон_2", "договор шаблон 2"], ["договор"], []) || null;
  }

  if (normalizedType === "xml") {
    if (serviceText.includes("трактор")) return null;
    if (serviceText.includes("чод") || serviceText.includes("охран")) {
      return findTemplateByPreferredKeys(xmlTemplates, ["чод_новый"]);
    }
    return findTemplateByPreferredKeys(xmlTemplates, ["водительская(новая)"]);
  }

  if (normalizedType === "070") return findNewXls(["скк 070 новый формат"]);
  if (normalizedType === "071") return findDocxSafely(["cправка_мед. осмотр_шаблон", "справка_мед. осмотр_шаблон", "справка шаблон"], ["071", "мед. осмотр"]);
  if (normalizedType === "072") return findNewXls(["скк 72 новый формат"]);
  if (normalizedType === "082") return findDocxSafely(["082у_шаблон"], ["082у"], ["13082"]);
  if (normalizedType === "086") return find086Template();
  if (normalizedType === "095") return findDocxSafely(["095у_справка_шаблон"], ["095"], []);
  if (normalizedType === "semt196") return findSemd196Template();
  if (normalizedType === "gsu") return findNewXls(["гс новый формат"]);
  if (normalizedType === "gostaina") return findNewXls(["гт"]);
  if (normalizedType === "psych342") return findXls(["справка_342н_псих_освид", "342", "псих"]);
  if (normalizedType === "ambulatory_extract") return findAmbulatoryExtractTemplate() || findXls(["выписка", "амб"]);
  if (normalizedType === "gto") return findDocxSafely(["гто_шаблон"], ["гто"], []);
  if (normalizedType === "pool") return findDocxSafely(["cправкабассейн_шаблон", "справкабассейн_шаблон"], ["бассейн"], []);
  if (normalizedType === "sport") return findNewXls(["спорт"]);
  if (normalizedType === "ekg") return findStandaloneEkgTemplate();
  if (normalizedType === "lmk_title") {
    return findNewXls(["лмк"]) || findDocxSafely(["лмк_шаблон_2", "лмк шаблон 2"], ["лмк"], ["справка"]);
  }
  if (normalizedType === "lmk") return findDocxSafely(["лмк_справка_шаблон", "лмк справка шаблон"], ["лмк"], ["_2"]);
  if (normalizedType === "gims") {
    return (
      findNewXls(["гимс судна"]) ||
      findTemplateSafely(
        xmlTemplates,
        ["гимс_шаблон_для_загрузки_из_файла", "гимс шаблон для загрузки из файла"],
        ["гимс"],
        [],
      ) || findDocxSafely(["гимс"], ["гимс"], [])
    );
  }
  if (normalizedType === "chod" || normalizedType === "guard") {
    return findChodXlsTemplate() || findTemplateSafely(xmlTemplates, ["чод_новый", "чод"], ["чод"], []);
  }
  if (normalizedType === "prof_ambulatory") {
    return findProfAmbulatoryTemplate() || findDocxSafely(
      ["амб_карты_профосмотр_шаблон", "амб карты профосмотр шаблон", "мед карта профосмотр"],
      ["амб", "мед.карта", "медицинская карта"],
      [],
    );
  }
  if (normalizedType === "prof") return findNewXls(["профосмотр 29н"]);
  if (normalizedType === "marine") return findDocxSafely(["серт морская шаблон"], ["морская", "marine", "seafarer"], ["драг"]);
  if (normalizedType === "13082") return findDocxSafely(["13082"], ["13082"], []);
  if (normalizedType === "13098") return findDocxSafely(["13098"], ["13098"], []);

  if (normalizedType === "driver" || (normalizedType !== "medical" && serviceText.includes("водител"))) {
    return findNewXls(["водительская лицевая"]) || null;
  }

  if (serviceText.includes("082") || serviceText.includes("границ")) return findDocxSafely(["082у_шаблон"], ["082у"], ["13082"]);
  if (serviceText.includes("086")) return find086Template();
  if (serviceText.includes("095")) return findDocxSafely(["095у_справка_шаблон"], ["095"], []);
  if (serviceText.includes("бассейн")) return findDocxSafely(["cправкабассейн_шаблон", "справкабассейн_шаблон"], ["бассейн"], []);
  if (serviceText.includes("070") || serviceText.includes("путевк")) {
    return findNewXls(["скк 070 новый формат"]);
  }
  if (serviceText.includes("гто")) return findDocxSafely(["гто1144_шаблон"], ["гто1144", "1144", "гто"], []);
  if (serviceText.includes("гимс")) return findNewXls(["гимс судна"]) || findDocxSafely(["гимс"], ["гимс"], []);
  if (serviceText.includes("гостайн") || serviceText.includes("гос.тайн")) return findNewXls(["гт"]);
  if (serviceText.includes("342") || serviceText.includes("псих. освид") || serviceText.includes("псих освид")) return findXls(["справка_342н_псих_освид", "342", "псих"]);
  if (serviceText.includes("гсу") || serviceText.includes("госслуж")) return findNewXls(["гс новый формат"]);
  if (serviceText.includes("охран") || serviceText.includes("чод")) return findChodXlsTemplate() || findTemplateSafely(xmlTemplates, ["чод_новый", "чод"], ["чод"], []);
  if (serviceText.includes("трактор")) return findNewXls(["трактор лиц ст"]) || null;
  if (serviceText.includes("спорт")) return findNewXls(["спорт"]);
  if (serviceText.includes("экг")) return findStandaloneEkgTemplate();
  if (serviceText.includes("лмк")) return findDocxSafely(["лмк_справка_шаблон", "лмк_шаблон_2"], ["лмк"], []);
  if (serviceText.includes("профосмотр") || serviceText.includes("29н")) return findNewXls(["профосмотр 29н"]);
  if (serviceText.includes("санатор")) {
    return findNewXls(["скк 72 новый формат"]);
  }
  if (serviceText.includes("морск") || serviceText.includes("marine") || serviceText.includes("seafar")) {
    return findDocxSafely(["серт морская шаблон"], ["морская", "marine", "seafarer"], ["драг"]);
  }

  const haystack = `${normalizedType} ${(visit?.serviceNames || []).join(" ")}`.toLowerCase();
  return (
    docxTemplates.find((template) => haystack && haystack.includes(String(template.name || "").toLowerCase())) ||
    docxTemplates[0] ||
    null
  );
}

// Повторная печать должна ложиться на тот же бланк, поэтому ищем уже выданный
// документ этого типа в обращении. Нужно и меню печати, и самой печати.
function findLatestCertificateDocumentForVisit(certificateType, visit, client = null) {
  if (!visit) return null;
  const template = pickDocumentTemplate(certificateType, visit, client);
  const templateName = String(template?.name || "").toLowerCase();
  const templateFileName = String(template?.file_name || "").toLowerCase();
  return getDocumentsForVisit(visit.id).find((item) => {
    if (template?.id && String(item.templateId || "") === String(template.id)) return true;
    const haystack = `${item.title || ""} ${item.fileName || ""}`.toLowerCase();
    return (templateName && haystack.includes(templateName)) || (templateFileName && haystack.includes(templateFileName));
  }) || null;
}

function getChairmanTemplatePrintType(visit, printKind = "conclusion") {
  const config = getChairmanFormConfigForVisit(visit);
  if (String(printKind || "").endsWith("_certificate")) {
    return String(printKind).replace(/_certificate$/, "");
  }
  const fixedPrintTypes = {
    sport_certificate: "sport",
    pool_certificate: "pool",
    gto_certificate: "gto",
    lmk_title: "lmk_title",
    lmk_certificate: "lmk",
    prof_conclusion: "prof",
    prof_ambulatory_extract: "ambulatory_extract",
    ambulatory_card: "prof_ambulatory",
    prof_ambulatory: "prof_ambulatory",
  };
  if (fixedPrintTypes[printKind]) return fixedPrintTypes[printKind];
  if (config.type === "prof" && printKind === "extract") return "ambulatory_extract";
  return config.printTemplateType || config.templateType;
}

function shouldOpenChairmanResultsPrintMenu(visit) {
  const formType = getChairmanFormConfigForVisit(visit).type;
  return formType === "lmk" || formType === "prof" || CHAIRMAN_CERTIFICATE_PRINT_GROUPS.has(formType);
}

function getChairmanPrintActionForVisit(visit) {
  return {
    label: "Печать",
    kind: shouldOpenChairmanResultsPrintMenu(visit) ? "menu" : "conclusion",
  };
}

const CHAIRMAN_PRINT_BLANK_SERIES = new Map([
  ["lmk_title", "ЛМК"],
  ["prof_conclusion", "29Н"],
  ["prof_ambulatory_extract", "29Н"],
  ["prof_ambulatory", "29Н"],
  ["ambulatory_card", "29Н"],
]);

const CHAIRMAN_CERTIFICATE_PRINT_SERIES = new Map([
  ["pool", "БАСС"],
  ["sport", "СПОРТ"],
  ["gto", "ГТО"],
  ["gostaina", "ГТ"],
  ["gsu", "ГС"],
  ["072", "072у"],
  ["070", "070у"],
  ["082", "082у"],
  ["095", "095у"],
  ["semt196", "СЭМД"],
]);

const CHAIRMAN_CERTIFICATE_PRINT_GROUPS = new Map([
  ["sport", { currentType: "sport", items: [["pool", "Справка для бассейна"], ["sport", "Справка Спорт"], ["gto", "Справка ГТО"]] }],
  ["pool", { currentType: "pool", items: [["pool", "Справка для бассейна"], ["sport", "Справка Спорт"], ["gto", "Справка ГТО"]] }],
  ["gto", { currentType: "gto", items: [["pool", "Справка для бассейна"], ["sport", "Справка Спорт"], ["gto", "Справка ГТО"]] }],
  ["gostaina", { currentType: "gostaina", items: [["gostaina", "ГТ"], ["gsu", "ГС"]] }],
  ["gsu", { currentType: "gsu", items: [["gostaina", "ГТ"], ["gsu", "ГС"]] }],
  ["certificate072", { currentType: "072", items: [["072", "072 у СКК"], ["070", "070у"]] }],
  ["certificate070", { currentType: "070", items: [["072", "072 у СКК"], ["070", "070у"]] }],
  ["certificate082", { currentType: "082", items: [["082", "Справка 082у"]] }],
  ["certificate095", { currentType: "095", items: [["095", "Справка 095у"], ["086", "Справка 086у"], ["semt196", "Справка СЭМД-196"], ["prof_ambulatory", "Амб. карта 25У"]] }],
  ["certificate086", { currentType: "086", items: [["095", "Справка 095у"], ["086", "Справка 086у"], ["semt196", "Справка СЭМД-196"], ["prof_ambulatory", "Амб. карта 25У"]] }],
  ["semt196", { currentType: "semt196", items: [["095", "Справка 095у"], ["086", "Справка 086у"], ["semt196", "Справка СЭМД-196"], ["prof_ambulatory", "Амб. карта 25У"]] }],
]);

function getChairmanCertificatePrintSeries(type, client = null) {
  if (String(type || "").toLowerCase() === "086") return formatCertificate086SeriesForSex({ client });
  return CHAIRMAN_CERTIFICATE_PRINT_SERIES.get(String(type || "").toLowerCase()) || "";
}

function getChairmanBlankSeriesForPrintKind(printKind) {
  return CHAIRMAN_PRINT_BLANK_SERIES.get(String(printKind || "").toLowerCase()) || "";
}

const CHAIRMAN_AUTO_CREATE_BLANK_SERIES = new Set(["29Н", "БАСС", "СПОРТ", "ГТО", "ГТ", "ГС", "072У", "070У", "082У", "086У", "095У", "СЭМД"]);

// Справка ЛМК печатается на чистом листе А4: номерной бланк ей не нужен,
// порядковый номер подставляет бэкенд при генерации документа.
const CHAIRMAN_AUTO_NUMBERED_PRINT_KINDS = new Set([
  "prof_conclusion",
  "prof_ambulatory_extract",
  "prof_ambulatory",
]);

function isChairmanAutoNumberedPrintKind(printKind) {
  return CHAIRMAN_AUTO_NUMBERED_PRINT_KINDS.has(String(printKind || "").toLowerCase());
}

// Печать на чистом листе А4: номерной бланк не запрашивается и не расходуется.
const CHAIRMAN_UNNUMBERED_PRINT_KINDS = new Set(["lmk_certificate"]);

function isChairmanUnnumberedPrintKind(printKind) {
  return CHAIRMAN_UNNUMBERED_PRINT_KINDS.has(String(printKind || "").toLowerCase());
}

function canAutoCreateChairmanBlankSeries(series) {
  return CHAIRMAN_AUTO_CREATE_BLANK_SERIES.has(normalizeBlankSeries(series).toUpperCase());
}

const CHAIRMAN_NUMBERED_CERTIFICATE_SERIES = new Map([
  ["086", "086"],
  ["095", "095"],
]);

function getChairmanNumberedCertificateSeries(printType) {
  return CHAIRMAN_NUMBERED_CERTIFICATE_SERIES.get(String(printType || "").toLowerCase()) || "";
}

// Общая кнопка «Печать» ведёт справки 086у/095у во второе окно печати: там
// выбирают серию и номер бланка. Из окна «Печать результатов» справку вызывают
// именной кнопкой, а серия и номер уже указаны в этом же окне, поэтому второе
// окно с теми же полями не открываем — сразу печатаем справку.
function opensNumberedCertificatePrintWindow(printType, printKind) {
  if (String(printKind || "").endsWith("_certificate")) return false;
  return Boolean(getChairmanNumberedCertificateSeries(printType));
}

const CHAIRMAN_CERTIFICATE_PRINT_FLOWS = new Map([
  ["sport", { preselectedSeries: "40", certificateTypes: ["sport", "gto"], selectedCertificateType: "sport" }],
  ["gto", { preselectedSeries: "40", certificateTypes: ["sport", "gto"], selectedCertificateType: "gto" }],
  ["071", { preselectedSeries: "071у", certificateTypes: ["071"], selectedCertificateType: "071", compactCertificateFlow: true }],
  ["gims", { preselectedSeries: "ГИМС", certificateTypes: ["gims"], selectedCertificateType: "gims", compactCertificateFlow: true }],
]);

function getChairmanCertificatePrintFlowOptions(printType) {
  return CHAIRMAN_CERTIFICATE_PRINT_FLOWS.get(String(printType || "").toLowerCase()) || null;
}

const XLS_PRINT_VARIANTS_BY_DOCUMENT_TYPE = new Map([
  ["070", "070"],
  ["072", "072"],
  ["086", "086"],
  ["pool", "pool"],
  ["sport", "sport"],
  ["gto", "gto"],
  ["gsu", "gsu"],
  ["gostaina", "gostaina"],
  ["gims", "gims"],
  ["lmk_title", "lmk"],
  ["guard", "guard"],
  ["chod", "chod"],
  ["ekg", "ekg"],
  ["ambulatory_extract", "ambulatory_extract"],
  ["prof_ambulatory", "prof_ambulatory"],
]);

function getXlsPrintVariantForDocumentType(type) {
  return XLS_PRINT_VARIANTS_BY_DOCUMENT_TYPE.get(String(type || "").toLowerCase()) || "";
}

function registerGeneratedDocument(result, type, client, visit) {
  const documentItem = {
    id: result.generated_document_id || generateId("document"),
    backendId: result.generated_document_id || null,
    type: result.template_type || type,
    title: result.template_name || getDocumentTitle(type),
    clientId: client.id,
    visitId: visit.id,
    createdAt: new Date().toISOString(),
    content: `Файл сформирован: ${result.output_file_name}`,
    fileName: result.output_file_name,
    downloadUrl: buildGeneratedDocumentUrl(result.output_file_name),
    generatedFields: result.generated_fields || {},
    blankFormId: result.blank_form_id ?? null,
    blankNumber: result.blank_number || "",
  };

  const existingIndex = data.documents.findIndex(
    (item) => documentItem.backendId && String(item.backendId || "") === String(documentItem.backendId),
  );
  if (existingIndex >= 0) {
    data.documents.splice(existingIndex, 1);
  }
  data.documents.unshift(documentItem);
  visit.documentIds = Array.isArray(visit.documentIds) ? visit.documentIds : [];
  if (!visit.documentIds.includes(documentItem.id)) {
    visit.documentIds.unshift(documentItem.id);
  }
  return documentItem;
}

async function refreshDocumentWorkflowState(clientId, encounterId) {
  persistDemoState();
  await loadWorkflowData({
    clientId,
    encounterId,
  });
  if (typeof window.loadBlanksData === "function") {
    await window.loadBlanksData({ force: true });
  }
  // Номер справки строки журнала сервер берёт из неотменённых документов
  // обращения. После печати, списания или освобождения бланка перечитываем его,
  // иначе строка держит номер, полученный до списания.
  await loadDashboardDoctorStatuses(getVisibleDashboardClients());
}

function getAutoGeneratedMedicalDocumentConfig(visit) {
  const serviceText = (Array.isArray(visit?.serviceNames) ? visit.serviceNames : []).join(" ").toLowerCase();
  if (!serviceText) return null;

  if (serviceText.includes("072") || serviceText.includes("санатор")) {
    return {
      toast: "Карта 072 сформирована",
      errorMessage: "Не удалось автоматически сформировать санаторно-курортную карту",
    };
  }

  if (serviceText.includes("070") || serviceText.includes("путевк")) {
    return {
      toast: "Справка 070 сформирована",
      errorMessage: "Не удалось автоматически сформировать справку 070",
    };
  }


  if (serviceText.includes("морск") || serviceText.includes("marine") || serviceText.includes("seafar")) {
    return {
      toast: "Морской сертификат сформирован",
      errorMessage: "Не удалось автоматически сформировать морской сертификат",
    };
  }

  return null;
}

function hasGeneratedTemplateForVisit(visit, template) {
  if (!visit || !template) return false;

  const visitDocuments = getDocumentsForVisit(visit.id);
  return visitDocuments.some((documentItem) => {
    if (template.id && String(documentItem.templateId || "") === String(template.id)) return true;
    const haystack = `${documentItem.title || ""} ${documentItem.fileName || ""}`.toLowerCase();
    return haystack.includes(String(template.file_name || "").toLowerCase()) || haystack.includes(String(template.name || "").toLowerCase());
  });
}

async function createDocumentForVisit(type, client, visit, options = {}) {
  if (!client || !visit) return null;
  await waitForDoctorDirectorySaves();
  if (!data.documentTemplatesLoaded) {
    await loadDocumentTemplatesFromBackend();
  }

  await prepareVisitDoctorExamsForDocuments(client, visit, { visitSynced: Boolean(options.visitSynced) });

  const template = pickDocumentTemplate(type, visit, client);
  if (!template) {
    throw new Error("Не найден подходящий шаблон документа");
  }

  const clientId = client.backendId || client.id;
  const endpoint = options.print ? "/documents/print" : "/documents/generate";
  const payload = {
    template_id: template.id,
    client_id: Number(clientId),
    encounter_id: visit.backendId ? Number(visit.backendId) : null,
  };
  const xlsPrintVariant = getXlsPrintVariantForDocumentType(type);
  if (options.templateCenterName) {
    // Шаблон другого центра сотрудника: договор «Мед-Авто» или «Медилэнд».
    payload.template_center_id = await resolveCenterIdByName(options.templateCenterName);
  }
  if (options.blankFormId) {
    payload.blank_form_id = Number(options.blankFormId);
  }
  if (options.printVariant || xlsPrintVariant) {
    payload.print_variant = options.printVariant || xlsPrintVariant;
  }
  const result = await apiRequest(endpoint, {
    method: "POST",
    body: JSON.stringify(payload),
  });

  const documentItem = registerGeneratedDocument(result, type, client, visit);
  const refresh = refreshDocumentWorkflowState(clientId, visit.backendId || null);
  if (options.deferRefresh) {
    // Печать не ждет, пока перечитаются журнал, бланки и главная: документ открывается
    // сразу, а обновление идет рядом. Ждет его вызвавший, уже после печати.
    documentItem.workflowRefresh = refresh.catch((error) => {
      console.warn("Не удалось обновить данные после печати", error);
    });
    return documentItem;
  }
  await refresh;
  return documentItem;
}

async function printDocumentForVisit(type, client, visit, options = {}) {
  const normalizedType = String(type || "").toLowerCase();
  const printOptions = { ...options };
  const xlsPrintVariant = getXlsPrintVariantForDocumentType(normalizedType);
  if (xlsPrintVariant && !printOptions.printVariant) {
    printOptions.printVariant = xlsPrintVariant;
  }
  const documentItem = await createDocumentForVisit(type, client, visit, { ...printOptions, print: true, deferRefresh: true });
  try {
    documentItem.printOutcome = await printGeneratedDocumentDirectly(documentItem, { targetWindow: options.targetWindow });
  } finally {
    await documentItem.workflowRefresh;
  }
  return documentItem;
}

async function printChairmanDocumentFromExam(examId, options = {}) {
  const targetWindow = options.targetWindow || null;
  const exam = data.doctorExams.find((item) => String(item.id) === String(examId));
  const client = exam
    ? getClientPool().find((item) => String(item.id) === String(exam.clientId))
    : getSelectedClient();
  const visit = exam
    ? data.visits.find((item) => String(item.id) === String(exam.visitId))
    : client
      ? getCurrentVisitForClient(client.id)
      : null;
  if (!client || !visit) {
    showToast("Не удалось подготовить печать из окна председателя");
    return null;
  }

  const printType = getChairmanTemplatePrintType(visit);
  const formInfo = getChairmanFormInfo(visit, client);
  if (formInfo.printMode === "driver-flow") {
    if (targetWindow && !targetWindow.closed) {
      targetWindow.close();
    }
    appState.selectedClientId = client.id;
    appState.activeVisitId = visit.id;
    persistDemoState();
    window.closeSportCard?.();
    await openDriverPrintFlow({ client, visit });
    return null;
  }

  const numberedCertificateSeries = getChairmanNumberedCertificateSeries(printType);
  const certificatePrintFlowOptions = getChairmanCertificatePrintFlowOptions(printType);
  if (numberedCertificateSeries || certificatePrintFlowOptions) {
    if (targetWindow && !targetWindow.closed) {
      targetWindow.close();
    }
    window.closeSportCard?.();
    await openDriverPrintFlow({
      client,
      visit,
      ...(certificatePrintFlowOptions || {}),
      ...(numberedCertificateSeries
        ? {
            preselectedSeries: numberedCertificateSeries,
            selectedCertificateType: printType || "",
            legacyCertificateFlow: true,
          }
        : {}),
    });
    return null;
  }

  if (!printType) {
    showToast("Не найден шаблон для печати");
    return null;
  }

  try {
    const directPrintType = printType === "driver" ? "medical" : printType;
    const documentItem = await printDocumentForVisit(directPrintType, client, visit, { targetWindow });
    window.closeSportCard?.();
    if (documentItem?.printOutcome === "opened") {
      showOpenedToast(documentItem, `Документ открыт: ${documentItem?.title || "документ"}`);
    }
    return documentItem;
  } catch (error) {
    if (targetWindow && !targetWindow.closed) {
      targetWindow.close();
    }
    console.error(error);
    showToast(humanizeApiError(error, "Не удалось открыть шаблон"));
    return null;
  }
}

async function openPrintFlowForVisit(client, visit) {
  if (!client || !visit) {
    showToast("Не удалось подготовить печать");
    return;
  }

  const formInfo = getChairmanFormInfo(visit, client);
  if (formInfo.printMode === "driver-flow") {
    appState.selectedClientId = client.id;
    appState.activeVisitId = visit.id;
    persistDemoState();
    await openDriverPrintFlow({ client, visit });
    return;
  }

  await loadDoctorExamsForClient(client, visit);
  appState.selectedClientId = client.id;
  appState.activeVisitId = visit.id;
  persistDemoState();
  openDoctorExamCard({
    clientId: client.id,
    visitId: visit.id,
    doctorRoleId: "chairman",
  });
}

async function createDemoDocument(type, options = {}) {
  ensureVisitsStore();
  const client = getSelectedClient();
  const visit = client ? getCurrentVisitForClient(client.id) : null;
  return createDocumentForVisit(type, client, visit, options);
}

function normalizeBlankSeries(series) {
  return String(series ?? "").trim();
}

// Серия 086у подписывается полом ("086у (М)"), а в разделе «Бланки» она
// заведена без пометки. Сравниваем серии по общему ключу, иначе выбранная
// в окне председателя серия не совпадает со свободной серией бланков.
function getBlankSeriesMatchKey(series) {
  return normalizeBlankSeries(series)
    .toLowerCase()
    .replace(/\s*\([мж]\)$/, "")
    .trim();
}

const DRIVER_PRINT_SERIES_STORAGE_KEY = "driverPrint.lastSeries";
const DRIVER_PRINT_VARIANTS = [
  { id: "driver_front", label: "Печатать лицевую часть", errorLabel: "лицевую сторону водительской справки" },
  { id: "driver_back", label: "Печатать оборот", errorLabel: "оборот водительской справки" },
  { id: "tractor_front", label: "Лицевая трактора", errorLabel: "лицевую сторону тракторной справки" },
  { id: "tractor_back", label: "Оборот трактора", errorLabel: "оборот тракторной справки" },
];
const DRIVER_FRONT_TEMPLATE_FILE_NAME = "водительская лицевая.xls";
const DRIVER_BACK_TEMPLATE_FILE_NAME = "водительская обратн ст.xls";
const TRACTOR_FRONT_TEMPLATE_FILE_NAME = "трактор лиц ст.xls";
const TRACTOR_BACK_TEMPLATE_FILE_NAME = "трактор об ст.xls";

function findDocumentTemplateByExactFileName(fileName) {
  const expectedName = String(fileName || "").trim().toLowerCase();
  return (Array.isArray(data.documentTemplates) ? data.documentTemplates : []).find(
    (template) => String(template.file_name || "").trim().toLowerCase() === expectedName,
  ) || null;
}

const PREENTERED_BLANK_SERIES = ["40", "4026", "ЛМК", "ГИМС"];
const PREENTERED_BLANK_SERIES_SET = new Set(PREENTERED_BLANK_SERIES.map((item) => item.toLowerCase()));
const CERTIFICATE_PRINT_SERIES_OPTIONS = [
  "070У",
  "071У",
  "072У",
  "082У",
  "086У",
  "095У",
  "001 ГСУ",
  "989Н",
  "342Н",
  "ГТО",
  "БАСС",
  "СПОРТ",
  "ЭКГ",
  "ЭКГР",
  "ЭКГН",
  "ЛМК",
  "ГИМС",
  "4026",
  "29Н",
  "ДРАГ",
  "МОРСКАЯ",
  "13082",
  "13098",
];
const CERTIFICATE_PRINT_SERIES_OPTION_SET = new Set(CERTIFICATE_PRINT_SERIES_OPTIONS.map((item) => item.toLowerCase()));
const CERTIFICATE_PRINT_SERIES_TO_TYPE = new Map([
  ["070", "070"],
  ["070у", "070"],
  ["071", "071"],
  ["071у", "071"],
  ["072", "072"],
  ["072у", "072"],
  ["082", "082"],
  ["082у", "082"],
  ["086", "086"],
  ["086у", "086"],
  ["095", "095"],
  ["095у", "095"],
  ["001", "gsu"],
  ["001 гсу", "gsu"],
  ["гсу", "gsu"],
  ["989", "gostaina"],
  ["989н", "gostaina"],
  ["гостайна", "gostaina"],
  ["гос.тайна", "gostaina"],
  ["342", "psych342"],
  ["342н", "psych342"],
  ["псих освид", "psych342"],
  ["псих. освид", "psych342"],
  ["гто", "gto"],
  ["гт", "gto"],
  ["1144", "gto"],
  ["басс", "pool"],
  ["бс", "pool"],
  ["бассейн", "pool"],
  ["спорт", "sport"],
  ["спорт экг", "sport"],
  ["экг", "ekg"],
  ["ээг", "ekg"],
  ["экгр", "ekg"],
  ["экгн", "ekg"],
  ["лмк", "lmk"],
  ["гимс", "gims"],
  ["4026", "chod"],
  ["4027", "chod"],
  ["чод", "chod"],
  ["охран", "guard"],
  ["охрана", "guard"],
  ["29н", "prof"],
  ["проф", "prof"],
  ["морская", "marine"],
  ["морск", "marine"],
  ["13082", "13082"],
  ["13098", "13098"],
]);
const CERTIFICATE_PRINT_TYPE_LABELS = {
  "070": "070у",
  "071": "071у",
  "072": "072 у СКК",
  "082": "Справка 082У",
  "086": "Справка 086У",
  "095": "Справка 095У",
  gsu: "ГС",
  gostaina: "ГТ",
  psych342: "Справка 342н",
  gto: "Справка ГТО",
  pool: "Справка в бассейн",
  sport: "СПОРТ",
  ekg: "ЭКГ",
  lmk: "ЛМК",
  gims: "ГИМС",
  chod: "Справка ЧОД",
  guard: "Справка охрана",
  prof: "Заключение 29Н",
  marine: "Морская справка",
  "13082": "13082",
  "13098": "13098",
};
const BLANK_TYPE_DRIVER_MEDICAL_CERTIFICATE = "driver_medical_certificate";
const BLANK_TYPE_GIMS_MEDICAL_CERTIFICATE = "gims_medical_certificate";
const BLANK_TYPE_TRACTOR_MEDICAL_CERTIFICATE = "tractor_medical_certificate";
const BLANK_TYPE_GUARD_MEDICAL_CERTIFICATE = "guard_medical_certificate";
const BLANK_TYPE_LMK_MEDICAL_CERTIFICATE = "lmk_medical_certificate";

const SERVICE_SERIES_OVERRIDES = new Map([
  ["водительская после лишения", "ВУ после лишения"],
  ["071у", "071у"],
  ["070у", "070у"],
  ["072 у скк", "072 у СКК"],
  ["гс", "ГС"],
  ["гт", "ГТ"],
  ["гимс", "ГИМС"],
  ["профосмотр", "29Н"],
  ["первичный профосмотр 29н", "Проф"],
  ["санаторно-курортная карта", "072 у СКК"],
  ["санаторно-курортная карта 072у", "072 у СКК"],
  ["справка для получения путевки 070у", "070у"],
  ["справка 001 гсу для работы на госслужбе", "ГС"],
  ["справка формы 001 гсу", "ГС"],
  ["справка 002 чод (для охраны)", "002 (чод)"],
  ["справка в бассейн", "БАСС"],
  ["справка для посещения бассейна", "БАСС"],
  ["справка выезжающих за границу 082у", "082у"],
  ["справка для выезжающих за границу 082у", "082у"],
  ["справка гостайна, форма 989н", "ГТ"],
  ["справка для работы с гостайной формы 989н", "ГТ"],
  ["справка 342н (псих. освид.)", "342н псих осв"],
  ["справка гто 1144", "ГТО"],
  ["справка гто", "ГТО"],
  ["справка для поступления 086у", "086у"],
  ["справка формы 086у", "086у"],
  ["086", "086у"],
  ["086у", "086у"],
  ["справка по форме 095у", "095у"],
  ["справка 095/у о временной нетрудоспособности", "095у"],
  ["095у", "095у"],
  ["095", "095у"],
  ["справка для участия в соревнованиях", "СПОРТ"],
  ["справка спорт + экг", "СПОРТ"],
  ["спорт", "СПОРТ"],
  ["электрокардиография (экг)", "ЭКГ"],
  ["капельное введение лекарственных средств", "КАПЕЛЬНИЦА"],
  ["капельница", "КАПЕЛЬНИЦА"],
  ["лмк справка", "ЛМК"],
  ["морская медицинская комиссия", "МОРСКАЯ"],
  ["справка по форме сэмд-196", "СЭМД"],
  ["справка по форме сэмд-196 без флг", "СЭМД"],
  ["справка по форме сэмд-196 с флг", "СЭМД"],
  ["сэмд-196", "СЭМД"],
  ["сэмт-196", "СЭМД"],
  ["сэмт 196", "СЭМД"],
  ["сэмт-196 без флг", "СЭМД"],
  ["сэмт-196 с флг", "СЭМД"],
  ["флюорография", "ФЛГ"],
  ["узи брюшной полости", "УЗИ ОБП"],
  ["узи молочных желез", "УЗИ МЖ"],
  ["узи предстательной железы", "УЗИ ПЖ"],
  ["экг без расшифровки", "ЭКГ"],
  ["экг при нагрузке с расшифровкой", "ЭКГ-Н"],
  ["экг с расшифровкой", "ЭКГ-Р"],
]);
const SERVICE_ABBREVIATION_BY_LEGACY_ID = new Map([
  [2, "ГС"],
  [3, "бассейн"],
  [4, "ГТО"],
  [5, "спорт"],
  [7, "071у"],
  [8, "ВУ (водительская)"],
  [10, "082у"],
  [11, "ГТ"],
  [16, "Проф"],
  [18, "ЛМК-Н"],
  [19, "ЛМК-ПР"],
  [24, "072 у СКК"],
  [29, "ВУ (водительская)"],
  [30, "095у"],
  [31, "070у"],
  [37, "гимс"],
  [38, "Морская"],
  [40, "342н псих осв"],
  [42, "ЛМК справка"],
  [43, "СЭМД"],
  [44, "СЭМД"],
  [45, "ФЛГ"],
]);

function getStoredDriverPrintSeries() {
  try {
    return normalizeBlankSeries(window.localStorage?.getItem(DRIVER_PRINT_SERIES_STORAGE_KEY));
  } catch (error) {
    console.warn("Не удалось прочитать последнюю серию бланка", error);
    return "";
  }
}

function setStoredDriverPrintSeries(series) {
  const normalized = normalizeBlankSeries(series);
  try {
    if (normalized) {
      window.localStorage?.setItem(DRIVER_PRINT_SERIES_STORAGE_KEY, normalized);
    } else {
      window.localStorage?.removeItem(DRIVER_PRINT_SERIES_STORAGE_KEY);
    }
  } catch (error) {
    console.warn("Не удалось сохранить последнюю серию бланка", error);
  }
}

function getDriverPrintCertificateType(series) {
  const normalized = normalizeBlankSeries(series).toLowerCase();
  if (CERTIFICATE_PRINT_SERIES_TO_TYPE.has(normalized)) return CERTIFICATE_PRINT_SERIES_TO_TYPE.get(normalized);
  if (/^0?70у?$/.test(normalized)) return "070";
  if (/^0?71у?$/.test(normalized)) return "071";
  if (/^0?72у?$/.test(normalized)) return "072";
  if (/^0?82у?$/.test(normalized)) return "082";
  if (/^0?86у?(?:\s*\([мж]\))?$/.test(normalized)) return "086";
  if (/^0?95у?$/.test(normalized)) return "095";
  if (normalized.includes("гсу") || normalized.includes("001")) return "gsu";
  if (normalized.includes("гостайн") || normalized.includes("гос.тайн") || normalized.includes("989")) return "gostaina";
  if (normalized.includes("342") || normalized.includes("псих освид") || normalized.includes("псих. освид")) return "psych342";
  if (normalized.includes("гто") || normalized.includes("1144")) return "gto";
  if (normalized.includes("басс")) return "pool";
  if (normalized.includes("спорт")) return "sport";
  if (normalized.includes("экг")) return "ekg";
  if (normalized.includes("лмк")) return "lmk";
  if (normalized.includes("гимс")) return "gims";
  // СЭМД-196 (серия СЭМД, в старых записях СЭНД) — справка на бумаге с автономером: в окне ВУ её серии не место.
  if (normalized.includes("сэнд") || normalized.includes("сэмд")) return "semt196";
  if (normalized.includes("4026") || normalized.includes("чод")) return "chod";
  if (normalized.includes("охран")) return "guard";
  if (normalized.includes("29н") || normalized.includes("проф")) return "prof";
  if (normalized.includes("морск") || normalized.includes("marine") || normalized.includes("seafar")) return "marine";
  if (normalized === "13082" || normalized === "13098") return normalized;
  return "";
}

function getBlankTypeForCertificatePrintType(type) {
  const normalizedType = String(type || "").toLowerCase();
  if (normalizedType === "071") return BLANK_TYPE_TRACTOR_MEDICAL_CERTIFICATE;
  if (normalizedType === "gims") return BLANK_TYPE_GIMS_MEDICAL_CERTIFICATE;
  if (normalizedType === "guard" || normalizedType === "chod") return BLANK_TYPE_GUARD_MEDICAL_CERTIFICATE;
  if (normalizedType === "lmk") return BLANK_TYPE_LMK_MEDICAL_CERTIFICATE;
  return "";
}

function resolveDriverPrintBlankType(options = {}) {
  const candidates = [
    options.selectedCertificateType,
    getDriverPrintCertificateType(options.selectedSeries),
    ...(Array.isArray(options.certificateTypes) ? options.certificateTypes : []),
  ];
  for (const candidate of candidates) {
    const blankType = getBlankTypeForCertificatePrintType(candidate);
    if (blankType) return blankType;
  }
  return options.template?.blank_type || BLANK_TYPE_DRIVER_MEDICAL_CERTIFICATE;
}

function getCertificatePrintTypeLabel(type) {
  return CERTIFICATE_PRINT_TYPE_LABELS[String(type || "").toLowerCase()] || "Печать документа";
}

function isCertificatePrintSeries(series) {
  return Boolean(getDriverPrintCertificateType(series));
}

function isNumberedCertificatePrintType(type) {
  return new Set(["086", "095"]).has(String(type || "").toLowerCase());
}

function isNumberedCertificatePrintSeries(series) {
  return isNumberedCertificatePrintType(getDriverPrintCertificateType(series));
}

function getNumberedCertificateLookupSeriesForType(type) {
  const normalizedType = String(type || "").toLowerCase();
  if (normalizedType === "086") return `086${String.fromCharCode(1059)}`;
  if (normalizedType === "095") return `095${String.fromCharCode(1059)}`;
  return "";
}

function getNumberedCertificateDisplaySeries(series, certificateType = "", client = null) {
  const normalizedSeries = normalizeBlankSeries(series);
  const normalizedType = String(certificateType || getDriverPrintCertificateType(series) || "").toLowerCase();
  const seriesType = getDriverPrintCertificateType(normalizedSeries);
  if (normalizedType === "086" && seriesType === "086") {
    return client ? formatCertificate086SeriesForSex({ client }) : "086у";
  }
  if (normalizedType === "095" && seriesType === "095") return "095у";
  return normalizedSeries;
}

function resolveNumberedCertificateLookupSeries(selectedSeries, certificateType, seriesOptions = []) {
  const normalizedSelected = normalizeBlankSeries(selectedSeries).toLowerCase();
  const normalizedType = String(certificateType || "").toLowerCase();
  const options = (Array.isArray(seriesOptions) ? seriesOptions : [])
    .map((item) => normalizeBlankSeries(item?.series || item))
    .filter(Boolean);

  const selectedSeriesType = getDriverPrintCertificateType(normalizedSelected);
  if (isNumberedCertificatePrintType(normalizedType) && selectedSeriesType === normalizedType) {
    const marker = normalizedType === "086" ? "086" : "095";
    const matching = options.find((series) => {
      const normalizedSeries = series.toLowerCase();
      return normalizedSeries.includes(marker) && normalizedSeries !== marker;
    });
    if (matching) return matching;
    return getNumberedCertificateLookupSeriesForType(normalizedType);
  }

  const exact = options.find((series) => series.toLowerCase() === normalizedSelected);
  if (exact) return exact;

  return normalizeBlankSeries(selectedSeries);
}

function isPreenteredBlankSeries(series) {
  return PREENTERED_BLANK_SERIES_SET.has(normalizeBlankSeries(series).toLowerCase());
}

// Бланки ГИМС всегда типографские и заводятся партией в разделе «Бланки», а у
// партии может быть любая серия (40, ГМ и т.д.). Номер такой серии берём из
// заведённого диапазона, а не выдаём автоматически.
function isPreenteredBlankFlow(series, blankType) {
  return blankType === BLANK_TYPE_GIMS_MEDICAL_CERTIFICATE || isPreenteredBlankSeries(series);
}

// ВУ печатается на строгом типографском бланке: его номер берём только из
// заведённой партии. Автономер получают справки на обычной бумаге (ГТО, 095у,
// спорт и др.), а серия, которая не называет справку, например «41», ею не
// является: без партии она даёт ошибку, а не новый «выданный» номер.
function isStrictDriverBlankSeries(series, blankType) {
  if (blankType !== BLANK_TYPE_DRIVER_MEDICAL_CERTIFICATE) return false;
  const normalized = normalizeBlankSeries(series);
  // Типографская партия может быть заведена без серии: это тоже строгие бланки.
  if (!normalized) return true;
  return (
    !getDriverPrintCertificateType(normalized) &&
    !CERTIFICATE_PRINT_SERIES_OPTION_SET.has(normalized.toLowerCase()) &&
    !canAutoCreateChairmanBlankSeries(normalized)
  );
}

// Номер берётся из заведённой партии, а автоматически не выдаётся.
function isStockNumberedFlow(series, blankType) {
  return isPreenteredBlankFlow(series, blankType) || isStrictDriverBlankSeries(series, blankType);
}

function buildServiceSeriesAbbreviation(service, options = {}) {
  const name = String(service?.name || "").trim();
  const normalizedName = name.toLowerCase();
  if (!name) return "";
  // id — номер записи текущей БД, он может совпасть с ID другой старой услуги.
  const legacyId = Number(service?.legacySourceId ?? service?.legacy_source_id);
  if (SERVICE_ABBREVIATION_BY_LEGACY_ID.has(legacyId)) {
    const abbreviation = SERVICE_ABBREVIATION_BY_LEGACY_ID.get(legacyId);
    return abbreviation === "086у" ? formatCertificate086SeriesForSex(options) : abbreviation;
  }
  if (SERVICE_SERIES_OVERRIDES.has(normalizedName)) {
    const series = SERVICE_SERIES_OVERRIDES.get(normalizedName);
    return series === "086у" ? formatCertificate086SeriesForSex(options) : series;
  }

  const words = name
    .replace(/[()]/g, " ")
    .split(/[\s,./+-]+/)
    .map((word) => word.trim())
    .filter((word) => word && !["для", "при", "без", "с", "на", "по", "форма", "форме", "врача"].includes(word.toLowerCase()));
  const important = words.filter((word) => /\d/.test(word) || word.length > 2).slice(0, 3);
  const source = important.length ? important : words.slice(0, 2);
  return source
    .map((word) => (/\d/.test(word) ? word.toUpperCase() : word.slice(0, 3).toUpperCase()))
    .join(" ")
    .trim();
}

// Подпись услуги в окне клиента и в столбце на главной. Серия СЭМД общая для обеих
// справок СЭМД-196: она уходит в бланки и выбор серии, а в подписи указываем ФЛГ.
// До декабря 2026 серия называлась «СЭНД» (опечатка); старые номера так и остались.
function buildServiceChipLabel(service, options = {}) {
  const series = buildServiceSeriesAbbreviation(service, options);
  if (series !== "СЭМД") return series;
  const name = String(service?.name || "");
  if (/без\s+флг/i.test(name)) return "СЭМД без ФЛГ";
  if (/с\s+флг/i.test(name)) return "СЭМД с ФЛГ";
  return series;
}

function getAutoServiceSeriesOptions() {
  const source = Array.isArray(data.serverServices) && data.serverServices.length ? data.serverServices : structuredServices;
  return (Array.isArray(source) ? source : [])
    .filter((service) => service?.isActive !== false)
    .map(buildServiceSeriesAbbreviation)
    .filter((series) => series && !isPreenteredBlankSeries(series));
}

function getDriverPrintSeriesPickerOptions(seriesOptions = [], { includeSuggestedSeries = true } = {}) {
  const ordered = includeSuggestedSeries ? [...CERTIFICATE_PRINT_SERIES_OPTIONS] : [];
  (Array.isArray(seriesOptions) ? seriesOptions : []).forEach((item) => {
    const series = normalizeBlankSeries(item?.series);
    if (!series) {
      if (!includeSuggestedSeries) ordered.push("");
      return;
    }
    if (includeSuggestedSeries && !CERTIFICATE_PRINT_SERIES_OPTION_SET.has(series.toLowerCase())) return;
    ordered.push(series);
  });

  return ordered.filter((series, index, list) => list.findIndex((item) => item.toLowerCase() === series.toLowerCase()) === index);
}

function closeDriverPrintSeriesPicker() {
  document.querySelector("[data-driver-series-picker]")?.remove();
}

function openDriverPrintSeriesPicker({ value, options, onSelect, onlyListed = false, allowEmpty = false }) {
  closeDriverPrintSeriesPicker();

  let selectedValue = allowEmpty ? normalizeBlankSeries(value) : normalizeBlankSeries(value) || options[0] || "";
  const displaySeries = (series) => series || "Без серии";
  const overlay = document.createElement("div");
  overlay.className = "driver-series-picker";
  overlay.dataset.driverSeriesPicker = "true";
  overlay.innerHTML = `
    <div class="driver-series-picker__panel" role="dialog" aria-modal="true" aria-label="Выбор серии">
      <div class="driver-series-picker__head">
        <strong>Введите строку или выберите из имеющихся</strong>
        <button type="button" class="driver-series-picker__close" data-driver-series-close aria-label="Закрыть">×</button>
      </div>
      <div class="driver-series-picker__top">
        <input class="driver-series-picker__search" data-driver-series-search value="" placeholder="${escapeHtml(displaySeries(selectedValue))}" />
        <button type="button" class="driver-series-picker__ok" data-driver-series-ok>OK</button>
      </div>
      <div class="driver-series-picker__list" data-driver-series-list></div>
      <div class="driver-series-picker__selected" data-driver-series-selected>${escapeHtml(displaySeries(selectedValue))}</div>
    </div>
  `;

  const panel = overlay.querySelector(".driver-series-picker__panel");
  const searchInput = overlay.querySelector("[data-driver-series-search]");
  const listNode = overlay.querySelector("[data-driver-series-list]");
  const selectedNode = overlay.querySelector("[data-driver-series-selected]");

  const applySelection = () => {
    const raw = normalizeBlankSeries(selectedValue || searchInput?.value);
    const chosen = allowEmpty && raw.toLowerCase() === "без серии" ? "" : raw;
    const listed = options.find((item) => item.toLowerCase() === chosen.toLowerCase());
    if (onlyListed && listed === undefined) {
      if (selectedNode) selectedNode.textContent = "Выберите серию из списка заведённых бланков";
      return;
    }
    onSelect(listed ?? chosen);
    closeDriverPrintSeriesPicker();
  };

  const renderList = () => {
    const query = normalizeBlankSeries(searchInput?.value).toLowerCase();
    const visibleOptions = options.filter((item) => !query || displaySeries(item).toLowerCase().includes(query));
    listNode.innerHTML = visibleOptions
      .map(
        (item) => `
          <button type="button" class="driver-series-picker__item${item.toLowerCase() === selectedValue.toLowerCase() ? " driver-series-picker__item--active" : ""}" data-driver-series-value="${escapeHtml(item)}">
            ${escapeHtml(displaySeries(item))}
          </button>
        `,
      )
      .join("");

    listNode.querySelectorAll("[data-driver-series-value]").forEach((button) => {
      button.addEventListener("click", () => {
        selectedValue = normalizeBlankSeries(button.dataset.driverSeriesValue);
        if (searchInput) searchInput.value = "";
        if (selectedNode) selectedNode.textContent = displaySeries(selectedValue);
        renderList();
      });
      button.addEventListener("dblclick", applySelection);
    });
  };

  overlay.addEventListener("mousedown", (event) => {
    if (!panel?.contains(event.target)) {
      closeDriverPrintSeriesPicker();
    }
  });
  overlay.querySelector("[data-driver-series-close]")?.addEventListener("click", closeDriverPrintSeriesPicker);
  overlay.querySelector("[data-driver-series-ok]")?.addEventListener("click", applySelection);
  searchInput?.addEventListener("input", () => {
    selectedValue = normalizeBlankSeries(searchInput.value);
    if (selectedNode) selectedNode.textContent = selectedValue;
    renderList();
  });
  searchInput?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      applySelection();
    }
    if (event.key === "Escape") {
      event.preventDefault();
      closeDriverPrintSeriesPicker();
    }
  });

  document.body.appendChild(overlay);
  renderList();
  searchInput?.focus();
  searchInput?.select();
}

function buildBlankSeriesLabel(item) {
  const seriesLabel = normalizeBlankSeries(item?.series) || "без серии";
  const nextLabel = item?.next_full_number ? `, следующий: ${item.next_full_number}` : "";
  return `${seriesLabel} (${Number(item?.free_count || 0)} шт.${nextLabel})`;
}

function getDriverPrintBlankParts(blank, selectedSeries) {
  const series = normalizeBlankSeries(blank?.series) || normalizeBlankSeries(selectedSeries);
  const fullNumber = String(blank?.full_number || "").trim();
  const number = series && fullNumber.startsWith(series)
    ? fullNumber.slice(series.length).trim()
    : fullNumber;
  return {
    series,
    number,
    fullNumber,
  };
}

function normalizeDriverPrintBlank(blank) {
  if (!blank || typeof blank !== "object") return blank;
  return {
    ...blank,
    id: blank.id ?? blank.next_form_id ?? blank.form_id ?? null,
    full_number: blank.full_number || blank.next_full_number || "",
    series: normalizeBlankSeries(blank.series),
  };
}

// Агент скачал документ, но не подтвердил печать (printOutcome "pending"): лист может выйти позже.
// Если оператор вставит следующий бланк, пока задание висит в очереди Windows, документ выйдет на нем.
function renderUnconfirmedPrintWarning(printOutcome) {
  if (printOutcome !== "pending") return "";
  return `
    <div class="print-unconfirmed" role="alert">
      <strong>Агент не подтвердил печать.</strong>
      <p>Лист мог еще не выйти. Если его нет, откройте очередь печати Windows на этом ПК и удалите задание, прежде чем нажимать «Нет» и вставлять следующий бланк: иначе документ напечатается на нем.</p>
    </div>`;
}

function renderDriverPrintResultPrompt({ printedDocument, printMessage, printOutcome = "" }) {
  return `
    <div class="print-result">
      ${renderUnconfirmedPrintWarning(printOutcome)}
      <div class="print-result__summary">
        <div class="print-result__icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9V3h12v6"/><rect x="3" y="9" width="18" height="8" rx="2"/><path d="M6 14h12v7H6z"/><path d="M9 17.5h6"/></svg></div>
        <div class="print-result__summary-text">
          <strong>${escapeHtml(printedDocument?.title || "Водительская справка")}</strong>
          <p>${escapeHtml(printMessage || "Документ открыт для печати.")}</p>
        </div>
      </div>
      <p class="print-result__hint">
        После печати подтвердите результат. Если бланк испорчен, мы сразу спишем его и подберем следующий номер.
      </p>
      <div class="print-result__steps">
        <div class="print-result__steps-title">Двусторонняя печать</div>
        <ol>
          <li>Достаньте стопку распечатанных страниц из выходного лотка.</li>
          <li>Положите ее в лоток 1, не меняя ориентацию.</li>
          <li>Нажмите «Да», если бланк напечатан нормально.</li>
        </ol>
      </div>
      <div class="print-result__actions">
        <button type="button" class="ghost-button print-result__button print-result__button--danger" id="driverPrintFailed">Нет, бланк испорчен</button>
        <button type="button" class="primary-button print-result__button" id="driverPrintSuccess">Да, все нормально</button>
      </div>
    </div>
  `;
}

function isFrontDriverPrintVariant(variantId) {
  return variantId === "driver_front" || variantId === "tractor_front";
}

// Тракторная справка печатается в том же окне, что водительская, но это другой
// документ: свой бланк и своя выгрузка. МИАЦ принимает XML только по водительской.
function isTractorPrintVariant(variantId) {
  return String(variantId || "").startsWith("tractor");
}

function renderDriverFrontCheckPrompt(printOutcome = "") {
  return `
    ${renderUnconfirmedPrintWarning(printOutcome)}
    <div class="driver-front-check">
      <div class="driver-front-check__icon">?</div>
      <div class="driver-front-check__text">
        <p>Лицевая сторона напечатана нормально.</p>
        <p>Нажмите "Да", чтобы подтвердить лицевую сторону.</p>
        <p>Оборот печатается отдельно кнопкой "Печатать оборот".</p>
        <p>Нажмите "Нет" если бланк испорчен.</p>
      </div>
      <div class="driver-front-check__actions">
        <button type="button" class="driver-front-check__button" id="driverFrontCheckYes">Да</button>
        <button type="button" class="driver-front-check__button" id="driverFrontCheckNo">Нет</button>
      </div>
    </div>
  `;
}

// Выбор пачки хранится для сотрудника, медцентра, типа и серии бланка.
function getBlankBatchPartStorageKey(flowState) {
  const userId = appState.auth?.userId;
  if (!userId) return "";
  const series = resolveNumberedCertificateLookupSeries(
    flowState.selectedSeries, flowState.selectedCertificateType, flowState.seriesOptions,
  ) || flowState.selectedSeries;
  return `medcenters:blank-part:${JSON.stringify([userId, Number(flowState.centerId), flowState.blankType, getBlankSeriesMatchKey(series)])}`;
}

function storeBlankBatchPart(flowState) {
  const key = getBlankBatchPartStorageKey(flowState);
  if (!key) return;
  try {
    if (flowState.batchPartId) window.localStorage?.setItem(key, String(flowState.batchPartId));
    else window.localStorage?.removeItem(key);
  } catch (error) {
    console.warn("Не удалось запомнить пачку бланков", error);
  }
}

// Номера, не вошедшие ни в одну пачку, оператор берёт пунктом «Без пачки»;
// в списке пачек это отдельный пункт с таким id.
const BLANK_PART_OUTSIDE = "outside";

function parseBlankBatchPartChoice(value) {
  return value === BLANK_PART_OUTSIDE ? BLANK_PART_OUTSIDE : Number(value) || null;
}

// Исчерпанная пачка остаётся выбранной: переход в чужую пачку делает оператор.
function getDriverFlowBatchPartId(flowState) {
  const parts = Array.isArray(flowState.batchParts) ? flowState.batchParts : [];
  const chosen = parts.find((part) => String(part.id) === String(flowState.batchPartId));
  if (!chosen) return null;
  return chosen.id === BLANK_PART_OUTSIDE ? BLANK_PART_OUTSIDE : Number(chosen.id);
}

// У серии есть пачки, а своя не выбрана: следующий номер брать неоткуда. Вписанному
// вручную номеру пачка не нужна.
function needsDriverFlowBatchPartChoice(flowState) {
  return Boolean(flowState.batchParts?.length) && !getDriverFlowBatchPartId(flowState);
}

// Свободный номер, который «Найти номер» взял из выбранной пачки. Смена пачки сбрасывает
// только его: вписанный вручную номер и уже выданный бланк от пачки не зависят.
function isBlankPickedFromPack(blank) {
  return Boolean(blank?.id) && blank.status === "free" && !blank.pickedByHand;
}

// Пачка нужна только подбору следующего номера («Найти номер», замена бракованного бланка).
function applyDriverFlowBatchPart(query, flowState) {
  if (flowState.batchPartsLoading) throw new Error("Дождитесь загрузки пачек бланков");
  if (flowState.batchPartsError) throw new Error(flowState.batchPartsError);
  const partId = getDriverFlowBatchPartId(flowState);
  if (needsDriverFlowBatchPartChoice(flowState)) {
    const canTakeOutside = flowState.batchParts.some((part) => part.id === BLANK_PART_OUTSIDE);
    throw new Error(canTakeOutside
      ? "Выберите свою пачку бланков или «Без пачки» либо впишите номер бланка вручную"
      : "Выберите свою пачку бланков либо впишите номер бланка вручную");
  }
  if (!partId) return;
  if (partId === BLANK_PART_OUTSIDE) query.set("outside_parts", "true");
  else query.set("batch_part_id", String(partId));
  query.delete("auto_create");
}

// Пачки серии: партии того же типа и медцентра, которые разбиты на пачки.
// Когда у серии есть пачки, свободные номера вне пачек (и партий, которые не
// разбивали) предлагаются последним пунктом «Без пачки».
async function loadDriverFlowBatchParts(flowState) {
  const loadVersion = (flowState.batchPartsLoadVersion || 0) + 1;
  flowState.batchPartsLoadVersion = loadVersion;
  flowState.batchParts = [];
  flowState.batchPartId = null;
  flowState.batchPartsError = "";
  flowState.batchPartsLoading = true;
  try {
    if (!flowState.blankType) return;
    const query = new URLSearchParams({ blank_type: flowState.blankType, center_id: String(flowState.centerId) });
    const lookupSeries = resolveNumberedCertificateLookupSeries(
      flowState.selectedSeries, flowState.selectedCertificateType, flowState.seriesOptions,
    ) || flowState.selectedSeries;
    const seriesKey = getBlankSeriesMatchKey(lookupSeries);
    const storageKey = getBlankBatchPartStorageKey(flowState);
    const batches = await apiRequest(`/blanks/batches?${query.toString()}`);
    if (flowState.batchPartsLoadVersion !== loadVersion) return;
    const seriesBatches = (Array.isArray(batches) ? batches : [])
      .filter((batch) =>
        (flowState.blankType === BLANK_TYPE_LMK_MEDICAL_CERTIFICATE && ["лмк", "lmk"].includes(seriesKey)) ||
        getBlankSeriesMatchKey(batch.series) === seriesKey,
      );
    const parts = seriesBatches.flatMap((batch) => (batch.parts || []).map((part) => ({
      ...part, batchId: batch.id, series: normalizeBlankSeries(batch.series), width: batch.number_width || 6,
    })));
    // Остатки автонумерации — не заведённые бланки, «Без пачки» их не выдаёт.
    const outsideFree = seriesBatches
      .filter((batch) => !String(batch.comment || "").startsWith("Автонумерация"))
      .reduce((total, batch) => total + Number(batch.unassigned_free_count || 0), 0);
    flowState.batchParts = parts.length && outsideFree > 0
      ? [...parts, { id: BLANK_PART_OUTSIDE, free_count: outsideFree }]
      : parts;
    try {
      flowState.batchPartId = parseBlankBatchPartChoice(storageKey && window.localStorage?.getItem(storageKey));
    } catch (error) {
      console.warn("Не удалось прочитать выбор пачки", error);
    }
  } catch (error) {
    if (flowState.batchPartsLoadVersion !== loadVersion) return;
    flowState.batchPartsError = "Не удалось загрузить пачки бланков. Откройте окно печати заново.";
    console.warn(flowState.batchPartsError, error);
  } finally {
    if (flowState.batchPartsLoadVersion === loadVersion) flowState.batchPartsLoading = false;
  }
}

// Пачку удалили в разделе «Бланки», пока было открыто окно печати: сервер отвечает 409.
function isDeletedBlankPartError(error) {
  return Number(error?.status) === 409 && String(error?.message || "").includes("пачки больше нет");
}

// Удалённой пачки в списке больше нет: перечитываем пачки серии и говорим оператору, что выбрать.
async function reloadDriverFlowBatchPartsAfterDelete(flowState) {
  await loadDriverFlowBatchParts(flowState);
  if (flowState.batchPartsError) return flowState.batchPartsError;
  if (!flowState.batchParts.length) {
    return "Выбранную пачку удалили в разделе «Бланки». Других пачек у этой серии нет: подберите номер ещё раз.";
  }
  const canTakeOutside = flowState.batchParts.some((part) => part.id === BLANK_PART_OUTSIDE);
  return `Выбранную пачку удалили в разделе «Бланки». Выберите свою пачку${canTakeOutside ? " или «Без пачки»" : ""} заново.`;
}

// Номер пачки и присвоенное ей название («Пачка 2 «Иванова»»): по названию оператор находит свою.
function formatBlankBatchPartTitle(part) {
  const name = String(part?.name || "").trim();
  return `Пачка ${Number(part?.part_no)}${name ? ` «${name}»` : ""}`;
}

function renderDriverFlowBatchPartOptions(flowState) {
  const selectedId = getDriverFlowBatchPartId(flowState);
  return `<option value="" ${!selectedId ? "selected" : ""}>Выберите свою пачку</option>` + flowState.batchParts
    .map((part) => {
      if (part.id === BLANK_PART_OUTSIDE) {
        const label = `Без пачки: номера, не вошедшие в пачки · свободно ${Number(part.free_count || 0)}`;
        return `<option value="${BLANK_PART_OUTSIDE}" ${selectedId === BLANK_PART_OUTSIDE ? "selected" : ""}>${escapeHtml(label)}</option>`;
      }
      const width = part.width || 6;
      const range = `${String(part.number_from).padStart(width, "0")}–${String(part.number_to).padStart(width, "0")}`;
      const label = `${formatBlankBatchPartTitle(part)}: ${range} · ${part.series || "без серии"} · свободно ${Number(part.free_count || 0)} · партия ${part.batchId}`;
      return `<option value="${Number(part.id)}" ${Number(part.id) === selectedId ? "selected" : ""}>${escapeHtml(label)}</option>`;
    }).join("");
}

function renderBlankBatchPartHint() {
  return '<p class="muted">Для выбранных медцентра и серии пачек пока нет. Посмотреть созданные пачки можно в разделе «Бланки» → «Пачки». Чтобы создать новые, нажмите «Разбить на пачки».</p>';
}

function renderDriverFlowBatchControls(flowState, selectId = "driverBatchPart", disabled = false) {
  const parts = flowState.batchParts || [];
  const selectedId = getDriverFlowBatchPartId(flowState);
  const selected = parts.find((part) => String(part.id) === String(selectedId));
  let summary = "Пачка нужна, чтобы «Найти номер» взял следующий номер из её диапазона. Номер, вписанный вручную, проверяется без пачки.";
  if (selected?.id === BLANK_PART_OUTSIDE) {
    summary = `Без пачки: номера, которые не вошли ни в одну пачку. Свободно: ${Number(selected.free_count || 0)}.`;
  } else if (selected) {
    summary = `${formatBlankBatchPartTitle(selected)}: ${String(selected.number_from).padStart(selected.width || 6, "0")}–${String(selected.number_to).padStart(selected.width || 6, "0")}. Свободно: ${Number(selected.free_count || 0)}, выдано: ${Number(selected.issued_count || 0)}.`;
  }
  return `<div class="driver-print-classic__caption">Пачка оператора:</div>
    <select id="${selectId}" aria-label="Пачка оператора" class="driver-print-classic__input" ${disabled || !parts.length ? "disabled" : ""}>
      ${parts.length ? renderDriverFlowBatchPartOptions(flowState) : '<option value="">Пачек для этой серии нет</option>'}
    </select>
    ${parts.length ? `<p class="muted" aria-live="polite">${escapeHtml(summary)}</p>` : renderBlankBatchPartHint()}`;
}

// Номер, вписанный вручную: бланк берём только свободный из заведённой партии, выбор идёт в историю.
// Пачку не спрашиваем: номер напечатан на бланке, который у оператора в руках, поэтому ищем его во
// всех пачках серии и среди номеров без пачки. Выбранная пачка, даже чужая или удалённая, не мешает.
async function pickManualDriverBlank(flowState, number) {
  const lookupSeries =
    resolveNumberedCertificateLookupSeries(
      flowState.selectedSeries,
      flowState.selectedCertificateType,
      flowState.seriesOptions,
    ) || flowState.selectedSeries;
  const query = new URLSearchParams({
    blank_type: flowState.blankType,
    center_id: String(flowState.centerId),
    series: lookupSeries || "",
    number,
  });
  if (isStrictDriverBlankSeries(lookupSeries, flowState.blankType)) query.set("strict_only", "true");
  const form = await apiRequest(`/blanks/forms/exact?${query.toString()}`);
  const blank = normalizeDriverPrintBlank(await apiRequest(`/blanks/forms/${Number(form.id)}/manual-pick`, { method: "POST" }));
  return { ...blank, pickedByHand: true };
}

// «Печать дубликата»: клиент потерял справку. Дубликат печатают в обращении, где справку
// выдали, на новом свободном номере, и он ссылается на первоначальный бланк обращения:
// его номер видно в истории бланков, а XML МИАЦ получает его в duplicateId.
async function loadDriverDuplicateOriginal(flowState) {
  flowState.duplicateOriginal = null;
  const encounterId = Number(flowState.visit?.backendId);
  if (!encounterId || flowState.blankType !== BLANK_TYPE_DRIVER_MEDICAL_CERTIFICATE) return;
  try {
    const query = new URLSearchParams({
      blank_type: flowState.blankType,
      encounter_id: String(encounterId),
      center_id: String(flowState.centerId),
    });
    flowState.duplicateOriginal = normalizeDriverPrintBlank(
      await apiRequest(`/blanks/forms/duplicate-original?${query.toString()}`),
    );
  } catch (error) {
    // 404: в обращении справка ещё не выдана, дубликат печатать не с чего.
    if (Number(error?.status) !== 404) console.warn("Не удалось найти первоначальный бланк обращения", error);
  }
}

// Дубликат ложится на новый свободный номер. Уже выданный обращению номер годится только
// для второй стороны того же дубликата.
function isDriverDuplicateBlank(currentBlank, original) {
  if (!original?.id || !currentBlank?.id || String(currentBlank.id) === String(original.id)) return false;
  return currentBlank.status === "free" || String(currentBlank.duplicate_of_form_id ?? "") === String(original.id);
}

function renderDriverDuplicateControls(original, currentBlank, disabled) {
  const ready = isDriverDuplicateBlank(currentBlank, original);
  const title = !original?.id
    ? "Дубликат печатают в обращении, где справка уже выдана"
    : ready
      ? "Напечатать дубликат утраченной справки на выбранном новом бланке"
      : "Дубликат печатается на новом бланке: нажмите «Найти номер»";
  let note = "";
  if (original?.id) {
    const parts = getDriverPrintBlankParts(original, original.series);
    // Дата выдачи по Москве, как в истории бланков и в XML за день: сервер отдаёт время в UTC.
    const issuedText = String(original.issued_at || "").trim();
    const issuedDate = issuedText ? parseTimeZoneAwareIsoDateTime(issuedText) : null;
    const issuedAt = issuedDate ? issuedDate.toLocaleDateString("ru-RU", RU_DATE_FORMAT_OPTIONS) : formatApiDate(issuedText);
    note = `<span class="driver-print-classic__duplicate-note">Первоначальный бланк: ${escapeHtml([parts.series, parts.number].filter(Boolean).join(" "))}${issuedAt ? ` от ${escapeHtml(issuedAt)}` : ""}</span>`;
  }
  return `
    <div class="driver-print-classic__duplicate">
      <button type="button" class="driver-print-classic__button driver-print-classic__button--duplicate" id="driverPrintDuplicate" title="${escapeHtml(title)}" ${disabled || !ready ? "disabled" : ""}>Печать дубликата</button>
      ${note}
    </div>
  `;
}

async function openDriverPrintFlow(options = {}) {
  ensureVisitsStore();
  // Окно печати открывают из карточки врача и из журнала, и обращение там уже
  // известно. Берём его, а не «последнее» обращение клиента.
  const client = options.client || getSelectedClient();
  const visit = options.visit || (client ? getSelectedJournalVisitForClient(client.id) : null);
  if (!client || !visit) {
    showToast("Сначала выбери клиента и обращение");
    return;
  }
  if (!data.documentTemplatesLoaded) {
    await loadDocumentTemplatesFromBackend();
  }

  await syncVisitToBackend(visit, client);

  const preselectedSeries = normalizeBlankSeries(options.preselectedSeries);
  const requestedCertificateTypes = Array.isArray(options.certificateTypes)
    ? options.certificateTypes.map((type) => String(type || "").toLowerCase()).filter(Boolean)
    : [];
  const compactCertificateFlow = Boolean(options.compactCertificateFlow);
  const legacyCertificateFlow = Boolean(options.legacyCertificateFlow);
  const preselectedCertificateType = getDriverPrintCertificateType(preselectedSeries);
  const isOrdinaryDriverFlow = !preselectedCertificateType && !requestedCertificateTypes.length;
  const template = pickDocumentTemplate("driver", visit, client);
  if (!template && !preselectedCertificateType && !requestedCertificateTypes.length) {
    showToast("Не найден шаблон водительской справки");
    return;
  }

  const clientId = client.backendId || client.id;
  const centerId = await resolveCenterIdForVisit(visit, client);
  const centerName = getCenterNameForContext(centerId, visit, client);
  const blankType = resolveDriverPrintBlankType({
    template,
    selectedSeries: preselectedSeries,
    selectedCertificateType: options.selectedCertificateType || preselectedCertificateType,
    certificateTypes: requestedCertificateTypes,
  });
  // В окне ГИМС предлагаем только серии, где в этом медцентре есть свободные бланки.
  const stockSeriesOnly = blankType === BLANK_TYPE_GIMS_MEDICAL_CERTIFICATE;

  let seriesOptions = [];
  let fallbackBlank = options.preselectedBlank || null;
  try {
    const query = new URLSearchParams({
      blank_type: blankType,
      center_id: String(centerId),
    });
    // Обычной ВУ остатки автонумерации не предлагаем: только заведённые партии.
    if (isOrdinaryDriverFlow && blankType === BLANK_TYPE_DRIVER_MEDICAL_CERTIFICATE) query.set("strict_only", "true");
    seriesOptions = await apiRequest(`/blanks/series?${query.toString()}`);
  } catch (error) {
    console.warn("Не удалось загрузить свободные серии бланков", error);
  }
  if (isOrdinaryDriverFlow && Array.isArray(seriesOptions)) {
    seriesOptions = seriesOptions.filter((item) => !isCertificatePrintSeries(item?.series));
  }

  const availableSeriesOptions = Array.isArray(seriesOptions) ? seriesOptions.slice() : [];
  const storedSeries = getStoredDriverPrintSeries();
  const isPreselectedSeriesAvailable = availableSeriesOptions.some(
    (item) => getBlankSeriesMatchKey(item?.series) === getBlankSeriesMatchKey(preselectedSeries),
  );
  const isStoredSeriesAvailable = availableSeriesOptions.some(
    (item) => getBlankSeriesMatchKey(item?.series) === getBlankSeriesMatchKey(storedSeries),
  );
  // Справку 086у/095у открывают явной кнопкой, поэтому её серия важнее списка
  // свободных партий: у 086у типографских бланков нет вовсе, и без этого окно
  // молча откатывалось на последнюю использованную серию (обычно 095у).
  const requestedCertificateType =
    String(options.selectedCertificateType || "").toLowerCase() || preselectedCertificateType;
  const keepsPreselectedSeries =
    Boolean(preselectedSeries) &&
    (isNumberedCertificatePrintType(requestedCertificateType) ||
      isPreselectedSeriesAvailable ||
      !availableSeriesOptions.length);
  const defaultSeries = normalizeBlankSeries(availableSeriesOptions[0]?.series || seriesOptions[0]?.series);
  const seriesOptionMap = new Map();
  (Array.isArray(seriesOptions) ? seriesOptions : []).forEach((item) => {
    const series = normalizeBlankSeries(item?.series);
    if (series || isOrdinaryDriverFlow || stockSeriesOnly) seriesOptionMap.set(series.toLowerCase(), item);
  });
  if (!stockSeriesOnly) {
    getDriverPrintSeriesPickerOptions(seriesOptions, { includeSuggestedSeries: !isOrdinaryDriverFlow }).forEach((series) => {
      const normalizedKey = normalizeBlankSeries(series).toLowerCase();
      if (!seriesOptionMap.has(normalizedKey)) {
        seriesOptionMap.set(normalizedKey, {
          series,
          free_count: isPreenteredBlankSeries(series) ? 0 : "",
          next_form_id: null,
          next_full_number: "",
        });
      }
    });
  }
  seriesOptions = Array.from(seriesOptionMap.values());

  if ((!Array.isArray(seriesOptions) || !seriesOptions.length) && !isOrdinaryDriverFlow) {
    try {
      const query = new URLSearchParams({
        blank_type: blankType,
        center_id: String(centerId),
      });
      fallbackBlank = fallbackBlank || (await apiRequest(`/blanks/forms/next?${query.toString()}`));
      if (fallbackBlank?.series) {
        seriesOptions = [
          {
            series: fallbackBlank.series,
            free_count: "",
            next_form_id: fallbackBlank.id ?? null,
            next_full_number: fallbackBlank.full_number ?? "",
          },
        ];
      }
    } catch (error) {
      console.warn("Не удалось подобрать свободный бланк напрямую", error);
    }
  }

  if (stockSeriesOnly && preselectedSeries && (!Array.isArray(seriesOptions) || !seriesOptions.length)) {
    // Свободных бланков ГИМС нет: окно всё равно открываем, оно подскажет, что завести.
    seriesOptions = [{ series: preselectedSeries, free_count: 0, next_form_id: null, next_full_number: "" }];
  }

  if (!Array.isArray(seriesOptions) || !seriesOptions.length) {
    showToast("Для водительской справки нет свободных номерных бланков");
    return;
  }

  const flowState = {
    client,
    visit,
    clientId: Number(clientId),
    centerId: Number(centerId),
    centerName,
    template,
    blankType,
    seriesOptions,
    selectedSeries:
      (keepsPreselectedSeries ? preselectedSeries : "") ||
      (isStoredSeriesAvailable ? storedSeries : "") ||
      defaultSeries ||
      normalizeBlankSeries(seriesOptions[0]?.series),
    selectedCertificateType: "",
    certificateTypes: requestedCertificateTypes,
    stockSeriesOnly,
    compactCertificateFlow,
    legacyCertificateFlow,
    currentBlank: normalizeDriverPrintBlank(fallbackBlank),
    loading: false,
    error: "",
    batchParts: [],
    batchPartId: null,
    duplicateOriginal: null,
  };
  flowState.selectedCertificateType =
    String(options.selectedCertificateType || "").toLowerCase() ||
    getDriverPrintCertificateType(flowState.selectedSeries) ||
    flowState.certificateTypes[0] ||
    "";

  const seriesHints = flowState.seriesOptions
    .map((item) => normalizeBlankSeries(item.series))
    .filter(Boolean);
  if (!seriesHints.includes(flowState.selectedSeries)) {
    flowState.selectedSeries = flowState.selectedSeries || normalizeBlankSeries(seriesOptions[0]?.series);
  }

  await Promise.all([
    loadDriverFlowBatchParts(flowState),
    // Дубликат есть только у справки ВУ, которая печатается лицевой стороной и оборотом.
    isOrdinaryDriverFlow ? loadDriverDuplicateOriginal(flowState) : null,
  ]);

  // Пачка не выбрана: номер впишут вручную или найдут, выбрав пачку. Ошибкой это не считаем.
  if (
    !flowState.currentBlank &&
    isPreenteredBlankFlow(flowState.selectedSeries, flowState.blankType) &&
    !needsDriverFlowBatchPartChoice(flowState)
  ) {
    try {
      const query = new URLSearchParams({
        blank_type: flowState.blankType,
        center_id: String(flowState.centerId),
      });
      query.set("series", flowState.selectedSeries || "");
      if (isStrictDriverBlankSeries(flowState.selectedSeries, flowState.blankType)) query.set("strict_only", "true");
      applyDriverFlowBatchPart(query, flowState);
      flowState.currentBlank = normalizeDriverPrintBlank(await apiRequest(`/blanks/forms/next?${query.toString()}`));
    } catch (error) {
      flowState.error = isDeletedBlankPartError(error)
        ? await reloadDriverFlowBatchPartsAfterDelete(flowState)
        : humanizeApiError(error, "Не удалось подобрать свободный бланк");
    }
  }

  // Справки, которые печатает окно. Пустой список — справка ВУ: лицевая сторона и оборот.
  const getFlowCertificateTypes = () => (
    flowState.compactCertificateFlow && flowState.selectedCertificateType
      ? [flowState.selectedCertificateType]
      : flowState.certificateTypes.length
      ? flowState.certificateTypes
      : flowState.selectedCertificateType
        ? [flowState.selectedCertificateType]
        : []
  );

  const renderPrintActions = () => {
    const certificateTypes = getFlowCertificateTypes();
    if (certificateTypes.length === 1 && certificateTypes[0] === "071") {
      const tractorPrintDisabled = flowState.loading || !flowState.currentBlank?.id || !flowState.template;
      return `
        <button type="button" class="driver-print-classic__button" data-driver-print-variant="tractor_front" ${tractorPrintDisabled ? "disabled" : ""}>Лицевая</button>
        <button type="button" class="driver-print-classic__button" data-driver-print-variant="tractor_back" ${tractorPrintDisabled ? "disabled" : ""}>Оборотная</button>
      `;
    }
    if (certificateTypes.length) {
      return certificateTypes
        .map(
          (certificateType) => `
            <button type="button" class="driver-print-classic__button" data-driver-print-selected-certificate="${escapeHtml(certificateType)}" ${flowState.loading || !flowState.currentBlank?.id ? "disabled" : ""}>${escapeHtml(getCertificatePrintTypeLabel(certificateType))}</button>
          `,
        )
        .join("");
    }

    return `
      <button type="button" class="driver-print-classic__button" data-driver-print-variant="driver_front" ${flowState.loading || !flowState.currentBlank || !flowState.template ? "disabled" : ""}>Печатать лицевую часть</button>
      <button type="button" class="driver-print-classic__button" data-driver-print-variant="driver_back" ${flowState.loading || !flowState.currentBlank || !flowState.template ? "disabled" : ""}>Печатать оборот</button>
    `;
  };

  const markPrintedDocument = async (generatedDocumentId, success, reason = null) => {
    return apiRequest("/documents/print-result", {
      method: "POST",
      body: JSON.stringify({
        generated_document_id: Number(generatedDocumentId),
        success,
        reason,
      }),
    });
  };

  const restartDriverPrintFlow = async () => {
    await refreshDocumentWorkflowState(flowState.clientId, flowState.visit.backendId || null);
    await openDriverPrintFlow({
      client: flowState.client,
      visit: flowState.visit,
      preselectedSeries: flowState.selectedSeries,
      certificateTypes: flowState.certificateTypes,
      selectedCertificateType: flowState.selectedCertificateType,
      compactCertificateFlow: flowState.compactCertificateFlow,
      legacyCertificateFlow: flowState.legacyCertificateFlow,
    });
  };

  const handleSpoiledBlank = async (generatedDocumentId) => {
    try {
      await markPrintedDocument(generatedDocumentId, false, "Испорчен при печати");
      await restartDriverPrintFlow();
      showToast("Бланк отмечен как испорченный. Начните печать заново.");
    } catch (error) {
      showToast(humanizeApiError(error, "Не удалось отметить бланк как испорченный"));
    }
  };

  const handleStandardPrintResult = async (result, printedDocument, printOutcome = "") => {
    openActionModal(
      "Результат печати",
      renderDriverPrintResultPrompt({
        printedDocument,
        printMessage: result.message,
        printOutcome,
      }),
      "modal--print-result",
    );

    document.getElementById("driverPrintSuccess")?.addEventListener("click", async () => {
      try {
        await markPrintedDocument(result.generated_document_id, true);
        await refreshDocumentWorkflowState(flowState.clientId, flowState.visit.backendId || null);
        actionModal.classList.add("hidden");
        showToast(`Печать подтверждена: ${printedDocument.blankNumber || printedDocument.title}`);
      } catch (error) {
        showToast(humanizeApiError(error, "Не удалось подтвердить печать"));
      }
    });

    document.getElementById("driverPrintFailed")?.addEventListener("click", async () => {
      await handleSpoiledBlank(result.generated_document_id);
    });
  };

  const handleFrontPrintResult = async (result, printOutcome = "") => {
    openActionModal("Результат печати:", renderDriverFrontCheckPrompt(printOutcome), "modal--front-print-check");
    document.getElementById("driverFrontCheckNo")?.addEventListener("click", async () => {
      await handleSpoiledBlank(result.generated_document_id);
    });
    document.getElementById("driverFrontCheckYes")?.addEventListener("click", async () => {
      try {
        await markPrintedDocument(result.generated_document_id, true);
        await refreshDocumentWorkflowState(flowState.clientId, flowState.visit.backendId || null);
        flowState.loading = false;
        actionModal.classList.add("hidden");
        renderFlow();
        showToast("Лицевая сторона подтверждена. Для второй стороны нажмите «Печатать оборот».");
      } catch (error) {
        showToast(humanizeApiError(error, "Не удалось подтвердить лицевую сторону"));
      }
    });
  };

  const printVariant = async (variantId, options = {}) => {
    const skipConfirmation = Boolean(options.skipConfirmation);
    const variant = DRIVER_PRINT_VARIANTS.find((item) => item.id === variantId);
    if (!variant || !flowState.currentBlank?.id) return;
    const variantTemplateFileName = {
      driver_front: DRIVER_FRONT_TEMPLATE_FILE_NAME,
      driver_back: DRIVER_BACK_TEMPLATE_FILE_NAME,
      tractor_front: TRACTOR_FRONT_TEMPLATE_FILE_NAME,
      tractor_back: TRACTOR_BACK_TEMPLATE_FILE_NAME,
    }[variant.id];
    // Запасной flowState.template — всегда водительский бланк: его подбирают
    // при открытии окна. Тракторной справке он не подходит, иначе 071у молча
    // печатается на водительском бланке. Нет своего файла — говорим об этом.
    const tractorVariant = isTractorPrintVariant(variant.id);
    const variantTemplate = variantTemplateFileName
      ? findDocumentTemplateByExactFileName(variantTemplateFileName) || (tractorVariant ? null : flowState.template)
      : flowState.template;
    if (!variantTemplate) {
      flowState.error = variant.id === "tractor_front"
        ? "Не найден шаблон лицевой стороны тракторной справки"
        : variant.id === "tractor_back"
          ? "Не найден шаблон оборотной стороны тракторной справки"
          : "Не найден шаблон водительской справки";
      renderFlow();
      return;
    }
    flowState.loading = true;
    flowState.error = "";
    renderFlow();
    // Дубликат: новый бланк выдаётся со ссылкой на первоначальный бланк обращения.
    const duplicateOfId = options.duplicateOf?.id ? Number(options.duplicateOf.id) : null;
    try {
      await prepareVisitDoctorExamsForDocuments(flowState.client, flowState.visit);
      const result = await apiRequest("/documents/print", {
        method: "POST",
        body: JSON.stringify({
          template_id: variantTemplate.id,
          client_id: flowState.clientId,
          encounter_id: flowState.visit.backendId ? Number(flowState.visit.backendId) : null,
          blank_form_id: Number(flowState.currentBlank.id),
          print_variant: variant.id,
          ...(duplicateOfId ? { duplicate_of_blank_form_id: duplicateOfId } : {}),
        }),
      });
      flowState.currentBlank = {
        ...flowState.currentBlank,
        status: "issued",
        generated_document_id: result.generated_document_id ?? null,
        ...(duplicateOfId ? { duplicate_of_form_id: duplicateOfId } : {}),
      };
      const printedDocument = registerGeneratedDocument(result, "driver", flowState.client, flowState.visit);
      const printOutcome = await printGeneratedDocumentDirectly(printedDocument, { targetWindow: options.targetWindow });
      await refreshDocumentWorkflowState(flowState.clientId, flowState.visit.backendId || null);
      // Если агент не подтвердил печать, оператор сам подтвердит результат на листе — автоподтверждения не будет.
      if (skipConfirmation && printOutcome !== "pending") {
        try {
          await markPrintedDocument(result.generated_document_id, true);
          actionModal.classList.add("hidden");
          if (printOutcome === "opened") {
            showOpenedToast(printedDocument, `Документ открыт: ${printedDocument.blankNumber || printedDocument.title}`);
          }
        } catch (error) {
          showToast(humanizeApiError(error, "Не удалось подтвердить открытие оборота"));
        }
      } else if (isFrontDriverPrintVariant(variant.id)) {
        await handleFrontPrintResult(result, printOutcome);
      } else {
        await handleStandardPrintResult(result, printedDocument, printOutcome);
      }
    } catch (error) {
      if (options.targetWindow && !options.targetWindow.closed) {
        options.targetWindow.close();
      }
      flowState.error = humanizeApiError(error, `Не удалось открыть ${variant.errorLabel}`);
      flowState.loading = false;
      renderFlow();
    }
  };

  const printSelectedCertificate = async (certificateType = flowState.selectedCertificateType, options = {}) => {
    const finalCertificateType = String(certificateType || "").toLowerCase();
    if (!finalCertificateType) return;
    if (!flowState.currentBlank?.id) {
      if (options.targetWindow && !options.targetWindow.closed) {
        options.targetWindow.close();
      }
      flowState.error = isStockNumberedFlow(flowState.selectedSeries, flowState.blankType)
        ? "Сначала нажмите \"Найти номер\", чтобы подобрать свободный бланк из заведенного диапазона."
        : "Сначала нажмите \"Найти номер\", чтобы присвоить следующий 7-значный номер.";
      renderFlow();
      return;
    }
    flowState.loading = true;
    flowState.error = "";
    renderFlow();
    try {
      const printOptions = { blankFormId: Number(flowState.currentBlank.id) };
      const documentItem = await createDocumentForVisit(finalCertificateType, client, visit, { ...printOptions, print: true });
      flowState.currentBlank = {
        ...flowState.currentBlank,
        status: "issued",
        generated_document_id: documentItem?.id ?? null,
      };
      const printOutcome = await printGeneratedDocumentDirectly(documentItem, { targetWindow: options.targetWindow });
      if (printOutcome === "opened") {
        showOpenedToast(documentItem, `Документ открыт: ${documentItem?.title || "документ"}`);
      }
    } catch (error) {
      if (options.targetWindow && !options.targetWindow.closed) {
        options.targetWindow.close();
      }
      console.error(error);
      flowState.error = humanizeApiError(error, "Не удалось отправить справку в печать");
    } finally {
      flowState.loading = false;
      renderFlow();
    }
  };

  const renderFlow = () => {
    const blankParts = getDriverPrintBlankParts(flowState.currentBlank, flowState.selectedSeries);
    const findButtonDisabled = flowState.loading || flowState.batchPartsLoading;
    const visibleSeries = flowState.legacyCertificateFlow
      ? getNumberedCertificateDisplaySeries(flowState.selectedSeries, flowState.selectedCertificateType, client)
      : flowState.selectedSeries;
    const visibleCertificateType = flowState.selectedCertificateType || getDriverPrintCertificateType(flowState.selectedSeries);
    const certificatePrintDisabled = flowState.loading || !flowState.currentBlank?.id || !visibleCertificateType;
    const canReplaceBlank =
      isOrdinaryDriverFlow || flowState.batchParts.length > 0 ||
      ["gims", "071", "lmk"].includes(String(visibleCertificateType || "").toLowerCase());
    const blankManagementDisabled = flowState.loading || !flowState.currentBlank?.id;
    const canEnterBlankNumber = canReplaceBlank;
    const duplicateFlow = isOrdinaryDriverFlow && !getFlowCertificateTypes().length;

    openActionModal(
      "Печать результатов:",
      `
        <div class="driver-print-classic${flowState.legacyCertificateFlow ? " driver-print-classic--legacy-certificate" : ""}">
          ${renderPrintCenterContext(flowState.centerName)}
          <input class="driver-print-classic__fio" value="${escapeHtml(client.fullName || "Клиент")}" readonly />

          <div class="driver-print-classic__caption">Укажите серию и номер бланка:</div>
          <div class="driver-print-classic__lookup">
            <input id="driverBlankSeries" class="driver-print-classic__input driver-print-classic__input--series" value="${escapeHtml(visibleSeries)}" placeholder="Без серии" aria-label="Серия бланка" readonly />
            <input id="driverBlankNumber" class="driver-print-classic__input" value="${escapeHtml(flowState.manualNumberDraft ?? blankParts.number)}" ${canEnterBlankNumber && !flowState.loading ? 'placeholder="вручную"' : "readonly"} />
            <button type="button" class="driver-print-classic__button driver-print-classic__button--find" id="driverFindBlank" ${findButtonDisabled ? "disabled" : ""}>Найти номер</button>
            ${
              canEnterBlankNumber
                ? `<button type="button" class="driver-print-classic__button" id="driverPickManualNumber" ${findButtonDisabled ? "disabled" : ""} title="Вписать номер бланка вручную: он должен быть свободным из заведённой партии">Проверить номер</button>`
                : ""
            }
          </div>

          ${
            flowState.batchParts.length || isStockNumberedFlow(flowState.selectedSeries, flowState.blankType)
              ? renderDriverFlowBatchControls(flowState, "driverBatchPart", findButtonDisabled)
              : ""
          }

          ${
            canReplaceBlank
              ? `
                <div class="driver-print-classic__blank-actions">
                  <button type="button" class="driver-print-classic__button" id="driverReleaseBlank" ${blankManagementDisabled ? "disabled" : ""}>Освободить номер</button>
                  <button type="button" class="driver-print-classic__button driver-print-classic__button--spoiled" id="driverReplaceSpoiledBlank" ${blankManagementDisabled ? "disabled" : ""}>Бракованный бланк</button>
                </div>
              `
              : ""
          }

          ${
            flowState.compactCertificateFlow
              ? ""
              : duplicateFlow
                ? renderDriverDuplicateControls(flowState.duplicateOriginal, flowState.currentBlank, flowState.loading || !flowState.template)
                : '<button type="button" class="driver-print-classic__button driver-print-classic__button--duplicate" disabled>Печать дубликата</button>'
          }

          ${flowState.error || flowState.batchPartsError ? `<div class="driver-print-classic__error">${escapeHtml(flowState.error || flowState.batchPartsError)}</div>` : ""}

          <div class="driver-print-classic__actions driver-print-classic__actions--driver">
            ${
              flowState.legacyCertificateFlow
                ? `
                  <button type="button" class="driver-print-classic__button driver-print-classic__button--wide" data-driver-print-selected-certificate="${escapeHtml(visibleCertificateType)}" ${certificatePrintDisabled ? "disabled" : ""}>${escapeHtml(getCertificatePrintTypeLabel(visibleCertificateType))}</button>
                  <button type="button" class="driver-print-classic__button driver-print-classic__button--wide" disabled>Амб. Карта 25У</button>
                  <button type="button" class="driver-print-classic__button driver-print-classic__button--wide driver-print-classic__button--right" disabled>Результат ЭКГ</button>
                `
                : renderPrintActions()
            }
          </div>
        </div>
      `,
      flowState.legacyCertificateFlow ? "modal--driver-print modal--legacy-certificate-print" : "modal--driver-print",
    );

    const seriesInput = document.getElementById("driverBlankSeries");
    const selectSeries = (value) => {
      if (flowState.loading) return;
      const normalizedSeries = normalizeBlankSeries(value);
      const nextCertificateType = getDriverPrintCertificateType(normalizedSeries);
      // Окно, открытое под одну справку (ГИМС, 071у), остаётся ею и для серии, чьё
      // имя не совпадает с названием справки, например «ГМ»: иначе пропадут кнопки
      // «Освободить номер» и «Бракованный бланк».
      const fixedCertificateType =
        flowState.compactCertificateFlow && flowState.certificateTypes.length === 1 ? flowState.certificateTypes[0] : "";
      flowState.selectedCertificateType =
        nextCertificateType || (flowState.legacyCertificateFlow ? flowState.selectedCertificateType : fixedCertificateType);
      flowState.selectedSeries = flowState.legacyCertificateFlow
        ? getNumberedCertificateDisplaySeries(normalizedSeries, flowState.selectedCertificateType, client)
        : normalizedSeries;
      flowState.blankType = resolveDriverPrintBlankType({
        template: flowState.template,
        selectedSeries: normalizedSeries,
        selectedCertificateType: flowState.selectedCertificateType,
        certificateTypes: flowState.certificateTypes,
      });
      setStoredDriverPrintSeries(flowState.selectedSeries);
      flowState.currentBlank = null;
      flowState.error = "";
      flowState.manualNumberDraft = null;
      const loadingParts = loadDriverFlowBatchParts(flowState);
      renderFlow();
      loadingParts.then(renderFlow);
    };
    const openSeriesPicker = (event) => {
      event.preventDefault();
      event.stopPropagation();
      openDriverPrintSeriesPicker({
        value: flowState.selectedSeries,
        options: getDriverPrintSeriesPickerOptions(flowState.seriesOptions, {
          includeSuggestedSeries: !flowState.stockSeriesOnly && !isOrdinaryDriverFlow,
        }),
        onSelect: selectSeries,
        onlyListed: flowState.stockSeriesOnly,
        allowEmpty: flowState.seriesOptions.some((item) => !normalizeBlankSeries(item?.series)),
      });
    };
    seriesInput?.addEventListener("pointerdown", openSeriesPicker);
    seriesInput?.addEventListener("mousedown", openSeriesPicker);
    seriesInput?.addEventListener("click", openSeriesPicker);
    seriesInput?.addEventListener("focus", openSeriesPicker);

    document.getElementById("driverFindBlank")?.addEventListener("click", async () => {
      // Вписанный вручную номер «Найти номер» проверяет, как «Проверить номер», а не
      // заменяет первым свободным. Первый свободный подбирается, когда номер не вписан.
      if (canEnterBlankNumber && String(flowState.manualNumberDraft ?? "").trim()) {
        await pickManualBlankNumber();
        return;
      }
      flowState.loading = true;
      flowState.error = "";
      const lookupSeries = resolveNumberedCertificateLookupSeries(
        flowState.selectedSeries,
        flowState.selectedCertificateType,
        flowState.seriesOptions,
      );
      setStoredDriverPrintSeries(lookupSeries || flowState.selectedSeries);
      flowState.manualNumberDraft = null;
      renderFlow();
      try {
        const requestedSeries = lookupSeries || flowState.selectedSeries;
        const fetchNextBlank = async (autoCreate = false) => {
          const query = new URLSearchParams({
            blank_type: flowState.blankType,
            center_id: String(flowState.centerId),
          });
          query.set("series", lookupSeries || "");
          applyDriverFlowBatchPart(query, flowState);
          if (autoCreate && !getDriverFlowBatchPartId(flowState)) {
            query.set("auto_create", "true");
          } else if (isStrictDriverBlankSeries(requestedSeries, flowState.blankType)) {
            query.set("strict_only", "true");
          }
          return normalizeDriverPrintBlank(await apiRequest(`/blanks/forms/next?${query.toString()}`));
        };
        const shouldAutoCreateImmediately =
          !isStockNumberedFlow(requestedSeries, flowState.blankType) &&
          !canAutoCreateChairmanBlankSeries(requestedSeries);
        try {
          flowState.currentBlank = await fetchNextBlank(shouldAutoCreateImmediately);
        } catch (error) {
          if (flowState.batchParts?.length) throw error;
          if (!canAutoCreateChairmanBlankSeries(requestedSeries)) {
            throw error;
          }
          flowState.currentBlank = await fetchNextBlank(true);
        }
        if (flowState.currentBlank?.series) {
          const resolvedSeries = normalizeBlankSeries(flowState.currentBlank.series);
          flowState.selectedCertificateType = getDriverPrintCertificateType(resolvedSeries) || flowState.selectedCertificateType;
          flowState.selectedSeries = flowState.legacyCertificateFlow
            ? getNumberedCertificateDisplaySeries(resolvedSeries, flowState.selectedCertificateType, client)
            : resolvedSeries;
          flowState.blankType = resolveDriverPrintBlankType({
            template: flowState.template,
            selectedSeries: resolvedSeries,
            selectedCertificateType: flowState.selectedCertificateType,
            certificateTypes: flowState.certificateTypes,
          });
          setStoredDriverPrintSeries(flowState.selectedSeries);
        }
      } catch (error) {
        flowState.currentBlank = null;
        const requestedSeriesLabel = normalizeBlankSeries(lookupSeries || flowState.selectedSeries) || "выбранной серии";
        const message = humanizeApiError(error, "Не удалось подобрать свободный бланк");
        flowState.error = isDeletedBlankPartError(error)
          ? await reloadDriverFlowBatchPartsAfterDelete(flowState)
          : message.includes("Свободные бланки") && message.includes("не найдены")
            ? `В «${flowState.centerName}» нет свободных бланков серии ${requestedSeriesLabel}. Добавьте диапазон в разделе «Бланки» этого медцентра.`
            : message;
      } finally {
        flowState.loading = false;
        renderFlow();
      }
    });

    // Пачка решает только, откуда «Найти номер» возьмёт следующий номер. Вписанный вручную
    // номер при смене пачки остаётся в поле; сбрасывается лишь номер, подобранный из прежней пачки.
    document.getElementById("driverBatchPart")?.addEventListener("change", (event) => {
      flowState.batchPartId = parseBlankBatchPartChoice(event.target.value);
      storeBlankBatchPart(flowState);
      if (isBlankPickedFromPack(flowState.currentBlank)) flowState.currentBlank = null;
      flowState.error = "";
      renderFlow();
    });

    // Номер, вписанный вручную, берём только свободный из заведённой партии; выбор идёт в историю.
    // Пачку для этого выбирать не нужно. Вписанный номер остаётся в поле и во время проверки, и после отказа.
    const pickManualBlankNumber = async () => {
      if (flowState.loading) return;
      const number = String(document.getElementById("driverBlankNumber")?.value || "").trim();
      if (!number) {
        flowState.error = "Введите номер бланка";
        renderFlow();
        return;
      }
      // В поле номер уже выбранного бланка: проверять нечего. Повторная проверка
      // сбросила бы выданный этому обращению бланк как «уже не свободен».
      const currentParts = flowState.currentBlank?.id
        ? getDriverPrintBlankParts(flowState.currentBlank, flowState.selectedSeries)
        : null;
      if (currentParts && number === String(currentParts.number || currentParts.fullNumber || "").trim()) {
        showToast(`Бланк ${currentParts.fullNumber || currentParts.number} уже выбран`);
        return;
      }

      flowState.manualNumberDraft = number;
      flowState.loading = true;
      flowState.error = "";
      renderFlow();
      try {
        flowState.currentBlank = await pickManualDriverBlank(flowState, number);
        flowState.manualNumberDraft = null;
        const nextParts = getDriverPrintBlankParts(flowState.currentBlank, flowState.selectedSeries);
        showToast(`Выбран бланк ${nextParts.fullNumber || nextParts.number}, номер записан в историю`);
      } catch (error) {
        flowState.currentBlank = null;
        flowState.error = humanizeApiError(error, "Бланк с таким номером не найден в заведённых партиях");
      } finally {
        flowState.loading = false;
        renderFlow();
      }
    };
    document.getElementById("driverPickManualNumber")?.addEventListener("click", pickManualBlankNumber);
    document.getElementById("driverBlankNumber")?.addEventListener("input", (event) => {
      flowState.manualNumberDraft = event.target.value;
      flowState.currentBlank = null;
      document.querySelectorAll("[data-driver-print-variant], [data-driver-print-selected-certificate], #driverReleaseBlank, #driverReplaceSpoiledBlank, #driverPrintDuplicate").forEach((button) => { button.disabled = true; });
    });
    document.getElementById("driverBlankNumber")?.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && canEnterBlankNumber) pickManualBlankNumber();
    });

    document.getElementById("driverReleaseBlank")?.addEventListener("click", async () => {
      const currentBlank = flowState.currentBlank;
      if (!currentBlank?.id) return;

      flowState.loading = true;
      flowState.error = "";
      renderFlow();
      try {
        if (currentBlank.status !== "free") {
          await apiRequest(`/blanks/forms/${Number(currentBlank.id)}/release`, {
            method: "POST",
          });
          await refreshDocumentWorkflowState(flowState.clientId, flowState.visit.backendId || null);
          if (duplicateFlow) await loadDriverDuplicateOriginal(flowState);
        }
        flowState.currentBlank = null;
        showToast(`Номер ${currentBlank.full_number || ""} освобождён`);
      } catch (error) {
        flowState.error = humanizeApiError(error, "Не удалось освободить номер бланка");
      } finally {
        flowState.loading = false;
        renderFlow();
      }
    });

    document.getElementById("driverReplaceSpoiledBlank")?.addEventListener("click", async () => {
      const currentBlank = flowState.currentBlank;
      if (!currentBlank?.id) return;

      flowState.loading = true;
      flowState.error = "";
      renderFlow();
      try {
        const lookupSeries = resolveNumberedCertificateLookupSeries(
          flowState.selectedSeries,
          flowState.selectedCertificateType,
          flowState.seriesOptions,
        );
        const requestedSeries = lookupSeries || flowState.selectedSeries;
        const autoCreate = !isStockNumberedFlow(requestedSeries, flowState.blankType);

        if (currentBlank.status === "free") {
          await apiRequest(`/blanks/forms/${Number(currentBlank.id)}/spoil`, {
            method: "POST",
            body: JSON.stringify({ reason: "Бракованный бланк при печати председателем" }),
          });
        } else if (currentBlank.generated_document_id) {
          await markPrintedDocument(
            currentBlank.generated_document_id,
            false,
            "Бракованный бланк при печати председателем",
          );
        } else {
          throw new Error("Не найден сформированный документ для списания выданного бланка");
        }
        // Списан выданный обращению бланк: первоначальный бланк для дубликата читаем заново.
        if (duplicateFlow && currentBlank.status !== "free") await loadDriverDuplicateOriginal(flowState);

        flowState.currentBlank = null;
        // Номер вписывали вручную, а своя пачка не выбрана: следующий взять неоткуда, его впишут.
        if (needsDriverFlowBatchPartChoice(flowState)) {
          await refreshDocumentWorkflowState(flowState.clientId, flowState.visit.backendId || null);
          flowState.error = `Бланк ${currentBlank.full_number || ""} списан. Впишите номер следующего бланка или выберите свою пачку и нажмите «Найти номер».`;
          showToast(flowState.error);
          return;
        }
        const query = new URLSearchParams({
          blank_type: flowState.blankType,
          center_id: String(flowState.centerId),
          series: lookupSeries || "",
        });
        applyDriverFlowBatchPart(query, flowState);
        if (autoCreate && !getDriverFlowBatchPartId(flowState)) {
          query.set("auto_create", "true");
        } else if (isStrictDriverBlankSeries(requestedSeries, flowState.blankType)) {
          query.set("strict_only", "true");
        }
        flowState.currentBlank = normalizeDriverPrintBlank(
          await apiRequest(`/blanks/forms/next?${query.toString()}`),
        );
        await refreshDocumentWorkflowState(flowState.clientId, flowState.visit.backendId || null);
        if (flowState.currentBlank?.id) {
          const nextParts = getDriverPrintBlankParts(flowState.currentBlank, flowState.selectedSeries);
          showToast(`Бланк ${currentBlank.full_number || ""} списан. Подставлен следующий номер ${nextParts.fullNumber || nextParts.number}`);
        } else {
          flowState.error = "Бланк списан, но следующего свободного номера в этой серии нет.";
          showToast(flowState.error);
        }
      } catch (error) {
        // 409 об удалённой пачке приходит на подборе следующего номера: бланк уже списан.
        flowState.error = isDeletedBlankPartError(error)
          ? `Бланк ${currentBlank.full_number || ""} списан. ${await reloadDriverFlowBatchPartsAfterDelete(flowState)}`
          : humanizeApiError(error, "Не удалось заменить бракованный бланк");
      } finally {
        flowState.loading = false;
        renderFlow();
      }
    });

    document.querySelectorAll("[data-driver-print-variant]").forEach((button) => {
      button.addEventListener("click", async () => {
        const targetWindow = openDocumentTargetWindow();
        await printVariant(button.dataset.driverPrintVariant || "", { targetWindow });
      });
    });

    // Дубликат печатается, как справка: лицевая сторона, проверка листа, затем «Печатать оборот»
    // на том же новом номере. Ссылку на первоначальный бланк новый номер получает с лицевой.
    document.getElementById("driverPrintDuplicate")?.addEventListener("click", async () => {
      const original = flowState.duplicateOriginal;
      if (flowState.loading || !isDriverDuplicateBlank(flowState.currentBlank, original)) return;
      const targetWindow = openDocumentTargetWindow();
      await printVariant("driver_front", { targetWindow, duplicateOf: original });
    });

    document.querySelectorAll("[data-driver-print-selected-certificate]").forEach((button) => {
      button.addEventListener("click", async () => {
        const targetWindow = openDocumentTargetWindow();
        await printSelectedCertificate(button.dataset.driverPrintSelectedCertificate || "", { targetWindow });
      });
    });
  };

  renderFlow();
}

function renderDocumentHistory(visitDocuments) {
  return `
    <div class="document-history">
      <strong>Сформированные документы</strong>
      ${
        visitDocuments.length
          ? visitDocuments
              .map(
                (documentItem) => `
                  <button class="document-history__row" data-open-document-id="${escapeHtml(documentItem.id)}">
                    <span>${escapeHtml(documentItem.title)}</span>
                    <small>${escapeHtml(formatDateTime(documentItem.createdAt))}</small>
                    ${documentItem.blankNumber ? `<small class="blank-badge">№ бланка: ${escapeHtml(documentItem.blankNumber)}</small>` : ""}
                  </button>
                `,
              )
              .join("")
          : `<p class="muted">Пока документов по этому обращению нет. Нажми нужную кнопку выше, чтобы сформировать.</p>`
      }
    </div>
  `;
}

function renderDocumentsPage() {
  const selectedClient = getSelectedClient();
  const activeVisit = selectedClient ? getCurrentVisitForClient(selectedClient.id) : null;
  const visitDocuments = activeVisit ? getDocumentsForVisit(activeVisit.id) : [];
  const backendEncounterId = activeVisit?.backendId || null;
  const visibleGeneratedDocuments = (backendEncounterId
    ? data.generatedDocuments.filter((item) => String(item.encounterId || "") === String(backendEncounterId))
    : data.generatedDocuments
  ).filter((item) => !isSupersededXmlDocument(item));

  return `
    ${renderWorkflowLoadState()}
    <section class="card">
      <h3>Документы по обращению</h3>
      ${
        selectedClient && activeVisit
          ? `
            <p class="muted">Клиент: ${escapeHtml(selectedClient.fullName)}. ${escapeHtml(getVisitTitle(activeVisit))}</p>
            <div class="document-actions">
              ${renderGenerateContractButtons()}
              <button class="primary-button" data-generate-document="medical">Медицинская справка</button>
              <button class="ghost-button" data-generate-document="driver">Водительская справка</button>
              <button class="ghost-button" data-generate-document="xml">XML-файл</button>
            </div>
            ${renderDocumentHistory(visitDocuments)}
          `
          : `<p class="muted">Сначала на главной найди клиента и создай обращение. После этого здесь появится генерация документов по выбранному обращению.</p>`
      }
    </section>
    ${renderXmlExportDaysPanel()}
    <div class="two-col chart-main-grid">
      ${renderGeneratedDocumentsTable(visibleGeneratedDocuments)}
      ${renderDocumentJournalsTable()}
    </div>
    <div class="two-col chart-main-grid">
      ${renderSpoiledBlanksTable()}
      ${renderPatientConsentsTable()}
    </div>
  `;
}

async function openDemoDocument(typeOrId, options = {}) {
  const { autoOpenFile = false, forceGenerate = false } = options;
  const existingDocument = forceGenerate
    ? null
    : data.documents?.find((documentItem) => String(documentItem.id) === String(typeOrId)) ||
      data.generatedDocuments?.find((documentItem) => String(documentItem.id) === String(typeOrId));
  let documentItem = existingDocument;

  try {
    documentItem = documentItem || await createDemoDocument(typeOrId, {
      ...(options.templateCenterName ? { templateCenterName: options.templateCenterName } : {}),
      // Окно клиента сохранило обращение перед «ОК + договор»: второй раз не сохраняем.
      ...(options.visitSynced ? { visitSynced: true } : {}),
      // Журнал и бланки перечитываются рядом, документ открывается, не дожидаясь их.
      deferRefresh: true,
    });
  } catch (error) {
    showToast(error.message || "Не удалось сформировать документ");
    return;
  }

  if (!documentItem) {
    showToast("Сначала выбери клиента и обращение");
    return;
  }

  if (documentItem.fileDeletedAt) {
    showToast("XML-файл уже удален из хранилища");
    return;
  }

  // Договор и документы, которые печатаются через PDF, не скачиваем: они открываются PDF-ом
  // поверх программы и сразу уходят в печать (ниже).
  const printAsPdf = shouldPrintDocumentAsPdf(documentItem);
  if (documentItem.downloadUrl && (forceGenerate || autoOpenFile) && !printAsPdf) {
    try {
      await downloadGeneratedDocument(documentItem);
      showToast(`Документ скачивается: ${documentItem.title}`);
      return;
    } catch (error) {
      showToast(humanizeApiError(error, "Не удалось скачать документ"));
    }
  }

  if (documentItem.downloadUrl && (autoOpenFile || isContractDocument(documentItem) || (forceGenerate && printAsPdf))) {
    try {
      if (await openGeneratedDocumentInBrowser(documentItem)) {
        showToast(`Открыт документ: ${documentItem.title}`);
        return;
      }
    } catch (error) {
      showToast(humanizeApiError(error, "Не удалось открыть документ"));
    }
  }

  openActionModal(
    documentItem.title,
    `
      <div class="document-preview">
        <strong>${escapeHtml(documentItem.fileName || documentItem.title)}</strong>
        <p>${escapeHtml(documentItem.content || "Документ сформирован на сервере.")}</p>
      </div>
      <div class="client-create-actions">
        ${documentItem.downloadUrl ? '<button type="button" class="primary-button" id="downloadDocumentPreview">Скачать</button>' : ""}
        ${documentItem.downloadUrl ? '<button type="button" class="ghost-button" id="printDocumentPreview">Открыть</button>' : ""}
        ${documentItem.downloadUrl ? '<button type="button" class="ghost-button" id="openDocumentPreview">Открыть в браузере</button>' : ""}
        <button type="button" class="primary-button" id="closeDocumentPreview">ОК</button>
      </div>
    `,
  );

  document.getElementById("downloadDocumentPreview")?.addEventListener("click", async () => {
    try {
      await downloadGeneratedDocument(documentItem);
      showToast("Документ скачивается");
    } catch (error) {
      showToast(humanizeApiError(error, "Не удалось скачать документ"));
    }
  });

  document.getElementById("printDocumentPreview")?.addEventListener("click", async () => {
    const targetWindow = openDocumentTargetWindow();
    try {
      await openGeneratedDocumentDirectly(documentItem, { targetWindow });
      showToast("Документ открыт");
    } catch (error) {
      showDocumentTargetError(targetWindow, humanizeApiError(error, "Не удалось открыть документ"));
      showToast(humanizeApiError(error, "Не удалось открыть документ"));
    }
  });

  document.getElementById("openDocumentPreview")?.addEventListener("click", async () => {
    try {
      if (!(await openGeneratedDocumentInBrowser(documentItem))) {
        showToast("Браузер заблокировал окно документа. Разрешите всплывающие окна для демо.");
      }
    } catch (error) {
      showToast(humanizeApiError(error, "Не удалось открыть документ"));
    }
  });

  document.getElementById("closeDocumentPreview")?.addEventListener("click", () => {
    actionModal.classList.add("hidden");
    renderApp();
  });
}

function parseCalendarDate(value) {
  if (!value) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  const text = String(value).trim();
  const ruMatch = text.match(/^(\d{2})\.(\d{2})\.(\d{4}|\d{2})/);
  if (ruMatch) {
    const year = ruMatch[3].length === 2 ? expandTwoDigitYear(ruMatch[3]) : ruMatch[3];
    const date = new Date(Number(year), Number(ruMatch[2]) - 1, Number(ruMatch[1]));
    return Number.isNaN(date.getTime()) ? null : date;
  }
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatCalendarDate(value) {
  const date = parseCalendarDate(value);
  if (!date) return "";
  return date.toLocaleDateString("ru-RU", RU_DATE_FORMAT_OPTIONS);
}

function getCalendarStatusMeta(item) {
  if (item.status === "called") return { label: "Обзвонили", className: "done" };
  if (item.status === "skipped") return { label: "Пропуск", className: "skipped" };
  if (item.status === "rescheduled") return { label: "Перенесено", className: "rescheduled" };
  if (Number(item.days_left) < 0) return { label: "Просрочено", className: "overdue" };
  if (Number(item.days_left) === 0) return { label: "Сегодня", className: "today" };
  if (Number(item.days_left) <= 7) return { label: "Скоро", className: "soon" };
  return { label: "В плане", className: "planned" };
}

function getFallbackRecallDays(serviceName) {
  const text = String(serviceName || "").toLowerCase();
  if (!text) return null;
  if (text.includes("бассейн")) return 180;
  if (
    text.includes("водител") ||
    text.includes("гимс") ||
    text.includes("трактор") ||
    text.includes("лмк") ||
    text.includes("флюор") ||
    text.includes("086") ||
    text.includes("095") ||
    text.includes("гто") ||
    text.includes("экг") ||
    text.includes("профосмотр")
  ) {
    return 365;
  }
  return null;
}

function buildLocalRecallItems() {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const items = [];
  const clients = getClientPool();

  data.visits.forEach((visit) => {
    const client = clients.find((item) => String(item.id) === String(visit.clientId));
    if (!client) return;
    // Обращения прошлого медцентра остаются в памяти после переключения, а этот
    // список показывается, пока сервер не ответил: без фильтра в новом центре
    // мелькнули бы чужие пациенты.
    if (!matchesCenter(visit.center || client.center)) return;
    const encounterDate = parseCalendarDate(visit.visitDate || visit.createdAt);
    if (!encounterDate) return;

    (visit.serviceNames || []).forEach((serviceName) => {
      const service = getServerServiceByName(serviceName);
      const recallAfterDays = Number(service?.recallAfterDays || getFallbackRecallDays(serviceName) || 0);
      if (!recallAfterDays) return;
      const plannedDate = new Date(encounterDate);
      plannedDate.setDate(plannedDate.getDate() + recallAfterDays);
      plannedDate.setHours(0, 0, 0, 0);
      const daysLeft = Math.round((plannedDate - today) / 86400000);
      if (daysLeft > 45) return;

      items.push({
        client_id: client.backendId || client.id,
        patient_number: client.patientNumber,
        full_name: client.fullName,
        phone: client.phone,
        encounter_id: visit.backendId || visit.id,
        encounter_date: encounterDate.toISOString().slice(0, 10),
        service_id: service?.backendId || service?.id || null,
        service_name: serviceName,
        service_category_id: service?.groupId || null,
        service_category_name: serviceGroups.find((group) => String(group.id) === String(service?.groupId))?.name || null,
        recall_after_days: recallAfterDays,
        planned_date: plannedDate.toISOString().slice(0, 10),
        days_left: daysLeft,
        status: "planned",
        comment: "",
        localOnly: true,
      });
    });
  });

  return items.sort((a, b) => String(a.planned_date).localeCompare(String(b.planned_date)));
}

function getVisibleRecallItems() {
  const source = data.recallItemsLoaded ? data.recallItems : buildLocalRecallItems();
  return source.filter((item) => {
    if (
      appState.calendarServiceGroupFilter !== "all" &&
      String(item.service_category_id || "") !== String(appState.calendarServiceGroupFilter)
    ) {
      return false;
    }
    if (appState.calendarFilter === "all") return true;
    if (appState.calendarFilter === "done") return item.status === "called" || item.status === "skipped";
    if (appState.calendarFilter === "overdue") return Number(item.days_left) < 0 && item.status !== "called";
    return item.status !== "called" && item.status !== "skipped";
  });
}

// Гасит уже летящий запрос календаря: его ответ относится к прошлому медцентру.
// Флаг загрузки снимаем здесь же — тот запрос до `finally` уже не дойдёт.
function invalidateRecallCalendar() {
  recallCalendarRequestId += 1;
  data.recallItems = [];
  data.recallItemsLoaded = false;
  data.recallItemsLoading = false;
  data.recallItemsError = "";
}

async function loadRecallCalendar() {
  // Медцентр фиксируем на старте, а ответ применяем, только если он всё ещё
  // самый свежий: иначе после переключения в календаре нового центра осталась бы
  // подгрузка прошлого — то есть чужие пациенты.
  const requestId = ++recallCalendarRequestId;
  const requestedCenterName = getWorkspaceCenterName();
  data.recallItemsLoading = true;
  data.recallItemsError = "";
  renderApp();
  try {
    // Повторы спрашиваем по своему медцентру: обзванивать чужих пациентов
    // и звать их в другой центр регистратор не должен.
    // Без медцентра запрос не отправляем: `/recalls/due` без `center_id`
    // возвращает повторы всех центров сразу, и это хуже честной ошибки.
    const centerId = await resolveCenterIdForVisit(
      { center: requestedCenterName },
      { center: requestedCenterName },
    );
    const params = new URLSearchParams({
      horizon_days: "45",
      include_done: "true",
      center_id: String(centerId),
    });
    const items = await apiRequest(`/recalls/due?${params.toString()}`);
    if (requestId !== recallCalendarRequestId) return;
    data.recallItems = items;
    data.recallItemsLoaded = true;
  } catch (error) {
    if (requestId !== recallCalendarRequestId) return;
    data.recallItemsError = humanizeApiError(error, "Не удалось загрузить календарь сроков");
  } finally {
    if (requestId === recallCalendarRequestId) {
      data.recallItemsLoading = false;
      renderApp();
    }
  }
}

async function loadReportsSummary() {
  if (!canAccessReportsWorkspace()) {
    data.reportLoading = false;
    data.reportError = "Отчеты доступны только админу.";
    renderApp();
    return;
  }

  data.reportLoading = true;
  data.reportError = "";
  renderApp();
  try {
    const dateFrom = normalizeCashFilterDate(appState.reportDateFrom) || getLocalDateInputValue();
    const dateTo = normalizeCashFilterDate(appState.reportDateTo) || dateFrom;
    const [fromValue, toValue] = dateFrom <= dateTo ? [dateFrom, dateTo] : [dateTo, dateFrom];
    data.reportSummary = await apiRequest(
      `/reports/daily-summary?date_from=${encodeURIComponent(fromValue)}&date_to=${encodeURIComponent(toValue)}`,
    );
  } catch (error) {
    data.reportError = humanizeApiError(error, "Не удалось загрузить отчет");
  } finally {
    data.reportLoading = false;
    renderApp();
  }
}

async function markRecall(item, status) {
  if (item.localOnly || !item.service_id || !item.encounter_id) {
    showToast("Сначала сохрани обращение в базе, потом можно отмечать обзвон");
    return;
  }

  const commentMap = {
    called: "Обзвонили",
    skipped: "Пропуск",
    rescheduled: "Перенесено на 7 дней",
  };
  const nextPlannedDate = parseCalendarDate(item.planned_date) || new Date();
  if (status === "rescheduled") {
    nextPlannedDate.setDate(nextPlannedDate.getDate() + 7);
  }

  try {
    await apiRequest("/recalls/mark", {
      method: "POST",
      body: JSON.stringify({
        client_id: Number(item.client_id),
        encounter_id: Number(item.encounter_id),
        service_id: Number(item.service_id),
        planned_date: status === "rescheduled" ? nextPlannedDate.toISOString().slice(0, 10) : item.planned_date,
        status,
        comment: commentMap[status] || "",
      }),
    });
    await loadRecallCalendar();
    showToast(commentMap[status] || "Статус обновлен");
  } catch (error) {
    showToast(humanizeApiError(error, "Не удалось обновить статус"));
  }
}

function renderRecallCalendarPage() {
  const source = data.recallItemsLoaded ? data.recallItems : buildLocalRecallItems();
  const items = getVisibleRecallItems();
  const totalActive = source.filter((item) => item.status !== "called" && item.status !== "skipped");
  const overdue = totalActive.filter((item) => Number(item.days_left) < 0);
  const week = totalActive.filter((item) => Number(item.days_left) >= 0 && Number(item.days_left) <= 7);
  const calendarGroups = getSortedServiceGroups().filter((group) =>
    source.some((item) => String(item.service_category_id || "") === String(group.id)),
  );

  return `
    <section class="calendar-page">
      <div class="calendar-page__header">
        <div>
          <h3>Календарь сроков</h3>
        </div>
      </div>

      <div class="calendar-summary">
        <div><span>Активные</span><strong>${totalActive.length}</strong></div>
        <div><span>Просрочено</span><strong>${overdue.length}</strong></div>
        <div><span>На 7 дней</span><strong>${week.length}</strong></div>
      </div>

      <div class="calendar-filters">
        ${[
          ["active", "Активные"],
          ["overdue", "Просрочено"],
          ["done", "Отмеченные"],
          ["all", "Все"],
        ]
          .map(
            ([id, label]) => `
              <button class="${appState.calendarFilter === id ? "active" : ""}" data-calendar-filter="${id}">
                ${label}
              </button>
            `,
          )
          .join("")}
      </div>

      <div class="calendar-filters calendar-filters--groups">
        <button class="${appState.calendarServiceGroupFilter === "all" ? "active" : ""}" data-calendar-service-group="all">
          Все услуги
        </button>
        ${calendarGroups
          .map(
            (group) => `
              <button
                class="${String(appState.calendarServiceGroupFilter) === String(group.id) ? "active" : ""}"
                data-calendar-service-group="${group.id}"
              >
                ${escapeHtml(group.name)}
              </button>
            `,
          )
          .join("")}
      </div>

      ${
        data.recallItemsLoading
          ? `<div class="card"><p class="muted">Загружаю сроки...</p></div>`
          : data.recallItemsError
            ? `<div class="card"><p class="muted">${escapeHtml(data.recallItemsError)}</p></div>`
            : items.length
              ? `
                <div class="calendar-list">
                  ${items
                    .map((item, index) => {
                      const meta = getCalendarStatusMeta(item);
                      return `
                        <article class="calendar-row">
                          <div class="calendar-row__date">
                            <strong>${escapeHtml(formatCalendarDate(item.planned_date))}</strong>
                            <span>${Number(item.days_left) < 0 ? `${Math.abs(Number(item.days_left))} дн. назад` : `через ${Number(item.days_left)} дн.`}</span>
                          </div>
                          <div class="calendar-row__main">
                            <button class="calendar-row__client" data-calendar-client-id="${escapeHtml(item.client_id)}">
                              ${escapeHtml(item.full_name)}
                            </button>
                            <span>${escapeHtml(item.service_name)}</span>
                            <small>${escapeHtml(item.service_category_name || "Без группы")}</small>
                            <small>Оформлено: ${escapeHtml(formatCalendarDate(item.encounter_date))}. Срок: ${Number(item.recall_after_days)} дн.</small>
                          </div>
                          <div class="calendar-row__phone">${escapeHtml(item.phone || "телефон не указан")}</div>
                          <div class="calendar-status calendar-status--${meta.className}">${meta.label}</div>
                          <div class="calendar-actions">
                            <button type="button" data-recall-action="called" data-recall-index="${index}">Обзвонили</button>
                            <button type="button" data-recall-action="skipped" data-recall-index="${index}">Пропуск</button>
                            <button type="button" data-recall-action="rescheduled" data-recall-index="${index}">Перенести</button>
                          </div>
                        </article>
                      `;
                    })
                    .join("")}
                </div>
              `
              : `<div class="card"><p class="muted">На ближайшие 45 дней сроков нет.</p></div>`
      }
    </section>
  `;
}

function renderStartPage() {
  return `
    <section class="start-page">
      <article class="start-card">
        <div class="start-card__badge">MedCenters</div>
        <h2>Добро пожаловать</h2>
        <p>Для работы с журналом пациентов войдите под своей учетной записью. При открытии сайта данные клиентов больше не показываются автоматически.</p>
        <div class="start-card__actions">
          <button class="primary-button" type="button" data-start-login>Войти по логину</button>
        </div>
        <p class="start-card__note">Логин и пароль вводятся вручную и не сохраняются в браузере.</p>
      </article>
    </section>
  `;
}

function renderContent() {
  if (!appState.auth.accessToken) return renderStartPage();
  if (appState.page === "start") return renderStartPage();
  if (appState.page === "dashboard") return renderSketchHome();
  if (appState.page === "chart") return renderAmbulatoryCardPage();
  if (appState.page === "services" && window.renderServicesPage) return window.renderServicesPage();
  if (appState.page === "calendar") return renderRecallCalendarPage();
  if (appState.page === "xml") return renderXmlPage();
  if (appState.page === "upload") return renderClientImportPage();
  if (appState.page === "doctors") return renderDoctorsPage();
  if (appState.page === "templates") return renderTemplatesPage();
  if (appState.page === "blanks") return renderBlanksPage();
  if (appState.page === "documents") return renderDocumentsPage();
  if (appState.page === "cash") return renderCashPage();
  if (appState.page === "reports") return renderReportsPage();
  if (appState.page === "employee") return renderEmployeePage();
  if (appState.page === "schedule") return renderWorkScheduleContent();
  if (appState.page === "status") return renderStatusContent();
  if (appState.page === "journal") return renderJournalContent();
  if (appState.page === "agents") return renderPrintAgentsContent();

  const item = navItems.find((navItem) => navItem.id === appState.page);
  return renderStubPage(item?.label || "Раздел");
}

function openActionModal(title, html, className = "") {
  if (!actionModalTitle || !actionModalContent || !actionModal) return;
  actionModal.className = "modal hidden";
  if (className) {
    className.trim().split(/\s+/).filter(Boolean).forEach((item) => actionModal.classList.add(item));
  }
  actionModalTitle.textContent = repairDemoText(title);
  actionModalContent.innerHTML = repairDemoText(html);
  actionModal.classList.remove("hidden");
}

function formatDateInput(value) {
  const digits = String(value || "").replace(/\D/g, "").slice(0, 8);
  const parts = [];
  if (digits.slice(0, 2)) parts.push(digits.slice(0, 2));
  if (digits.slice(2, 4)) parts.push(digits.slice(2, 4));
  if (digits.slice(4, 8)) parts.push(digits.slice(4, 8));
  return parts.join(".");
}

function attachDateMask(root) {
  root.querySelectorAll("[data-date-mask]").forEach((input) => {
    input.addEventListener("input", (event) => {
      const nextValue = formatDateInput(event.target.value);
      event.target.value = nextValue;
    });
  });
}

window.attachDateMask = attachDateMask;

let activeDatePicker = null;
let activeDatePickerInput = null;

const DATE_PICKER_WEEKDAYS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
const DATE_PICKER_MONTHS = [
  "январь",
  "февраль",
  "март",
  "апрель",
  "май",
  "июнь",
  "июль",
  "август",
  "сентябрь",
  "октябрь",
  "ноябрь",
  "декабрь",
];

function parseDateInputValue(value) {
  const match = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return new Date();
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isNaN(date.getTime()) ? new Date() : date;
}

function closeCustomDatePicker() {
  activeDatePicker?.remove();
  activeDatePicker = null;
  activeDatePickerInput = null;
}

function positionCustomDatePicker(input, picker) {
  const rect = input.getBoundingClientRect();
  picker.style.minWidth = `${Math.max(252, Math.ceil(rect.width))}px`;
  picker.style.left = `${Math.round(rect.left + window.scrollX)}px`;
  picker.style.top = `${Math.round(rect.bottom + window.scrollY + 6)}px`;

  const pickerRect = picker.getBoundingClientRect();
  const maxLeft = window.scrollX + window.innerWidth - pickerRect.width - 12;
  if (rect.left + pickerRect.width > window.innerWidth - 12) {
    picker.style.left = `${Math.max(12 + window.scrollX, Math.round(maxLeft))}px`;
  }
}

function renderCustomDatePickerMonth(input, monthDate) {
  if (!activeDatePicker || activeDatePickerInput !== input) return;

  const selectedValue = input.value;
  const todayValue = getLocalDateInputValue();
  const year = monthDate.getFullYear();
  const month = monthDate.getMonth();
  const firstDate = new Date(year, month, 1);
  const startOffset = (firstDate.getDay() + 6) % 7;
  const daysInMonth = new Date(year, month + 1, 0).getDate();

  activeDatePicker.innerHTML = "";

  const header = document.createElement("div");
  header.className = "native-date-picker__header";

  const prevButton = document.createElement("button");
  prevButton.type = "button";
  prevButton.className = "native-date-picker__nav";
  prevButton.setAttribute("aria-label", "Предыдущий месяц");
  prevButton.textContent = "<";

  const title = document.createElement("div");
  title.className = "native-date-picker__title";
  title.textContent = `${DATE_PICKER_MONTHS[month]} ${year}`;

  const nextButton = document.createElement("button");
  nextButton.type = "button";
  nextButton.className = "native-date-picker__nav";
  nextButton.setAttribute("aria-label", "Следующий месяц");
  nextButton.textContent = ">";

  header.append(prevButton, title, nextButton);
  activeDatePicker.append(header);

  const grid = document.createElement("div");
  grid.className = "native-date-picker__grid";

  DATE_PICKER_WEEKDAYS.forEach((weekday) => {
    const cell = document.createElement("span");
    cell.className = "native-date-picker__weekday";
    cell.textContent = weekday;
    grid.append(cell);
  });

  for (let index = 0; index < startOffset; index += 1) {
    const spacer = document.createElement("span");
    spacer.className = "native-date-picker__spacer";
    grid.append(spacer);
  }

  for (let day = 1; day <= daysInMonth; day += 1) {
    const date = new Date(year, month, day);
    const value = getLocalDateInputValue(date);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "native-date-picker__day";
    if (value === selectedValue) button.classList.add("native-date-picker__day--selected");
    if (value === todayValue) button.classList.add("native-date-picker__day--today");
    button.textContent = String(day);
    button.addEventListener("click", () => {
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
      closeCustomDatePicker();
    });
    grid.append(button);
  }

  activeDatePicker.append(grid);
  positionCustomDatePicker(input, activeDatePicker);

  prevButton.addEventListener("click", () => renderCustomDatePickerMonth(input, new Date(year, month - 1, 1)));
  nextButton.addEventListener("click", () => renderCustomDatePickerMonth(input, new Date(year, month + 1, 1)));
}

function openCustomDatePicker(input) {
  if (!input || input.disabled || input.readOnly) return;

  if (activeDatePickerInput === input && activeDatePicker) {
    positionCustomDatePicker(input, activeDatePicker);
    return;
  }

  closeCustomDatePicker();
  activeDatePickerInput = input;
  activeDatePicker = document.createElement("div");
  activeDatePicker.className = "native-date-picker";
  activeDatePicker.setAttribute("role", "dialog");
  activeDatePicker.setAttribute("aria-label", "Выбор даты");
  document.body.append(activeDatePicker);

  const selectedDate = parseDateInputValue(input.value);
  renderCustomDatePickerMonth(input, new Date(selectedDate.getFullYear(), selectedDate.getMonth(), 1));
}

function openNativeDatePicker(input) {
  if (!input || input.disabled || input.readOnly) return;
  openCustomDatePicker(input);
}

function attachNativeDatePickers(root) {
  root.querySelectorAll('input[type="date"]').forEach((input) => {
    if (input.dataset.nativeDatePickerBound === "true") return;
    input.dataset.nativeDatePickerBound = "true";

    input.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      input.focus({ preventScroll: true });
      openNativeDatePicker(input);
    });
    input.addEventListener("click", (event) => event.preventDefault());
    input.addEventListener("focus", () => openNativeDatePicker(input));
  });
}

document.addEventListener("pointerdown", (event) => {
  if (!activeDatePicker) return;
  if (event.target === activeDatePickerInput || activeDatePicker.contains(event.target)) return;
  closeCustomDatePicker();
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") closeCustomDatePicker();
});

window.addEventListener("scroll", () => {
  if (activeDatePicker && activeDatePickerInput) {
    positionCustomDatePicker(activeDatePickerInput, activeDatePicker);
  }
}, true);

function getPageTitle() {
  if (appState.page === "start") return "Старт";
  if (appState.page === "dashboard") return "Главная";
  if (appState.page === "documents") return "Документы по обращению";
  return navItems.find((item) => item.id === appState.page)?.label || "Главная";
}

function applyColumnResizeState() {
  if (!window.__columnWidths) return;
  Object.entries(window.__columnWidths).forEach(([key, width]) => {
    document.documentElement.style.setProperty(`--excel-col-${key}`, `${width}px`);
  });
}

function focusClientSearch() {
  const hasDoctorModalOpen = !!window.appState?.doctorExamModal?.isOpen;
  const hasActionModalOpen = actionModal && !actionModal.classList.contains("hidden");

  if (hasDoctorModalOpen || hasActionModalOpen) return;

  const input = document.getElementById("clientSearchInput");
  if (!input) return;

  input.focus();
  const caretPosition = input.value.length;
  input.setSelectionRange(caretPosition, caretPosition);
}

function isDashboardOverlayOpen() {
  return Boolean(
    appState.doctorExamModal?.isOpen ||
      data.sportCard?.isOpen ||
      data.servicePlaceholder?.isOpen ||
      (actionModal && !actionModal.classList.contains("hidden")),
  );
}

// Главная после действия открывается сверху: свежие обращения стоят в начале
// списка. Сама страница поднималась только там, где таблица перегружалась
// целиком (сохранение клиента, поиск, кнопка «Главная»). После карточки врача
// или председателя, окна клиента и печати она оставалась на середине, и список
// приходилось каждый раз листать вверх. Поэтому, когда на Главной закрывается
// последнее открытое окно или карточка, страница возвращается наверх. Выбор
// строки окна не открывает и страницу не двигает. Окно, закрытое ради
// следующего (печать из карточки председателя), наверх не поднимает: карточка
// еще открыта.
function scrollDashboardToTopAfterOverlayClosed() {
  const overlayOpen = isDashboardOverlayOpen();
  const overlayClosed = dashboardOverlayWasOpen && !overlayOpen;
  dashboardOverlayWasOpen = overlayOpen;
  if (overlayClosed && appState.page === "dashboard") {
    window.scrollTo({ top: 0, behavior: "auto" });
  }
}

function updateDashboardStickyOffset() {
  if (appState.page !== "dashboard") {
    document.documentElement.style.removeProperty("--dashboard-shell-sticky-top");
    document.documentElement.style.removeProperty("--dashboard-doctors-sticky-height");
    document.documentElement.style.removeProperty("--dashboard-sticky-offset");
    return;
  }

  const controls = contentRoot?.querySelector(".dashboard-sticky-controls");
  const doctors = contentRoot?.querySelector(".dashboard-doctors-sticky");
  if (!controls) {
    document.documentElement.style.removeProperty("--dashboard-shell-sticky-top");
    document.documentElement.style.removeProperty("--dashboard-doctors-sticky-height");
    document.documentElement.style.removeProperty("--dashboard-sticky-offset");
    return;
  }

  const shellHeader = document.querySelector(".sidebar");
  const shellTop = shellHeader ? Math.ceil(shellHeader.getBoundingClientRect().height) : 0;
  const doctorsHeight = doctors ? Math.ceil(doctors.getBoundingClientRect().height) : 0;
  const controlsHeight = Math.ceil(controls.getBoundingClientRect().height);
  document.documentElement.style.setProperty("--dashboard-shell-sticky-top", `${shellTop}px`);
  document.documentElement.style.setProperty("--dashboard-doctors-sticky-height", `${doctorsHeight}px`);
  document.documentElement.style.setProperty("--dashboard-sticky-offset", `${doctorsHeight + controlsHeight}px`);
}

function bindDashboardTableScrollSync() {
  const headScroller = contentRoot?.querySelector("[data-dashboard-head-scroll]");
  const bodyScroller = contentRoot?.querySelector("[data-dashboard-table-scroll]");
  if (!headScroller || !bodyScroller) return;

  let isSyncing = false;
  const syncScroll = (source, target) => {
    if (isSyncing) return;
    isSyncing = true;
    target.scrollLeft = source.scrollLeft;
    window.requestAnimationFrame(() => {
      isSyncing = false;
    });
  };

  headScroller.addEventListener("scroll", () => syncScroll(headScroller, bodyScroller), { passive: true });
  bodyScroller.addEventListener("scroll", () => syncScroll(bodyScroller, headScroller), { passive: true });
}

function bindColumnResize() {
  const handles = contentRoot.querySelectorAll(".col-resize-handle");
  handles.forEach((handle) => {
    handle.addEventListener("mousedown", (event) => {
      event.preventDefault();
      const key = handle.dataset.resizeCol;
      const currentWidthValue = getComputedStyle(document.documentElement).getPropertyValue(`--excel-col-${key}`).trim();
      const initialWidth = Number.parseInt(currentWidthValue, 10) || 80;
      const startX = event.clientX;

      const onMove = (moveEvent) => {
        const nextWidth = Math.max(22, initialWidth + moveEvent.clientX - startX);
        window.__columnWidths = window.__columnWidths || {};
        window.__columnWidths[key] = nextWidth;
        document.documentElement.style.setProperty(`--excel-col-${key}`, `${nextWidth}px`);
      };

      const onUp = () => {
        persistColumnWidths();
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
      };

      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    });
  });
}

function readOperatorVisitForm(form) {
  const formData = new FormData(form);
  const serviceIds = Array.from(form.querySelectorAll('input[name="visitService"]:checked'))
    .map((input) => String(input.value || ""))
    .filter(Boolean);
  const serviceNames = serviceIds
    .map((serviceId) => getServiceById(serviceId)?.name)
    .filter(Boolean);
  const currentVisit = data.visits.find((item) => String(item.id) === String(form.dataset.visitId));
  const existingDetails = getVisitServiceDetails(currentVisit);
  const serviceDetails = {};

  serviceIds.forEach((serviceId) => {
    const service = getServiceById(serviceId);
    const previous = existingDetails[String(serviceId)] || {};
    serviceDetails[String(serviceId)] = {
      ...previous,
      unitPrice: Number(previous.unitPrice ?? service?.price ?? 0),
    };
  });

  // Панель категорий рисуется для одной справки. Только что отмеченная справка
  // приходит без панели: у неё остаются прежние категории, а у новой
  // тракторной отмечены все.
  const categoryPanelServiceId = String(form.querySelector("[data-category-service-id]")?.dataset.categoryServiceId || "");
  const driverServiceId = serviceIds.includes(categoryPanelServiceId)
    ? categoryPanelServiceId
    : serviceIds.find((serviceId) => {
        const service = getServiceById(serviceId);
        return isDriverService(service) || isTractorService(service);
      });
  if (driverServiceId) {
    const driverService = getServiceById(driverServiceId);
    const hasCategoryPanel = driverServiceId === categoryPanelServiceId;
    const categories = hasCategoryPanel
      ? Array.from(form.querySelectorAll('input[name="driverCategory"]:checked'))
          .map((input) => input.value)
          .filter(Boolean)
      : (serviceDetails[driverServiceId].categories ?? (isTractorService(driverService) ? TRACTOR_DEFAULT_CATEGORIES : []));
    const normalizedCategories = normalizeCertificateCategories(driverService, categories);
    const driverPriceInput = hasCategoryPanel ? String(formData.get("driverPrice") || "").replace(",", ".") : "";
    serviceDetails[driverServiceId] = {
      ...(serviceDetails[driverServiceId] || {}),
      categories: normalizedCategories,
      unitPrice: Number(driverPriceInput) || getVisitDriverServicePrice(driverService, normalizedCategories),
      autoDoctorRoles: getCertificateRoleCodes(driverService, normalizedCategories),
    };
  }

  return {
    visitDate: String(formData.get("visitDate") || "").trim(),
    center: String(formData.get("center") || "").trim(),
    paymentType: String(formData.get("paymentType") || "Наличные").trim(),
    amount: Number(String(formData.get("amount") || "0").replace(",", ".")) || 0,
    comment: String(formData.get("comment") || "").trim(),
    serviceNames,
    serviceIds,
    serviceDetails,
  };
}

async function saveOperatorVisitForm({ recalculate = false, close = false, skipAutoDocuments = false } = {}) {
  const form = document.getElementById("operatorVisitForm");
  if (!form) return null;

  const selectedClient = getSelectedClient();
  const visitId = form.dataset.visitId;
  const patch = readOperatorVisitForm(form);

  if (recalculate) {
    patch.amount = calculateVisitAmountByIds(patch.serviceIds, patch.serviceDetails);
  }

  if (close) {
    patch.status = "closed";
    patch.closedAt = new Date().toISOString();
  }

  const visit = updateVisit(visitId, patch);
  syncClientServicesFromVisit(selectedClient, visit);
  if (!visit || !selectedClient) return visit;

  await syncVisitToBackend(visit, selectedClient);
  await ensureRequiredDoctorExamsForVisit(selectedClient, visit, { syncToBackend: true });
  await loadDashboardDoctorStatuses([selectedClient], { render: false });

  const autoDocumentConfig =
    !recalculate &&
    !close &&
    Boolean(visit.backendId) &&
    !skipAutoDocuments
      ? getAutoGeneratedMedicalDocumentConfig(visit)
      : null;

  if (autoDocumentConfig) {
    if (!data.documentTemplatesLoaded) {
      await loadDocumentTemplatesFromBackend();
    }
    const template = pickDocumentTemplate("medical", visit, selectedClient);
    if (template) {
        try {
          let documentItem = null;
          if (!hasGeneratedTemplateForVisit(visit, template)) {
            documentItem = await createDocumentForVisit("medical", selectedClient, visit);
          } else {
          documentItem =
            getDocumentsForVisit(visit.id).find((item) => String(item.templateId || "") === String(template.id)) || null;
        }

        appState.page = "documents";
          await loadWorkflowData({
            clientId: selectedClient?.backendId || selectedClient?.id || null,
            encounterId: visit.backendId || null,
          });
          if (documentItem?.id) {
            appState.pendingAutoOpenDocumentId = documentItem.id;
            visit.__saveFeedbackToast = autoDocumentConfig.toast;
          }
        } catch (error) {
          console.warn("Failed to auto-generate medical document", error);
          showToast(error.message || autoDocumentConfig.errorMessage);
        }
    }
  }

  return visit;
}

async function prepareContractPrintContext() {
  const initialClient = getSelectedClient();
  if (!initialClient) return { client: null, visit: null };

  const client = await ensureFullClientLoaded(initialClient) || initialClient;
  appState.selectedClientId = client.id;

  const form = document.getElementById("operatorVisitForm");
  const visit = form
    ? await saveOperatorVisitForm({ skipAutoDocuments: true })
    : await (async () => {
        await loadEncountersForClient(client);
        // Договор печатаем за день той строки журнала, что выбрана, а не за
        // последнее обращение клиента.
        activateClientEncounter(client.id, appState.selectedEncounterId);
        const draftVisit = getOrCreateDraftVisit(client.id);
        if (draftVisit) {
          await syncVisitToBackend(draftVisit, client);
        }
        return draftVisit;
      })();

  if (visit) {
    appState.activeVisitId = visit.id;
    persistDemoState();
  }

  return { client, visit };
}

async function printContractForCurrentVisit({ rerender = true, centerName = "" } = {}) {
  const targetWindow = openDocumentTargetWindow("Договор формируется. Не закрывайте это окно.");
  holdRenderApp();
  try {
    const { client, visit } = await prepareContractPrintContext();
    if (!client || !visit) {
      showDocumentTargetError(targetWindow, "Сначала выберите клиента и обращение.");
      showToast("Сначала выбери клиента и обращение");
      return;
    }

    const documentItem = await printDocumentForVisit("contract", client, visit, {
      targetWindow,
      // prepareContractPrintContext только что сохранил обращение.
      visitSynced: true,
      ...(centerName ? { templateCenterName: centerName } : {}),
    });
    if (documentItem?.printOutcome === "opened") {
      showOpenedToast(documentItem, `Договор открыт: ${documentItem?.title || "документ"}${centerName ? ` (${centerName})` : ""}`);
    }
  } catch (error) {
    showDocumentTargetError(targetWindow, humanizeApiError(error, "Не удалось открыть договор"));
    console.error(error);
    showToast(humanizeApiError(error, "Не удалось отправить договор в печать"));
  } finally {
    releaseRenderApp({ render: rerender });
  }
}

function renderAppKeepingOperatorVisitPosition(form) {
  const formTop = form?.getBoundingClientRect().top ?? null;
  const serviceListScrollTop = form?.querySelector(".operator-service-list")?.scrollTop ?? 0;

  renderApp();

  const nextForm = document.getElementById("operatorVisitForm");
  if (nextForm && formTop !== null) {
    window.scrollBy(0, nextForm.getBoundingClientRect().top - formTop);
  }

  const nextServiceList = nextForm?.querySelector(".operator-service-list");
  if (nextServiceList) {
    nextServiceList.scrollTop = serviceListScrollTop;
  }
}

function bindContentEvents() {
  attachNativeDatePickers(contentRoot);
  bindWorkScheduleEvents();
  bindWorkStatusEvents();
  bindAuditJournalEvents();
  bindPrintAgentsEvents();

  document.querySelector("[data-start-login]")?.addEventListener("click", () => {
    loginModal?.classList.remove("hidden");
  });


  const cashDateFromInput = document.getElementById("cashDateFrom");
  if (cashDateFromInput) {
    cashDateFromInput.addEventListener("input", (event) => {
      appState.cashDateFrom = event.target.value;
      persistDemoState();
      data.cashRequestKey = "";
      loadCashReport();
    });
  }

  const cashDateToInput = document.getElementById("cashDateTo");
  if (cashDateToInput) {
    cashDateToInput.addEventListener("input", (event) => {
      appState.cashDateTo = event.target.value;
      persistDemoState();
      data.cashRequestKey = "";
      loadCashReport();
    });
  }

  const cashPeriodTodayButton = document.getElementById("cashPeriodTodayButton");
  if (cashPeriodTodayButton) {
    cashPeriodTodayButton.addEventListener("click", () => {
      resetCashPeriodToToday();
      persistDemoState();
      data.cashRequestKey = "";
      loadCashReport();
    });
  }

  const cashPrintReportButton = document.getElementById("cashPrintReportButton");
  if (cashPrintReportButton) {
    cashPrintReportButton.addEventListener("click", printCashReport);
  }

  const reportDateFromInput = document.getElementById("reportDateFrom");
  if (reportDateFromInput) {
    reportDateFromInput.addEventListener("input", (event) => {
      appState.reportDateFrom = event.target.value;
      persistDemoState();
      loadReportsSummary();
    });
  }

  const reportDateToInput = document.getElementById("reportDateTo");
  if (reportDateToInput) {
    reportDateToInput.addEventListener("input", (event) => {
      appState.reportDateTo = event.target.value;
      persistDemoState();
      loadReportsSummary();
    });
  }

  const reportPeriodTodayButton = document.getElementById("reportPeriodTodayButton");
  if (reportPeriodTodayButton) {
    reportPeriodTodayButton.addEventListener("click", () => {
      const today = getLocalDateInputValue();
      appState.reportDateFrom = today;
      appState.reportDateTo = today;
      persistDemoState();
      loadReportsSummary();
    });
  }

  const clientSearchInput = document.getElementById("clientSearchInput");
  if (clientSearchInput) {
    clientSearchInput.value = formatClientSearchInputValue(clientSearchInput.value);
    clientSearchInput.addEventListener("input", (event) => {
      const formattedValue = formatClientSearchInputValue(event.target.value);
      const cursorPosition = event.target.selectionStart || formattedValue.length;
      if (event.target.value !== formattedValue) {
        event.target.value = formattedValue;
        event.target.setSelectionRange(cursorPosition, cursorPosition);
      }
      appState.clientSearch = formattedValue;
      appState.dashboardPage = 1;
      scheduleClientSearch(formattedValue, { render: false });
      rerenderAndRestoreInput("clientSearchInput", formattedValue, event.target.selectionStart || formattedValue.length);
    });
  }

  const applyClientPeriodFilterButton = document.getElementById("applyClientPeriodFilterButton");
  if (applyClientPeriodFilterButton) {
    applyClientPeriodFilterButton.addEventListener("click", () => {
      appState.clientEncounterDate = "";
      appState.clientEncounterDateFrom = document.getElementById("clientEncounterDateFromInput")?.value || "";
      appState.clientEncounterDateTo = document.getElementById("clientEncounterDateToInput")?.value || "";
      appState.clientPeriodFilterApplied = Boolean(appState.clientEncounterDateFrom || appState.clientEncounterDateTo);
      appState.dashboardPage = 1;
      appState.selectedClientId = null;
      appState.selectedEncounterId = null;
      appState.activeVisitId = null;
      persistDemoState();
      scheduleClientSearch(appState.clientSearch || "");
    });
  }

  const clientServiceFilterSelect = document.getElementById("clientServiceFilterSelect");
  if (clientServiceFilterSelect) {
    clientServiceFilterSelect.addEventListener("change", (event) => {
      const value = String(event.target.value || "");
      appState.clientServiceFilter = /^\d+$/.test(value) ? value : "";
      appState.dashboardPage = 1;
      appState.selectedClientId = null;
      appState.selectedEncounterId = null;
      appState.activeVisitId = null;
      persistDemoState();
      scheduleClientSearch(appState.clientSearch || "");
    });
  }

  const clearClientPeriodFilterButton = document.getElementById("clearClientPeriodFilterButton");
  if (clearClientPeriodFilterButton) {
    clearClientPeriodFilterButton.addEventListener("click", () => {
      appState.clientEncounterDate = "";
      appState.clientEncounterDateFrom = "";
      appState.clientEncounterDateTo = "";
      appState.clientPeriodFilterApplied = false;
      appState.clientServiceFilter = "";
      appState.dashboardPage = 1;
      appState.selectedClientId = null;
      appState.selectedEncounterId = null;
      appState.activeVisitId = null;
      persistDemoState();
      scheduleClientSearch(appState.clientSearch || "");
    });
  }

  contentRoot.querySelectorAll("[data-dashboard-page]").forEach((button) => {
    button.addEventListener("click", async () => {
      const nextPage = Number(button.dataset.dashboardPage || 1);
      if (!Number.isFinite(nextPage) || nextPage < 1 || nextPage === appState.dashboardPage) return;
      appState.dashboardPage = nextPage;
      persistDemoState();
      // Новая страница уже нарисована: показываем ее с первой строки, а не с
      // кнопок перехода внизу таблицы.
      const statusesLoaded = loadDashboardDoctorStatuses(getVisibleDashboardClients());
      window.scrollTo({ top: 0, behavior: "auto" });
      await statusesLoaded;
    });
  });

  document.getElementById("refreshDashboardButton")?.addEventListener("click", () => {
    void loadClientsFromBackend(appState.clientSearch);
  });

  const addClientButton = document.getElementById("addClientButton");
  if (addClientButton) {
    addClientButton.addEventListener("click", () => {
      if (window.openClientModal) {
        window.openClientModal();
      }
    });
  }

  const createVisitFromDashboardButton = document.getElementById("createVisitFromDashboardButton");
  if (createVisitFromDashboardButton) {
    createVisitFromDashboardButton.addEventListener("click", async () => {
      createVisitFromDashboardButton.disabled = true;
      try {
        const encounterTarget = getNewEncounterTargetClient();
        if (!encounterTarget) {
          showToast("Найдите одного клиента или выберите его в таблице");
          return;
        }
        const fullClient = await ensureFullClientLoaded(encounterTarget);
        appState.selectedClientId = fullClient.id;
        if (window.openClientModal) {
          window.openClientModal(fullClient.id, { encounterMode: true, client: fullClient });
        }
      } catch (error) {
        showToast(humanizeApiError(error, "Не удалось загрузить полную карточку клиента"));
      } finally {
        if (createVisitFromDashboardButton.isConnected) {
          createVisitFromDashboardButton.disabled = false;
        }
      }
    });
  }

  const printSelectedClientContractButton = document.getElementById("printSelectedClientContractButton");
  if (printSelectedClientContractButton) {
    printSelectedClientContractButton.addEventListener("click", async () => {
      printSelectedClientContractButton.disabled = true;
      try {
        await printContractForCurrentVisit();
      } finally {
        if (printSelectedClientContractButton.isConnected) {
          printSelectedClientContractButton.disabled = false;
        }
      }
    });
  }

  contentRoot.querySelectorAll("[data-print-contract-center]").forEach((button) => {
    button.addEventListener("click", async () => {
      button.disabled = true;
      try {
        await printContractForCurrentVisit({ centerName: button.dataset.printContractCenter });
      } finally {
        if (button.isConnected) button.disabled = false;
      }
    });
  });

  const editSelectedClientButton = document.getElementById("editSelectedClientButton");
  if (editSelectedClientButton) {
    editSelectedClientButton.addEventListener("click", () => {
      void openClientModalWithServiceGroup(appState.selectedClientId);
    });
  }

  const openAmbulatoryCardButton = document.getElementById("openAmbulatoryCardButton");
  if (openAmbulatoryCardButton) {
    openAmbulatoryCardButton.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      openAmbulatoryCardForCurrentClient();
    });
  }

  const chartBackToDashboard = document.getElementById("chartBackToDashboard");
  if (chartBackToDashboard) {
    chartBackToDashboard.addEventListener("click", () => {
      appState.page = "dashboard";
      renderApp();
    });
  }

  const chartEditClientButton = document.getElementById("chartEditClientButton");
  if (chartEditClientButton) {
    chartEditClientButton.addEventListener("click", () => {
      void openClientModalWithServiceGroup(appState.selectedClientId);
    });
  }

  const editMedicalRecordButton = document.getElementById("editMedicalRecordButton");
  if (editMedicalRecordButton) {
    editMedicalRecordButton.addEventListener("click", () => {
      data.medicalRecordEditMode = true;
      data.medicalRecordSaveError = "";
      renderApp();
    });
  }

  const cancelMedicalRecordEditButton = document.getElementById("cancelMedicalRecordEditButton");
  if (cancelMedicalRecordEditButton) {
    cancelMedicalRecordEditButton.addEventListener("click", () => {
      data.medicalRecordEditMode = false;
      data.medicalRecordSaveError = "";
      renderApp();
    });
  }

  const ambulatoryCardForm = document.getElementById("ambulatoryCardForm");
  if (ambulatoryCardForm && data.medicalRecordEditMode) {
    attachDateMask(ambulatoryCardForm);
    ambulatoryCardForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      await saveMedicalRecordForm();
    });
  }

  const addServiceButton = document.getElementById("addServiceButton");
  if (addServiceButton) {
    addServiceButton.addEventListener("click", () => window.openServiceModal?.());
  }

  const clientImportFileInput = document.getElementById("clientImportFileInput");
  if (clientImportFileInput) {
    clientImportFileInput.addEventListener("change", async (event) => {
      const file = event.target.files?.[0];
      if (!file) return;
      data.importLoading = true;
      data.importFileName = file.name;
      resetClientImportState();
      renderApp();
      try {
        data.importFileBase64 = await fileToBase64(file);
        showToast(`Файл выбран: ${file.name}`);
      } catch (error) {
        data.importFileBase64 = "";
        data.importError = "Не удалось прочитать файл";
      } finally {
        data.importLoading = false;
        renderApp();
      }
    });
  }

  const previewClientImportButton = document.getElementById("previewClientImportButton");
  if (previewClientImportButton) {
    previewClientImportButton.addEventListener("click", () => previewClientImport());
  }

  const commitClientImportButton = document.getElementById("commitClientImportButton");
  if (commitClientImportButton) {
    commitClientImportButton.addEventListener("click", () => commitClientImport());
  }

  document.getElementById("purgeAllClientsButton")?.addEventListener("click", () => purgeAllClients());

  const refreshRecallCalendar = document.getElementById("refreshRecallCalendar");
  if (refreshRecallCalendar) {
    refreshRecallCalendar.addEventListener("click", () => loadRecallCalendar());
  }

  contentRoot.querySelectorAll("[data-calendar-filter]").forEach((button) => {
    button.addEventListener("click", () => {
      appState.calendarFilter = button.dataset.calendarFilter || "active";
      persistDemoState();
      renderApp();
    });
  });

  contentRoot.querySelectorAll("[data-calendar-service-group]").forEach((button) => {
    button.addEventListener("click", () => {
      appState.calendarServiceGroupFilter = button.dataset.calendarServiceGroup || "all";
      persistDemoState();
      renderApp();
    });
  });

  contentRoot.querySelectorAll("[data-recall-action]").forEach((button) => {
    button.addEventListener("click", () => {
      const item = getVisibleRecallItems()[Number(button.dataset.recallIndex)];
      if (!item) return;
      markRecall(item, button.dataset.recallAction);
    });
  });

  contentRoot.querySelectorAll("[data-calendar-client-id]").forEach((button) => {
    button.addEventListener("click", async () => {
      appState.selectedClientId = Number(button.dataset.calendarClientId);
      if (!getClientPool().some((client) => String(client.id) === String(appState.selectedClientId))) {
        try {
          const loadedClient = await apiRequest(`/clients/${appState.selectedClientId}`);
          upsertClientInMemory(mapApiClient(loadedClient));
        } catch (error) {
          showToast(humanizeApiError(error, "Не удалось открыть клиента"));
          return;
        }
      }
      appState.page = "dashboard";
      appState.activeVisitId = getCurrentVisitForClient(appState.selectedClientId)?.id || null;
      persistDemoState();
      renderApp();
      await loadClientWorkspace(getSelectedClient());
    });
  });

  const createVisitButton = document.getElementById("createVisitButton");
  if (createVisitButton) {
    createVisitButton.addEventListener("click", async () => {
      const selectedClient = getSelectedClient();
      await createVisitAndOpenEditor(selectedClient);
    });
  }

  const operatorVisitForm = document.getElementById("operatorVisitForm");
    if (operatorVisitForm) {
      operatorVisitForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        const visit = await saveOperatorVisitForm();
        renderApp();
        if (appState.pendingAutoOpenDocumentId) {
          const pendingDocumentId = appState.pendingAutoOpenDocumentId;
          delete appState.pendingAutoOpenDocumentId;
          window.setTimeout(() => {
            openDemoDocument(pendingDocumentId);
          }, 0);
        }
        const feedback = visit?.__saveFeedbackToast || "Обращение сохранено";
        if (visit && "__saveFeedbackToast" in visit) {
          delete visit.__saveFeedbackToast;
        }
        showToast(feedback);
    });

    operatorVisitForm.querySelectorAll('input[name="visitService"]').forEach((checkbox) => {
      checkbox.addEventListener("change", async () => {
        const patch = readOperatorVisitForm(operatorVisitForm);
        const amountInput = operatorVisitForm.querySelector('input[name="amount"]');
        if (amountInput) amountInput.value = String(calculateVisitAmountByIds(patch.serviceIds, patch.serviceDetails));
        const savePromise = saveOperatorVisitForm({ recalculate: true });
        renderAppKeepingOperatorVisitPosition(operatorVisitForm);
        await savePromise;
      });
    });

    operatorVisitForm.querySelectorAll('input[name="driverCategory"]').forEach((checkbox) => {
      checkbox.addEventListener("change", async () => {
        const patch = readOperatorVisitForm(operatorVisitForm);
        const amountInput = operatorVisitForm.querySelector('input[name="amount"]');
        if (amountInput) amountInput.value = String(calculateVisitAmountByIds(patch.serviceIds, patch.serviceDetails));
        const savePromise = saveOperatorVisitForm({ recalculate: true });
        renderAppKeepingOperatorVisitPosition(operatorVisitForm);
        await savePromise;
      });
    });
  }

  const visitServiceSearchInput = document.getElementById("visitServiceSearchInput");
  if (visitServiceSearchInput) {
    visitServiceSearchInput.addEventListener("input", async (event) => {
      await saveOperatorVisitForm();
      appState.visitServiceSearch = event.target.value;
      rerenderAndRestoreInput("visitServiceSearchInput", event.target.value, event.target.selectionStart || event.target.value.length);
    });
  }

  contentRoot.querySelectorAll("[data-visit-service-group]").forEach((button) => {
    button.addEventListener("click", async () => {
      await saveOperatorVisitForm();
      appState.visitServiceGroupFilter = button.dataset.visitServiceGroup;
      renderApp();
    });
  });

  const recalculateVisitAmountButton = document.getElementById("recalculateVisitAmountButton");
  if (recalculateVisitAmountButton) {
    recalculateVisitAmountButton.addEventListener("click", async () => {
      await saveOperatorVisitForm({ recalculate: true });
      renderApp();
      showToast("Сумма пересчитана по выбранным услугам");
    });
  }

  const openVisitDocumentsButton = document.getElementById("openVisitDocumentsButton");
  if (openVisitDocumentsButton) {
    openVisitDocumentsButton.addEventListener("click", async () => {
      const visit = await saveOperatorVisitForm();
      const selectedClient = getSelectedClient();
      appState.page = "documents";
      await loadWorkflowData({
        clientId: selectedClient?.backendId || selectedClient?.id || null,
        encounterId: visit?.backendId || null,
      });
      renderApp();
      showToast("Открыты документы по обращению");
    });
  }

  const printVisitContractButton = document.getElementById("printVisitContractButton");
  if (printVisitContractButton) {
    printVisitContractButton.addEventListener("click", async () => {
      printVisitContractButton.disabled = true;
      try {
        await printContractForCurrentVisit();
      } finally {
        if (printVisitContractButton.isConnected) {
          printVisitContractButton.disabled = false;
        }
      }
    });
  }

  const closeVisitButton = document.getElementById("closeVisitButton");
  if (closeVisitButton) {
    closeVisitButton.addEventListener("click", async () => {
      await saveOperatorVisitForm({ close: true });
      renderApp();
      showToast("Обращение завершено");
    });
  }

  const openEmployeeLoginButton = document.getElementById("openEmployeeLogin");
  if (openEmployeeLoginButton) {
    openEmployeeLoginButton.addEventListener("click", () => {
      loginModal?.classList.remove("hidden");
    });
  }

  const refreshEmployeeStaffButton = document.getElementById("refreshEmployeeStaff");
  if (refreshEmployeeStaffButton) {
    refreshEmployeeStaffButton.addEventListener("click", async () => {
      await loadStaffWorkspace();
      showToast("Список сотрудников обновлен");
    });
  }

  const employeeCreateForm = document.getElementById("employeeCreateForm");
  if (employeeCreateForm) {
    // Центры выбирают для всех, кроме админа: он видит их все, и поле ему не нужно.
    const centerBoxes = Array.from(employeeCreateForm.querySelectorAll('input[name="center_ids"]'));
    const syncEmployeeCenterField = () => {
      const isAdmin = employeeCreateForm.elements.role_code?.value === "admin";
      document.getElementById("employeeCenterField")?.classList.toggle("hidden", isAdmin);
      document.getElementById("employeeAllCentersNote")?.classList.toggle("hidden", !isAdmin);
      centerBoxes.forEach((box) => {
        box.disabled = isAdmin;
      });
      // Хотя бы один центр обязателен; браузер показывает подсказку на первом поле.
      const hasChecked = centerBoxes.some((box) => box.checked);
      centerBoxes[0]?.setCustomValidity(isAdmin || hasChecked ? "" : "Отметьте хотя бы один медцентр");
    };
    employeeCreateForm.elements.role_code?.addEventListener("change", syncEmployeeCenterField);
    centerBoxes.forEach((box) => box.addEventListener("change", syncEmployeeCenterField));
    syncEmployeeCenterField();

    // График: кнопка открывает панель, сводка обновляется на ходу, сама форма не перерисовывается.
    const scheduleToggle = document.getElementById("employeeScheduleToggle");
    const schedulePanel = document.getElementById("employeeSchedule");
    const scheduleSummary = document.getElementById("employeeScheduleSummary");
    const scheduleNote = document.getElementById("employeeScheduleError");
    scheduleToggle?.addEventListener("click", () => {
      const nowHidden = schedulePanel?.classList.toggle("hidden");
      scheduleToggle.setAttribute("aria-expanded", String(!nowHidden));
    });
    const refreshScheduleSummary = () => {
      if (scheduleSummary) scheduleSummary.textContent = describeStaffScheduleDraft(employeeCreateForm);
      scheduleNote?.classList.add("hidden");
    };
    // Заполнять график можно только в медцентрах, которые отмечены: остальные блоки выключены.
    const syncScheduleCenters = () => {
      const enabled = new Set(checkedStaffCenters(employeeCreateForm).map((center) => String(center.id)));
      employeeCreateForm.querySelectorAll("[data-schedule-center]").forEach((block) => {
        block.disabled = !enabled.has(String(block.dataset.scheduleCenter));
      });
    };
    const onCentersChanged = () => {
      syncScheduleCenters();
      refreshScheduleSummary();
    };
    centerBoxes.forEach((box) => box.addEventListener("change", onCentersChanged));
    employeeCreateForm.elements.role_code?.addEventListener("change", onCentersChanged);
    syncScheduleCenters();
    schedulePanel?.addEventListener("input", refreshScheduleSummary);
    schedulePanel?.addEventListener("change", refreshScheduleSummary);
    document.getElementById("employeeScheduleClear")?.addEventListener("click", () => {
      clearStaffScheduleFields(employeeCreateForm);
      refreshScheduleSummary();
    });

    employeeCreateForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      const formData = new FormData(employeeCreateForm);
      const roleCode = String(formData.get("role_code") || "").trim();
      const staffSchedule = readStaffScheduleFromForm(employeeCreateForm, checkedStaffCenters(employeeCreateForm));
      if (staffSchedule.error) {
        showStaffScheduleError(staffSchedule.error);
        return;
      }
      await createDemoStaffUser({
        full_name: String(formData.get("full_name") || "").trim(),
        login: String(formData.get("login") || "").trim(),
        password: String(formData.get("password") || "").trim(),
        email: String(formData.get("email") || "").trim(),
        role_code: roleCode,
        center_ids: roleCode === "admin" ? [] : orderStaffCenterIds(formData.getAll("center_ids")),
        schedules: staffSchedule.schedules,
        hourly_rate: staffSchedule.hourly_rate,
      });
    });
  }

  contentRoot.querySelectorAll("[data-edit-staff-centers]").forEach((button) => {
    button.addEventListener("click", () => {
      const userId = Number(button.dataset.editStaffCenters || 0);
      data.editingStaffCentersId = Number(data.editingStaffCentersId) === userId ? null : userId;
      data.staffCentersError = "";
      renderApp();
    });
  });

  contentRoot.querySelector("[data-cancel-staff-centers]")?.addEventListener("click", () => {
    data.editingStaffCentersId = null;
    data.staffCentersError = "";
    renderApp();
  });

  contentRoot.querySelectorAll("[data-staff-centers-form]").forEach((form) => {
    const boxes = Array.from(form.querySelectorAll('input[name="center_ids"]'));
    const syncValidity = () => {
      boxes[0]?.setCustomValidity(boxes.some((box) => box.checked) ? "" : "Отметьте хотя бы один медцентр");
    };
    boxes.forEach((box) => box.addEventListener("change", syncValidity));
    syncValidity();

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const userId = Number(form.dataset.staffCentersForm || 0);
      if (!userId) return;
      const checked = new FormData(form).getAll("center_ids");
      await updateDemoStaffCenters(userId, orderStaffCenterIds(checked, form.dataset.staffMainCenter));
    });
  });

  // График существующего сотрудника: панель открывается кнопкой «График» в его строке.
  contentRoot.querySelectorAll("[data-edit-staff-schedule]").forEach((button) => {
    button.addEventListener("click", () => {
      const userId = Number(button.dataset.editStaffSchedule || 0);
      data.editingStaffScheduleId = Number(data.editingStaffScheduleId) === userId ? null : userId;
      renderApp();
    });
  });

  contentRoot.querySelectorAll("[data-cancel-staff-schedule]").forEach((button) => {
    button.addEventListener("click", () => {
      data.editingStaffScheduleId = null;
      renderApp();
    });
  });

  contentRoot.querySelectorAll("[data-staff-schedule-form]").forEach((form) => {
    const note = form.querySelector("[data-staff-schedule-error]");
    const hideError = () => note?.classList.add("hidden");
    form.addEventListener("input", hideError);
    form.addEventListener("change", hideError);
    form.querySelector("[data-clear-staff-schedule]")?.addEventListener("click", () => {
      clearStaffScheduleFields(form);
      hideError();
    });

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const userId = Number(form.dataset.staffScheduleForm || 0);
      if (!userId) return;
      const user = (data.staffUsers || []).find((item) => Number(item.id) === userId);
      const staffSchedule = readStaffScheduleFromForm(form, user?.centers || []);
      if (staffSchedule.error) {
        showStaffScheduleEditError(form, staffSchedule.error);
        return;
      }
      const submitButton = form.querySelector('button[type="submit"]');
      if (submitButton) submitButton.disabled = true;
      const error = await updateDemoStaffSchedule(userId, {
        schedules: staffSchedule.schedules,
        hourly_rate: staffSchedule.hourly_rate,
      });
      if (error) {
        if (submitButton) submitButton.disabled = false;
        showStaffScheduleEditError(form, error);
      }
    });
  });

  // Почта админа: форма открывается кнопкой «Почта» в его строке.
  contentRoot.querySelectorAll("[data-edit-staff-email]").forEach((button) => {
    button.addEventListener("click", () => {
      const userId = Number(button.dataset.editStaffEmail || 0);
      data.editingStaffEmailId = Number(data.editingStaffEmailId) === userId ? null : userId;
      renderApp();
    });
  });

  contentRoot.querySelectorAll("[data-cancel-staff-email]").forEach((button) => {
    button.addEventListener("click", () => {
      data.editingStaffEmailId = null;
      renderApp();
    });
  });

  contentRoot.querySelectorAll("[data-staff-email-form]").forEach((form) => {
    form.addEventListener("input", () => form.querySelector("[data-staff-email-error]")?.classList.add("hidden"));
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const userId = Number(form.dataset.staffEmailForm || 0);
      if (!userId) return;
      const email = String(new FormData(form).get("email") || "").trim();
      const submitButton = form.querySelector('button[type="submit"]');
      if (submitButton) submitButton.disabled = true;
      const error = await updateDemoStaffEmail(userId, email);
      if (error) {
        if (submitButton) submitButton.disabled = false;
        showStaffEmailEditError(form, error);
      }
    });
  });

  // Уведомления ntfy: сохранение, случайный топик и тестовая отправка.
  const notificationForm = contentRoot.querySelector("#notificationSettingsForm");
  notificationForm?.addEventListener("input", () => showNotificationSettingsError(notificationForm, ""));
  notificationForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const formData = new FormData(notificationForm);
    const submitButton = notificationForm.querySelector('button[type="submit"]');
    if (submitButton) submitButton.disabled = true;
    const error = await saveNotificationSettings({
      ntfy_url: String(formData.get("ntfy_url") || "").trim(),
      ntfy_topic: String(formData.get("ntfy_topic") || "").trim(),
      ntfy_token: String(formData.get("ntfy_token") || "").trim() || null,
      clear_token: formData.get("clear_token") === "on",
    });
    if (error) {
      if (submitButton) submitButton.disabled = false;
      showNotificationSettingsError(notificationForm, error);
    }
  });
  contentRoot.querySelector("#notificationTopicGenerate")?.addEventListener("click", () => {
    const topicInput = notificationForm?.querySelector('input[name="ntfy_topic"]');
    if (!topicInput) return;
    topicInput.value = generateNotificationTopic();
    showToast("Топик придуман: сохраните и подпишитесь на него в ntfy", 4000);
  });
  contentRoot.querySelector("#notificationTestSend")?.addEventListener("click", async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    const error = await sendTestNotification();
    button.disabled = false;
    if (notificationForm) showNotificationSettingsError(notificationForm, error);
  });

  // Печать через PDF: переключатели справок ГИМС, водительской и остальных документов.
  const printSettingsForm = contentRoot.querySelector("#printSettingsForm");
  printSettingsForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const formData = new FormData(printSettingsForm);
    const submitButton = printSettingsForm.querySelector('button[type="submit"]');
    if (submitButton) submitButton.disabled = true;
    const error = await savePrintSettings({
      pdf_gims: formData.get("pdf_gims") === "on",
      pdf_driver: formData.get("pdf_driver") === "on",
      pdf_other: formData.get("pdf_other") === "on",
    });
    if (error) {
      if (submitButton) submitButton.disabled = false;
      const note = printSettingsForm.querySelector("[data-print-settings-error]");
      if (note) {
        note.textContent = error;
        note.classList.remove("hidden");
      }
    }
  });

  contentRoot.querySelectorAll("[data-delete-staff-user]").forEach((button) => {
    button.addEventListener("click", async () => {
      const userId = Number(button.dataset.deleteStaffUser || 0);
      const userName = button.dataset.deleteStaffName || "сотрудник";
      if (!userId) return;
      const confirmed = window.confirm(`Удалить сотрудника "${userName}"?`);
      if (!confirmed) return;
      await deleteDemoStaffUser(userId, userName);
    });
  });

  const employeeSignOutButton = document.getElementById("employeeSignOut");
  if (employeeSignOutButton) {
    employeeSignOutButton.addEventListener("click", () => {
      signOutDemoStaff({ message: "Вы вышли из режима сотрудника" });
    });
  }

  const employeeSignOutEveryoneButton = document.getElementById("employeeSignOutEveryone");
  if (employeeSignOutEveryoneButton) {
    employeeSignOutEveryoneButton.addEventListener("click", async () => {
      const confirmed = window.confirm(
        "Завершить сеансы всех сотрудников? Все, включая вас, вернутся на экран входа.",
      );
      if (!confirmed) return;
      employeeSignOutEveryoneButton.disabled = true;
      try {
        await endAllDemoSessions();
      } catch (error) {
        employeeSignOutEveryoneButton.disabled = false;
        data.staffError = humanizeApiError(error, "Не удалось завершить сеансы");
        renderApp();
      }
    });
  }

  contentRoot.querySelectorAll("[data-select-visit-id]").forEach((button) => {
    button.addEventListener("click", async () => {
      appState.activeVisitId = button.dataset.selectVisitId;
      persistDemoState();
      renderApp();
      await loadDoctorExamsForClient(getSelectedClient(), getCurrentVisitForClient(appState.selectedClientId));
      await loadWorkflowData();
      renderApp();
    });
  });

  contentRoot.querySelectorAll("[data-generate-document]").forEach((button) => {
    button.addEventListener("click", () => {
      const documentType = button.dataset.generateDocument;
      if (documentType === "driver") {
        openDriverPrintFlow();
        return;
      }
      const contractCenterName = button.dataset.contractCenter || "";
      openDemoDocument(documentType, {
        forceGenerate: true,
        ...(contractCenterName ? { templateCenterName: contractCenterName } : {}),
      });
    });
  });

  contentRoot.querySelectorAll("[data-open-document-id]").forEach((button) => {
    button.addEventListener("click", () => {
      openDemoDocument(button.dataset.openDocumentId);
    });
  });

  contentRoot.querySelectorAll("[data-build-xml-export-day]").forEach((button) => {
    button.addEventListener("click", async () => {
      const exportDate = button.dataset.buildXmlExportDay || "";
      if (!exportDate) return;
      button.disabled = true;
      try {
        const result = await buildXmlExportDay(exportDate);
        const skipped = Array.isArray(result?.skipped) ? result.skipped : [];
        if (Number(result?.generated_count || 0) > 0) {
          await downloadXmlExportDayArchive(exportDate);
        }
        showToast(result?.message || "XML за день сформированы");
        if (skipped.length) {
          openActionModal(
            `Без XML за ${formatApiDate(exportDate) || exportDate}`,
            `
              <p class="muted">Эти клиенты не попали в выгрузку. Дозаполните данные и сформируйте файл заново.</p>
              <div class="chart-list">
                ${skipped
                  .map(
                    (item) => `
                      <div class="chart-list__row">
                        <div>
                          <strong>${escapeHtml(item.client_name || "Без имени")}${
                            item.blank_number ? ` · бланк ${escapeHtml(item.blank_number)}` : ""
                          }</strong>
                          <small>${escapeHtml(item.reason || "")}</small>
                        </div>
                      </div>
                    `,
                  )
                  .join("")}
              </div>
            `,
          );
        }
      } catch (error) {
        showToast(humanizeApiError(error, "Не удалось сформировать XML за день"));
      } finally {
        button.disabled = false;
      }
    });
  });

  contentRoot.querySelectorAll("[data-download-xml-export-day]").forEach((button) => {
    button.addEventListener("click", async () => {
      const exportDate = button.dataset.downloadXmlExportDay || "";
      if (!exportDate) return;
      button.disabled = true;
      try {
        await downloadXmlExportDayArchive(exportDate);
        showToast("XML-архив скачивается");
      } catch (error) {
        showToast(humanizeApiError(error, "Не удалось скачать XML-архив"));
      } finally {
        button.disabled = false;
      }
    });
  });

  contentRoot.querySelectorAll("[data-delete-xml-export-day]").forEach((button) => {
    button.addEventListener("click", async () => {
      const exportDate = button.dataset.deleteXmlExportDay || "";
      if (!exportDate) return;
      if (!window.confirm(`Удалить XML-файлы за ${formatApiDate(exportDate) || exportDate}?`)) return;
      button.disabled = true;
      try {
        await deleteXmlExportDay(exportDate);
        showToast("XML-файлы за день удалены");
      } catch (error) {
        showToast(humanizeApiError(error, "Не удалось удалить XML-файлы за день"));
      } finally {
        button.disabled = false;
      }
    });
  });

  contentRoot.querySelectorAll("[data-delete-xml-document-id]").forEach((button) => {
    button.addEventListener("click", async () => {
      const documentItem = data.generatedDocuments?.find((item) => String(item.id) === String(button.dataset.deleteXmlDocumentId));
      if (!documentItem) return;
      if (!window.confirm(`Удалить XML-файл "${documentItem.fileName || documentItem.title}"?`)) return;
      button.disabled = true;
      try {
        await deleteXmlGeneratedDocument(documentItem);
        showToast("XML-файл удален");
      } catch (error) {
        showToast(humanizeApiError(error, "Не удалось удалить XML-файл"));
      } finally {
        button.disabled = false;
      }
    });
  });

  contentRoot.querySelectorAll("[data-service-group]").forEach((button) => {
    button.addEventListener("click", () => {
      appState.serviceGroupFilter = button.dataset.serviceGroup;
      renderApp();
    });
  });

  contentRoot.querySelectorAll("[data-service-id]").forEach((button) => {
    button.addEventListener("click", () => {
      window.openServiceModal?.(button.dataset.serviceId);
    });
  });

  contentRoot.querySelectorAll("[data-client-id]").forEach((button) => {
    button.addEventListener("click", async (event) => {
      event.preventDefault();
      const doctorCell = event.target.closest("[data-row-doctor-role-id]");
      const doctorRoleId = doctorCell?.dataset.rowDoctorRoleId || "";
      const nextClientId = Number(button.dataset.clientId);
      const nextEncounterId = button.dataset.encounterId ? Number(button.dataset.encounterId) : null;
      const wasSameSelectedClient = String(appState.selectedClientId) === String(nextClientId);
      const wasSameEncounter = String(appState.selectedEncounterId || "") === String(nextEncounterId || "");
      const wasSameSelection = wasSameSelectedClient && wasSameEncounter;
      if (
        doctorRoleId &&
        Number(window.__suppressDoctorCellClickUntil || 0) > Date.now()
      ) {
        return;
      }
      if (!doctorRoleId) {
        if (clientRowClickTimer) window.clearTimeout(clientRowClickTimer);
        clientRowClickTimer = window.setTimeout(async () => {
          clientRowClickTimer = null;
          appState.selectedClientId = nextClientId;
          appState.selectedEncounterId = nextEncounterId;
          const loadedVisit = activateClientEncounter(nextClientId, nextEncounterId);
          appState.activeVisitId = loadedVisit?.id || null;
          persistDemoState();
          renderApp();
          let selectedClient = getSelectedClient();
          try {
            selectedClient = await ensureFullClientLoaded(selectedClient);
          } catch (error) {
            showToast(humanizeApiError(error, "Не удалось загрузить карточку клиента"));
            return;
          }
          if (!wasSameSelection || !loadedVisit) {
            await loadClientWorkspace(selectedClient, { encounterId: nextEncounterId });
          } else {
            renderApp();
          }
        }, CLIENT_ROW_SINGLE_CLICK_DELAY);
        return;
      }
      if (clientRowClickTimer) {
        window.clearTimeout(clientRowClickTimer);
        clientRowClickTimer = null;
      }
      appState.selectedClientId = nextClientId;
      appState.selectedEncounterId = nextEncounterId;
      const loadedVisit = activateClientEncounter(nextClientId, nextEncounterId);
      appState.activeVisitId = loadedVisit?.id || null;
      persistDemoState();
      renderApp();
      let selectedClient = getSelectedClient();
      try {
        selectedClient = await ensureFullClientLoaded(selectedClient);
      } catch (error) {
        showToast(humanizeApiError(error, "Не удалось загрузить карточку клиента"));
        return;
      }
      // Печать ждёт все разделы клиента, как раньше; карточка врача — только
      // обращения и осмотры, остальное догружается уже под открытой карточкой.
      const isPrintClick = doctorRoleId === "print";
      let workspace = null;
      if (!wasSameSelection || !loadedVisit) {
        workspace = await loadClientWorkspace(selectedClient, {
          encounterId: nextEncounterId,
          deferWorkflowData: Boolean(selectedClient && doctorRoleId && !isPrintClick),
        });
      } else {
        renderApp();
      }

      if (selectedClient && doctorRoleId) {
        const activeVisit = getCurrentVisitForClient(selectedClient.id) || getOrCreateDraftVisit(selectedClient.id);
        if (isPrintClick) {
          await openPrintFlowForVisit(selectedClient, activeVisit);
          return;
        }
        // Осмотры этого обращения loadClientWorkspace только что загрузил:
        // второй такой же запрос лишь задерживал карточку.
        if (!workspace || String(workspace.visit?.id || "") !== String(activeVisit.id)) {
          await loadDoctorExamsForClient(selectedClient, activeVisit);
        }
        openDoctorExamCard({
          clientId: selectedClient.id,
          visitId: activeVisit.id,
          doctorRoleId,
        });
      }
      if (workspace?.startWorkflowData) void workspace.startWorkflowData();
    });

    button.addEventListener("dblclick", async (event) => {
      if (
        event.target.closest("[data-row-doctor-role-id]") ||
        event.target.closest("[data-copy-value]") ||
        event.target.closest("a, input, select, textarea")
      ) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      if (clientRowClickTimer) {
        window.clearTimeout(clientRowClickTimer);
        clientRowClickTimer = null;
      }

      const nextClientId = Number(button.dataset.clientId);
      const nextEncounterId = button.dataset.encounterId ? Number(button.dataset.encounterId) : null;
      appState.selectedClientId = nextClientId;
      appState.selectedEncounterId = nextEncounterId;
      appState.activeVisitId = activateClientEncounter(nextClientId, nextEncounterId)?.id || null;
      persistDemoState();

      let selectedClient = getSelectedClient();
      try {
        selectedClient = await ensureFullClientLoaded(selectedClient);
      } catch (error) {
        showToast(humanizeApiError(error, "Не удалось загрузить карточку клиента"));
        return;
      }

      if (selectedClient) {
        await openClientModalWithServiceGroup(selectedClient.id, { client: selectedClient });
      }
    });
  });

  // Только кнопки врачей: форма карточки осмотра тоже несёт data-doctor-role-id, и
  // клик по её кнопке «удалить врача» (или по подписи поля) всплывал до этого
  // обработчика. Он заново грузил осмотры и открывал карточку: «удалённый» врач
  // возвращался в браузере и снималось его исключение из обращения, а при
  // следующем сохранении или печати сервер возвращал врача отметкой.
  contentRoot.querySelectorAll("button[data-doctor-role-id]").forEach((button) => {
    button.addEventListener("click", async () => {
      const doctorRoleId = button.dataset.doctorRoleId;
      const selectedClient = getSelectedClient();

      if (!selectedClient) {
        showToast("Сначала выбери клиента");
        return;
      }

      if (!doctorRoleId) {
        const label = button.dataset.doctorLabel || "врач";
        showToast(`Для "${label}" шаблон пока не добавлен`);
        return;
      }

      // Кнопка врача в шапке открывает карточку выбранной строки журнала, а не
      // последнего обращения клиента: иначе у пары ВУ + 071у она всегда
      // открывалась на 071у.
      const activeVisit =
        activateClientEncounter(selectedClient.id, appState.selectedEncounterId) ||
        getOrCreateDraftVisit(selectedClient.id);
      await loadDoctorExamsForClient(selectedClient, activeVisit);
      openDoctorExamCard({
        clientId: selectedClient.id,
        visitId: activeVisit.id,
        doctorRoleId,
      });
    });
  });

  contentRoot.querySelectorAll("[data-template-preview-role-id]").forEach((button) => {
    button.addEventListener("click", async () => {
      const doctorRoleId = button.dataset.templatePreviewRoleId;
      const previewClient = getSelectedClient() || getClientPool()[0];

      if (!previewClient) {
        showToast("Нет клиента для предпросмотра формы");
        return;
      }

      appState.selectedClientId = previewClient.id;
      await loadDoctorExamsForClient(previewClient, getCurrentVisitForClient(previewClient.id));
      openDoctorExamCard({
        clientId: previewClient.id,
        doctorRoleId,
      });
    });
  });

  contentRoot.querySelector("[data-refresh-document-templates]")?.addEventListener("click", async () => {
    data.templateOperationStatus = "Перечитываем шаблоны...";
    renderApp();
    try {
      await refreshDocumentTemplatesFromBackend();
    } catch (error) {
      data.templateOperationStatus = humanizeApiError(error, "Не удалось перечитать шаблоны");
      renderApp();
    }
  });

  contentRoot.querySelectorAll("[data-download-document-template]").forEach((button) => {
    button.addEventListener("click", async () => {
      const templateId = button.dataset.downloadDocumentTemplate;
      if (!templateId) return;
      try {
        const template = (data.documentTemplates || []).find((item) => String(item.id) === String(templateId));
        const fileName = template?.file_name || template?.name || `template-${templateId}`;
        await downloadAuthorizedFileUrl(buildTemplateFileUrl(templateId, await resolveWorkspaceCenterId()), fileName);
        showToast(`Шаблон скачивается: ${fileName}`);
      } catch (error) {
        showToast(humanizeApiError(error, "Не удалось скачать шаблон"));
      }
    });
  });

  contentRoot.querySelectorAll("[data-replace-document-template]").forEach((button) => {
    button.addEventListener("click", () => {
      const templateId = button.dataset.replaceDocumentTemplate;
      const input = document.getElementById("documentTemplateUploadInput");
      if (!templateId || !input) return;
      const template = data.documentTemplates.find((item) => String(item.id) === String(templateId));
      const templateName = template?.name || template?.file_name || "этот шаблон";
      if (!window.confirm(`Заменить файл «${templateName}»?\n\nДокументы, которые уже сформированы, не изменятся.`)) {
        return;
      }
      input.dataset.templateId = templateId;
      input.click();
    });
  });

  contentRoot.querySelectorAll("[data-reset-document-template]").forEach((button) => {
    button.addEventListener("click", async () => {
      const templateId = button.dataset.resetDocumentTemplate;
      if (!templateId || !window.confirm("Удалить клиентскую версию и вернуть встроенный шаблон?")) return;
      data.templateOperationStatus = "Возвращаем встроенный шаблон...";
      renderApp();
      try {
        await resetDocumentTemplateFile(templateId);
      } catch (error) {
        data.templateOperationStatus = humanizeApiError(error, "Не удалось вернуть исходный шаблон");
        renderApp();
      }
    });
  });

  document.getElementById("documentTemplateUploadInput")?.addEventListener("change", async (event) => {
    const input = event.target;
    const templateId = input.dataset.templateId;
    const file = input.files?.[0];
    if (!templateId || !file) return;
    data.templateOperationStatus = "Загружаем новый файл шаблона...";
    renderApp();
    try {
      await replaceDocumentTemplateFile(templateId, file);
    } catch (error) {
      data.templateOperationStatus = humanizeApiError(error, "Не удалось обновить шаблон");
      renderApp();
    } finally {
      input.value = "";
    }
  });

  contentRoot.querySelectorAll("[data-doctor-name-input]").forEach((input) => {
    input.addEventListener("change", async (event) => {
      const roleId = input.dataset.doctorNameInput;
      const status = contentRoot.querySelector(`[data-doctor-name-status="${CSS.escape(roleId)}"]`);
      input.disabled = true;
      if (status) status.textContent = "Сохраняем...";
      try {
        await queueDoctorFullNameSave(roleId, event.target.value);
        if (status) status.textContent = "Сохранено на сервере";
        showToast("ФИО врача сохранено и будет применено к новым документам");
      } catch (error) {
        event.target.value = getDoctorFullName(roleId);
        if (status) status.textContent = "Не сохранено";
        showToast(humanizeApiError(error, "Не удалось сохранить ФИО врача"));
      } finally {
        input.disabled = false;
      }
    });
  });

  contentRoot.querySelectorAll("[data-demo-toast]").forEach((button) => {
    button.addEventListener("click", () => showToast(button.dataset.demoToast));
  });

  contentRoot.querySelectorAll("[data-copy-value]").forEach((button) => {
    const copyValue = async (event) => {
      event.preventDefault();
      event.stopPropagation();
      await copyTextToClipboard(button.dataset.copyValue, button.dataset.copyMessage || "Скопировано");
    };
    button.addEventListener("click", copyValue);
    button.addEventListener("dblclick", (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    button.addEventListener("keydown", async (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      await copyValue(event);
    });
  });

  const chairmanForm = contentRoot.querySelector('.chairman-form[data-doctor-role-id="chairman"]');
  const chairmanActions = chairmanForm?.querySelector(".chairman-actions");
  if (chairmanForm && chairmanActions && !chairmanActions.querySelector("[data-chairman-print]")) {
    const formExam = data.doctorExams.find((item) => String(item.id) === String(chairmanForm.dataset.examId || ""));
    const formVisit = formExam
      ? data.visits.find((item) => String(item.id) === String(formExam.visitId))
      : getCurrentVisitForClient(appState.selectedClientId);
    const formPrintAction = getChairmanPrintActionForVisit(formVisit);
    const opensPrintMenu = formPrintAction.kind === "menu";
    const createPrintButton = (label, kind) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "chairman-action-btn";
      button.dataset.chairmanPrint = kind;
      button.textContent = label;
      return button;
    };
    const printButton = createPrintButton(formPrintAction.label, formPrintAction.kind || "conclusion");
    chairmanActions.prepend(printButton);

    let chairmanPrintBlankState = {
      blanks: new Map(),
      findBlank: async () => null,
    };

    const openChairmanPrintMenu = () => {
      const exam = data.doctorExams.find((item) => String(item.id) === String(chairmanForm.dataset.examId || ""));
      const client = exam
        ? getClientPool().find((item) => String(item.id) === String(exam.clientId))
        : getSelectedClient();
      const visit = exam
        ? data.visits.find((item) => String(item.id) === String(exam.visitId))
        : client
          ? getCurrentVisitForClient(client.id)
          : formVisit;
      const existingBlankNumber =
        client?.referenceNumber ||
        client?.rawApiClient?.reference_number ||
        "";
      const centerName = getCenterNameForContext(visit?.centerId || client?.centerId, visit, client);
      const selectedPrintBlanks = new Map();
      const chairmanBatchStates = new Map();
      const chairmanManualDrafts = new Set();
      let refreshChairmanBatchControls = () => {};
      const certificatePrintGroup = CHAIRMAN_CERTIFICATE_PRINT_GROUPS.get(getChairmanFormConfigForVisit(visit).type) || null;
      const certificateTemplateMenu = Boolean(certificatePrintGroup);
      // В обращении ЛМК окно печати показывает только типографский бланк ЛМК:
      // документы профосмотра (29Н) остаются в окне печати профосмотра.
      const isLmkVisit = getChairmanFormConfigForVisit(visit).type === "lmk";
      const showProfDocuments = !isLmkVisit;
      // Справка ЛМК печатается на чистом листе А4 без номерного бланка; кнопка есть
      // в любом окне печати ЛМК. Если в обращении только услуга «ЛМК справка», а книжки
      // ЛМК нет, окно бланка с номером не показывается.
      const showLmkCertificate = isLmkVisit;
      const showLmkBlank = !isLmkVisit || chairmanVisitHasLmkBook(visit) || !chairmanVisitHasLmkCertificate(visit);
      // Карточка профосмотра печатает только документы профосмотра: бланка ЛМК в её окне нет.
      const profOnlyMenu = !certificateTemplateMenu && getChairmanFormConfigForVisit(visit).type === "prof";
      let selectedCertificateType = certificatePrintGroup?.currentType || "";
      let selectedCertificateSeries = getChairmanCertificatePrintSeries(selectedCertificateType, client);
      let selectedBlankSeries = "ЛМК";
      let chairmanBlankNumberEdited = false;
      const getSelectedCertificateSeries = () => selectedCertificateSeries;
      chairmanPrintBlankState = {
        blanks: selectedPrintBlanks,
        manualDrafts: chairmanManualDrafts,
        blankPicking: false,
        findBlank: async () => null,
        selectedSeries: certificateTemplateMenu ? selectedCertificateSeries : selectedBlankSeries,
      };
      const splitExistingBlankNumber = (series) => {
        const normalizedSeries = normalizeBlankSeries(series);
        const documentBlank = visit
          ? getDocumentsForVisit(visit.id).find((item) => normalizeBlankSeries(item.blankNumber).toLowerCase().startsWith(normalizedSeries.toLowerCase()))?.blankNumber
          : "";
        const fullNumber = normalizeBlankSeries(documentBlank || (normalizedSeries === "ЛМК" ? existingBlankNumber : ""));
        if (!fullNumber) return "";
        return fullNumber.toLowerCase().startsWith(normalizedSeries.toLowerCase())
          ? fullNumber.slice(normalizedSeries.length).trim()
          : fullNumber;
      };
      const findLatestCertificateDocument = (certificateType) =>
        findLatestCertificateDocumentForVisit(certificateType, visit, client);
      if (certificateTemplateMenu) {
        certificatePrintGroup.items.forEach(([certificateType]) => {
          const series = getChairmanCertificatePrintSeries(certificateType, client);
          if (!series) return;
          const previousDocument = findLatestCertificateDocument(certificateType);
          if (previousDocument?.blankFormId) {
            selectedPrintBlanks.set(series, {
              id: previousDocument.blankFormId,
              series,
              full_number: previousDocument.blankNumber || "",
              status: "issued",
              generated_document_id: previousDocument.backendId || previousDocument.id || null,
            });
          }
        });
      } else {
        const previousBookDocument = findLatestCertificateDocument("lmk_title");
        if (previousBookDocument?.blankFormId) {
          selectedPrintBlanks.set(selectedBlankSeries, {
            id: previousBookDocument.blankFormId,
            series: selectedBlankSeries,
            full_number: previousBookDocument.blankNumber || "",
            status: "issued",
            generated_document_id: previousBookDocument.backendId || previousBookDocument.id || null,
          });
        }
      }
      openActionModal(
        "Печать результатов:",
        certificateTemplateMenu
          ? `
          <div class="driver-print-classic chairman-print-results chairman-print-results--certificates">
            ${renderPrintCenterContext(centerName)}
            <input class="driver-print-classic__fio" value="${escapeHtml(client?.fullName || "Клиент")}" readonly />

            <div class="driver-print-classic__caption">Укажите серию и номер бланка:</div>
            <div class="driver-print-classic__lookup">
              <input id="chairmanCertificateBlankSeries" class="driver-print-classic__input driver-print-classic__input--series" value="${escapeHtml(getSelectedCertificateSeries())}" aria-label="Серия бланка" role="button" readonly />
              <input id="chairmanCertificateBlankNumber" class="driver-print-classic__input" value="${escapeHtml(splitExistingBlankNumber(getSelectedCertificateSeries()))}" aria-label="Номер бланка" readonly />
              <button type="button" class="driver-print-classic__button driver-print-classic__button--find" data-chairman-certificate-find-blank>Найти номер</button>
              <button type="button" class="driver-print-classic__button" data-chairman-manual-blank hidden>Проверить номер</button>
            </div>
            <div id="chairmanBatchPartControls" hidden></div>

            <div class="chairman-print-results__row chairman-print-results__row--top">
              <button type="button" class="driver-print-classic__button" data-chairman-print-current-certificate>Печать справки</button>
              <button type="button" class="driver-print-classic__button" data-chairman-print-certificate-duplicate>Печать дубликата</button>
            </div>
            ${certificatePrintGroup.items.map(([type, label]) => `<button type="button" class="driver-print-classic__button chairman-print-results__wide" data-chairman-print-menu-kind="${escapeHtml(type)}_certificate">${escapeHtml(label)}</button>`).join("")}
          </div>
        `
          : profOnlyMenu
          ? `
          <div class="driver-print-classic chairman-print-results chairman-print-results--prof">
            ${renderPrintCenterContext(centerName)}
            <input class="driver-print-classic__fio" value="${escapeHtml(client?.fullName || "Клиент")}" readonly />

            <div class="chairman-print-results__section chairman-print-results__section--automatic">
              <div class="driver-print-classic__caption">Документы профосмотра — номер присваивается автоматически:</div>
              <div class="driver-print-classic__lookup chairman-print-results__auto-lookup">
                <input class="driver-print-classic__input driver-print-classic__input--series" value="29Н" aria-label="Серия документов профосмотра" readonly />
                <input class="driver-print-classic__input chairman-print-results__auto-number" value="При печати" aria-label="Автоматический номер документа" readonly />
              </div>
            </div>
            <button type="button" class="driver-print-classic__button chairman-print-results__wide" data-chairman-print-menu-kind="prof_conclusion">Проф. осмотр</button>
            <button type="button" class="driver-print-classic__button chairman-print-results__wide" data-chairman-print-menu-kind="prof_ambulatory_extract">Выписка из амбулаторной карты</button>
            <button type="button" class="driver-print-classic__button chairman-print-results__wide" data-chairman-print-menu-kind="prof_ambulatory">Амб. Карта 25У</button>
            <button type="button" class="driver-print-classic__button chairman-print-results__wide chairman-print-results__wide--right" disabled>Результат ЭКГ</button>
          </div>
        `
          : `
          <div class="driver-print-classic chairman-print-results chairman-print-results--lmk">
            ${renderPrintCenterContext(centerName)}
            <input class="driver-print-classic__fio" value="${escapeHtml(client?.fullName || "Клиент")}" readonly />

            ${showLmkBlank ? `
            <div class="chairman-print-results__section">
              <div class="driver-print-classic__caption">Типографский бланк ЛМК:</div>
              <div class="driver-print-classic__lookup">
                <input id="chairmanPrintBlankSeries" class="driver-print-classic__input driver-print-classic__input--series" value="${escapeHtml(selectedBlankSeries)}" aria-label="Серия бланка ЛМК" role="button" readonly />
                <input id="chairmanPrintBlankNumber" class="driver-print-classic__input" value="${escapeHtml(splitExistingBlankNumber(selectedBlankSeries))}" aria-label="Номер бланка ЛМК" inputmode="numeric" autocomplete="off" />
                <button type="button" class="driver-print-classic__button driver-print-classic__button--find" data-chairman-print-find-blank>Найти номер</button>
                <button type="button" class="driver-print-classic__button" data-chairman-manual-blank hidden>Проверить номер</button>
              </div>
              <div id="chairmanBatchPartControls" hidden></div>
              <div class="driver-print-classic__blank-actions">
                <button type="button" class="driver-print-classic__button" data-chairman-print-release-blank>Освободить номер</button>
                <button type="button" class="driver-print-classic__button driver-print-classic__button--spoiled" data-chairman-print-spoil-blank>Бракованный бланк</button>
              </div>
              <button type="button" class="driver-print-classic__button chairman-print-results__wide chairman-print-results__book" data-chairman-print-menu-kind="lmk_title">Личная медицинская книжка</button>
            </div>
            ` : ""}

            ${showLmkCertificate ? `
            <div class="chairman-print-results__section chairman-print-results__section--automatic">
              <div class="driver-print-classic__caption">Справка ЛМК — на чистом листе А4, номер присваивается автоматически:</div>
            </div>
            <button type="button" class="driver-print-classic__button chairman-print-results__wide" data-chairman-print-menu-kind="lmk_certificate">Печать справки ЛМК</button>
            ` : ""}

            ${showProfDocuments ? `
            <div class="chairman-print-results__section chairman-print-results__section--automatic">
              <div class="driver-print-classic__caption">Документы профосмотра — номер присваивается автоматически:</div>
              <div class="driver-print-classic__lookup chairman-print-results__auto-lookup">
                <input class="driver-print-classic__input driver-print-classic__input--series" value="29Н" aria-label="Серия документов профосмотра" readonly />
                <input class="driver-print-classic__input chairman-print-results__auto-number" value="При печати" aria-label="Автоматический номер документа" readonly />
              </div>
            </div>
            <div class="chairman-print-results__row chairman-print-results__row--top">
              <button type="button" class="driver-print-classic__button" data-chairman-print-menu-kind="lmk_certificate">Печать справки</button>
              <button type="button" class="driver-print-classic__button" disabled>Печать дубликата</button>
            </div>
            <button type="button" class="driver-print-classic__button chairman-print-results__wide" data-chairman-print-menu-kind="prof_conclusion">Проф. осмотр</button>
            <button type="button" class="driver-print-classic__button chairman-print-results__wide" data-chairman-print-menu-kind="prof_ambulatory_extract">Выписка из амбулаторной карты</button>
            <button type="button" class="driver-print-classic__button chairman-print-results__wide" data-chairman-print-menu-kind="prof_ambulatory">Амб. Карта 25У</button>
            <button type="button" class="driver-print-classic__button chairman-print-results__wide chairman-print-results__wide--right" disabled>Результат ЭКГ</button>
            ` : ""}
          </div>
        `,
        "modal--driver-print",
      );

      const selectCertificateType = (certificateType) => {
        if (chairmanPrintBlankState.blankPicking) return;
        if (!certificatePrintGroup?.items.some(([type]) => type === certificateType)) return;
        const defaultSeries = getChairmanCertificatePrintSeries(certificateType, client);
        if (!defaultSeries) return;
        const certificateTypeChanged = selectedCertificateType !== certificateType;
        selectedCertificateType = certificateType;
        if (certificateTypeChanged || !selectedCertificateSeries) {
          selectedCertificateSeries = defaultSeries;
        }
        const series = getSelectedCertificateSeries();
        chairmanPrintBlankState.selectedSeries = series;
        const blank = selectedPrintBlanks.get(series);
        const blankParts = blank ? getDriverPrintBlankParts(blank, series) : null;
        const seriesInput = document.getElementById("chairmanCertificateBlankSeries");
        const numberInput = document.getElementById("chairmanCertificateBlankNumber");
        if (seriesInput) seriesInput.value = series;
        if (certificateTypeChanged) {
          chairmanManualDrafts.delete(series);
          if (numberInput) numberInput.value = blankParts?.number || blankParts?.fullNumber || splitExistingBlankNumber(series);
          void refreshChairmanBatchControls();
        }
      };

      const selectCertificateSeries = (series) => {
        if (chairmanPrintBlankState.blankPicking) return;
        const normalizedSeries = normalizeBlankSeries(series);
        if (!normalizedSeries) return;
        selectedCertificateSeries = normalizedSeries;
        chairmanPrintBlankState.selectedSeries = normalizedSeries;
        const seriesInput = document.getElementById("chairmanCertificateBlankSeries");
        const numberInput = document.getElementById("chairmanCertificateBlankNumber");
        const blank = selectedPrintBlanks.get(normalizedSeries);
        const blankParts = blank ? getDriverPrintBlankParts(blank, normalizedSeries) : null;
        if (seriesInput) seriesInput.value = normalizedSeries;
        if (numberInput) numberInput.value = blankParts?.number || blankParts?.fullNumber || splitExistingBlankNumber(normalizedSeries);
        chairmanManualDrafts.delete(normalizedSeries);
        void refreshChairmanBatchControls();
      };

      const selectBlankSeries = (series) => {
        if (chairmanPrintBlankState.blankPicking) return;
        const normalizedSeries = normalizeBlankSeries(series);
        if (!normalizedSeries) return;
        selectedBlankSeries = normalizedSeries;
        chairmanPrintBlankState.selectedSeries = normalizedSeries;
        const seriesInput = document.getElementById("chairmanPrintBlankSeries");
        const numberInput = document.getElementById("chairmanPrintBlankNumber");
        const blank = selectedPrintBlanks.get(normalizedSeries);
        const blankParts = blank ? getDriverPrintBlankParts(blank, normalizedSeries) : null;
        if (seriesInput) seriesInput.value = normalizedSeries;
        if (numberInput) numberInput.value = blankParts?.number || blankParts?.fullNumber || splitExistingBlankNumber(normalizedSeries);
        chairmanBlankNumberEdited = false;
        chairmanManualDrafts.delete(normalizedSeries);
        void refreshChairmanBatchControls();
      };

      const getChairmanBatchState = async (series) => {
        const key = normalizeBlankSeries(series);
        if (!chairmanBatchStates.has(key)) {
          const pending = (async () => {
            const certificateType = getDriverPrintCertificateType(key);
            const state = {
              selectedSeries: key, selectedCertificateType: certificateType, seriesOptions: [],
              centerId: await resolveCenterIdForVisit(visit, client),
              blankType: resolveDriverPrintBlankType({ selectedSeries: key, selectedCertificateType: certificateType }),
              batchParts: [], batchPartId: null,
            };
            await loadDriverFlowBatchParts(state);
            return state;
          })();
          chairmanBatchStates.set(key, pending);
        }
        return chairmanBatchStates.get(key);
      };
      refreshChairmanBatchControls = async () => {
        const series = chairmanPrintBlankState.selectedSeries;
        const controls = document.getElementById("chairmanBatchPartControls");
        if (!controls) return;
        const input = document.getElementById(certificateTemplateMenu ? "chairmanCertificateBlankNumber" : "chairmanPrintBlankNumber");
        const manualButton = actionModalContent?.querySelector("[data-chairman-manual-blank]");
        if (input) input.readOnly = true;
        if (manualButton) manualButton.hidden = true;
        try {
          const state = await getChairmanBatchState(series);
          if (chairmanPrintBlankState.selectedSeries !== series || document.getElementById("chairmanBatchPartControls") !== controls) return;
          const manualAllowed = isStockNumberedFlow(series, state.blankType) || state.batchParts.length > 0;
          if (input) input.readOnly = !manualAllowed;
          if (manualButton) manualButton.hidden = !manualAllowed;
          controls.hidden = !state.batchParts.length && !state.batchPartsError && !isStockNumberedFlow(series, state.blankType);
          controls.innerHTML = state.batchPartsError
            ? `<div class="driver-print-classic__error">${escapeHtml(state.batchPartsError)}</div>`
            : renderDriverFlowBatchControls(state, "chairmanBatchPart", chairmanPrintBlankState.blankPicking);
          // Как в окне водительской справки: вписанный вручную номер при смене пачки остаётся,
          // сбрасывается лишь номер, подобранный из прежней пачки.
          controls.querySelector("#chairmanBatchPart")?.addEventListener("change", (event) => {
            state.batchPartId = parseBlankBatchPartChoice(event.target.value);
            storeBlankBatchPart(state);
            if (!isBlankPickedFromPack(selectedPrintBlanks.get(series))) return;
            selectedPrintBlanks.delete(series);
            if (input && !chairmanManualDrafts.has(series)) input.value = "";
          });
        } catch (error) {
          showToast(humanizeApiError(error, "Не удалось загрузить пачки бланков"));
        }
      };
      // Пачку удалили, пока окно было открыто: перечитываем пачки серии и перерисовываем список.
      const reloadChairmanBatchPartsAfterDelete = async (series) => {
        const message = await reloadDriverFlowBatchPartsAfterDelete(await getChairmanBatchState(series));
        void refreshChairmanBatchControls();
        return message;
      };
      const chairmanNumberInput = document.getElementById(certificateTemplateMenu ? "chairmanCertificateBlankNumber" : "chairmanPrintBlankNumber");
      const setChairmanBlankBusy = (busy) => {
        if (chairmanPrintBlankState.blanks !== selectedPrintBlanks) return;
        chairmanPrintBlankState.blankPicking = busy;
        actionModalContent?.querySelectorAll("#chairmanBatchPart, #chairmanCertificateBlankSeries, #chairmanPrintBlankSeries, #chairmanCertificateBlankNumber, #chairmanPrintBlankNumber, [data-chairman-certificate-find-blank], [data-chairman-print-find-blank], [data-chairman-manual-blank]").forEach((control) => { control.disabled = busy; });
      };
      const pickManualChairmanBlank = async (event) => {
        if (chairmanPrintBlankState.blankPicking) return;
        if (!certificateTemplateMenu) { await pickChairmanManualBlank(); return; }
        const series = chairmanPrintBlankState.selectedSeries;
        const number = String(chairmanNumberInput?.value || "").trim();
        if (!number) { showToast("Введите номер бланка"); return; }
        // В поле номер уже выбранного бланка: проверять нечего, как в окне ЛМК.
        // Повторная проверка сбросила бы выданный бланк как «уже не свободен».
        const selectedBlank = selectedPrintBlanks.get(series);
        const selectedParts = selectedBlank?.id ? getDriverPrintBlankParts(selectedBlank, series) : null;
        if (selectedParts && number === String(selectedParts.number || selectedParts.fullNumber || "").trim()) {
          showToast(`Бланк ${selectedParts.fullNumber || number} уже выбран`);
          return;
        }
        setChairmanBlankBusy(true);
        try {
          // Вписанный номер ищем без пачки: она нужна только «Найти номер».
          const state = await getChairmanBatchState(series);
          const blank = await pickManualDriverBlank(state, number);
          if (chairmanPrintBlankState.selectedSeries !== series) return;
          selectedPrintBlanks.set(series, blank);
          chairmanManualDrafts.delete(series);
          if (chairmanNumberInput) chairmanNumberInput.value = getDriverPrintBlankParts(blank, series).number;
          showToast(`Бланк ${blank.full_number} проверен, выбор записан в историю`);
        } catch (error) {
          selectedPrintBlanks.delete(series);
          showToast(humanizeApiError(error, "Номер не найден в заведённых партиях или уже занят"));
        } finally {
          setChairmanBlankBusy(false);
        }
      };
      actionModalContent?.querySelector("[data-chairman-manual-blank]")?.addEventListener("click", pickManualChairmanBlank);
      void refreshChairmanBatchControls();
      const resolveChairmanPrintBlank = async (series) => {
        const normalizedSeries = normalizeBlankSeries(series);
        const numberInput = document.getElementById("chairmanPrintBlankNumber");
        const number = String(numberInput?.value || "").trim();
        const currentBlank = selectedPrintBlanks.get(normalizedSeries);
        const currentParts = currentBlank ? getDriverPrintBlankParts(currentBlank, normalizedSeries) : null;
        // Неизменённый выданный бланк этого обращения можно напечатать повторно.
        if (currentBlank?.id && number === String(currentParts?.number || currentParts?.fullNumber || "").trim()) {
          return currentBlank;
        }
        selectedPrintBlanks.delete(normalizedSeries);
        if (!number) return null;
        if (!/^\d+$/.test(number)) throw new Error("Номер бланка должен содержать только цифры");
        if (!client || !visit) throw new Error("Сначала выберите клиента и обращение");

        setChairmanBlankBusy(true);
        try {
          // Вписанный номер ищем без пачки: смена пачки во время проверки его не отменяет.
          const state = await getChairmanBatchState(normalizedSeries);
          const blank = await pickManualDriverBlank(state, number);
          if (
            document.getElementById("chairmanPrintBlankNumber") !== numberInput ||
            String(numberInput?.value || "").trim() !== number ||
            chairmanPrintBlankState.blanks !== selectedPrintBlanks ||
            chairmanPrintBlankState.selectedSeries !== normalizedSeries
          ) {
            throw new Error("Номер или серия бланка изменены. Повторите выбор номера");
          }
          selectedPrintBlanks.set(normalizedSeries, blank);
          const blankParts = getDriverPrintBlankParts(blank, normalizedSeries);
          numberInput.value = blankParts.number || blankParts.fullNumber || "";
          chairmanBlankNumberEdited = false;
          chairmanManualDrafts.delete(normalizedSeries);
          return blank;
        } finally {
          setChairmanBlankBusy(false);
        }
      };
      chairmanPrintBlankState.resolveBlank = resolveChairmanPrintBlank;

      const findChairmanBlank = async (series, button = null, options = {}) => {
        if (chairmanPrintBlankState.blankPicking) return null;
        const normalizedSeries = normalizeBlankSeries(series);
        const input = options.updateInput === false
          ? null
          : certificateTemplateMenu
            ? document.getElementById("chairmanCertificateBlankNumber")
            : document.getElementById("chairmanPrintBlankNumber");
        const lookupInputValue = input?.value;
        const lookupBlank = selectedPrintBlanks.get(normalizedSeries);
        let lookupBatchState = null;
        let lookupBatchPartId = null;
        const isCurrentLookup = () => chairmanPrintBlankState.blanks === selectedPrintBlanks &&
          (!lookupBatchState || getDriverFlowBatchPartId(lookupBatchState) === lookupBatchPartId) &&
          (!input || (
            document.getElementById(certificateTemplateMenu ? "chairmanCertificateBlankNumber" : "chairmanPrintBlankNumber") === input &&
            input.value === lookupInputValue &&
            chairmanPrintBlankState.selectedSeries === normalizedSeries &&
            selectedPrintBlanks.get(normalizedSeries) === lookupBlank
          ));
        if (!client || !visit) {
          showToast("Сначала выбери клиента и обращение");
          return null;
        }

        setChairmanBlankBusy(true);
        try {
          const batchState = await getChairmanBatchState(normalizedSeries);
          lookupBatchState = batchState;
          lookupBatchPartId = getDriverFlowBatchPartId(batchState);
          const centerId = batchState.centerId;
          const certificateType = getDriverPrintCertificateType(normalizedSeries);
          const lookupSeries = isNumberedCertificatePrintType(certificateType)
            ? getNumberedCertificateLookupSeriesForType(certificateType)
            : normalizedSeries;
          const query = new URLSearchParams({
            blank_type: resolveDriverPrintBlankType({
              selectedSeries: normalizedSeries,
              selectedCertificateType: certificateType,
            }),
            center_id: String(centerId),
            series: lookupSeries,
          });
          applyDriverFlowBatchPart(query, batchState);
          let blank = null;
          const blankType = query.get("blank_type");
          const shouldAutoCreateImmediately =
            !batchState.batchParts.length &&
            !isPreenteredBlankSeries(normalizedSeries) &&
            !isStrictDriverBlankSeries(lookupSeries, blankType) &&
            !canAutoCreateChairmanBlankSeries(lookupSeries);
          if (isStrictDriverBlankSeries(lookupSeries, blankType)) query.set("strict_only", "true");
          try {
            if (shouldAutoCreateImmediately) query.set("auto_create", "true");
            blank = normalizeDriverPrintBlank(await apiRequest(`/blanks/forms/next?${query.toString()}`));
          } catch (error) {
            if (batchState.batchParts.length) throw error;
            if (!canAutoCreateChairmanBlankSeries(lookupSeries)) {
              throw error;
            }
            query.set("auto_create", "true");
            blank = normalizeDriverPrintBlank(await apiRequest(`/blanks/forms/next?${query.toString()}`));
          }
          if (!isCurrentLookup()) return null;
          selectedPrintBlanks.set(normalizedSeries, blank);
          chairmanManualDrafts.delete(normalizedSeries);
          const blankParts = getDriverPrintBlankParts(blank, normalizedSeries);
          const resolvedBlankNumber = blankParts.number || blankParts.fullNumber || "";
          if (input) input.value = resolvedBlankNumber;
          chairmanBlankNumberEdited = false;
          if (!options.silent) {
            showToast(resolvedBlankNumber ? `Номер ${normalizedSeries} подставлен` : `Свободный номер ${normalizedSeries} не найден`);
          }
          return blank;
        } catch (error) {
          if (!isCurrentLookup()) return null;
          selectedPrintBlanks.delete(normalizedSeries);
          if (input && !input.value) input.value = splitExistingBlankNumber(normalizedSeries);
          const message = isDeletedBlankPartError(error)
            ? await reloadChairmanBatchPartsAfterDelete(normalizedSeries)
            : humanizeApiError(error, `Свободный номер ${normalizedSeries} не найден`);
          if (!options.silent) showToast(message);
          return null;
        } finally {
          setChairmanBlankBusy(false);
        }
      };
      chairmanPrintBlankState.findBlank = findChairmanBlank;

      const pickChairmanManualBlank = async (button = null) => {
        if (button) button.disabled = true;
        try {
          const blank = await resolveChairmanPrintBlank(selectedBlankSeries);
          showToast(blank?.id ? `Выбран бланк ${blank.full_number}` : "Введите номер бланка");
        } catch (error) {
          showToast(humanizeApiError(error, "Не удалось выбрать номер бланка"));
        } finally {
          if (button) button.disabled = false;
        }
      };
      chairmanNumberInput?.addEventListener("input", () => {
        chairmanBlankNumberEdited = true;
        chairmanManualDrafts.add(chairmanPrintBlankState.selectedSeries);
        if (certificateTemplateMenu) selectedPrintBlanks.delete(chairmanPrintBlankState.selectedSeries);
      });
      chairmanNumberInput?.addEventListener("keydown", async (event) => {
        if (event.key !== "Enter" || chairmanNumberInput.readOnly) return;
        event.preventDefault();
        await pickManualChairmanBlank(event);
      });

      actionModalContent?.querySelectorAll("[data-chairman-print-find-blank]").forEach((button) => {
        button.addEventListener("click", async (event) => {
          if (chairmanBlankNumberEdited && String(chairmanNumberInput?.value || "").trim()) {
            await pickChairmanManualBlank(event.currentTarget);
            return;
          }
          await findChairmanBlank(selectedBlankSeries, event.currentTarget);
        });
      });

      // Освобождение номера ЛМК: выданный бланк возвращается в свободные, свободный
      // просто убирается из окна. Печать книжки по нему после этого не пройдёт.
      actionModalContent?.querySelector("[data-chairman-print-release-blank]")?.addEventListener("click", async (event) => {
        const button = event.currentTarget;
        const series = selectedBlankSeries;
        button.disabled = true;
        try {
          const currentBlank = await resolveChairmanPrintBlank(series);
          if (!currentBlank?.id) {
            showToast(`Введите номер бланка или нажмите «Найти номер» для серии ${series}`);
            return;
          }
          if (currentBlank.status !== "free") {
            await apiRequest(`/blanks/forms/${Number(currentBlank.id)}/release`, {
              method: "POST",
            });
            await refreshDocumentWorkflowState(client?.id, visit?.backendId || null);
          }
          selectedPrintBlanks.delete(series);
          const numberInput = document.getElementById("chairmanPrintBlankNumber");
          if (numberInput) numberInput.value = "";
          chairmanBlankNumberEdited = false;
          showToast(`Номер ${currentBlank.full_number || ""} освобождён`);
        } catch (error) {
          showToast(humanizeApiError(error, "Не удалось освободить номер бланка"));
        } finally {
          button.disabled = false;
        }
      });

      // Списание бланка ЛМК: свободный бланк помечается испорченным, выданный
      // (книжка уже напечатана) списывается вместе с её документом.
      actionModalContent?.querySelector("[data-chairman-print-spoil-blank]")?.addEventListener("click", async (event) => {
        const button = event.currentTarget;
        const series = selectedBlankSeries;
        button.disabled = true;
        try {
          const currentBlank = await resolveChairmanPrintBlank(series);
          if (!currentBlank?.id) {
            showToast(`Введите номер бланка или нажмите «Найти номер» для серии ${series}`);
            return;
          }
          if (currentBlank.status === "free") {
            await apiRequest(`/blanks/forms/${Number(currentBlank.id)}/spoil`, {
              method: "POST",
              body: JSON.stringify({ reason: "Бракованный бланк при печати председателем" }),
            });
          } else if (currentBlank.generated_document_id) {
            await apiRequest("/documents/print-result", {
              method: "POST",
              body: JSON.stringify({
                generated_document_id: Number(currentBlank.generated_document_id),
                success: false,
                reason: "Бракованный бланк при печати председателем",
              }),
            });
          } else {
            throw new Error("Не найден сформированный документ для списания выданного бланка");
          }
          selectedPrintBlanks.delete(series);
          const numberInput = document.getElementById("chairmanPrintBlankNumber");
          if (numberInput) numberInput.value = "";
          chairmanBlankNumberEdited = false;
          await refreshDocumentWorkflowState(client?.id, visit?.backendId || null);
          // Своя пачка не выбрана, например номер вписывали вручную: следующий номер тоже впишут.
          if (needsDriverFlowBatchPartChoice(await getChairmanBatchState(series))) {
            showToast(`Бланк ${currentBlank.full_number || ""} списан. Впишите номер следующего бланка или выберите свою пачку и нажмите «Найти номер»`);
            return;
          }
          showToast(`Бланк ${currentBlank.full_number || ""} списан. Подставляем следующий номер`);
          await findChairmanBlank(series, null);
        } catch (error) {
          showToast(humanizeApiError(error, "Не удалось отметить бланк как испорченный"));
        } finally {
          button.disabled = false;
        }
      });

      const chairmanSeriesInput = actionModalContent?.querySelector("#chairmanPrintBlankSeries");
      const openChairmanSeriesPicker = (event) => {
        event.preventDefault();
        event.stopPropagation();
        openDriverPrintSeriesPicker({
          value: selectedBlankSeries,
          options: getDriverPrintSeriesPickerOptions([]),
          onSelect: selectBlankSeries,
        });
      };
      chairmanSeriesInput?.addEventListener("click", openChairmanSeriesPicker);
      chairmanSeriesInput?.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") openChairmanSeriesPicker(event);
      });

      const chairmanCertificateSeriesInput = actionModalContent?.querySelector("#chairmanCertificateBlankSeries");
      const openChairmanCertificateSeriesPicker = (event) => {
        event.preventDefault();
        event.stopPropagation();
        openDriverPrintSeriesPicker({
          value: getSelectedCertificateSeries(),
          options: getDriverPrintSeriesPickerOptions([]),
          onSelect: selectCertificateSeries,
        });
      };
      chairmanCertificateSeriesInput?.addEventListener("click", openChairmanCertificateSeriesPicker);
      chairmanCertificateSeriesInput?.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") openChairmanCertificateSeriesPicker(event);
      });

      actionModalContent?.querySelector("[data-chairman-certificate-find-blank]")?.addEventListener("click", async (event) => {
        // Вписанный вручную номер проверяем, а не заменяем первым свободным, как в окне ЛМК.
        if (
          chairmanManualDrafts.has(chairmanPrintBlankState.selectedSeries) &&
          chairmanNumberInput && !chairmanNumberInput.readOnly &&
          String(chairmanNumberInput.value || "").trim()
        ) {
          await pickManualChairmanBlank(event);
          return;
        }
        await findChairmanBlank(getSelectedCertificateSeries(), event.currentTarget);
      });

      actionModalContent?.querySelector("[data-chairman-print-current-certificate]")?.addEventListener("click", async (event) => {
        const targetWindow = openDocumentTargetWindow("Справка формируется. Не закрывайте это окно.");
        await runChairmanPrint(`${selectedCertificateType}_certificate`, "справку", event.currentTarget, targetWindow);
      });

      actionModalContent?.querySelector("[data-chairman-print-certificate-duplicate]")?.addEventListener("click", async (event) => {
        event.preventDefault();
        const targetWindow = openDocumentTargetWindow("Открываем дубликат справки.");
        const latestDocument = findLatestCertificateDocument(selectedCertificateType);
        if (!latestDocument) {
          showDocumentTargetError(targetWindow, "Для этой справки еще нет напечатанного документа.");
          showToast("Для этой справки еще нет напечатанного документа");
          return;
        }
        try {
          await openGeneratedDocumentDirectly(latestDocument, { targetWindow });
          showToast(`Дубликат открыт: ${latestDocument.title || getCertificatePrintTypeLabel(selectedCertificateType)}`);
        } catch (error) {
          showDocumentTargetError(targetWindow, humanizeApiError(error, "Не удалось открыть дубликат"));
          showToast(humanizeApiError(error, "Не удалось открыть дубликат"));
        }
      });

      actionModalContent?.querySelectorAll("[data-chairman-print-menu-kind]").forEach((button) => {
        button.addEventListener("click", async (event) => {
          event.preventDefault();
          event.stopPropagation();
          const printKind = button.dataset.chairmanPrintMenuKind || "conclusion";
          const certificateType = printKind.endsWith("_certificate") ? printKind.replace(/_certificate$/, "") : "";
          if (certificateTemplateMenu && certificateType) {
            selectCertificateType(certificateType);
          }
          const targetWindow = openDocumentTargetWindow("Документ формируется. Не закрывайте это окно.");
          await runChairmanPrint(
            printKind,
            button.textContent?.trim() || "документ",
            button,
            targetWindow,
          );
        });
      });
    };

    const runChairmanPrint = async (printKind, actionLabel, currentButton, targetWindow = null) => {
      // A background reload replaces a draft's local id with exam-<server id>.
      // Resolve the open chairman card again before saving and keep using it
      // for the client/encounter lookup after the save.
      const exam = findDoctorExamForDraft(chairmanForm.dataset.examId, "chairman");
      const examId = exam?.id;
      if (!examId) {
        showDocumentTargetError(targetWindow, "Не удалось подготовить печать из окна председателя.");
        showToast("Не удалось подготовить печать из окна председателя");
        return;
      }
      chairmanForm.dataset.examId = examId;

      if (currentButton) currentButton.disabled = true;
      const values = collectChairmanModalFormValues(chairmanForm);
      try {
        const saved = await window.saveDoctorExam?.(examId, values, {
          doctorRoleId: "chairman", waitForSecondarySync: false, throwOnError: true,
        });
        if (!saved) throw new Error(exam.__saving
          ? "Карточка ещё сохраняется. Дождитесь окончания сохранения и повторите печать."
          : "Карточка председателя недоступна. Откройте её заново и повторите печать.");
      } catch (error) {
        const message = humanizeApiError(error, "Не удалось сохранить карточку врача перед печатью.");
        showDocumentTargetError(targetWindow, message);
        showToast(message);
        if (currentButton) currentButton.disabled = false;
        return;
      }

      const client = exam
        ? getClientPool().find((item) => String(item.id) === String(exam.clientId))
        : getSelectedClient();
      // Обращение карточки может не оказаться в памяти после фоновой перезагрузки.
      // Тогда печатаем выбранную строку журнала: без обращения справка ушла бы в
      // последнее обращение клиента, а у пары ВУ + 071у это чужая строка.
      const visit =
        (exam ? data.visits.find((item) => String(item.id) === String(exam.visitId)) : null) ||
        (client ? getSelectedJournalVisitForClient(client.id) : null);
      const printType = getChairmanTemplatePrintType(visit, printKind);
      const formInfo = getChairmanFormInfo(visit, client);
      if (formInfo.printMode === "driver-flow") {
        if (targetWindow && !targetWindow.closed) targetWindow.close();
        if (client && visit) {
          appState.selectedClientId = client.id;
          appState.activeVisitId = visit.id;
          persistDemoState();
        }
        window.closeDoctorExamCard?.();
        await window.openDriverPrintFlow?.({ client, visit });
        return;
      }

      const isExplicitCertificateTemplate = String(printKind || "").endsWith("_certificate");
      const numberedCertificateSeries = opensNumberedCertificatePrintWindow(printType, printKind)
        ? getChairmanNumberedCertificateSeries(printType)
        : "";
      const certificatePrintFlowOptions = isExplicitCertificateTemplate ? null : getChairmanCertificatePrintFlowOptions(printType);

      if (numberedCertificateSeries || certificatePrintFlowOptions) {
        if (targetWindow && !targetWindow.closed) targetWindow.close();
        window.closeDoctorExamCard?.();
        const selectedFlowSeries = chairmanPrintBlankState.selectedSeries || numberedCertificateSeries;
        await window.openDriverPrintFlow?.({
          client,
          visit,
          ...(certificatePrintFlowOptions || {}),
          ...(numberedCertificateSeries
            ? {
                preselectedSeries: selectedFlowSeries,
                preselectedBlank: chairmanPrintBlankState.blanks.get(selectedFlowSeries) || null,
                selectedCertificateType: printType || "",
                legacyCertificateFlow: true,
              }
            : {}),
        });
        return;
      }

      if (printType) {
        try {
          const directPrintType = printType === "driver" ? "medical" : printType;
          const printOptions = { targetWindow };
          const certificateType = isExplicitCertificateTemplate ? printType : "";
          const autoNumberedDocument = isChairmanAutoNumberedPrintKind(printKind);
          const requiredBlankSeries = isChairmanUnnumberedPrintKind(printKind)
            ? ""
            : autoNumberedDocument
              ? getChairmanBlankSeriesForPrintKind(printKind)
              : certificateType
                ? chairmanPrintBlankState.selectedSeries || getChairmanCertificatePrintSeries(certificateType, client)
                : chairmanPrintBlankState.selectedSeries || getChairmanBlankSeriesForPrintKind(printKind);
          // 086у и 095у печатаются со сквозной автонумерацией — номер им
          // присваивается прямо при печати, без нажатия «Найти номер».
          const autoNumberedCertificate =
            Boolean(certificateType) && isNumberedCertificatePrintType(certificateType);
          if (requiredBlankSeries) {
            if (chairmanPrintBlankState.blankPicking) throw new Error("Дождитесь проверки номера бланка");
            if (printKind !== "lmk_title" && chairmanPrintBlankState.manualDrafts?.has(requiredBlankSeries)) {
              throw new Error("Проверьте введённый номер кнопкой «Проверить номер»");
            }
            let selectedBlank = chairmanPrintBlankState.blanks.get(requiredBlankSeries);
            if (printKind === "lmk_title" && chairmanPrintBlankState.resolveBlank) {
              selectedBlank = await chairmanPrintBlankState.resolveBlank(requiredBlankSeries);
            }
            if (!autoNumberedDocument && autoNumberedCertificate && !selectedBlank?.id) {
              selectedBlank = await chairmanPrintBlankState.findBlank(requiredBlankSeries, null, {
                silent: true,
              });
            }
            if (autoNumberedDocument) {
              const previousDocument = findLatestCertificateDocumentForVisit(directPrintType, visit, client);
              if (previousDocument?.blankFormId) {
                selectedBlank = {
                  id: previousDocument.blankFormId,
                  series: requiredBlankSeries,
                  full_number: previousDocument.blankNumber || "",
                  status: "issued",
                  generated_document_id: previousDocument.backendId || previousDocument.id || null,
                };
              } else if (!selectedBlank?.id) {
                selectedBlank = await chairmanPrintBlankState.findBlank(requiredBlankSeries, null, {
                  updateInput: false,
                  silent: true,
                });
              }
            }
            if (!selectedBlank?.id) {
              const message = autoNumberedDocument || autoNumberedCertificate
                ? `Не удалось присвоить автоматический номер серии ${requiredBlankSeries}.`
                : `Сначала нажмите «Найти номер» для серии ${requiredBlankSeries}.`;
              showDocumentTargetError(targetWindow, message);
              showToast(message);
              if (currentButton) currentButton.disabled = false;
              return;
            }
            printOptions.blankFormId = Number(selectedBlank.id);
          }
          const documentItem = await printDocumentForVisit(directPrintType, client, visit, printOptions);
          if (autoNumberedDocument) {
            chairmanPrintBlankState.blanks.delete(requiredBlankSeries);
          }
          actionModal?.classList.add("hidden");
          window.closeDoctorExamCard?.();
          const assignedNumber = String(documentItem?.blankNumber || "").trim();
          if (documentItem?.printOutcome === "opened") {
            showOpenedToast(
              documentItem,
              `Документ открыт: ${documentItem?.title || actionLabel}${assignedNumber ? `. Номер: ${assignedNumber}` : ""}`,
              assignedNumber ? `Номер бланка: ${assignedNumber}.` : ""
            );
          } else if (documentItem?.printOutcome === "printed") {
            showToast(`Напечатано: ${documentItem?.title || actionLabel}${assignedNumber ? `. Номер: ${assignedNumber}` : ""}`);
          } else if (documentItem?.printOutcome !== "pending" && assignedNumber) {
            // При «pending» предупреждение о принтере уже показано — номер его не должен перебить.
            showToast(`Номер бланка: ${assignedNumber}`);
          }
        } catch (error) {
          showDocumentTargetError(targetWindow, humanizeApiError(error, `Не удалось отправить ${actionLabel} в печать`));
          console.error(error);
          if (currentButton) currentButton.disabled = false;
          showToast(humanizeApiError(error, `Не удалось отправить ${actionLabel} в печать`));
        }
        return;
      }

      window.closeDoctorExamCard?.();
      await window.openDriverPrintFlow?.({ client, visit });
    };

    printButton.addEventListener("click", async (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (opensPrintMenu) {
        openChairmanPrintMenu();
        return;
      }
      const targetWindow = openDocumentTargetWindow("Документ формируется. Не закрывайте это окно.");
      await runChairmanPrint(printButton.dataset.chairmanPrint || "conclusion", printButton.textContent?.trim() || "\u0434\u043e\u043a\u0443\u043c\u0435\u043d\u0442", printButton, targetWindow);
    });
  }

  window.bindBlanksHandlers?.();
  bindColumnResize();
  window.bindServiceCardHandlers?.();
}

function bindMedicalRecordPanelResize() {
  const panel = document.querySelector("[data-medical-record-panel]");
  const handle = document.querySelector("[data-medical-record-resize]");
  if (!panel || !handle || handle.dataset.bound === "true") return;

  handle.dataset.bound = "true";
  handle.addEventListener("mousedown", (event) => {
    event.preventDefault();
    const startY = event.clientY;
    const startHeight = panel.getBoundingClientRect().height;

    const onMove = (moveEvent) => {
      const nextHeight = Math.min(520, Math.max(160, startHeight + (moveEvent.clientY - startY)));
      panel.style.height = `${nextHeight}px`;
    };

    const onUp = () => {
      persistMedicalRecordPanelHeight(panel.getBoundingClientRect().height);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  });
}

function holdRenderApp() {
  renderAppHoldCount += 1;
}

// После печати договора одна перерисовка вместо нескольких подряд: журнал,
// отметки врачей и бланки перерисовывали всю страницу, и экран мигал.
function releaseRenderApp({ render = false } = {}) {
  renderAppHoldCount = Math.max(0, renderAppHoldCount - 1);
  if (renderAppHoldCount > 0) return;
  const shouldRender = render || renderAppSkipped;
  renderAppSkipped = false;
  if (shouldRender) renderApp();
}

function renderApp() {
  _clientPoolCache = null;
  if (renderAppHoldCount > 0) {
    renderAppSkipped = true;
    return;
  }
  if (
    (appState.page === "reports" && !canAccessReportsWorkspace()) ||
    (appState.page === "journal" && !canViewAuditJournal()) ||
    (appState.page === "agents" && !canManagePrintAgents()) ||
    (appState.page === "schedule" && !canViewWorkSchedule()) ||
    (appState.page === "cash" && !canAccessCashWorkspace()) ||
    (appState.page === "blanks" && !canAccessBlanksWorkspace()) ||
    (SERVICE_WORKSPACE_PAGES.includes(appState.page) && !canAccessServiceWorkspace())
  ) {
    appState.page = appState.auth.accessToken ? "dashboard" : "start";
  }
  document.body.dataset.page = appState.page;
  const workspaceCenterName = getWorkspaceCenterName();
  // Цветовая метка медцентра. Раньше здесь была развилка на два центра, и
  // третий красился как первый — оператор не видел, где он работает.
  const workspaceCenterSlot = WORKSPACE_CENTER_NAMES.indexOf(workspaceCenterName);
  document.body.dataset.center = `center-${workspaceCenterSlot >= 0 ? workspaceCenterSlot + 1 : 1}`;

  const isCenterPinned = Boolean(getPinnedCenterName());
  const allowedCenterNames = getAllowedCenterNames();
  if (centerSelect) {
    syncCenterSelectOptions();
    centerSelect.value = workspaceCenterName;
    centerSelect.disabled = isCenterPinned;
  }
  if (workspaceCenter) {
    workspaceCenter.dataset.center = document.body.dataset.center;
    workspaceCenter.title = isCenterPinned
      ? `Вы работаете только в этом медцентре: ${workspaceCenterName}`
      : allowedCenterNames.length
        ? `Текущая работа: ${workspaceCenterName}. Вам доступны: ${allowedCenterNames.join(", ")}`
        : `Текущая работа: ${workspaceCenterName}`;
  }

  // Раньше здесь снимался выбор клиента из чужого медцентра. База клиентов
  // общая, поэтому карточку пациента, который раньше обслуживался в другом
  // центре, нужно уметь открыть и переиспользовать: иначе панель «Возможные
  // дубли» приводила в никуда, а регистратор заводил дубль. Выбор всё равно
  // сбрасывается при переключении медцентра — этим занимается сам переключатель.

  const isSignedIn = Boolean(appState.auth.accessToken);

  if (authStatusLabel) {
    authStatusLabel.textContent = repairDemoText(
      isSignedIn
        ? `${appState.auth.userName || "Сотрудник"} · ${appState.auth.roleName || "Без роли"}`
        : "Гость",
    );
    // В строке меню плашка узкая и длинное имя обрезается многоточием.
    authStatusLabel.title = authStatusLabel.textContent;
  }
  // В узкой строке меню плашки с именем нет: имя остается в подсказке кнопки «Выйти».
  if (signOutButton) {
    signOutButton.title = isSignedIn && authStatusLabel ? `Выйти: ${authStatusLabel.textContent}` : "";
  }

  // Кнопки входа и выхода стоят в шапке, а она общая для всех разделов, поэтому
  // "Выйти" доступна на любой странице и любой роли.
  showLoginButton?.classList.toggle("hidden", isSignedIn);
  signOutButton?.classList.toggle("hidden", !isSignedIn);
  // «Печать на этом ПК» выбирают после входа: список агентов зависит от центров сотрудника.
  document.getElementById("printTargetButton")?.classList.toggle("hidden", !isSignedIn);
  renderPrintTargetButton();

  if (pageTitle) {
    pageTitle.textContent = repairDemoText(getPageTitle());
  }

  renderNav();

  const focusedDoctorForm = contentRoot?.querySelector("[data-doctor-exam-form]");
  const preserveFocusedDoctorForm = Boolean(
    appState.doctorExamModal?.isOpen &&
    focusedDoctorForm &&
    document.activeElement &&
    focusedDoctorForm.contains(document.activeElement),
  );
  let contentWasRendered = false;

  if (contentRoot && !preserveFocusedDoctorForm) {
    // Карточка врача собирается заново из сохраненных полей осмотра. Все, что
    // врач успел набрать, но еще не сохранил, сначала забираем из формы в
    // черновик - иначе перерисовка очистила бы карточку прямо во время ввода.
    window.captureDoctorExamDraftFromDom?.();
    contentRoot.innerHTML = repairDemoText(`
      ${renderContent()}
      ${window.renderDoctorExamModal ? window.renderDoctorExamModal() : ""}
      ${window.renderServiceCardModals ? window.renderServiceCardModals() : ""}
    `);
    contentWasRendered = true;
  }

  if (contentWasRendered) {
    applyColumnResizeState();
    bindMedicalRecordPanelResize();
    bindContentEvents();
    bindDashboardTableScrollSync();
    window.requestAnimationFrame(updateDashboardStickyOffset);
  }

  scrollDashboardToTopAfterOverlayClosed();

  if (appState.page === "dashboard" && !appState.restoreInputId) {
    window.setTimeout(focusClientSearch, 0);
  }
}

window.addEventListener("resize", () => {
  window.requestAnimationFrame(updateDashboardStickyOffset);
});

// Окно действий прячут классом в десятке мест, часто без перерисовки: крестик,
// фон, сохранение клиента, печать. Следим за самим классом.
if (actionModal && typeof MutationObserver === "function") {
  new MutationObserver(scrollDashboardToTopAfterOverlayClosed).observe(actionModal, {
    attributes: true,
    attributeFilter: ["class"],
  });
}

// Переводит программу в другой медцентр: сбрасывает всё, что относилось к
// прежнему, и заново грузит данные нового. Зовётся при выборе в переключателе и
// при входе закреплённого сотрудника.
// В переключателе остаются только центры сотрудника; у админа, гостя и того, чьих
// центров интерфейс не знает, — все. Порядок всегда как в WORKSPACE_CENTER_NAMES.
function syncCenterSelectOptions() {
  if (!centerSelect) return;
  const allowed = getAllowedCenterNames();
  const names = allowed.length
    ? WORKSPACE_CENTER_NAMES.filter((name) => allowed.includes(name))
    : WORKSPACE_CENTER_NAMES;
  const shown = Array.from(centerSelect.options, (option) => option.value);
  if (shown.length === names.length && shown.every((name, index) => name === names[index])) return;
  centerSelect.innerHTML = names
    .map((name) => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`)
    .join("");
}

function switchWorkspaceCenter(nextCenter, { announce = true } = {}) {
  appState.centerFilter = nextCenter;
  appState.dashboardPage = 1;
  appState.selectedClientId = null;
  appState.selectedEncounterId = null;
  appState.activeVisitId = null;
  appState.clientSearch = "";
  data.blanksLoaded = false;
  data.blanksCenterId = null;
  data.blanksStats = [];
  data.blanksBatches = [];
  data.blanksForms = [];
  data.cashRequestKey = "";
  data.cashRows = [];
  // Врачи у нового медцентра свои: показываем его кэш и перезапрашиваем
  // справочник, иначе на экране остались бы ФИО прошлого центра.
  data.doctorDirectory = readCachedDoctorDirectory(nextCenter);
  data.doctorDirectoryCenterId = null;
  data.doctorDirectoryLoaded = false;
  invalidateRecallCalendar();
  actionModal?.classList.add("hidden");
  persistDemoState();
  renderApp();
  void loadServicesFromBackend();
  // У нового центра своя клиентская база.
  void loadClientsFromBackend(appState.clientSearch);
  // Файлы шаблонов у нового центра свои: «клиентская версия» на странице
  // «Шаблоны» должна быть его, а не прежнего центра.
  data.templateOperationStatus = "";
  void loadDocumentTemplatesFromBackend().then(() => {
    if (appState.page === "templates") renderApp();
  });
  if (appState.page === "cash" && !data.cashLoading) {
    loadCashReport();
  }
  if (appState.page === "blanks" && typeof window.loadBlanksData === "function") {
    window.loadBlanksData({ force: true });
  }
  if (appState.page === "calendar") {
    loadRecallCalendar();
  }
  if (announce) showToast(`Рабочий медцентр: ${nextCenter}`);
}

if (centerSelect) {
  centerSelect.addEventListener("change", (event) => {
    // Чужой центр сотруднику недоступен; обработчик на случай, если поле включили
    // руками или подсунули лишний вариант, возвращает показанное значение на место.
    const allowedCenterNames = getAllowedCenterNames();
    if (allowedCenterNames.length && !allowedCenterNames.includes(event.target.value)) {
      renderApp();
      return;
    }
    const nextCenter = WORKSPACE_CENTER_NAMES.includes(event.target.value)
      ? event.target.value
      : WORKSPACE_CENTER_NAMES[0];
    if (nextCenter === getWorkspaceCenterName()) return;
    switchWorkspaceCenter(nextCenter);
  });
}

if (showLoginButton) {
  showLoginButton.addEventListener("click", () => {
    loginModal?.classList.remove("hidden");
  });
}

if (signOutButton) {
  signOutButton.addEventListener("click", () => {
    signOutDemoStaff();
  });
}

document.getElementById("printTargetButton")?.addEventListener("click", () => {
  void openPrintTargetDialog();
});

document.getElementById("performLogin")?.addEventListener("click", async () => {
  const login = document.getElementById("loginInput")?.value || "";
  const password = document.getElementById("passwordInput")?.value || "";

  try {
    await loginDemoStaff(login, password);
    markAuthActivity();
    loginModal?.classList.add("hidden");
    showToast(`Вход выполнен: ${appState.auth.userName || login}`);
    // Клиентская база, услуги и шаблоны зависят от центров сотрудника и доступны только с входом.
    void loadBackendWorkspaceData();
    if (canManageEmployeeWorkspace()) {
      appState.page = "employee";
      persistDemoState();
      await loadStaffWorkspace();
    } else {
      appState.page = "dashboard";
      persistDemoState();
      renderApp();
    }
  } catch (error) {
    showToast(humanizeApiError(error, "Не удалось войти"));
  }
});

document.getElementById("closeLogin")?.addEventListener("click", () => {
  loginModal?.classList.add("hidden");
});

document.getElementById("closeAction")?.addEventListener("click", () => {
  actionModal?.classList.add("hidden");
});

loginModal?.querySelector(".modal__backdrop")?.addEventListener("click", () => {
  loginModal.classList.add("hidden");
});

actionModal?.querySelector(".modal__backdrop")?.addEventListener("click", () => {
  actionModal.classList.add("hidden");
});

window.appState = appState;
window.data = data;
window.getSelectedClient = getSelectedClient;
window.getClientPool = getClientPool;
window.getDoctorTemplate = getDoctorTemplate;
window.getDoctorExam = getDoctorExam;
window.getDoctorExamById = getDoctorExamById;
window.getOrCreateDoctorExam = getOrCreateDoctorExam;
window.getOrCreateDraftVisit = getOrCreateDraftVisit;
window.getCurrentVisitForClient = getCurrentVisitForClient;
window.createVisitForClient = createVisitForClient;
window.createVisitsForClientByServices = createVisitsForClientByServices;
window.loadClientServiceGroup = loadClientServiceGroup;
window.createVisitForClientIfNeeded = createVisitForClientIfNeeded;
window.updateVisit = updateVisit;
window.ensureRequiredDoctorExamsForVisit = ensureRequiredDoctorExamsForVisit;
window.calculateVisitAmount = calculateVisitAmount;
window.calculateVisitAmountByIds = calculateVisitAmountByIds;
window.persistDemoState = persistDemoState;
window.markClientChanged = markClientChanged;
window.markServicesChanged = markServicesChanged;
window.openDoctorExamCard = openDoctorExamCard;
window.closeDoctorExamCard = closeDoctorExamCard;
window.saveDoctorExam = saveDoctorExam;
window.saveDoctorExamDraft = saveDoctorExamDraft;
window.deleteDoctorExam = deleteDoctorExam;
window.uncompleteDoctorExam = uncompleteDoctorExam;
window.openDemoDocument = openDemoDocument;
window.createDemoDocument = createDemoDocument;
window.printChairmanDocumentFromExam = printChairmanDocumentFromExam;
window.getChairmanFormInfo = getChairmanFormInfo;
window.openChairmanTemplateFile = openChairmanTemplateFile;
window.API_BASE_URL = API_BASE_URL;
window.getWorkspaceCenterName = getWorkspaceCenterName;
window.resolveWorkspaceCenterId = resolveWorkspaceCenterId;
window.apiRequest = apiRequest;
window.humanizeApiError = humanizeApiError;
window.mapApiService = mapApiService;
window.mapApiClient = mapApiClient;
window.upsertClientInMemory = upsertClientInMemory;
window.showClientInDashboardResults = showClientInDashboardResults;
window.resetDashboardClientSelection = resetDashboardClientSelection;
window.refreshDashboardEncounterRows = () => loadClientsFromBackend(appState.clientSearch);
window.parseRuDateToIso = parseRuDateToIso;
window.loadDashboardDoctorStatuses = loadDashboardDoctorStatuses;
window.releaseBlankInLoadedDocuments = releaseBlankInLoadedDocuments;
window.loadServicesFromBackend = loadServicesFromBackend;
window.compareServicesForOperator = compareServicesForOperator;
window.getServiceById = getServiceById;
window.showToast = showToast;
window.escapeHtml = escapeHtml;
window.renderApp = renderApp;
window.openDriverPrintFlow = openDriverPrintFlow;

renderApp();

// Модули разделов (бланки, услуги, карточка врача) подключаются отдельными <script>
// после app.js. setTimeout(0) для них слишком рано: таймер успевает сработать, пока
// парсер еще качает следующий скрипт, и window.loadBlanksData оказывается undefined.
// DOMContentLoaded гарантирует, что все скрипты страницы уже выполнены.
function initRestoredPage() {
  if (appState.page !== "dashboard") renderApp();
  // Без входа сервер ответит 401 на загрузку раздела: его данные появятся после входа.
  if (!appState.auth?.accessToken) return;
  // Клиенты подгружаются ниже и на этот момент еще не пришли, поэтому
  // getSelectedBackendClientId() вернул бы null, а loadWorkflowData() ушел бы в API
  // без client_id — то есть за журналами, согласиями и картами всех пациентов сразу.
  // Разделы, привязанные к клиенту, наполнит restoreWorkplaceSelection() после загрузки.
  if (!CLIENT_SCOPED_PAGES.has(appState.page) || getSelectedBackendClientId()) {
    loadPageData(appState.page);
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initRestoredPage, { once: true });
} else {
  window.setTimeout(initRestoredPage, 0);
}
// Клиенты, услуги и шаблоны сервер отдает только с токеном. Без входа их не грузим:
// после входа их грузит performLogin.
function loadBackendWorkspaceData() {
  return Promise.allSettled([
    loadClientsFromBackend(appState.clientSearch),
    loadServicesFromBackend(),
    loadDocumentTemplatesFromBackend(),
    loadPrintSettings(),
  ])
    .then(() => restoreWorkplaceSelection());
}

if (appState.auth?.accessToken) loadBackendWorkspaceData();
