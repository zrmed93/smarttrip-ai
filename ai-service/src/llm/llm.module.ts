import { Global, Logger, Module } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { FallbackMockProvider } from './fallback-mock.provider.js';
import { GeminiProvider } from './gemini.provider.js';
import { LLM_PROVIDER, type LLMProviderStrategy } from './llm-provider.strategy.js';

/**
 * Strategy selection lives here and only here: consumers inject LLM_PROVIDER and
 * never know (or care) which concrete backend they talk to.
 */
@Global()
@Module({
  providers: [
    {
      provide: LLM_PROVIDER,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig): LLMProviderStrategy => {
        const logger = new Logger('LlmModule');
        const { llm } = config;

        if (llm.provider === 'gemini' && llm.apiKey) {
          const provider = new GeminiProvider(llm);
          logger.log(`LLM strategy: ${provider.name} (embeddings: ${llm.embeddingModel} @ ${llm.embeddingDimensions}d)`);
          return provider;
        }

        const mock = new FallbackMockProvider(llm.embeddingDimensions);
        mock.logActivation(
          llm.provider === 'mock' ? 'LLM_PROVIDER=mock' : 'GOOGLE_GENERATIVE_AI_API_KEY is not set',
        );
        return mock;
      },
    },
  ],
  exports: [LLM_PROVIDER],
})
export class LlmModule {}
