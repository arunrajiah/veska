// The SDK interface injected into every plugin worker.
// All data access is mediated through this object — plugins never touch the DB directly.

/** Kinds of record a plugin can work with. */
export type EntityType = 'Contact' | 'Deal' | 'Invoice' | 'Expense' | 'Ticket' | (string & {});

export interface EntityRecord<T = Record<string, unknown>> {
  id: string;
  data: T;
}

export interface EntityQuery {
  entityType: EntityType;
  /** Fields that must be equal. */
  filters?: Record<string, unknown>;
  limit?: number;
  offset?: number;
}

export interface EntityMutation {
  entityType: EntityType;
  data: Record<string, unknown>;
}

export interface ChannelMessage {
  channelName: string;
  recipientChannelId: string;
  text: string;
}

/** What a handler listed under `events` in the manifest receives. */
export interface RecordEvent<T = Record<string, unknown>> {
  /** For example "Invoice.paid". */
  event: string;
  record: EntityRecord<T>;
  /** Fields that changed. On a new record: every field that is set. */
  changed: string[];
}

/** What a handler listed under `inbound.events` receives. */
export interface InboundEvent<T = Record<string, unknown>> {
  event: string;
  /** The body the other service sent, already verified. */
  payload: T;
}

export interface VeskaPluginContext<Config = Record<string, string>> {
  /** The tenant this plugin execution is scoped to. */
  readonly tenantId: string;
  /** The plugin's own ID. */
  readonly pluginId: string;
  /** The settings from the manifest's `config`. With `oauth`, `accessToken` is always a fresh one. */
  readonly config: Config;

  entities: {
    find<T = Record<string, unknown>>(query: EntityQuery): Promise<Array<EntityRecord<T>>>;
    findOne<T = Record<string, unknown>>(entityType: EntityType, id: string): Promise<EntityRecord<T> | null>;
    create(mutation: EntityMutation): Promise<{ id: string }>;
    update(entityType: EntityType, id: string, data: Record<string, unknown>): Promise<void>;
    delete(entityType: EntityType, id: string): Promise<void>;
  };

  /** Remembers small values between runs, for example which invoice became which one elsewhere. */
  storage: {
    get<T = unknown>(key: string): Promise<T | null>;
    set(key: string, value: unknown): Promise<void>;
  };

  workflows: {
    /** Starts the workflows listening for this CRM event name. */
    trigger(eventName: string, context?: Record<string, unknown>): Promise<void>;
  };

  channels: {
    send(msg: ChannelMessage): Promise<void>;
  };

  /** Write to the structured audit log. */
  audit: {
    log(action: string, details?: Record<string, unknown>): Promise<void>;
  };
}
