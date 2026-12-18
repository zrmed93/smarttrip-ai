import { Controller, Get, Global, Header, Module } from '@nestjs/common';
import { MetricsService } from './metrics.service.js';

/**
 * GET /metrics (Prometheus text format). Excluded from the /api/ai global prefix in main.ts, so the
 * gateway and the ingress, which only route /api/ai/*, never expose it: Prometheus scrapes
 * ai-service:3000/metrics on the internal network.
 */
@Controller('metrics')
export class MetricsController {
  constructor(private readonly metrics: MetricsService) {}

  @Get()
  @Header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  scrape(): Promise<string> {
    return this.metrics.scrape();
  }
}

@Global()
@Module({
  providers: [MetricsService],
  controllers: [MetricsController],
  exports: [MetricsService],
})
export class MetricsModule {}
