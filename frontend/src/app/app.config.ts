import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { type ApplicationConfig, provideBrowserGlobalErrorListeners } from '@angular/core';
import { requestIdInterceptor } from './core/request-id';

// Zoneless change detection is the Angular 22 default: all UI state lives in signals.
export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideHttpClient(withInterceptors([requestIdInterceptor])),
  ],
};
