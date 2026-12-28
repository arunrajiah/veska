import type { QueueService } from '@veska/core';
import { pluginTick, prunePluginRuns, refreshOfficial } from '../lib/plugins.js';

export function registerPluginWorker(queueService: QueueService): void {
  void queueService
    .repeat('plugin.tick', { every: 10_000 }, 'plugin-tick-repeatable')
    .catch((err) => console.warn('[plugins] could not schedule the tick:', err));
  void refreshOfficial().then(prunePluginRuns).catch((err) => console.warn('[plugins] could not refresh:', err));
  queueService.registerWorker('plugin', async () => pluginTick(), 2);
}
