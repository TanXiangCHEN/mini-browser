/** A-01 模板化角色协作类型声明（TS strict 导入用；运行时不加载）。 */
export interface TemplateRole {
  key: string;
  role: string;
  name: string;
  hint: string;
  challengeDuty: string;
}
export interface TemplateSummary {
  id: string;
  name: string;
  description: string;
  roleCount: number;
  taskCount: number;
  roles: string[];
}
export interface TemplateDetail {
  id: string;
  name: string;
  description: string;
  roles: TemplateRole[];
  tasks: Array<{ title: string; note: string }>;
}
export interface AppliedTemplate {
  ok: boolean;
  templateId: string;
  templateName: string;
  participants: Array<{
    id: string;
    name: string;
    role: string;
    hint: string;
    adapter: string;
    endpoint: string;
    model: string;
    apiKey: string;
    challengeDuty: string;
  }>;
  tasks: Array<{ title: string; note: string }>;
  verifierRole: string;
}
export function listTemplates(): TemplateSummary[];
export function getTemplate(id: string): TemplateDetail;
export function applyTemplate(
  id: string,
  opts?: { roles?: any[]; tasks?: Array<{ title?: string; note?: string }> },
): AppliedTemplate;
export function isScholarTemplate(id: string): boolean;
