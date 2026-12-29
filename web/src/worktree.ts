export type Change = { key: string; path: string; from?: string; staged: boolean; status: string }
export const labels: Record<string,string> = { A:'新增', M:'修改', D:'删除', R:'重命名', C:'复制', T:'类型变更', U:'冲突', '?':'未跟踪' }
