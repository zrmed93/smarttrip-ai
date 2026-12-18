import { Global, Injectable, Module, type OnModuleDestroy } from '@nestjs/common';
import { DependencyBreaker, type BreakerSettings, type BreakerSnapshot } from './circuit-breaker.js';

/** Well-known breaker names (also the keys of /api/ai/health "circuitBreakers"). */
export const GEMINI_BREAKER = 'gemini';
export const BOOKING_SERVICE_BREAKER = 'booking-service';

/**
 * Owns every DependencyBreaker so the health endpoint can report them and shutdown can stop
 * their timers. One breaker per dependency: registering the same name twice returns the same instance.
 */
@Injectable()
export class CircuitBreakerRegistry implements OnModuleDestroy {
  private readonly breakers = new Map<string, DependencyBreaker>();

  register(name: string, settings: BreakerSettings): DependencyBreaker {
    let breaker = this.breakers.get(name);
    if (!breaker) {
      breaker = new DependencyBreaker(name, settings);
      this.breakers.set(name, breaker);
    }
    return breaker;
  }

  snapshots(): Record<string, BreakerSnapshot> {
    return Object.fromEntries([...this.breakers].map(([name, breaker]) => [name, breaker.snapshot()]));
  }

  onModuleDestroy(): void {
    for (const breaker of this.breakers.values()) breaker.shutdown();
  }
}

@Global()
@Module({
  providers: [CircuitBreakerRegistry],
  exports: [CircuitBreakerRegistry],
})
export class ResilienceModule {}
