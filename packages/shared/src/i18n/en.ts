// Barrel for the English translation catalog — imported ONLY via subpath
// `@avateam/shared/i18n/en` so Russian production bundles do not eagerly load it.

import { EN_API_01 } from './locales/en/api_01.js';
import { EN_API_02 } from './locales/en/api_02.js';
import { EN_API_03 } from './locales/en/api_03.js';
import { EN_API_AUDIT_FIXES_01 } from './locales/en/api_audit_fixes_01.js';
import { EN_BUG_CAPTURE_01 } from './locales/en/bug_capture_01.js';
import { EN_MCP_01 } from './locales/en/mcp_01.js';
import { EN_MCP_02 } from './locales/en/mcp_02.js';
import { EN_SHARED } from './locales/en/shared.js';
import { EN_SHARED_EXTRA } from './locales/en/shared_extra.js';
import { EN_WEB_ADMIN_OPS_01 } from './locales/en/web_admin_ops_01.js';
import { EN_WEB_ADMIN_OPS_02 } from './locales/en/web_admin_ops_02.js';
import { EN_WEB_AUDIT_FIXES_01 } from './locales/en/web_audit_fixes_01.js';
import { EN_WEB_AUDIT_FIXES_02 } from './locales/en/web_audit_fixes_02.js';
import { EN_WEB_COMMS_CRM } from './locales/en/web_comms_crm.js';
import { EN_WEB_DEV_01 } from './locales/en/web_dev_01.js';
import { EN_WEB_DEV_02 } from './locales/en/web_dev_02.js';
import { EN_WEB_DEV_03 } from './locales/en/web_dev_03.js';
import { EN_WEB_DEV_04 } from './locales/en/web_dev_04.js';
import { EN_WEB_DEV_05 } from './locales/en/web_dev_05.js';
import { EN_WEB_DEV_06 } from './locales/en/web_dev_06.js';
import { EN_WEB_DEV_07 } from './locales/en/web_dev_07.js';
import { EN_WEB_DEV_08 } from './locales/en/web_dev_08.js';
import { EN_WEB_DEV_09 } from './locales/en/web_dev_09.js';
import { EN_WEB_DEV_10 } from './locales/en/web_dev_10.js';
import { EN_WEB_DOCUMENTS_01 } from './locales/en/web_documents_01.js';
import { EN_WEB_DOCUMENTS_02 } from './locales/en/web_documents_02.js';
import { EN_WEB_EXTRA } from './locales/en/web_extra.js';
import { EN_WEB_FINANCE_REPORTS_01 } from './locales/en/web_finance_reports_01.js';
import { EN_WEB_FINANCE_REPORTS_02 } from './locales/en/web_finance_reports_02.js';
import { EN_WEB_MAIL_01 } from './locales/en/web_mail_01.js';
import { EN_WEB_MAIL_02 } from './locales/en/web_mail_02.js';
import { EN_WEB_RECORDS_01 } from './locales/en/web_records_01.js';
import { EN_WEB_RECORDS_02 } from './locales/en/web_records_02.js';
import { EN_WEB_SETTINGS_01 } from './locales/en/web_settings_01.js';
import { EN_WEB_SETTINGS_02 } from './locales/en/web_settings_02.js';
import { EN_WEB_SETTINGS_03 } from './locales/en/web_settings_03.js';
import { EN_WEB_SHELL_01 } from './locales/en/web_shell_01.js';
import { EN_WEB_SHELL_02 } from './locales/en/web_shell_02.js';
import { EN_WEB_SHELL_03 } from './locales/en/web_shell_03.js';
import { EN_WEB_WORK_01 } from './locales/en/web_work_01.js';
import { EN_WEB_WORK_02 } from './locales/en/web_work_02.js';

export const EN_CATALOG: Readonly<Record<string, string>> = Object.freeze({
  ...EN_API_01,
  ...EN_API_02,
  ...EN_API_03,
  ...EN_API_AUDIT_FIXES_01,
  ...EN_BUG_CAPTURE_01,
  ...EN_MCP_01,
  ...EN_MCP_02,
  ...EN_SHARED,
  ...EN_SHARED_EXTRA,
  ...EN_WEB_ADMIN_OPS_01,
  ...EN_WEB_ADMIN_OPS_02,
  ...EN_WEB_AUDIT_FIXES_01,
  ...EN_WEB_AUDIT_FIXES_02,
  ...EN_WEB_COMMS_CRM,
  ...EN_WEB_DEV_01,
  ...EN_WEB_DEV_02,
  ...EN_WEB_DEV_03,
  ...EN_WEB_DEV_04,
  ...EN_WEB_DEV_05,
  ...EN_WEB_DEV_06,
  ...EN_WEB_DEV_07,
  ...EN_WEB_DEV_08,
  ...EN_WEB_DEV_09,
  ...EN_WEB_DEV_10,
  ...EN_WEB_DOCUMENTS_01,
  ...EN_WEB_DOCUMENTS_02,
  ...EN_WEB_EXTRA,
  ...EN_WEB_FINANCE_REPORTS_01,
  ...EN_WEB_FINANCE_REPORTS_02,
  ...EN_WEB_MAIL_01,
  ...EN_WEB_MAIL_02,
  ...EN_WEB_RECORDS_01,
  ...EN_WEB_RECORDS_02,
  ...EN_WEB_SETTINGS_01,
  ...EN_WEB_SETTINGS_02,
  ...EN_WEB_SETTINGS_03,
  ...EN_WEB_SHELL_01,
  ...EN_WEB_SHELL_02,
  ...EN_WEB_SHELL_03,
  ...EN_WEB_WORK_01,
  ...EN_WEB_WORK_02,
});
