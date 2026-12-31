// English translation fixes for Dev Tracker audit findings (ActionHelp, ReportBars, DevExportMenu).

export const EN_WEB_AUDIT_FIXES_02: Record<string, string> = {
  // DevTaskPanel <ActionHelp> placement guidance
  'Выбор доски сразу переносит задачу в её первую колонку. Затем можно выбрать другую колонку.':
    'Selecting a board immediately moves the task to its first column. You can select another column afterwards.',
  'Размещение на открытой доске, а без неё — главное; статус изменится по правилам выбранной колонки, если размещение главное. Проект в списке помогает найти нужную доску.':
    'Placement on the open board, or primary placement if none is open; status changes according to the selected column rules when the placement is primary. The project in the list helps you find the right board.',
  'Выберите прежнюю доску и колонку. Переход должен быть разрешён правилами статусов.':
    'Select the previous board and column. The transition must be allowed by status rules.',

  // ReportBars metric descriptors
  'выложено задач': 'tasks deployed',
  'возвратов': 'returns',

  // DevExportMenu fallback filenames & workload homonym disambiguation
  'Задачи релиза': 'Release tasks',
  'Отчёт разработки': 'Development report',
  'workload\u0004Загрузка': 'Workload',
  'Доска прогноза': 'Forecast board',
  'Задачи отчёта': 'Report tasks',
};
