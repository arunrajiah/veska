import { Worker } from 'node:worker_threads';

// Message protocol between host and worker
interface SdkCallMessage {
  id: string;
  type: 'sdk_call';
  method: string; // e.g. 'entities.find', 'channels.send', 'audit.log'
  args: unknown[];
}

interface SdkResponseMessage {
  id: string;
  type: 'sdk_response';
  result?: unknown;
  error?: string;
}

interface PluginCompleteMessage {
  type: 'plugin_complete';
  result?: unknown;
  error?: string;
}

export type PluginSdkMethod =
  | 'entities.find' | 'entities.findOne' | 'entities.create' | 'entities.update' | 'entities.delete'
  | 'storage.get' | 'storage.set' | 'workflows.trigger' | 'channels.send' | 'audit.log' | 'http.fetch';

export interface PluginRunContext {
  tenantId: string;
  pluginId: string;
  config: Record<string, unknown>;
  // SDK method implementations (run in main thread)
  sdkHandlers: Record<PluginSdkMethod, (args: unknown[]) => Promise<unknown>>;
}

export interface PluginRunResult {
  success: boolean;
  result?: unknown;
  error?: string;
  durationMs: number;
}

export class PluginRuntime {
  private readonly timeoutMs: number;

  constructor(opts: { timeoutMs?: number } = {}) {
    this.timeoutMs = opts.timeoutMs ?? 30_000;
  }

  /**
   * Execute a plugin function in a worker thread, without this process's environment.
   * pluginCode is a single CommonJS file.
   *
   * This contains mistakes, not attackers: Node's vm module is not a security boundary, so
   * only run code you would trust on this server.
   */
  async run(params: {
    pluginCode: string;
    functionName: string; // exported function to call, e.g. 'onEntityCreated'
    input: Record<string, unknown>;
    context: PluginRunContext;
  }): Promise<PluginRunResult> {
    const start = Date.now();

    return new Promise((resolve) => {
      const workerScript = buildWorkerScript();

      const worker = new Worker(workerScript, {
        eval: true,
        env: {},
        stdout: true,
        stderr: true,
        workerData: {
          pluginCode: params.pluginCode,
          functionName: params.functionName,
          input: params.input,
          tenantId: params.context.tenantId,
          pluginId: params.context.pluginId,
          config: params.context.config,
        },
        resourceLimits: {
          maxOldGenerationSizeMb: 64,
          maxYoungGenerationSizeMb: 16,
        },
      });

      const timeout = setTimeout(() => {
        void worker.terminate();
        resolve({ success: false, error: 'Plugin timed out', durationMs: Date.now() - start });
      }, this.timeoutMs);

      worker.on('message', async (msg: SdkCallMessage | PluginCompleteMessage) => {
        if (msg.type === 'plugin_complete') {
          clearTimeout(timeout);
          resolve({
            success: !msg.error,
            result: msg.result,
            error: msg.error,
            durationMs: Date.now() - start,
          });
          // After resolving: the exit handler must not get there first.
          void worker.terminate();
          return;
        }

        if (msg.type === 'sdk_call') {
          const handler = params.context.sdkHandlers[msg.method as PluginSdkMethod];
          try {
            const result = await handler(msg.args);
            worker.postMessage({ id: msg.id, type: 'sdk_response', result } satisfies SdkResponseMessage);
          } catch (err) {
            worker.postMessage({
              id: msg.id,
              type: 'sdk_response',
              error: err instanceof Error ? err.message : String(err),
            } satisfies SdkResponseMessage);
          }
        }
      });

      worker.on('error', (err) => {
        clearTimeout(timeout);
        resolve({ success: false, error: err.message, durationMs: Date.now() - start });
      });

      worker.on('exit', () => {
        clearTimeout(timeout);
        resolve({ success: false, error: 'Plugin stopped before it finished', durationMs: Date.now() - start });
      });
    });
  }
}

function buildWorkerScript(): string {
  return `
const { workerData, parentPort } = require('worker_threads');
const { randomUUID } = require('crypto');
const vm = require('vm');

// Pending SDK call resolvers
const pending = new Map();

// Listen for SDK responses from the host
parentPort.on('message', (msg) => {
  if (msg.type === 'sdk_response') {
    const resolve = pending.get(msg.id);
    if (resolve) {
      pending.delete(msg.id);
      resolve(msg);
    }
  }
});

// SDK proxy: forwards calls to the main thread
function makeSdkCall(method, ...args) {
  return new Promise((resolve, reject) => {
    const id = randomUUID();
    pending.set(id, (response) => {
      if (response.error) reject(new Error(response.error));
      else resolve(response.result);
    });
    parentPort.postMessage({ id, type: 'sdk_call', method, args });
  });
}

const call = (method) => (...args) => makeSdkCall(method, ...args);
const ctx = {
  tenantId: workerData.tenantId,
  pluginId: workerData.pluginId,
  config: Object.freeze(workerData.config),
  entities: {
    find: call('entities.find'),
    findOne: call('entities.findOne'),
    create: call('entities.create'),
    update: call('entities.update'),
    delete: call('entities.delete'),
  },
  storage: { get: call('storage.get'), set: call('storage.set') },
  workflows: { trigger: call('workflows.trigger') },
  channels: { send: call('channels.send') },
  audit: { log: call('audit.log') },
};

// Requests go through the host, which only allows the addresses in the manifest.
async function fetch(url, init = {}) {
  const res = await makeSdkCall('http.fetch', String(url), {
    method: init.method, headers: init.headers, body: init.body === undefined ? undefined : String(init.body),
  });
  return {
    ok: res.status >= 200 && res.status < 300,
    status: res.status,
    headers: { get: (name) => res.headers[String(name).toLowerCase()] ?? null },
    text: async () => res.body,
    json: async () => JSON.parse(res.body),
  };
}

async function main() {
  try {
    const mod = { exports: {} };
    const sandbox = vm.createContext({
      module: mod, exports: mod.exports, fetch, URL, URLSearchParams, TextEncoder, TextDecoder, setTimeout, clearTimeout, btoa, atob, console,
      require: () => { throw new Error('require() not allowed in plugins'); },
    });
    vm.runInContext(workerData.pluginCode, sandbox, { filename: workerData.pluginId });

    const pluginFn = mod.exports[workerData.functionName];
    if (typeof pluginFn !== 'function') {
      throw new Error(\`Plugin does not export function: \${workerData.functionName}\`);
    }

    const result = await pluginFn(workerData.input, ctx);
    parentPort.postMessage({ type: 'plugin_complete', result: result === undefined ? null : JSON.parse(JSON.stringify(result)) });
  } catch (err) {
    parentPort.postMessage({ type: 'plugin_complete', error: String((err && err.message) || err || 'Unknown error') });
  }
}

main();
`;
}
