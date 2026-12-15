export type Locale = "en" | "fr" | "ar";
export type TextScale = 90 | 100 | 110 | 125;

export const LOCALE_OPTIONS: ReadonlyArray<{
  code: Locale;
  label: string;
  nativeLabel: string;
  dir: "ltr" | "rtl";
}> = [
  { code: "en", label: "English", nativeLabel: "English", dir: "ltr" },
  { code: "fr", label: "French", nativeLabel: "Français", dir: "ltr" },
  { code: "ar", label: "Arabic", nativeLabel: "العربية", dir: "rtl" },
];

export const TEXT_SCALE_OPTIONS: readonly TextScale[] = [90, 100, 110, 125];

const LOCALE_STORAGE_KEY = "veyra_locale_v1";
const TEXT_SCALE_STORAGE_KEY = "veyra_text_scale_v1";

export function loadLocale(): Locale {
  try {
    const raw = localStorage.getItem(LOCALE_STORAGE_KEY);
    if (raw === "en" || raw === "fr" || raw === "ar") return raw;
    return "en";
  } catch {
    return "en";
  }
}

export function saveLocale(locale: Locale) {
  try {
    localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // Graceful fallback when localStorage is unavailable
  }
}

export function applyLocaleToDom(locale: Locale) {
  if (typeof document === "undefined") return;
  document.documentElement.lang = locale;
  document.documentElement.dir = locale === "ar" ? "rtl" : "ltr";
  document.documentElement.dataset.locale = locale;
}

export function loadTextScale(): TextScale {
  try {
    const raw = Number(localStorage.getItem(TEXT_SCALE_STORAGE_KEY));
    if (raw === 90 || raw === 100 || raw === 110 || raw === 125) return raw;
    return 100;
  } catch {
    return 100;
  }
}

export function saveTextScale(scale: TextScale) {
  try {
    localStorage.setItem(TEXT_SCALE_STORAGE_KEY, String(scale));
  } catch {
    // Graceful fallback when localStorage is unavailable
  }
}

export function applyTextScaleToDom(scale: TextScale) {
  if (typeof document === "undefined") return;
  document.documentElement.style.fontSize = `${scale}%`;
  document.documentElement.style.setProperty("--ui-text-scale", String(scale / 100));
}

export interface UiMessages {
  searchCommandsPlaceholder: string;
  lightMode: string;
  darkMode: string;
  places: string;
  home: string;
  thisPc: string;
  recycleBin: string;
  workspaces: string;
  pinned: string;
  recent: string;
  clear: string;
  foldersSection: string;
  drivesSection: string;
  localOnlyHtml: [string, string];
  split: string;
  sync: string;
  diff: string;
  preview: string;
  newFolder: string;
  rename: string;
  convert: string;
  copy: string;
  paste: string;
  move: string;
  working: string;
  cut: string;
  delete: string;
  stage: string;
  hidden: string;
  storage: string;
  open: string;
  openFolder: string;
  quickLook: string;
  browseArchive: string;
  inspectInSidebar: string;
  convertToEllipsis: string;
  copyInVeyra: string;
  cutInVeyra: string;
  addToDropShelf: string;
  moveToRecycleBin: string;
  revealInExplorer: string;
  openInTerminal: string;
  openContainingFolder: string;
  copyPath: string;
  copyFolderPath: string;
  properties: string;
  selectAll: string;
  refresh: string;
  filterNamesPlaceholder: string;
  allTypes: string;
  typeFolders: string;
  typeImages: string;
  typeDocuments: string;
  typeAudio: string;
  typeVideo: string;
  typeArchives: string;
  typeApplications: string;
  typeOther: string;
  sortName: string;
  sortType: string;
  sortDate: string;
  sortSize: string;
  colName: string;
  colType: string;
  colSize: string;
  colModified: string;
  thisPcEyebrow: string;
  refreshDrives: string;
  devicesAndDrives: string;
  folderEmpty: string;
  noMatches: string;
  goToParent: string;
  goToThisPc: string;
  retry: string;
  clearFilters: string;
  detailsTitle: string;
  noSelection: string;
  nameLabel: string;
  typeLabel: string;
  sizeLabel: string;
  modifiedLabel: string;
  pathLabel: string;
  notCalculated: string;
  calculate: string;
  scanning: string;
  revealShort: string;
  terminalShort: string;
  verifyChecksum: string;
  hashing: string;
  integrityHeading: string;
}

export const MESSAGES: Record<Locale, UiMessages> = {
  en: {
    searchCommandsPlaceholder: "Search commands or jump…",
    lightMode: "Light",
    darkMode: "Dark",
    places: "PLACES",
    home: "Home",
    thisPc: "This PC",
    recycleBin: "Recycle Bin",
    workspaces: "WORKSPACES",
    pinned: "PINNED",
    recent: "RECENT",
    clear: "Clear",
    foldersSection: "FOLDERS",
    drivesSection: "DRIVES",
    localOnlyHtml: ["LOCAL", "ONLY"],
    split: "Split",
    sync: "Sync",
    diff: "Diff",
    preview: "Preview",
    newFolder: "New folder",
    rename: "Rename",
    convert: "Convert",
    copy: "Copy",
    paste: "Paste",
    move: "Move",
    working: "Working…",
    cut: "Cut",
    delete: "Delete",
    stage: "Stage",
    hidden: "Hidden",
    storage: "Storage",
    open: "Open",
    openFolder: "Open folder",
    quickLook: "Quick Look",
    browseArchive: "Browse Archive",
    inspectInSidebar: "Inspect in sidebar",
    convertToEllipsis: "Convert to…",
    copyInVeyra: "Copy in Veyra",
    cutInVeyra: "Cut in Veyra",
    addToDropShelf: "Add to Drop Shelf",
    moveToRecycleBin: "Move to Recycle Bin",
    revealInExplorer: "Reveal in Explorer",
    openInTerminal: "Open in Terminal",
    openContainingFolder: "Open containing folder",
    copyPath: "Copy path",
    copyFolderPath: "Copy folder path",
    properties: "Properties",
    selectAll: "Select all",
    refresh: "Refresh",
    filterNamesPlaceholder: "Filter names…",
    allTypes: "All types",
    typeFolders: "Folders",
    typeImages: "Images",
    typeDocuments: "Documents",
    typeAudio: "Audio",
    typeVideo: "Video",
    typeArchives: "Archives",
    typeApplications: "Applications",
    typeOther: "Other",
    sortName: "Sort: Name",
    sortType: "Sort: Type",
    sortDate: "Sort: Date",
    sortSize: "Sort: Size",
    colName: "NAME",
    colType: "TYPE",
    colSize: "SIZE",
    colModified: "MODIFIED",
    thisPcEyebrow: "WINDOWS · SYSTEM OVERVIEW",
    refreshDrives: "Refresh drives",
    devicesAndDrives: "Devices and drives",
    folderEmpty: "This folder is empty",
    noMatches: "No items match these filters",
    goToParent: "Go to parent",
    goToThisPc: "Go to This PC",
    retry: "Retry",
    clearFilters: "Clear filters",
    detailsTitle: "Details",
    noSelection: "No selection",
    nameLabel: "Name",
    typeLabel: "Type",
    sizeLabel: "Size",
    modifiedLabel: "Modified",
    pathLabel: "Path",
    notCalculated: "Not calculated",
    calculate: "Calculate",
    scanning: "Scanning…",
    revealShort: "Reveal",
    terminalShort: "Terminal",
    verifyChecksum: "Verify checksum",
    hashing: "Hashing…",
    integrityHeading: "INTEGRITY · BLAKE3",
  },
  fr: {
    searchCommandsPlaceholder: "Rechercher une commande ou aller à…",
    lightMode: "Clair",
    darkMode: "Sombre",
    places: "EMPLACEMENTS",
    home: "Accueil",
    thisPc: "Ce PC",
    recycleBin: "Corbeille",
    workspaces: "ESPACES",
    pinned: "ÉPINGLÉS",
    recent: "RÉCENTS",
    clear: "Effacer",
    foldersSection: "DOSSIERS",
    drivesSection: "LECTEURS",
    localOnlyHtml: ["LOCAL", "UNIQUEMENT"],
    split: "Scinder",
    sync: "Synchro",
    diff: "Diff",
    preview: "Aperçu",
    newFolder: "Nouveau dossier",
    rename: "Renommer",
    convert: "Convertir",
    copy: "Copier",
    paste: "Coller",
    move: "Déplacer",
    working: "En cours…",
    cut: "Couper",
    delete: "Supprimer",
    stage: "Préparer",
    hidden: "Masqués",
    storage: "Stockage",
    open: "Ouvrir",
    openFolder: "Ouvrir le dossier",
    quickLook: "Aperçu rapide",
    browseArchive: "Parcourir l'archive",
    inspectInSidebar: "Inspecter dans le panneau",
    convertToEllipsis: "Convertir en…",
    copyInVeyra: "Copier dans Veyra",
    cutInVeyra: "Couper dans Veyra",
    addToDropShelf: "Ajouter au panier",
    moveToRecycleBin: "Mettre à la Corbeille",
    revealInExplorer: "Afficher dans l'Explorateur",
    openInTerminal: "Ouvrir dans le Terminal",
    openContainingFolder: "Ouvrir le dossier parent",
    copyPath: "Copier le chemin",
    copyFolderPath: "Copier le chemin du dossier",
    properties: "Propriétés",
    selectAll: "Tout sélectionner",
    refresh: "Actualiser",
    filterNamesPlaceholder: "Filtrer les noms…",
    allTypes: "Tous types",
    typeFolders: "Dossiers",
    typeImages: "Images",
    typeDocuments: "Documents",
    typeAudio: "Audio",
    typeVideo: "Vidéo",
    typeArchives: "Archives",
    typeApplications: "Applications",
    typeOther: "Autres",
    sortName: "Tri : Nom",
    sortType: "Tri : Type",
    sortDate: "Tri : Date",
    sortSize: "Tri : Taille",
    colName: "NOM",
    colType: "TYPE",
    colSize: "TAILLE",
    colModified: "MODIFIÉ",
    thisPcEyebrow: "WINDOWS · APERÇU SYSTÈME",
    refreshDrives: "Actualiser les lecteurs",
    devicesAndDrives: "Périphériques et lecteurs",
    folderEmpty: "Ce dossier est vide",
    noMatches: "Aucun élément ne correspond",
    goToParent: "Dossier parent",
    goToThisPc: "Aller à Ce PC",
    retry: "Réessayer",
    clearFilters: "Effacer les filtres",
    detailsTitle: "Détails",
    noSelection: "Aucune sélection",
    nameLabel: "Nom",
    typeLabel: "Type",
    sizeLabel: "Taille",
    modifiedLabel: "Modifié",
    pathLabel: "Chemin",
    notCalculated: "Non calculée",
    calculate: "Calculer",
    scanning: "Analyse…",
    revealShort: "Révéler",
    terminalShort: "Terminal",
    verifyChecksum: "Vérifier l'empreinte",
    hashing: "Calcul…",
    integrityHeading: "INTÉGRITÉ · BLAKE3",
  },
  ar: {
    searchCommandsPlaceholder: "ابحث عن أمر أو انتقل إلى مسار…",
    lightMode: "فاتح",
    darkMode: "داكن",
    places: "الأماكن",
    home: "الرئيسية",
    thisPc: "هذا الكمبيوتر",
    recycleBin: "سلة المحذوفات",
    workspaces: "مساحات العمل",
    pinned: "المثبتة",
    recent: "الأخيرة",
    clear: "مسح",
    foldersSection: "المجلدات",
    drivesSection: "الأقراص",
    localOnlyHtml: ["محلي", "فقط"],
    split: "تقسيم",
    sync: "مزامنة",
    diff: "مقارنة",
    preview: "معاينة",
    newFolder: "مجلد جديد",
    rename: "إعادة تسمية",
    convert: "تحويل",
    copy: "نسخ",
    paste: "لصق",
    move: "نقل",
    working: "جارٍ التنفيذ…",
    cut: "قص",
    delete: "حذف",
    stage: "تجهيز",
    hidden: "المخفية",
    storage: "التخزين",
    open: "فتح",
    openFolder: "فتح المجلد",
    quickLook: "معاينة سريعة",
    browseArchive: "تصفح الأرشيف",
    inspectInSidebar: "عرض في الشريط الجانبي",
    convertToEllipsis: "تحويل إلى…",
    copyInVeyra: "نسخ في فيرا",
    cutInVeyra: "قص في فيرا",
    addToDropShelf: "إضافة إلى سلة النقل",
    moveToRecycleBin: "نقل إلى سلة المحذوفات",
    revealInExplorer: "إظهار في مستكشف ويندوز",
    openInTerminal: "فتح في الطرفية",
    openContainingFolder: "فتح المجلد الحاوي",
    copyPath: "نسخ المسار",
    copyFolderPath: "نسخ مسار المجلد",
    properties: "الخصائص",
    selectAll: "تحديد الكل",
    refresh: "تحديث",
    filterNamesPlaceholder: "تصفية الأسماء…",
    allTypes: "كل الأنواع",
    typeFolders: "مجلدات",
    typeImages: "صور",
    typeDocuments: "مستندات",
    typeAudio: "صوتيات",
    typeVideo: "فيديو",
    typeArchives: "أرشيفات",
    typeApplications: "تطبيقات",
    typeOther: "أخرى",
    sortName: "الترتيب: الاسم",
    sortType: "الترتيب: النوع",
    sortDate: "الترتيب: التاريخ",
    sortSize: "الترتيب: الحجم",
    colName: "الاسم",
    colType: "النوع",
    colSize: "الحجم",
    colModified: "تاريخ التعديل",
    thisPcEyebrow: "ويندوز · نظرة عامة للنظام",
    refreshDrives: "تحديث الأقراص",
    devicesAndDrives: "الأجهزة ومحركات الأقراص",
    folderEmpty: "هذا المجلد فارغ",
    noMatches: "لا توجد عناصر مطابقة للتصفية",
    goToParent: "الانتقال للمجلد الأعلى",
    goToThisPc: "الانتقال إلى هذا الكمبيوتر",
    retry: "إعادة المحاولة",
    clearFilters: "مسح الفلاتر",
    detailsTitle: "التفاصيل",
    noSelection: "لا يوجد تحديد",
    nameLabel: "الاسم",
    typeLabel: "النوع",
    sizeLabel: "الحجم",
    modifiedLabel: "التعديل",
    pathLabel: "المسار",
    notCalculated: "غير محسوب",
    calculate: "احسب",
    scanning: "جارٍ الفحص…",
    revealShort: "إظهار",
    terminalShort: "الطرفية",
    verifyChecksum: "تحقق من التجزئة",
    hashing: "جارٍ الحساب…",
    integrityHeading: "السلامة · BLAKE3",
  },
};

export function getMessages(locale: Locale): UiMessages {
  return MESSAGES[locale] ?? MESSAGES.en;
}
