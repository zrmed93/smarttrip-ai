import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MarkdownPipe } from './markdown.pipe';

/** LLM output is rendered with [innerHTML]: Angular's sanitizer must neutralise injected markup (OWASP LLM05). */
@Component({
  imports: [MarkdownPipe],
  template: `<div class="md" [innerHTML]="text() | markdown"></div>`,
})
class Host {
  readonly text = signal('');
}

function render(markdown: string): HTMLElement {
  const fixture = TestBed.createComponent(Host);
  fixture.componentInstance.text.set(markdown);
  fixture.detectChanges();
  return fixture.nativeElement.querySelector('.md') as HTMLElement;
}

describe('MarkdownPipe + [innerHTML] (LLM output handling)', () => {
  it('renders ordinary markdown', () => {
    const el = render('### Packing list\n- **Sunscreen**');
    expect(el.querySelector('h3')?.textContent).toBe('Packing list');
    expect(el.querySelector('strong')?.textContent).toBe('Sunscreen');
  });

  it('strips scripts, event handlers, iframes and javascript: links injected by a model', () => {
    const el = render(
      'Hi <script>alert(1)</script><img src="x" onerror="alert(2)"><iframe src="https://evil.example"></iframe> ' +
        '[click](javascript:alert(3))',
    );
    expect(el.querySelector('script')).toBeNull();
    expect(el.querySelector('iframe')).toBeNull();
    expect(el.querySelector('[onerror]')).toBeNull();
    for (const a of Array.from(el.querySelectorAll('a'))) {
      expect(a.getAttribute('href') ?? '').not.toMatch(/^javascript:/i);
    }
  });
});
