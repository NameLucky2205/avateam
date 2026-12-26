// Initial shared & Phase 1 core English translations (expanded in Phase 3 by domain shards).

export const EN_SHARED: Readonly<Record<string, string>> = {
  // Zod message wrapper & common validation phrases
  'тело запроса': 'request body',
  'нужен полный момент времени, например 2026-09-01T00:00:00Z':
    'expected a full ISO timestamp, e.g. 2026-09-01T00:00:00Z',
  'нужен адрес вида user@example.com': 'expected an email address like user@example.com',
  'нужен адрес вида https://example.com': 'expected a URL like https://example.com',
  'нужен uuid': 'expected a valid UUID',
  'значение не подходит по формату': 'invalid format',
  'неверный формат': 'invalid format',
  'не заполнено: {fields}': 'missing required fields: {fields}',
  '{field}: допустимые значения — {options}': '{field}: allowed values are {options}',
  'лишние поля: {keys}': 'unexpected fields: {keys}',
  'Запрос не принят: {parts}': 'Invalid request: {parts}',
  'Ошибка валидации': 'Validation error',

  // User profile & auth Phase 1 errors
  'E-mail должен быть не длиннее 254 символов': 'Email must be 254 characters or fewer',
  'Укажите действительный e-mail': 'Enter a valid email address',
  'Укажите имя': 'Enter your first name',
  'Имя должно быть не длиннее 100 символов': 'First name must be 100 characters or fewer',
  'Фамилия должна быть не длиннее 100 символов': 'Last name must be 100 characters or fewer',
  'Описание должно быть не длиннее 2000 символов': 'Bio must be 2,000 characters or fewer',
  'Телефон должен быть не длиннее 50 символов': 'Phone must be 50 characters or fewer',
  'Должность должна быть не длиннее 200 символов': 'Job title must be 200 characters or fewer',
  'Подразделение должно быть не длиннее 200 символов': 'Department must be 200 characters or fewer',
  'Профиль принимает только личные данные и размер аватаров':
    'Profile accepts only personal details, avatar size, and language preference',
  'Укажите данные, которые нужно изменить': 'Specify at least one field to update',
  'Профиль не найден': 'Profile not found',
  'Для смены e-mail введите текущий пароль': 'Enter your current password to change your email',
  'Неверный текущий пароль': 'Incorrect current password',
  'Не удалось проверить доступность адреса входа': 'Could not verify login email availability',
  'Этот e-mail уже используется для входа. Укажите другой адрес':
    'This email is already in use. Choose a different address',
  'Требуется вход': 'Authentication required',
  'Неверный логин или пароль': 'Invalid username or password',

  // Phase 1 language switcher UI strings
  'Язык интерфейса': 'Interface language',
  'Язык': 'Language',
  'Русский': 'Русский',
  'Английский': 'English',
  'По умолчанию (система)': 'System default',
  'Вышло обновление Team ERP': 'A new version of AVATEAM is available',
  'Обновить': 'Reload',
  'Здравствуйте, {{клиент}}! Обращение №{{номер}} принято, ответим в течение часа.':
    "Hello, {{client}}! Ticket #{{number}} has been received; we'll reply within an hour.",
  'Подстановки: {{клиент}} — имя клиента, {{номер}} — номер обращения, {{оператор}} — кто отвечает.':
    'Variables: {{client}} — client name, {{number}} — ticket number, {{operator}} — agent replying.',
};
