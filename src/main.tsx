import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';

if (isTauri() && getCurrentWebviewWindow().label === 'planning-worker') {
  void import('./platform/planning-worker').then(({ runPlanningWorker }) => runPlanningWorker());
} else {
  void import('./application');
}
