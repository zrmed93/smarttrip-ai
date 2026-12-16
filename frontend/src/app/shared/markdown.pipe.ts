import { Pipe, type PipeTransform } from '@angular/core';
import { marked } from 'marked';

/**
 * Markdown -> HTML for LLM output. Bind the result with [innerHTML]: Angular's built-in
 * sanitizer stays on and strips scripts, event handlers and javascript: URLs.
 */
@Pipe({ name: 'markdown' })
export class MarkdownPipe implements PipeTransform {
  transform(text: string | null | undefined): string {
    if (!text) return '';
    return marked.parse(text, { async: false, gfm: true, breaks: true });
  }
}
