export const PERMISSIONS = {
  CUSTOMER_READ: "customer.read",
  CUSTOMER_MANAGE: "customer.manage",
  PROJECT_READ: "project.read",
  PROJECT_MANAGE: "project.manage",
  PROJECT_CREATE: "project.create",
  ADVISOR_USE: "advisor.use",
  CATALOG_READ: "catalog.read",
  CATALOG_MANAGE: "catalog.manage",
  SELECTION_RUN: "selection.run",
  SALES_HANDOFF_CREATE: "sales.handoff.create",
  SALES_MANAGE: "sales.manage",
  QUOTE_REVIEW: "quote.review",
  QUOTE_RESPOND: "quote.respond",
  SURVEY_APPOINTMENT_RESPOND: "survey.appointment.respond",
  SURVEY_REVIEW: "survey.review",
  SURVEY_EXECUTE: "survey.execute",
  AUDIT_READ: "audit.read",
  FILE_READ: "file.read",
  FILE_UPLOAD: "file.upload",
  FILE_PROCESS: "file.process",
  FILE_CONFIRM: "file.confirm",
  FILE_UNSCANNED_TEST_ACCESS: "file.unscanned.test_access",
} as const;

export type PermissionCode =
  (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

export const PERMISSION_DESCRIPTIONS: Record<PermissionCode, string> = {
  [PERMISSIONS.CUSTOMER_READ]: "查看客户资料",
  [PERMISSIONS.CUSTOMER_MANAGE]: "创建和维护客户资料",
  [PERMISSIONS.PROJECT_READ]: "查看项目、建筑和安装单元",
  [PERMISSIONS.PROJECT_MANAGE]: "创建和维护项目、建筑和安装单元",
  [PERMISSIONS.PROJECT_CREATE]: "创建自己的客户项目",
  [PERMISSIONS.ADVISOR_USE]: "使用 AI 智能顾问和需求采集",
  [PERMISSIONS.CATALOG_READ]: "查看电梯产品目录",
  [PERMISSIONS.CATALOG_MANAGE]: "维护电梯产品目录",
  [PERMISSIONS.SELECTION_RUN]: "执行确定性初步选型",
  [PERMISSIONS.SALES_HANDOFF_CREATE]: "将项目需求提交销售跟进",
  [PERMISSIONS.SALES_MANAGE]: "处理销售交接和跟进",
  [PERMISSIONS.QUOTE_REVIEW]: "审核内部报价草稿",
  [PERMISSIONS.QUOTE_RESPOND]: "对已发布报价表达意向或请求联系",
  [PERMISSIONS.SURVEY_APPOINTMENT_RESPOND]: "确认勘察预约或请求改期",
  [PERMISSIONS.SURVEY_REVIEW]: "审核勘察资料完整性",
  [PERMISSIONS.SURVEY_EXECUTE]: "执行现场勘察任务并提交现场记录",
  [PERMISSIONS.AUDIT_READ]: "查看审计日志",
  [PERMISSIONS.FILE_READ]: "查看和下载项目文件",
  [PERMISSIONS.FILE_UPLOAD]: "上传文件版本",
  [PERMISSIONS.FILE_PROCESS]: "发起文件识别和处理重试",
  [PERMISSIONS.FILE_CONFIRM]: "确认普通提取字段",
  [PERMISSIONS.FILE_UNSCANNED_TEST_ACCESS]:
    "开发或测试环境访问未扫描测试文件",
};

export const SYSTEM_ADMIN_ROLE = "SYSTEM_ADMIN";
