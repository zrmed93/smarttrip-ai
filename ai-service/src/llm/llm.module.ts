import { Global, Logger, Module } from '@nestjs/common';
import { CircuitBreakerRegistry, GEMINI_BREAKER } from '../common/circuit-breaker.registry.js';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { MetricsService } from '../metrics/metrics.service.js';
import { FallbackMockProvider } from './fallback-mock.provider.js';
import { GeminiProvider } from './gemini.provider.js';
import { LLM_PROVIDER, type LLMProviderStrategy } from './llm-provider.strategy.js';

/**
 * Strategy selection lives here and only here: consumers inject LLM_PROVIDER and
 * never know (or care) which concrete backend they talk to. The Gemini circuit breaker
 * is internal to GeminiProvider, so business code still depends only on LLMProviderStrategy.
 */
@Global()
@Module({
  providers: [
    {
      provide: LLM_PROVIDER,
      inject: [APP_CONFIG, CircuitBreakerRegistry, MetricsService],
      useFactory: (config: AppConfig, breakers: CircuitBreakerRegistry, metrics: MetricsService): LLMProviderStrategy => {
        const logger = new Logger('LlmModule');
        const { llm } = config;

        if (llm.provider === 'gemini' && llm.apiKey) {
          const breaker = breakers.register(GEMINI_BREAKER, config.circuitBreakers.gemini);
          const provider = new GeminiProvider(llm, breaker, undefined, metrics);
          metrics.setLlmProvider(provider.name);
          logger.log(`LLM strategy: ${provider.name} (embeddings: ${llm.embeddingModel} @ ${llm.embeddingDimensions}d)`);
          return provider;
        }

        const mock = new FallbackMockProvider(llm.embeddingDimensions);
        metrics.setLlmProvider(mock.name);
        mock.logActivation(
          llm.provider === 'mock' ? 'LLM_PROVIDER=mock' : 'GEMINI_API_KEY is not set',
        );
        return mock;
      },
    },
  ],
  exports: [LLM_PROVIDER],
})
export class LlmModule {}
