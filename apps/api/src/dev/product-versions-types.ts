// Типы экрана «Версии всех продуктов» и «Страницы версии» (GitLab #393).
import type { ReleaseProduct } from './release-build.js';
import type { ReleaseForecast } from './release-forecast.js';
import type { ReleaseState } from './release-passport.js';
import type {
  ReleaseCadence6m,
  VersionEnvKind,
  VersionKey,
  VersionRatingsSummary,
  VersionRatingValue,
  VersionTimeline,
} from './product-versions-rules.js';

export type {
  ReleaseCadence6m,
  VersionEnvKind,
  VersionKey,
  VersionRatingsSummary,
  VersionRatingValue,
  VersionTimeline,
};

export interface VersionStandSlot {
  versionKey: VersionKey;
  source: 'deploy' | 'release';
  version: string;
  sha: string | null;
  at: string;
  envKind: VersionEnvKind;
  envLabel: string;
  stageName: string;
  rollback: boolean;
  ratings: VersionRatingsSummary;
  /** Связанный релиз продукта, если удалось сопоставить по версии или доске. */
  releaseBoardId: number | null;
  releaseName: string | null;
  /** Задачи выкладки/релиза, видимые смотрящему. */
  tasksCount: number | null;
  /** Из них ждут проверки (в статусе review или открытые после выкладки на тест). */
  waitingReviewCount: number | null;
  /** Заметка о предпроде (например, «предпрод: ещё не выкладывали»). */
  preprodNote: string | null;
}

export interface ProductInWorkRelease {
  id: number;
  boardId: number;
  name: string;
  version: string | null;
  state: ReleaseState;
  total: number;
  closed: number;
  percent: number;
  endsOn: string | null;
  forecast: ReleaseForecast | null;
}

export interface VersionQuickLink {
  versionKey: VersionKey;
  version: string;
  envKind: VersionEnvKind;
  envLabel: string;
  at: string;
  rollback: boolean;
}

export interface ProductVersionRow {
  productId: number;
  title: string;
  logoUrl: string | null;
  /** Сколько видимых проектов входит в продукт. */
  projectsCount: number;
  /** Цепочка этапов схемы выкладки, например «тест → прод»; null — схемы нет. */
  schemeSummary: string | null;
  hasTestEnv: boolean;
  prod: VersionStandSlot | null;
  test: VersionStandSlot | null;
  inWork: ProductInWorkRelease | null;
  cadence6m: ReleaseCadence6m;
  subscribed: boolean;
  /** Последние выпуски продукта для быстрого перехода в историю/версию. */
  latestVersions: VersionQuickLink[];
}

export interface ExternalInstallationsGroup {
  /** Продукт-основа, если внешние проекты вложены в него; null — отдельные внешние проекты. */
  productId: number | null;
  title: string;
  installationsCount: number;
  projects: Array<{ id: number; title: string; status: string | null }>;
  /** Ближайший открытый релиз продукта-основы, если есть. */
  nextReleaseName: string | null;
}

export interface RecentVersionCard {
  productId: number;
  productName: string;
  versionKey: VersionKey;
  source: 'deploy' | 'release';
  version: string;
  envKind: VersionEnvKind;
  envLabel: string;
  at: string;
  rollback: boolean;
  ratings: VersionRatingsSummary;
}

export interface ProductVersionsOverview {
  checkedAt: string;
  /** Продукт открытого проекта; null — показаны все видимые продукты. */
  product: { id: number; title: string } | null;
  recent: RecentVersionCard[];
  products: ProductVersionRow[];
  externalGroups: ExternalInstallationsGroup[];
  /** Продукты, где смотрящий вправе завести новый релиз. */
  creatable: ReleaseProduct[];
  allSubscribed: boolean;
}

export interface VersionChangeItem {
  id: number;
  key: string;
  title: string;
  statusKey: string | null;
  statusName: string | null;
  closed: boolean;
  /** Ждёт проверки QA/ревью. */
  waitingCheck: boolean;
  mrIids: number[];
}

export interface VersionRatingItem {
  id: number;
  userId: number;
  userName: string;
  isAgent: boolean;
  rating: VersionRatingValue;
  comment: string | null;
  createdAt: string;
  updatedAt: string;
  /** Номер и ключ задачи в «Разборе», только если задача видна смотрящему. */
  taskId: number | null;
  taskKey: string | null;
}

export interface VersionCommentItem {
  id: number;
  authorId: number | null;
  authorName: string;
  body: string;
  createdAt: string;
}

export interface VersionOtherItem {
  versionKey: VersionKey;
  version: string;
  envKind: VersionEnvKind;
  envLabel: string;
  at: string;
  rollback: boolean;
  subtitle: string | null;
}

export interface VersionPageData {
  productId: number;
  productName: string;
  versionKey: VersionKey;
  source: 'deploy' | 'release';
  version: string;
  envKind: VersionEnvKind;
  envLabel: string;
  stageName: string;
  buildTypeLabel: string;
  at: string;
  deployedBy: string | null;
  rollback: boolean;
  /** Предыдущая успешная версия на этом же окружении. */
  replaces: { versionKey: VersionKey; version: string } | null;
  /** Что сейчас стоит на проде (если открыта не прод-версия). */
  currentProd: { versionKey: VersionKey; version: string; at: string } | null;
  release: {
    id: number;
    boardId: number;
    name: string;
    version: string | null;
    state: ReleaseState;
    total: number;
    closed: number;
    percent: number;
    endsOn: string | null;
    forecast: ReleaseForecast | null;
  } | null;
  timeline: VersionTimeline;
  recentChips: VersionOtherItem[];
  changes: {
    added: VersionChangeItem[];
    fixed: VersionChangeItem[];
    total: number;
    waitingCheck: number;
    /** Уточнение: откуда собран список изменений. */
    sourceNote: string;
  };
  ratings: {
    summary: VersionRatingsSummary;
    myRating: VersionRatingItem | null;
    items: VersionRatingItem[];
  };
  comments: VersionCommentItem[];
  meta: {
    productName: string;
    version: string;
    buildType: string;
    deployedAt: string;
    releaseLabel: string | null;
    tasksCount: number;
    mrCount: number;
    branch: string | null;
    sha: string | null;
    commitUrl: string | null;
    repoName: string | null;
  };
  next: {
    releaseBoardId: number;
    releaseName: string;
    releaseVersion: string | null;
    openTasks: number;
    totalTasks: number;
    waitingReview: number;
    endsOn: string | null;
    forecast: ReleaseForecast | null;
  } | null;
  others: VersionOtherItem[];
  subscribed: boolean;
  /** Видимые проекты продукта — куда можно направить задачу при оценке «проблема». */
  projects: Array<{ id: number; title: string }>;
}
