import { Global, Inject, Injectable, Logger, Module, OnApplicationShutdown } from '@nestjs/common';
import pg from 'pg';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';

export const PG_POOL = Symbol('PG_POOL');

// Return DECIMAL/NUMERIC (OID 1700) as JS numbers: amounts here are TND with 2 decimals.
pg.types.setTypeParser(1700, (value) => Number.parseFloat(value));

@Injectable()
class PoolShutdownHook implements OnApplicationShutdown {
  constructor(@Inject(PG_POOL) private readonly pool: pg.Pool) {}

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}

@Global()
@Module({
  providers: [
    {
      provide: PG_POOL,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => {
        const logger = new Logger('Database');
        const pool = new pg.Pool({ ...config.db, max: 10, idleTimeoutMillis: 30_000 });
        pool.on('error', (err) => logger.error(`Idle PostgreSQL client error: ${err.message}`));
        logger.log(`PostgreSQL pool -> ${config.db.host}:${config.db.port}/${config.db.database}`);
        return pool;
      },
    },
    PoolShutdownHook,
  ],
  exports: [PG_POOL],
})
export class DatabaseModule {}
