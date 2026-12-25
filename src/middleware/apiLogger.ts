import { Application, Context } from 'egg';

interface ApiLoggerOptions {
  excludePaths?: string[];
  excludePrefixes?: string[];
  sampleRate?: number;
  batchSize?: number;
  flushIntervalMs?: number;
  maxQueueSize?: number;
}

interface ApiLogRow {
  method: string;
  path: string;
  status: number;
  duration: number;
  user_id: string | null;
  ip: string;
  user_agent: string | null;
  request_id: string;
  created_at: Date;
}

interface LogWriter {
  warn: typeof console.warn;
  error: typeof console.error;
}

export class ApiLogQueue {
  private queue: ApiLogRow[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private flushing: Promise<void> | null = null;
  private flushScheduled = false;
  private droppedCount = 0;
  private readonly getMysql: () => any;
  private readonly logger: LogWriter;
  private readonly batchSize: number;
  private readonly flushIntervalMs: number;
  private readonly maxQueueSize: number;

  constructor(getMysql: () => any, logger: LogWriter, batchSize = 50, flushIntervalMs = 5000, maxQueueSize = 1000) {
    this.getMysql = getMysql;
    this.logger = logger;
    this.batchSize = batchSize;
    this.flushIntervalMs = flushIntervalMs;
    this.maxQueueSize = maxQueueSize;
  }

  push(row: ApiLogRow): void {
    if (this.queue.length >= this.maxQueueSize) {
      this.droppedCount++;
      return;
    }
    this.queue.push(row);

    if (!this.timer) {
      this.timer = setInterval(() => { void this.flush(); }, this.flushIntervalMs);
      this.timer.unref();
    }

    if (this.queue.length >= this.batchSize && !this.flushScheduled) {
      this.flushScheduled = true;
      setImmediate(() => {
        this.flushScheduled = false;
        void this.flush();
      });
    }
  }

  flush(): Promise<void> {
    if (!this.flushing) {
      this.flushing = this.drain().finally(() => { this.flushing = null; });
    }
    return this.flushing;
  }

  async close(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    await this.flush();
  }

  private async drain(): Promise<void> {
    const mysql = this.getMysql();
    if (!mysql) return;

    while (this.queue.length > 0) {
      const batch = this.queue.splice(0, this.batchSize);
      try {
        await mysql.insert('api_logs', batch);
      } catch (err: any) {
        this.logger.error('[apiLogger] batch insert failed:', err?.message || err);
      }
    }

    if (this.droppedCount > 0) {
      this.logger.warn(`[apiLogger] dropped ${this.droppedCount} logs because queue was full`);
      this.droppedCount = 0;
    }
  }
}

export default function apiLogger(options: ApiLoggerOptions = {}, app?: Application): any {
  const excludePaths = options.excludePaths ?? [ '/health', '/favicon.ico' ];
  const excludePrefixes = options.excludePrefixes ?? [ '/public/' ];
  const rawSampleRate = options.sampleRate ?? 0.1;
  const sampleRate = Number.isFinite(Number(rawSampleRate)) ? Math.max(0, Math.min(1, Number(rawSampleRate))) : 0.1;

  const positive = (value: unknown, fallback: number): number => {
    const num = Number(value);
    return Number.isFinite(num) && num > 0 ? num : fallback;
  };

  let queue: ApiLogQueue | null = null;
  const getQueue = (ctx: Context): ApiLogQueue => {
    if (!queue) {
      queue = new ApiLogQueue(
        () => ctx.app.mysql,
        ctx.app.logger,
        positive(options.batchSize, 50),
        positive(options.flushIntervalMs, 5000),
        positive(options.maxQueueSize, 1000)
      );
    }
    return queue;
  };

  if (app && typeof app.beforeClose === 'function') {
    app.beforeClose(async () => {
      if (queue) await queue.close();
    });
  }

  return async function apiLoggerMiddleware(ctx: Context, next: () => Promise<any>): Promise<void> {
    if (excludePaths.includes(ctx.path) || excludePrefixes.some(p => ctx.path.startsWith(p)) || sampleRate <= 0) {
      await next();
      return;
    }

    const start = Date.now();
    const requestId = ctx.get('x-request-id') || `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

    await next();

    if (ctx.app.config.env === 'unittest' || !ctx.app.mysql) return;
    if (sampleRate < 1 && Math.random() >= sampleRate) return;

    const duration = Date.now() - start;
    const decoded: any = ctx.state.user;
    const userId = decoded?.id || decoded?.userid || null;

    getQueue(ctx).push({
      method: ctx.method,
      path: ctx.path,
      status: ctx.status,
      duration,
      user_id: userId,
      ip: ctx.ip,
      user_agent: ctx.get('user-agent')?.slice(0, 512) || null,
      request_id: requestId,
      created_at: new Date(),
    });
  };
}
