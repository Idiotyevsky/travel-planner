export type ToolExecution = { id: string; recovery: boolean };

export function interruptedTool() {
  return Object.assign(new Error('上次执行回执未保存，不能假定成功。请检查已有事实后决定下一步。'), { code: 'interrupted' });
}
