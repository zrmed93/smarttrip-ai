import { Inject, Injectable, UnauthorizedException, type CanActivate, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { uploadKeyMatches } from './upload-validation.js';

export const UPLOAD_KEY_HEADER = 'x-upload-key';

/**
 * UPLOAD_MODE=key: only callers holding UPLOAD_API_KEY may replace the travel policy that RAG
 * answers from (OWASP A01, LLM04 data poisoning). UPLOAD_MODE=open (the demo default) lets
 * everyone through.
 * Guards run before interceptors, so a rejected request's file is never buffered or parsed.
 */
@Injectable()
export class UploadKeyGuard implements CanActivate {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  canActivate(context: ExecutionContext): boolean {
    const { mode, apiKey } = this.config.uploads;
    if (mode === 'open') return true;
    const header = context.switchToHttp().getRequest<Request>().headers[UPLOAD_KEY_HEADER];
    const provided = Array.isArray(header) ? header[0] : header;
    if (apiKey && uploadKeyMatches(provided, apiKey)) return true;
    throw new UnauthorizedException('Uploading a policy requires a valid X-Upload-Key header');
  }
}
